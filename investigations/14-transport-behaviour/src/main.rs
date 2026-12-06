//! Issue #14 experiment: an embedded host for the transport checks. A
//! cut-down front server (from the issue #10 and #13 experiments) over one
//! database. `--mode tcp` reaches the upstream servers through private
//! loopback listeners, as ADR-0002 describes; `--mode inproc` hands
//! connections to upstream in-process, as in issue #10. `/db/` requests need
//! the session header; a WebSocket upgrade on any path is relayed to Bolt.
//! `--statement-timeout-secs N` changes the default statement budget on both
//! transports.

use std::convert::Infallible;
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpListener as StdListener};
use std::sync::Arc;
use std::time::{Duration, Instant};

use bytes::Bytes;
use http_body_util::{combinators::BoxBody, BodyExt, Full};
use hyper::body::Incoming;
use hyper::header::{HeaderValue, CONTENT_TYPE, ORIGIN, UPGRADE};
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use relate::{Database, OpenMode, OpenOptions};
use relate_auth::AuthConfig;
use relate_bolt::protocol::{ConnConfig, ConnLimits};
use relate_bolt::transport::SocketTimeouts;
use relate_bolt::websocket::WsConfig;
use relate_http::HttpConfig;
use relate_serve::ConnectionCap;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, DuplexStream};
use tokio::net::{TcpListener, TcpStream};
use tokio::runtime::Handle;
use tokio::signal::unix::{signal, SignalKind};

type Body = BoxBody<Bytes, hyper::Error>;

const SESSION_HEADER: &str = "x-relateviz-session";
const TOKEN: &str = "test-token";
const PIPE_BYTES: usize = 64 * 1024;
const HTTP_READ_TIMEOUT: Duration = relate_serve::DEFAULT_READ_TIMEOUT;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    serve(parse(&args));
}

// ---------------------------------------------------------------- serve

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Mode {
    Tcp,
    InProc,
}

struct Opts {
    mode: Mode,
    port: u16,
    store: String,
    statement_timeout_secs: Option<u64>,
    static_dir: Option<String>,
}

fn parse(args: &[String]) -> Opts {
    let mut o = Opts { mode: Mode::Tcp, port: 0, store: ":memory:".into(), statement_timeout_secs: None, static_dir: None };
    let mut i = 0;
    while i < args.len() {
        let v = args.get(i + 1).cloned().unwrap_or_default();
        match args[i].as_str() {
            "--mode" => o.mode = if v == "inproc" { Mode::InProc } else { Mode::Tcp },
            "--port" => o.port = v.parse().unwrap(),
            "--store" => o.store = v,
            "--statement-timeout-secs" => o.statement_timeout_secs = Some(v.parse().unwrap()),
            "--static" => o.static_dir = Some(v),
            other => panic!("unknown argument {other}"),
        }
        i += 2;
    }
    o
}

struct State {
    mode: Mode,
    db: Arc<Database>,
    http: Arc<HttpConfig>,
    ws: Arc<WsConfig>,
    bolt: ConnConfig,
    /// The host's own cap on in-process connections (`--mode inproc`).
    inproc_cap: Arc<ConnectionCap>,
    private_http: Option<SocketAddr>,
    private_bolt: Option<SocketAddr>,
    front: SocketAddr,
    static_dir: Option<String>,
}

