//! Issue #10 experiment. A cut-down copy of the Phase 0 front server that can
//! reach the upstream servers two ways:
//!
//! - `--mode tcp`: as the prototype does, through private loopback listeners
//!   (`relate_http::serve`, `relate_bolt::serve_listener_with_cap`).
//! - `--mode inproc`: with no private listener. After the front server's
//!   checks, a `/db/` request is written into an in-memory pipe whose other
//!   end is served by `relate_http::serve_connection` on a blocking thread,
//!   and a WebSocket upgrade is written into a pipe served by
//!   `relate_bolt::websocket::serve_websocket`.
//!
//! Both modes use the same hyper client code to send the already-parsed
//! request onwards; only the byte stream differs (TCP socket or pipe).

use std::convert::Infallible;
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpListener as StdListener};
use std::sync::Arc;
use std::time::{Duration, Instant};

use bytes::Bytes;
use http_body_util::{combinators::BoxBody, BodyExt, Full};
use hyper::body::Incoming;
use hyper::header::{HeaderValue, CONTENT_TYPE, HOST, ORIGIN, UPGRADE};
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

type Body = BoxBody<Bytes, hyper::Error>;

const SESSION_HEADER: &str = "x-relateviz-session";
const PIPE_BYTES: usize = 64 * 1024;
/// Per-read timeout on the HTTP pipe. Upstream's own accept loop sets its
/// read timeout; `serve_connection` leaves it to the host (Relate ADR-0451).
const HTTP_READ_TIMEOUT: Duration = Duration::from_secs(10);
const HTTP_WRITE_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Mode {
    Tcp,
    InProc,
}

struct Opts {
    mode: Mode,
    port: u16,
    auth: AuthConfig,
    token: String,
    store: String,
    extra_http: Option<u16>,
    extra_bolt: Option<u16>,
    statement_timeout_ms: Option<u64>,
    http_cap: usize,
    ws_cap: usize,
    bolt_idle_secs: Option<u64>,
    driver: String,
    nagle: bool,
}

fn parse() -> Opts {
    let mut o = Opts {
        mode: Mode::InProc,
        port: 0,
        auth: AuthConfig::None,
        token: "test-token".into(),
        store: ":memory:".into(),
        extra_http: None,
        extra_bolt: None,
        statement_timeout_ms: None,
        http_cap: relate_serve::DEFAULT_MAX_CONNECTIONS,
        ws_cap: 0,
        bolt_idle_secs: None,
        driver: "node_modules/neo4j-driver/lib/browser/neo4j-web.min.js".into(),
        nagle: false,
    };
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        let v = args.get(i + 1).cloned().unwrap_or_default();
        match args[i].as_str() {
            "--mode" => o.mode = if v == "tcp" { Mode::Tcp } else { Mode::InProc },
            "--port" => o.port = v.parse().unwrap(),
            "--auth" => {
                o.auth = match v.split_once(':') {
                    Some((u, p)) => AuthConfig::basic(u, p),
                    None => AuthConfig::None,
                }
            }
            "--token" => o.token = v,
            "--store" => o.store = v,
            "--http" => o.extra_http = Some(v.parse().unwrap()),
            "--bolt" => o.extra_bolt = Some(v.parse().unwrap()),
            "--statement-timeout-ms" => o.statement_timeout_ms = Some(v.parse().unwrap()),
            "--http-cap" => o.http_cap = v.parse().unwrap(),
            "--ws-cap" => o.ws_cap = v.parse().unwrap(),
            "--bolt-idle-secs" => o.bolt_idle_secs = Some(v.parse().unwrap()),
            "--driver" => o.driver = v,
            "--nagle" => {
                o.nagle = true;
                i -= 1;
            }
            other => panic!("unknown argument {other}"),
        }
        i += 2;
    }
    o
}

/// Everything the front server needs to reach the database.
struct State {
    opts: Opts,
    db: Arc<Database>,
    /// One config for every in-process HTTP request, so the explicit
    /// transaction registry is shared between requests.
    http: Arc<HttpConfig>,
    ws: Arc<WsConfig>,
    bolt: ConnConfig,
    /// Private listener addresses (`--mode tcp` only).
    private_http: Option<SocketAddr>,
    private_bolt: Option<SocketAddr>,
    front: SocketAddr,
    page: String,
    driver: Vec<u8>,
}

