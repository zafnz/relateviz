//! Issue #13 experiment: limits and exit behaviour of the embedded Relate
//! servers. Three subcommands:
//!
//! - `gen STORE NODES`: build a large disposable fixture through the engine.
//! - `serve ...`: a cut-down front server (from the issue #10 experiment) over
//!   one database, reaching the upstream servers through private listeners
//!   (`--mode tcp`, ADR-0002 as written) or in-process (`--mode inproc`,
//!   issue #10), with optional `--http`/`--bolt` listeners, a choice of one
//!   shared connection cap (the prototype) or separate caps, and an optional
//!   final checkpoint on SIGINT/SIGTERM.
//! - `reopen STORE`: time a writable reopen and a first query, and report the
//!   store's size on disk.

use std::convert::Infallible;
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpListener as StdListener};
use std::path::Path;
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
    match args.first().map(String::as_str) {
        Some("gen") => gen(&args[1], args[2].parse().unwrap()),
        Some("reopen") => reopen(&args[1]),
        Some("serve") => serve(parse(&args[1..])),
        _ => panic!("usage: gen STORE NODES | reopen STORE | serve [options]"),
    }
}

// ---------------------------------------------------------------- fixture

fn q(conn: &mut relate::Connection, cypher: &str) {
    conn.query(cypher)
        .unwrap_or_else(|e| panic!("{e}\n{cypher}"));
}

/// Labels: Person (70 %, one in five also Employee), Product (24 %),
/// Company (5 %), City (1 %). Relationships: KNOWS x2 and BOUGHT x2 per
/// person, LIVES_IN per person, WORKS_AT per employee, MADE_BY per product.
/// Some properties are absent or change type, as in real data.
fn gen(store: &str, nodes: u64) {
    assert!(!Path::new(store).exists(), "{store} exists; gen only creates");
    let started = Instant::now();
    let db = Database::open_with(store, OpenOptions::with_mode(OpenMode::Writable)).unwrap();
    let mut conn = db.connect().unwrap();
    let (np, nd, nc, ny) = (nodes * 70 / 100, nodes * 24 / 100, nodes * 5 / 100, nodes / 100);
    for label in ["Person", "Product", "Company", "City"] {
        q(&mut conn, &format!("CREATE INDEX {}_id FOR (n:{label}) ON (n.id)", label.to_lowercase()));
    }
    let batch = 50_000u64;
    let each = |conn: &mut relate::Connection, total: u64, stmt: &dyn Fn(u64, u64) -> String| {
        let mut from = 0;
        while from < total {
            let to = (from + batch).min(total) - 1;
            q(conn, &stmt(from, to));
            from = to + 1;
        }
    };
    each(&mut conn, ny, &|a, b| format!(
        "UNWIND range({a},{b}) AS i CREATE (:City {{id:i, name:'city-'+toString(i), population: i*137 % 900000}})"));
    each(&mut conn, nc, &|a, b| format!(
        "UNWIND range({a},{b}) AS i CREATE (:Company {{id:i, name:'company-'+toString(i), founded: date({{year: 1900 + i % 120}})}})"));
    each(&mut conn, np, &|a, b| format!(
        "UNWIND range({a},{b}) AS i CREATE (p:Person {{id:i, name:'person-'+toString(i), age: i % 90, score: toFloat(i % 1000) / 10.0}}) \
         WITH p, i WHERE i % 5 = 0 SET p:Employee, p.badge = CASE WHEN i % 10 = 0 THEN toString(i) ELSE i END"));
    each(&mut conn, nd, &|a, b| format!(
        "UNWIND range({a},{b}) AS i CREATE (d:Product {{id:i, sku:'sku-'+toString(i), price: toFloat(i % 500) + 0.99}}) \
         WITH d, i WHERE i % 3 = 0 SET d.tags = ['t' + toString(i % 7), 't' + toString(i % 11)]"));
    eprintln!("nodes done after {:.1}s", started.elapsed().as_secs_f64());
    each(&mut conn, np, &|a, b| format!(
        "UNWIND range({a},{b}) AS i MATCH (p:Person {{id:i}}) \
         MATCH (x:Person {{id:(i*7919+1) % {np}}}) MATCH (y:Person {{id:(i*104729+3) % {np}}}) \
         CREATE (p)-[:KNOWS {{since: 1990 + i % 35}}]->(x), (p)-[:KNOWS]->(y)"));
    each(&mut conn, np, &|a, b| format!(
        "UNWIND range({a},{b}) AS i MATCH (p:Person {{id:i}}) MATCH (c:City {{id: i % {ny}}}) CREATE (p)-[:LIVES_IN]->(c)"));
    each(&mut conn, np, &|a, b| format!(
        "UNWIND range({a},{b}) AS i MATCH (p:Person {{id:i}}) \
         MATCH (x:Product {{id:(i*31) % {nd}}}) MATCH (y:Product {{id:(i*17+5) % {nd}}}) \
         CREATE (p)-[:BOUGHT {{quantity: 1 + i % 4}}]->(x), (p)-[:BOUGHT {{quantity: 1}}]->(y)"));
    each(&mut conn, np, &|a, b| format!(
        "UNWIND range({a},{b}) AS i MATCH (p:Employee {{id:i}}) MATCH (c:Company {{id: i % {nc}}}) \
         CREATE (p)-[:WORKS_AT {{role: CASE i % 3 WHEN 0 THEN 'engineer' WHEN 1 THEN 'sales' ELSE 'ops' END}}]->(c)"));
    each(&mut conn, nd, &|a, b| format!(
        "UNWIND range({a},{b}) AS i MATCH (d:Product {{id:i}}) MATCH (c:Company {{id: i % {nc}}}) CREATE (d)-[:MADE_BY]->(c)"));
    eprintln!("relationships done after {:.1}s", started.elapsed().as_secs_f64());
    db.checkpoint().unwrap();
    let n = conn.query("MATCH (n) RETURN count(n)").unwrap().rows;
    let r = conn.query("MATCH ()-[r]->() RETURN count(r)").unwrap().rows;
    println!(
        "GEN nodes={n:?} relationships={r:?} seconds={:.1} bytes={}",
        started.elapsed().as_secs_f64(),
        dir_bytes(Path::new(store))
    );
}

