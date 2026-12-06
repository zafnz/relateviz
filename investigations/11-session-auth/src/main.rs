//! Issue #11 experiment: can the RelateViz session token be the database
//! credential?
//!
//! Opens one store and serves it with a chosen upstream auth mode:
//!
//! - `basic`: ADR-0007 as written. A per-run user and password
//!   (`AuthConfig::Basic`).
//! - `custom`: the session token itself, checked by a host `Authenticator`
//!   (`AuthConfig::Custom`, Relate ADR-0428).
//! - `resolve`: upstream's own resolver (`relate_auth::resolve`), as
//!   `relate serve` uses it with no `--auth`. Shown only for contrast: it is
//!   what writes `<store>.auth-token`.
//!
//! Two serving styles share the one database instance:
//!
//! - `--http`/`--bolt`: upstream accept loops (`relate_http::serve`,
//!   `relate_bolt::serve_listener_with_cap`) with one process-wide
//!   connection cap, configured as the Phase 0 prototype configures its
//!   private and optional listeners.
//! - `--handoff-http`/`--handoff-bolt`: this program accepts the TCP
//!   connection and hands it to `relate_http::serve_connection` or
//!   `relate_bolt::websocket::serve_websocket`, the in-process path of
//!   issue #10. Authentication runs inside those functions, so the result
//!   is the same whether the stream is a socket or the front server's pipe.
//!
//! Prints `READY {...}` with the bound ports, then serves until killed.

use std::net::{SocketAddr, TcpListener};
use std::sync::Arc;
use std::time::{Duration, Instant};

use relate::{Database, OpenMode, OpenOptions};
use relate_auth::{AuthConfig, AuthError, Authenticator};
use relate_bolt::protocol::ConnConfig;
use relate_bolt::websocket::WsConfig;
use relate_serve::ConnectionCap;

/// Accepts exactly one credential: the session token.
struct SessionToken {
    token: String,
}

impl Authenticator for SessionToken {
    fn verify_credential(&self, credential: &str) -> Result<(), AuthError> {
        if ct_eq(credential.as_bytes(), self.token.as_bytes()) {
            Ok(())
        } else {
            Err(AuthError::Rejected)
        }
    }

    fn transaction_owner(&self, _credential: &str, _header: Option<&str>) -> Result<Option<String>, AuthError> {
        // One session, one owner.
        Ok(Some("relateviz-session".to_string()))
    }
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

struct Opts {
    store: String,
    auth: String,
    secret: String,
    http: Option<u16>,
    bolt: Option<u16>,
    handoff_http: Option<u16>,
    handoff_bolt: Option<u16>,
    cap: usize,
    ws_cap: usize,
}

fn parse() -> Opts {
    let mut o = Opts {
        store: ":memory:".into(),
        auth: "custom".into(),
        secret: "session-token-0123456789abcdef".into(),
        http: None,
        bolt: None,
        handoff_http: None,
        handoff_bolt: None,
        cap: relate_serve::DEFAULT_MAX_CONNECTIONS,
        ws_cap: 0,
    };
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        let v = args.get(i + 1).cloned().unwrap_or_default();
        let port = || Some(v.parse::<u16>().expect("port"));
        match args[i].as_str() {
            "--store" => o.store = v.clone(),
            "--auth" => o.auth = v.clone(),
            "--secret" => o.secret = v.clone(),
            "--http" => o.http = port(),
            "--bolt" => o.bolt = port(),
            "--handoff-http" => o.handoff_http = port(),
            "--handoff-bolt" => o.handoff_bolt = port(),
            "--cap" => o.cap = v.parse().expect("cap"),
            "--ws-cap" => o.ws_cap = v.parse().expect("ws-cap"),
            other => panic!("unknown argument {other}"),
        }
        i += 2;
    }
    o
}