#[tokio::main]
async fn main() {
    let opts = parse();
    let db = Arc::new(
        Database::open_with(&opts.store, OpenOptions::with_mode(OpenMode::Writable))
            .unwrap_or_else(|e| panic!("cannot open {}: {e}", opts.store)),
    );

    let mut http = HttpConfig::new(opts.auth.clone());
    http.connection_cap = Some(Arc::new(ConnectionCap::new(opts.http_cap)));
    if let Some(ms) = opts.statement_timeout_ms {
        http.statement_timeout.default = Some(Duration::from_millis(ms));
    }
    let ws = Arc::new(WsConfig::resolve(&[], opts.auth.is_enabled(), opts.ws_cap));
    let mut limits = ConnLimits::default();
    if let Some(ms) = opts.statement_timeout_ms {
        limits.timeout.default = Some(Duration::from_millis(ms));
    }
    if let Some(s) = opts.bolt_idle_secs {
        limits.idle_timeout = Some(Duration::from_secs(s));
    }
    let bolt = ConnConfig {
        limits,
        auth: Arc::new(opts.auth.clone()),
        server_identity: relate_bolt::protocol::default_server_identity(),
        ..Default::default()
    };

    let listener = TcpListener::bind(("127.0.0.1", opts.port)).await.unwrap();
    let front = listener.local_addr().unwrap();

    let (mut private_http, mut private_bolt) = (None, None);
    if opts.mode == Mode::Tcp {
        private_http = Some(start_http(&db, &http, opts.http_cap, 0));
        private_bolt = Some(start_bolt(&db, &ws, &bolt, opts.http_cap, 0));
    }
    // Optional standard listeners, sharing the one database instance.
    if let Some(port) = opts.extra_http {
        println!(
            "EXTRA_HTTP http://{}",
            start_http(&db, &http, relate_serve::DEFAULT_MAX_CONNECTIONS, port)
        );
    }
    if let Some(port) = opts.extra_bolt {
        println!(
            "EXTRA_BOLT bolt://{}",
            start_bolt(&db, &ws, &bolt, opts.http_cap, port)
        );
    }

    let driver =
        std::fs::read(&opts.driver).unwrap_or_else(|e| panic!("cannot read {}: {e}", opts.driver));
    let page = include_str!("page.html").to_string();
    let state = Arc::new(State {
        opts,
        db,
        http: Arc::new(http),
        ws,
        bolt,
        private_http,
        private_bolt,
        front,
        page,
        driver,
    });
    println!("READY http://{front}/ mode={:?}", state.opts.mode);

    loop {
        let (stream, _) = listener.accept().await.unwrap();
        // Without this, small Bolt messages wait for delayed ACKs (~40 ms).
        if !state.opts.nagle {
            stream.set_nodelay(true).unwrap();
        }
        let state = Arc::clone(&state);
        tokio::spawn(async move {
            let service = hyper::service::service_fn(move |req| {
                let state = Arc::clone(&state);
                async move { Ok::<_, Infallible>(route(req, &state).await) }
            });
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades()
                .await;
        });
    }
}

/// A real upstream HTTP listener with its own accept loop and cap.
fn start_http(db: &Arc<Database>, base: &HttpConfig, cap: usize, port: u16) -> SocketAddr {
    let listener = StdListener::bind(("127.0.0.1", port)).unwrap();
    let addr = listener.local_addr().unwrap();
    let mut config = HttpConfig::new(base.auth.clone());
    config.max_connections = cap;
    config.statement_timeout = base.statement_timeout;
    let db = Arc::clone(db);
    std::thread::spawn(move || relate_http::serve(db, listener, config));
    addr
}

fn start_bolt(
    db: &Arc<Database>,
    ws: &Arc<WsConfig>,
    bolt: &ConnConfig,
    cap: usize,
    port: u16,
) -> SocketAddr {
    let listener = StdListener::bind(("127.0.0.1", port)).unwrap();
    let addr = listener.local_addr().unwrap();
    let transport = relate_bolt::transport::Transport::loopback_embedded((**ws).clone());
    let (db, config) = (Arc::clone(db), bolt.clone());
    let cap = Arc::new(ConnectionCap::new(cap));
    std::thread::spawn(move || {
        relate_bolt::serve_listener_with_cap(listener, transport, db, config, cap)
    });
    addr
}

