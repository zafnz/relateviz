//! Issue #15 embedded host: one `relate::Database` served by the upstream
//! HTTP Query API and Bolt servers on loopback listeners, as the Phase 0
//! prototype does (`investigations/phase0/src/embed.rs`), without the front server. Value
//! encoding happens inside the upstream servers, so the front server and the
//! in-process hand-off of #10 do not change it.
//!
//! Usage: value-representation <store> <http-port> <bolt-port> <user> <password>

use std::net::TcpListener;
use std::sync::Arc;

use relate::{Database, OpenMode, OpenOptions};
use relate_auth::AuthConfig;
use relate_serve::ConnectionCap;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 6 {
        eprintln!("usage: {} <store> <http-port> <bolt-port> <user> <password>", args[0]);
        std::process::exit(2);
    }
    let (store, http_port, bolt_port) = (&args[1], &args[2], &args[3]);
    let auth = AuthConfig::basic(args[4].clone(), args[5].clone());
    let db = Arc::new(
        Database::open_with(store, OpenOptions::with_mode(OpenMode::Writable))
            .unwrap_or_else(|e| panic!("cannot open {store}: {e}")),
    );
    let cap = Arc::new(ConnectionCap::new(relate_serve::DEFAULT_MAX_CONNECTIONS));

    let http = TcpListener::bind(format!("127.0.0.1:{http_port}")).expect("bind HTTP");
    let config = relate_http::HttpConfig {
        connection_cap: Some(Arc::clone(&cap)),
        ..relate_http::HttpConfig::new(auth.clone())
    };
    let http_db = Arc::clone(&db);
    std::thread::spawn(move || relate_http::serve(http_db, http, config));

    let bolt = TcpListener::bind(format!("127.0.0.1:{bolt_port}")).expect("bind Bolt");
    let transport = relate_bolt::transport::Transport::loopback_embedded(
        relate_bolt::websocket::WsConfig::resolve(&[], auth.is_enabled(), 0),
    );
    let config = relate_bolt::protocol::ConnConfig {
        auth: Arc::new(auth.clone()),
        server_identity: relate_bolt::protocol::default_server_identity(),
        ..Default::default()
    };
    std::thread::spawn(move || relate_bolt::serve_listener_with_cap(bolt, transport, db, config, cap));

    println!("ready http=127.0.0.1:{http_port} bolt=127.0.0.1:{bolt_port}");
    loop {
        std::thread::park();
    }
}
