//! Issue #16 experiment: an embedded host that opens one store the way the
//! Phase 0 prototype does (`investigations/phase0/src/embed.rs`) and serves it with the
//! upstream HTTP Query API and Bolt servers on loopback ports.
//!
//! Usage: schema-sources --store PATH --http PORT --bolt PORT
//!          [--preview NAME[,NAME]] [--markdown] [--read-only]
//!
//! `--preview` sets `OpenOptions::preview`, the embedding program's opt-in.
//! `--markdown` sets the markdown snapshot codec, needed for the first open
//! of a folder of notes. Prints `READY` once both listeners are bound.

use std::net::TcpListener;
use std::sync::Arc;

use relate::{Database, OpenMode, OpenOptions, PreviewFeatures, SnapshotCodecKind};
use relate_auth::AuthConfig;
use relate_serve::ConnectionCap;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (mut store, mut http, mut bolt, mut preview) = (String::new(), 0u16, 0u16, None);
    let (mut markdown, mut read_only) = (false, false);
    let mut i = 0;
    while i < args.len() {
        let value = args.get(i + 1).cloned().unwrap_or_default();
        match args[i].as_str() {
            "--store" => store = value,
            "--http" => http = value.parse().expect("--http PORT"),
            "--bolt" => bolt = value.parse().expect("--bolt PORT"),
            "--preview" => preview = Some(value),
            "--markdown" => {
                markdown = true;
                i -= 1;
            }
            "--read-only" => {
                read_only = true;
                i -= 1;
            }
            other => panic!("unknown argument {other}"),
        }
        i += 2;
    }

    let mut options = OpenOptions::with_mode(if read_only { OpenMode::ReadOnly } else { OpenMode::Writable });
    if let Some(list) = &preview {
        options.preview = PreviewFeatures::parse_named("--preview", list).unwrap_or_else(|e| fail(e));
    }
    if markdown {
        options.snapshot_codec = Some(SnapshotCodecKind::Markdown);
    }
    let db = Arc::new(Database::open_with(&store, options).unwrap_or_else(|e| fail(format!("cannot open {store}: {e}"))));
    let auth = AuthConfig::basic("relateviz".to_string(), "phase0-test-only".to_string());
    let cap = Arc::new(ConnectionCap::new(relate_serve::DEFAULT_MAX_CONNECTIONS));

    let http_listener = TcpListener::bind(("127.0.0.1", http)).unwrap_or_else(|e| fail(e));
    let http_config = relate_http::HttpConfig {
        connection_cap: Some(Arc::clone(&cap)),
        ..relate_http::HttpConfig::new(auth.clone())
    };
    let http_db = Arc::clone(&db);
    std::thread::spawn(move || relate_http::serve(http_db, http_listener, http_config));

    let bolt_listener = TcpListener::bind(("127.0.0.1", bolt)).unwrap_or_else(|e| fail(e));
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
        relate_bolt::serve_listener_with_cap(bolt_listener, transport, bolt_db, bolt_config, cap)
    });

    println!("READY http=127.0.0.1:{http} bolt=127.0.0.1:{bolt} read_only={}", db.is_read_only());
    loop {
        std::thread::park();
    }
}

fn fail(e: impl std::fmt::Display) -> ! {
    eprintln!("schema-sources: {e}");
    std::process::exit(2);
}