async fn route(req: Request<Incoming>, s: &State) -> Response<Body> {
    // The front server's own checks come first in both modes (ADR-0007,
    // ADR-0008): loopback Host, same Origin, session token on /db/.
    if !host_allowed(&req) {
        return text(StatusCode::FORBIDDEN, "unrecognised Host");
    }
    if !same_origin(&req) {
        return text(StatusCode::FORBIDDEN, "cross-origin request refused");
    }
    let path = req.uri().path().to_string();
    if req.headers().contains_key(UPGRADE) {
        return match s.opts.mode {
            Mode::Tcp => match TcpStream::connect(s.private_bolt.unwrap()).await {
                Ok(io) => {
                    io.set_nodelay(!s.opts.nagle).unwrap();
                    relay_upgrade(req, io).await
                }
                Err(e) => text(StatusCode::BAD_GATEWAY, &e.to_string()),
            },
            Mode::InProc => relay_upgrade(req, bolt_pipe(s)).await,
        };
    }
    if path.starts_with("/db/") {
        let ok = req
            .headers()
            .get(SESSION_HEADER)
            .is_some_and(|v| v.as_bytes() == s.opts.token.as_bytes());
        if !ok {
            return text(StatusCode::UNAUTHORIZED, "session token required");
        }
        return match s.opts.mode {
            Mode::Tcp => match TcpStream::connect(s.private_http.unwrap()).await {
                Ok(io) => forward(req, io).await,
                Err(e) => text(StatusCode::BAD_GATEWAY, &e.to_string()),
            },
            Mode::InProc => forward(req, http_pipe(s)).await,
        };
    }
    match path.as_str() {
        "/" => bytes(StatusCode::OK, "text/html; charset=utf-8", s.page.clone()),
        "/neo4j-web.min.js" => bytes(StatusCode::OK, "text/javascript", s.driver.clone()),
        _ => text(StatusCode::NOT_FOUND, "not found"),
    }
}

/// A pipe whose far end is one `serve_connection` call on a blocking
/// thread, sized like upstream's own HTTP connection threads.
fn http_pipe(s: &State) -> DuplexStream {
    let (near, far) = tokio::io::duplex(PIPE_BYTES);
    let (db, config, rt) = (Arc::clone(&s.db), Arc::clone(&s.http), Handle::current());
    std::thread::Builder::new()
        .stack_size(relate_serve::DEFAULT_CONNECTION_STACK_BYTES)
        .spawn(move || {
            let stream =
                BlockingPipe::new(far, rt, Some(HTTP_READ_TIMEOUT), Some(HTTP_WRITE_TIMEOUT));
            if let Err(e) = relate_http::serve_connection(&db, stream, &config) {
                eprintln!("inproc http: {e}");
            }
        })
        .unwrap();
    near
}

/// A pipe whose far end is one Bolt WebSocket session. The thread carries the
/// query worker's stack, as upstream's Bolt accept loop does, so it may set
/// `caller_thread_carries_worker_stack`.
fn bolt_pipe(s: &State) -> DuplexStream {
    let (near, far) = tokio::io::duplex(PIPE_BYTES);
    let (db, ws, rt) = (Arc::clone(&s.db), Arc::clone(&s.ws), Handle::current());
    let mut config = s.bolt.clone();
    config.local_address = s.front.to_string();
    config.caller_thread_carries_worker_stack = true;
    std::thread::Builder::new()
        .stack_size(relate::QUERY_WORKER_STACK_BYTES)
        .spawn(move || {
            let started = Instant::now();
            let deadline = config.limits.handshake_timeout.map(|t| Instant::now() + t);
            let stream = BlockingPipe::new(far, rt, None, None);
            if let Err(e) =
                relate_bolt::websocket::serve_websocket(stream, &ws, db, config, deadline)
            {
                eprintln!("inproc bolt: {e}");
            }
            eprintln!(
                "inproc bolt: session ended after {:.1}s",
                started.elapsed().as_secs_f64()
            );
        })
        .unwrap();
    near
}