fn serve(opts: Opts) {
    let db = Arc::new(
        Database::open_with(&opts.store, OpenOptions::with_mode(OpenMode::Writable))
            .unwrap_or_else(|e| panic!("cannot open {}: {e}", opts.store)),
    );
    let auth = AuthConfig::basic("relateviz", "phase0-test-only");
    let mut http = HttpConfig::new(auth.clone());
    let mut limits = ConnLimits::default();
    if let Some(s) = opts.statement_timeout_secs {
        http.statement_timeout = relate::TimeoutPolicy::from_secs(s, 0);
        limits.timeout = relate::TimeoutPolicy::from_secs(s, 0);
    }
    let ws = Arc::new(WsConfig::resolve(&[], auth.is_enabled(), 0));
    let bolt = ConnConfig {
        limits,
        auth: Arc::new(auth),
        server_identity: relate_bolt::protocol::default_server_identity(),
        ..Default::default()
    };
    let cap = Arc::new(ConnectionCap::new(relate_serve::DEFAULT_MAX_CONNECTIONS));
    let (mut private_http, mut private_bolt) = (None, None);
    if opts.mode == Mode::Tcp {
        private_http = Some(start_http(&db, &http, &cap, 0));
        private_bolt = Some(start_bolt(&db, &ws, &bolt, &cap, 0));
        println!("PRIVATE_HTTP http://{}", private_http.unwrap());
        println!("PRIVATE_BOLT bolt://{}", private_bolt.unwrap());
    }

    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async move {
        let listener = TcpListener::bind(("127.0.0.1", opts.port)).await.unwrap();
        let front = listener.local_addr().unwrap();
        let state = Arc::new(State {
            mode: opts.mode,
            db: Arc::clone(&db),
            http: Arc::new(http),
            ws,
            bolt,
            inproc_cap: Arc::clone(&cap),
            private_http,
            private_bolt,
            front,
            static_dir: opts.static_dir.clone(),
        });
        println!("READY http://{front}/ mode={:?}", opts.mode);
        let mut term = signal(SignalKind::terminate()).unwrap();
        let mut int = signal(SignalKind::interrupt()).unwrap();
        loop {
            tokio::select! {
                accepted = listener.accept() => {
                    let (stream, _) = accepted.unwrap();
                    stream.set_nodelay(true).unwrap();
                    let state = Arc::clone(&state);
                    tokio::spawn(async move {
                        let service = hyper::service::service_fn(move |req| {
                            let state = Arc::clone(&state);
                            async move { Ok::<_, Infallible>(route(req, &state).await) }
                        });
                        let mut builder = hyper::server::conn::http1::Builder::new();
                        if std::env::var_os("NO_KEEP_ALIVE").is_some() {
                            builder.keep_alive(false);
                        }
                        let _ = builder
                            .serve_connection(TokioIo::new(stream), service)
                            .with_upgrades()
                            .await;
                    });
                }
                _ = term.recv() => break,
                _ = int.recv() => break,
            }
        }
        std::process::exit(0);
    });
}

fn start_http(db: &Arc<Database>, base: &HttpConfig, cap: &Arc<ConnectionCap>, port: u16) -> SocketAddr {
    let listener = StdListener::bind(("127.0.0.1", port)).unwrap();
    let addr = listener.local_addr().unwrap();
    let mut config = HttpConfig::new(base.auth.clone());
    config.connection_cap = Some(Arc::clone(cap));
    config.statement_timeout = base.statement_timeout;
    let db = Arc::clone(db);
    std::thread::spawn(move || relate_http::serve(db, listener, config));
    addr
}

fn start_bolt(
    db: &Arc<Database>,
    ws: &Arc<WsConfig>,
    bolt: &ConnConfig,
    cap: &Arc<ConnectionCap>,
    port: u16,
) -> SocketAddr {
    let listener = StdListener::bind(("127.0.0.1", port)).unwrap();
    let addr = listener.local_addr().unwrap();
    let transport = relate_bolt::transport::Transport::loopback_embedded((**ws).clone());
    let (db, config, cap) = (Arc::clone(db), bolt.clone(), Arc::clone(cap));
    std::thread::spawn(move || relate_bolt::serve_listener_with_cap(listener, transport, db, config, cap));
    addr
}

async fn route(req: Request<Incoming>, s: &State) -> Response<Body> {
    let t0 = Instant::now();
    let path = req.uri().path().to_string();
    let r = route_inner(req, s).await;
    eprintln!("TRACE {path} {} {}ms", r.status(), t0.elapsed().as_millis());
    r
}