// ---------------------------------------------------------------- reopen

fn dir_bytes(p: &Path) -> u64 {
    match std::fs::metadata(p) {
        Ok(m) if m.is_dir() => std::fs::read_dir(p)
            .unwrap()
            .map(|e| dir_bytes(&e.unwrap().path()))
            .sum(),
        Ok(m) => m.len(),
        Err(_) => 0,
    }
}

/// Size of the write-ahead log: `<dir>/wal` for a directory store. A `.rl`
/// bundle keeps its log inside the one file, so only the total is reported.
fn wal_bytes(store: &str) -> u64 {
    dir_bytes(&Path::new(store).join("wal"))
}

fn reopen(store: &str) {
    let (total, wal) = (dir_bytes(Path::new(store)), wal_bytes(store));
    let started = Instant::now();
    let db = Database::open_with(store, OpenOptions::with_mode(OpenMode::Writable)).unwrap();
    let opened = started.elapsed();
    let r = db.connect().unwrap().query("MATCH (n) RETURN count(n) AS n").unwrap();
    println!(
        "REOPEN open_ms={} first_query_ms={} count={:?} bytes_before={} wal_bytes_before={}",
        opened.as_millis(),
        (started.elapsed() - opened).as_millis(),
        r.rows,
        total,
        wal
    );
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
    read_only: bool,
    extra_http: Option<u16>,
    extra_bolt: Option<u16>,
    /// `shared`: one cap for every listener, as the prototype does.
    /// `separate`: one cap for the UI's path, another for the optional ones.
    shared_cap: bool,
    ui_cap: usize,
    extra_cap: usize,
    statement_timeout_secs: Option<u64>,
    checkpoint_on_exit: bool,
    write_load: u64,
}

