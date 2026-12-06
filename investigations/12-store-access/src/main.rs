//! Issue #12 experiment: open a local store the way the Phase 0 prototype
//! does (`investigations/phase0/src/embed.rs`) in a chosen `OpenMode`, and serve it with the
//! upstream HTTP Query API and Bolt servers.
//!
//! Usage: `store-access <store> <mode> [--no-serve]`
//!
//! `mode` is `writable`, `read-only`, `follow` or `ephemeral`. With
//! `--no-serve` the program opens the store, prints the result and drops the
//! database, so the caller can compare the files on disk before and after an
//! open. Otherwise it prints `READY {...}` with the bound loopback ports and
//! serves until stdin closes.

use std::io::Read;
use std::net::{SocketAddr, TcpListener};
use std::sync::Arc;

use relate::{Database, OpenMode, OpenOptions};
use relate_auth::AuthConfig;
use relate_serve::ConnectionCap;

const USER: &str = "issue12";
const PASSWORD: &str = "issue12-test-only";

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (store, mode) = match (args.first(), args.get(1)) {
        (Some(s), Some(m)) => (s.clone(), m.clone()),
        _ => {
            eprintln!("usage: store-access <store> <writable|read-only|follow|ephemeral> [--no-serve]");
            std::process::exit(2);
        }
    };
    let serve = !args.iter().any(|a| a == "--no-serve");
    let mode = match mode.as_str() {
        "writable" => OpenMode::Writable,
        "read-only" => OpenMode::ReadOnly,
        "follow" => OpenMode::Follow,
        "ephemeral" => OpenMode::Ephemeral,
        other => {
            eprintln!("unknown mode {other}");
            std::process::exit(2);
        }
    };

    let started = std::time::Instant::now();
    let db = match Database::open_with(&store, OpenOptions::with_mode(mode)) {
        Ok(db) => db,
        Err(e) => {
            println!("{}", serde_json::json!({"open": "error", "error": e.to_string(), "debug": format!("{e:?}")}));
            std::process::exit(1);
        }
    };
    let open_ms = started.elapsed().as_secs_f64() * 1000.0;
    let read_only = db.is_read_only();
    if !serve {
        println!("{}", serde_json::json!({"open": "ok", "read_only": read_only, "open_ms": open_ms}));
        drop(db);
        return;
    }

    // As investigations/phase0/src/embed.rs: one database, one process-wide cap, basic auth.
    let db = Arc::new(db);
    let auth = AuthConfig::basic(USER.to_string(), PASSWORD.to_string());
    let cap = Arc::new(ConnectionCap::new(relate_serve::DEFAULT_MAX_CONNECTIONS));
    let http = start_http(&db, &auth, &cap);
    let bolt = start_bolt(&db, &auth, &cap);
    println!(
        "READY {}",
        serde_json::json!({"open": "ok", "read_only": read_only, "open_ms": open_ms, "http": http.port(), "bolt": bolt.port()})
    );

    // Serve until the driver closes stdin.
    let mut sink = Vec::new();
    let _ = std::io::stdin().read_to_end(&mut sink);
}

fn loopback() -> TcpListener {
    TcpListener::bind("127.0.0.1:0").expect("bind loopback")
}

fn start_http(db: &Arc<Database>, auth: &AuthConfig, cap: &Arc<ConnectionCap>) -> SocketAddr {
    let listener = loopback();
    let addr = listener.local_addr().unwrap();
    let config = relate_http::HttpConfig { connection_cap: Some(Arc::clone(cap)), ..relate_http::HttpConfig::new(auth.clone()) };
    let db = Arc::clone(db);
    std::thread::spawn(move || {
        if let Err(e) = relate_http::serve(db, listener, config) {
            eprintln!("HTTP listener failed: {e}");
        }
    });
    addr
}

fn start_bolt(db: &Arc<Database>, auth: &AuthConfig, cap: &Arc<ConnectionCap>) -> SocketAddr {
    let listener = loopback();
    let addr = listener.local_addr().unwrap();
    let transport = relate_bolt::transport::Transport::loopback_embedded(
        relate_bolt::websocket::WsConfig::resolve(&[], auth.is_enabled(), 0),
    );
    let config = relate_bolt::protocol::ConnConfig {
        auth: Arc::new(auth.clone()),
        server_identity: relate_bolt::protocol::default_server_identity(),
        ..Default::default()
    };
    let (db, cap) = (Arc::clone(db), Arc::clone(cap));
    std::thread::spawn(move || {
        if let Err(e) = relate_bolt::serve_listener_with_cap(listener, transport, db, config, cap) {
            eprintln!("Bolt listener failed: {e}");
        }
    });
    addr
}