async fn route_inner(req: Request<Incoming>, s: &State) -> Response<Body> {
    let path = req.uri().path().to_string();
    if req.headers().contains_key(UPGRADE) {
        return match s.mode {
            Mode::Tcp => match TcpStream::connect(s.private_bolt.unwrap()).await {
                Ok(io) => {
                    io.set_nodelay(true).unwrap();
                    relay_upgrade(req, io).await
                }
                Err(e) => proxy_error(&e.to_string()),
            },
            Mode::InProc => match s.inproc_cap.try_acquire() {
                Some(permit) => relay_upgrade(req, bolt_pipe(s, permit)).await,
                None => proxy_error("in-process connection cap reached"),
            },
        };
    }
    if path.starts_with("/db/") {
        let ok = req.headers().get(SESSION_HEADER).is_some_and(|v| v.as_bytes() == TOKEN.as_bytes());
        if !ok {
            return text(StatusCode::UNAUTHORIZED, "session token required");
        }
        return match s.mode {
            Mode::Tcp => match TcpStream::connect(s.private_http.unwrap()).await {
                Ok(io) => forward(req, io).await,
                Err(e) => proxy_error(&e.to_string()),
            },
            Mode::InProc => match s.inproc_cap.try_acquire() {
                Some(permit) => forward(req, http_pipe(s, permit)).await,
                None => proxy_error("in-process connection cap reached"),
            },
        };
    }
    // The test page and its scripts, from `--static DIR`.
    if let (Some(dir), Some(name)) = (&s.static_dir, path.strip_prefix("/issue14/")) {
        if !name.contains('/') && !name.contains("..") {
            if let Ok(bytes) = std::fs::read(std::path::Path::new(dir).join(name)) {
                let kind = if name.ends_with(".js") { "text/javascript" } else { "text/html; charset=utf-8" };
                let mut resp = Response::new(Full::new(Bytes::from(bytes)).map_err(|n| match n {}).boxed());
                resp.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static(kind));
                return resp;
            }
        }
    }
    text(StatusCode::NOT_FOUND, "not found")
}

fn http_pipe(s: &State, permit: relate_serve::ConnectionPermit) -> DuplexStream {
    let (near, far) = tokio::io::duplex(PIPE_BYTES);
    let (db, config, rt) = (Arc::clone(&s.db), Arc::clone(&s.http), Handle::current());
    std::thread::Builder::new()
        .stack_size(relate_serve::DEFAULT_CONNECTION_STACK_BYTES)
        .spawn(move || {
            let _permit = permit;
            let stream = BlockingPipe { io: far, rt, read_timeout: Some(HTTP_READ_TIMEOUT), write_timeout: Some(HTTP_READ_TIMEOUT) };
            if let Err(e) = relate_http::serve_connection(&db, stream, &config) {
                eprintln!("inproc http: {e}");
            }
        })
        .unwrap();
    near
}

fn bolt_pipe(s: &State, permit: relate_serve::ConnectionPermit) -> DuplexStream {
    let (near, far) = tokio::io::duplex(PIPE_BYTES);
    let (db, ws, rt) = (Arc::clone(&s.db), Arc::clone(&s.ws), Handle::current());
    let mut config = s.bolt.clone();
    config.local_address = s.front.to_string();
    config.caller_thread_carries_worker_stack = true;
    std::thread::Builder::new()
        .stack_size(relate::QUERY_WORKER_STACK_BYTES)
        .spawn(move || {
            let _permit = permit;
            let deadline = config.limits.handshake_timeout.map(|t| Instant::now() + t);
            let stream = BlockingPipe { io: far, rt, read_timeout: None, write_timeout: None };
            if let Err(e) = relate_bolt::websocket::serve_websocket(stream, &ws, db, config, deadline) {
                eprintln!("inproc bolt: {e}");
            }
        })
        .unwrap();
    near
}

/// As the prototype: a failure to reach the database is a 502 marked so the
/// page can tell it from a database error.
fn proxy_error(message: &str) -> Response<Body> {
    let mut resp = text(StatusCode::BAD_GATEWAY, message);
    resp.headers_mut().insert("x-relateviz-proxy-error", HeaderValue::from_static("1"));
    resp
}