fn main() {
    let o = parse();
    let auth = match o.auth.as_str() {
        "basic" => AuthConfig::basic("relateviz", o.secret.clone()),
        "custom" => AuthConfig::Custom(Arc::new(SessionToken { token: o.secret.clone() })),
        "resolve" => {
            let (auth, banner) = relate_auth::resolve(None, None, &o.store).expect("resolve");
            for line in banner {
                println!("BANNER {line}");
            }
            auth
        }
        other => panic!("unknown auth mode {other}"),
    };
    let db = Database::open_with(&o.store, OpenOptions::with_mode(OpenMode::Writable))
        .unwrap_or_else(|e| panic!("cannot open {}: {e}", o.store));
    let db = Arc::new(db);
    let cap = Arc::new(ConnectionCap::new(o.cap));

    let mut ready = Vec::new();
    if let Some(port) = o.http {
        ready.push(format!("\"http\":{}", start_http(&db, &auth, &cap, bind(port)).port()));
    }
    if let Some(port) = o.bolt {
        ready.push(format!("\"bolt\":{}", start_bolt(&db, &auth, &cap, o.ws_cap, bind(port)).port()));
    }
    if let Some(port) = o.handoff_http {
        ready.push(format!("\"handoffHttp\":{}", handoff_http(&db, &auth, bind(port)).port()));
    }
    if let Some(port) = o.handoff_bolt {
        ready.push(format!("\"handoffBolt\":{}", handoff_bolt(&db, &auth, o.ws_cap, bind(port)).port()));
    }
    println!("READY {{{}}}", ready.join(","));
    loop {
        std::thread::sleep(Duration::from_secs(3600));
    }
}

fn bind(port: u16) -> TcpListener {
    TcpListener::bind(("127.0.0.1", port)).expect("bind")
}

/// As the prototype's `embed::start_http`.
fn start_http(db: &Arc<Database>, auth: &AuthConfig, cap: &Arc<ConnectionCap>, listener: TcpListener) -> SocketAddr {
    let addr = listener.local_addr().unwrap();
    let config = relate_http::HttpConfig {
        connection_cap: Some(Arc::clone(cap)),
        ..relate_http::HttpConfig::new(auth.clone())
    };
    let db = Arc::clone(db);
    std::thread::spawn(move || relate_http::serve(db, listener, config).expect("http serve"));
    addr
}

/// As the prototype's `embed::start_bolt`.
fn start_bolt(
    db: &Arc<Database>,
    auth: &AuthConfig,
    cap: &Arc<ConnectionCap>,
    ws_cap: usize,
    listener: TcpListener,
) -> SocketAddr {
    let addr = listener.local_addr().unwrap();
    let transport = relate_bolt::transport::Transport::loopback_embedded(WsConfig::resolve(&[], auth.is_enabled(), ws_cap));
    let config = ConnConfig {
        auth: Arc::new(auth.clone()),
        server_identity: relate_bolt::protocol::default_server_identity(),
        ..Default::default()
    };
    let (db, cap) = (Arc::clone(db), Arc::clone(cap));
    std::thread::spawn(move || relate_bolt::serve_listener_with_cap(listener, transport, db, config, cap).expect("bolt serve"));
    addr
}

/// The in-process HTTP path: one `serve_connection` per accepted stream.
fn handoff_http(db: &Arc<Database>, auth: &AuthConfig, listener: TcpListener) -> SocketAddr {
    let addr = listener.local_addr().unwrap();
    let config = Arc::new(relate_http::HttpConfig::new(auth.clone()));
    let db = Arc::clone(db);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let (db, config) = (Arc::clone(&db), Arc::clone(&config));
            stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
            stream.set_write_timeout(Some(Duration::from_secs(30))).ok();
            std::thread::Builder::new()
                .stack_size(relate_serve::DEFAULT_CONNECTION_STACK_BYTES)
                .spawn(move || {
                    if let Err(e) = relate_http::serve_connection(&db, stream, &config) {
                        eprintln!("handoff http: {e}");
                    }
                })
                .unwrap();
        }
    });
    addr
}

/// The in-process Bolt path: one `serve_websocket` per accepted stream.
fn handoff_bolt(db: &Arc<Database>, auth: &AuthConfig, ws_cap: usize, listener: TcpListener) -> SocketAddr {
    let addr = listener.local_addr().unwrap();
    let ws = Arc::new(WsConfig::resolve(&[], auth.is_enabled(), ws_cap));
    let base = ConnConfig {
        auth: Arc::new(auth.clone()),
        server_identity: relate_bolt::protocol::default_server_identity(),
        local_address: addr.to_string(),
        caller_thread_carries_worker_stack: true,
        ..Default::default()
    };
    let db = Arc::clone(db);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let (db, ws, config) = (Arc::clone(&db), Arc::clone(&ws), base.clone());
            std::thread::Builder::new()
                .stack_size(relate::QUERY_WORKER_STACK_BYTES)
                .spawn(move || {
                    let deadline = config.limits.handshake_timeout.map(|t| Instant::now() + t);
                    if let Err(e) = relate_bolt::websocket::serve_websocket(stream, &ws, db, config, deadline) {
                        eprintln!("handoff bolt: {e}");
                    }
                })
                .unwrap();
        }
    });
    addr
}