/// Send an already-parsed request over `io` and return the reply. `Origin`
/// was checked and is removed, as in the prototype; the session header stays
/// local.
async fn forward<IO>(mut req: Request<Incoming>, io: IO) -> Response<Body>
where
    IO: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    req.headers_mut().remove(ORIGIN);
    req.headers_mut().remove(SESSION_HEADER);
    let (mut sender, conn) = match hyper::client::conn::http1::handshake(TokioIo::new(io)).await {
        Ok(pair) => pair,
        Err(e) => return text(StatusCode::BAD_GATEWAY, &e.to_string()),
    };
    tokio::spawn(conn);
    match sender.send_request(req).await {
        // Upstream closes after every reply (one request per connection);
        // the browser's connection to the front server can stay open.
        Ok(mut resp) => {
            resp.headers_mut().remove(hyper::header::CONNECTION);
            resp.map(|b| b.boxed())
        }
        Err(e) => text(
            StatusCode::BAD_GATEWAY,
            &format!("upstream request failed: {e}"),
        ),
    }
}

/// Send a WebSocket handshake over `io` and, once both sides have switched
/// protocols, copy bytes both ways.
async fn relay_upgrade<IO>(mut req: Request<Incoming>, io: IO) -> Response<Body>
where
    IO: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    req.headers_mut().remove(ORIGIN);
    let client_upgrade = hyper::upgrade::on(&mut req);
    let (mut sender, conn) = match hyper::client::conn::http1::handshake(TokioIo::new(io)).await {
        Ok(pair) => pair,
        Err(e) => return text(StatusCode::BAD_GATEWAY, &e.to_string()),
    };
    tokio::spawn(conn.with_upgrades());
    let mut resp = match sender.send_request(req).await {
        Ok(resp) => resp,
        Err(e) => {
            return text(
                StatusCode::BAD_GATEWAY,
                &format!("upstream upgrade failed: {e}"),
            )
        }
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

/// The blocking end of an in-memory pipe, for the upstream functions that take
/// `Read + Write`. Read and write timeouts are honoured, so upstream's own
/// deadline arming (Bolt handshake and idle timeouts) works as on a socket.
struct BlockingPipe {
    io: DuplexStream,
    rt: Handle,
    read_timeout: Option<Duration>,
    write_timeout: Option<Duration>,
}

impl BlockingPipe {
    fn new(
        io: DuplexStream,
        rt: Handle,
        read_timeout: Option<Duration>,
        write_timeout: Option<Duration>,
    ) -> Self {
        Self {
            io,
            rt,
            read_timeout,
            write_timeout,
        }
    }
}

fn timed_out() -> io::Error {
    io::Error::new(io::ErrorKind::TimedOut, "pipe timeout")
}

impl Read for BlockingPipe {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let (io, limit) = (&mut self.io, self.read_timeout);
        self.rt.block_on(async move {
            match limit {
                Some(d) => tokio::time::timeout(d, io.read(buf))
                    .await
                    .map_err(|_| timed_out())?,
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
                Some(d) => tokio::time::timeout(d, io.write(buf))
                    .await
                    .map_err(|_| timed_out())?,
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

fn host_allowed(req: &Request<Incoming>) -> bool {
    let Some(Ok(host)) = req.headers().get(HOST).map(|h| h.to_str()) else {
        return false;
    };
    let name = host.rsplit_once(':').map_or(host, |(n, _)| n);
    name == "localhost" || name == "127.0.0.1" || name == "[::1]"
}

fn same_origin(req: &Request<Incoming>) -> bool {
    let Some(origin) = req.headers().get(ORIGIN) else {
        return true;
    };
    let (Ok(origin), Some(Ok(host))) =
        (origin.to_str(), req.headers().get(HOST).map(|h| h.to_str()))
    else {
        return false;
    };
    origin
        .strip_prefix("http://")
        .is_some_and(|a| a.eq_ignore_ascii_case(host))
}

fn bytes(status: StatusCode, content_type: &'static str, body: impl Into<Bytes>) -> Response<Body> {
    let mut resp = Response::new(Full::new(body.into()).map_err(|n| match n {}).boxed());
    *resp.status_mut() = status;
    resp.headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
    resp
}

fn text(status: StatusCode, message: &str) -> Response<Body> {
    bytes(status, "text/plain; charset=utf-8", message.to_string())
}
