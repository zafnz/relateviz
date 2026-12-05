//! Phase 0 embedding spike (N01/N03): open one store in-process and serve it
//! through the upstream HTTP and Bolt surfaces, sharing a single `Database`.
//!
//! Usage: relateviz <store> <http-port> <bolt-port>

use std::net::TcpListener;
use std::sync::Arc;

use relate::{Database, OpenMode, OpenOptions};

fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let args: Vec<String> = std::env::args().collect();
    let [_, store, http_port, bolt_port] = args.as_slice() else {
        return Err("usage: relateviz <store> <http-port> <bolt-port>".into());
    };

    let db = Arc::new(Database::open_with(store, OpenOptions::with_mode(OpenMode::Writable))?);
    let auth = relate_auth::AuthConfig::basic("phase0", "phase0-test-only");
    let cap = Arc::new(relate_serve::ConnectionCap::new(relate_serve::DEFAULT_MAX_CONNECTIONS));

    let http_listener = TcpListener::bind(("127.0.0.1", http_port.parse::<u16>()?))?;
    let bolt_listener = TcpListener::bind(("127.0.0.1", bolt_port.parse::<u16>()?))?;
    eprintln!("store {store} open; HTTP on {}, Bolt on {}",
        http_listener.local_addr()?, bolt_listener.local_addr()?);

    let http_config = relate_http::HttpConfig {
        connection_cap: Some(Arc::clone(&cap)),
        ..relate_http::HttpConfig::new(auth.clone())
    };
    let http_db = Arc::clone(&db);
    let http = std::thread::spawn(move || relate_http::serve(http_db, http_listener, http_config));

    let transport = relate_bolt::transport::Transport::loopback_embedded(
        relate_bolt::websocket::WsConfig::resolve(&[], auth.is_enabled(), 0),
    );
    let bolt_config = relate_bolt::protocol::ConnConfig {
        auth: Arc::new(auth),
        server_identity: relate_bolt::protocol::default_server_identity(),
        ..Default::default()
    };
    let bolt_db = Arc::clone(&db);
    std::thread::spawn(move || {
        if let Err(e) = relate_bolt::serve_listener_with_cap(bolt_listener, transport, bolt_db, bolt_config, cap) {
            eprintln!("bolt failed: {e}");
        }
    });

    http.join().expect("http thread panicked")?;
    Ok(())
}