async fn forward<IO>(mut req: Request<Incoming>, io: IO) -> Response<Body>
where
    IO: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    req.headers_mut().remove(ORIGIN);
    req.headers_mut().remove(SESSION_HEADER);
    let (mut sender, conn) = match hyper::client::conn::http1::handshake(TokioIo::new(io)).await {
        Ok(pair) => pair,
        Err(e) => return proxy_error(&e.to_string()),
    };
    tokio::spawn(conn);
    match sender.send_request(req).await {
        Ok(mut resp) => {
            if std::env::var_os("KEEP_ALIVE_AFTER_UPSTREAM_CLOSE").is_some() {
                resp.headers_mut().remove(hyper::header::CONNECTION);
            }
            resp.map(|b| b.boxed())
        }
        Err(e) => proxy_error(&format!("upstream request failed: {e}")),
    }
}

async fn relay_upgrade<IO>(mut req: Request<Incoming>, io: IO) -> Response<Body>
where
    IO: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    req.headers_mut().remove(ORIGIN);
    let client_upgrade = hyper::upgrade::on(&mut req);
    let (mut sender, conn) = match hyper::client::conn::http1::handshake(TokioIo::new(io)).await {
        Ok(pair) => pair,
        Err(e) => return proxy_error(&e.to_string()),
    };
    tokio::spawn(conn.with_upgrades());
    let mut resp = match sender.send_request(req).await {
        Ok(resp) => resp,
        Err(e) => return proxy_error(&format!("upstream upgrade failed: {e}")),
    };
    if resp.status() != StatusCode::SWITCHING_PROTOCOLS {
        return resp.map(|b| b.boxed());
    }
    let upstream_upgrade = hyper::upgrade::on(&mut resp);
    tokio::spawn(async move {
        if let Ok((client, upstream)) = tokio::try_join!(client_upgrade, upstream_upgrade) {
            let (mut client, mut upstream) = (TokioIo::new(client), TokioIo::new(upstream));
            let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
        }
    });
    resp.map(|_| Full::new(Bytes::new()).map_err(|n| match n {}).boxed())
}

/// The blocking end of an in-memory pipe, honouring read and write timeouts.
struct BlockingPipe {
    io: DuplexStream,
    rt: Handle,
    read_timeout: Option<Duration>,
    write_timeout: Option<Duration>,
}

fn timed_out() -> io::Error {
    io::Error::new(io::ErrorKind::TimedOut, "pipe timeout")
}

impl Read for BlockingPipe {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let (io, limit) = (&mut self.io, self.read_timeout);
        self.rt.block_on(async move {
            match limit {
                Some(d) => tokio::time::timeout(d, io.read(buf)).await.map_err(|_| timed_out())?,
                None => io.read(buf).await,
            }
        })
    }
}

impl Write for BlockingPipe {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let (io, limit) = (&mut self.io, self.write_timeout);
        self.rt.block_on(async move {
            match limit {
                Some(d) => tokio::time::timeout(d, io.write(buf)).await.map_err(|_| timed_out())?,
                None => io.write(buf).await,
            }
        })
    }
    fn flush(&mut self) -> io::Result<()> {
        let io = &mut self.io;
        self.rt.block_on(io.flush())
    }
}

impl SocketTimeouts for BlockingPipe {
    fn set_read_timeout(&mut self, dur: Option<Duration>) -> io::Result<()> {
        self.read_timeout = dur;
        Ok(())
    }
    fn set_write_timeout(&mut self, dur: Option<Duration>) -> io::Result<()> {
        self.write_timeout = dur;
        Ok(())
    }
}

fn text(status: StatusCode, message: &str) -> Response<Body> {
    let mut resp = Response::new(Full::new(Bytes::from(message.to_string())).map_err(|n| match n {}).boxed());
    *resp.status_mut() = status;
    resp.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    resp
}
