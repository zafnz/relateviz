//! Embedded hosting: one `relate::Database` served by the upstream HTTP and
//! Bolt surfaces, on private loopback listeners for the front server and on
//! optional public listeners for other clients.

use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener};
use std::sync::Arc;

use relate::{Database, OpenMode, OpenOptions};
use relate_auth::AuthConfig;
use relate_serve::ConnectionCap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Access {
    ReadWrite,
    ReadOnly,
    Create,
}

impl Access {
    pub fn from_flags(read_only: bool, create: bool) -> Self {
        match (read_only, create) {
            (true, _) => Self::ReadOnly,
            (false, true) => Self::Create,
            (false, false) => Self::ReadWrite,
        }
    }
}

/// The private upstream addresses the front server forwards to.
pub struct Hosted {
    pub store: String,
    pub read_only: bool,
    pub http: SocketAddr,
    pub bolt: SocketAddr,
}

pub fn host(
    store: &str,
    access: Access,
    auth: AuthConfig,
    preview: Option<&str>,
    public_host: IpAddr,
    public_http: Option<u16>,
    public_bolt: Option<u16>,
) -> Result<Hosted, String> {
    let mode = match access {
        Access::ReadOnly => OpenMode::ReadOnly,
        Access::ReadWrite | Access::Create => OpenMode::Writable,
    };
    let mut options = OpenOptions::with_mode(mode);
    if let Some(list) = preview {
        options.preview = relate::PreviewFeatures::parse_named("--preview", list).map_err(|e| e.to_string())?;
    }
    let db = Database::open_with(store, options)
        .map_err(|e| format!("cannot open {store}: {e}"))?;
    let db = Arc::new(db);
    let cap = Arc::new(ConnectionCap::new(relate_serve::DEFAULT_MAX_CONNECTIONS));

    let loopback = IpAddr::V4(Ipv4Addr::LOCALHOST);
    let http = start_http(&db, &auth, &cap, bind(loopback, 0)?);
    let bolt = start_bolt(&db, &auth, &cap, bind(loopback, 0)?);
    if let Some(port) = public_http {
        let addr = start_http(&db, &auth, &cap, bind(public_host, port)?);
        println!("HTTP Query API listener: http://{addr}/");
    }
    if let Some(port) = public_bolt {
        let addr = start_bolt(&db, &auth, &cap, bind(public_host, port)?);
        println!("Bolt listener: bolt://{addr}");
    }
    Ok(Hosted { store: store.to_string(), read_only: db.is_read_only(), http, bolt })
}

fn bind(host: IpAddr, port: u16) -> Result<TcpListener, String> {
    TcpListener::bind((host, port)).map_err(|e| format!("cannot bind {host}:{port}: {e}"))
}

fn start_http(db: &Arc<Database>, auth: &AuthConfig, cap: &Arc<ConnectionCap>, listener: TcpListener) -> SocketAddr {
    let addr = listener.local_addr().expect("bound listener has an address");
    let config = relate_http::HttpConfig {
        connection_cap: Some(Arc::clone(cap)),
        ..relate_http::HttpConfig::new(auth.clone())
    };
    let db = Arc::clone(db);
    std::thread::spawn(move || {
        if let Err(e) = relate_http::serve(db, listener, config) {
            eprintln!("relateviz: HTTP listener {addr} failed: {e}");
        }
    });
    addr
}

fn start_bolt(db: &Arc<Database>, auth: &AuthConfig, cap: &Arc<ConnectionCap>, listener: TcpListener) -> SocketAddr {
    let addr = listener.local_addr().expect("bound listener has an address");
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
            eprintln!("relateviz: Bolt listener {addr} failed: {e}");
        }
    });
    addr
}