fn parse(args: &[String]) -> Opts {
    let mut o = Opts {
        mode: Mode::Tcp,
        port: 0,
        store: ":memory:".into(),
        read_only: false,
        extra_http: None,
        extra_bolt: None,
        shared_cap: true,
        ui_cap: relate_serve::DEFAULT_MAX_CONNECTIONS,
        extra_cap: relate_serve::DEFAULT_MAX_CONNECTIONS,
        statement_timeout_secs: None,
        checkpoint_on_exit: false,
        write_load: 0,
    };
    let mut i = 0;
    while i < args.len() {
        let v = args.get(i + 1).cloned().unwrap_or_default();
        let mut flag = false;
        match args[i].as_str() {
            "--mode" => o.mode = if v == "inproc" { Mode::InProc } else { Mode::Tcp },
            "--port" => o.port = v.parse().unwrap(),
            "--store" => o.store = v,
            "--read-only" => flag = { o.read_only = true; true },
            "--http" => o.extra_http = Some(v.parse().unwrap()),
            "--bolt" => o.extra_bolt = Some(v.parse().unwrap()),
            "--caps" => o.shared_cap = v == "shared",
            "--ui-cap" => o.ui_cap = v.parse().unwrap(),
            "--extra-cap" => o.extra_cap = v.parse().unwrap(),
            "--statement-timeout-secs" => o.statement_timeout_secs = Some(v.parse().unwrap()),
            "--checkpoint-on-exit" => flag = { o.checkpoint_on_exit = true; true },
            "--write-load" => o.write_load = v.parse().unwrap(),
            other => panic!("unknown argument {other}"),
        }
        i += if flag { 1 } else { 2 };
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
}

fn serve(opts: Opts) {
    let mode = if opts.read_only { OpenMode::ReadOnly } else { OpenMode::Writable };
    let started = Instant::now();
    let db = Arc::new(
        Database::open_with(&opts.store, OpenOptions::with_mode(mode))
            .unwrap_or_else(|e| panic!("cannot open {}: {e}", opts.store)),
    );
    println!("OPENED ms={}", started.elapsed().as_millis());
    if opts.write_load > 0 {
        write_load(&db, &opts.store, opts.write_load);
    }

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

    let ui_cap = Arc::new(ConnectionCap::new(opts.ui_cap));
    let extra_cap = if opts.shared_cap {
        Arc::clone(&ui_cap)
    } else {
        Arc::new(ConnectionCap::new(opts.extra_cap))
    };
    let (mut private_http, mut private_bolt) = (None, None);
    if opts.mode == Mode::Tcp {
        private_http = Some(start_http(&db, &http, &ui_cap, 0));
        private_bolt = Some(start_bolt(&db, &ws, &bolt, &ui_cap, 0));
    }
    if let Some(port) = opts.extra_http {
        println!("EXTRA_HTTP http://{}", start_http(&db, &http, &extra_cap, port));
    }
    if let Some(port) = opts.extra_bolt {
        println!("EXTRA_BOLT bolt://{}", start_bolt(&db, &ws, &bolt, &extra_cap, port));
    }
    if let (Some(h), Some(b)) = (private_http, private_bolt) {
        println!("PRIVATE_HTTP http://{h}");
        println!("PRIVATE_BOLT bolt://{b}");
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
            inproc_cap: Arc::clone(&ui_cap),
            private_http,
            private_bolt,
            front,
        });
        println!("READY http://{front}/ mode={:?} shared_cap={}", opts.mode, opts.shared_cap);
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
                        let _ = hyper::server::conn::http1::Builder::new()
                            .serve_connection(TokioIo::new(stream), service)
                            .with_upgrades()
                            .await;
                    });
                }
                _ = term.recv() => break,
                _ = int.recv() => break,
            }
        }
        let signalled = Instant::now();
        if opts.checkpoint_on_exit {
            let r = db.checkpoint_if_pending();
            println!(
                "EXIT checkpoint={:?} ms={} wal_bytes_after={}",
                r.map_err(|e| e.to_string()),
                signalled.elapsed().as_millis(),
                wal_bytes(&opts.store)
            );
        } else {
            println!("EXIT checkpoint=none ms={}", signalled.elapsed().as_millis());
        }
        std::process::exit(0);
    });
}

/// A long write session: one small commit per statement, as an editing user
/// or a script would produce.
fn write_load(db: &Database, store: &str, commits: u64) {
    let started = Instant::now();
    let mut conn = db.connect().unwrap();
    for i in 0..commits {
        q(&mut conn, &format!(
            "CREATE (:Edit {{seq:{i}, note:'edit number {i} with some text to give the commit a realistic size'}})"));
        if i % 500 == 0 {
            q(&mut conn, &format!("MATCH (p:Person {{id:{i}}}) SET p.score = p.score + 1"));
        }
    }
    println!(
        "WRITE_LOAD commits={commits} seconds={:.1} wal_bytes={} store_bytes={}",
        started.elapsed().as_secs_f64(),
        wal_bytes(store),
        dir_bytes(Path::new(store))
    );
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
            resp.headers_mut().remove(hyper::header::CONNECTION);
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
