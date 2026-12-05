//! RelateViz Phase 0 prototype: a disposable native host for the browser test
//! page. See PHASE0.md for the experiments this supports.

mod embed;
mod front;

use std::net::{IpAddr, SocketAddr};
use std::path::Path;

use clap::Parser;

/// Disposable credentials for Phase 0 only. N09 replaces this with a real
/// session design.
const DEFAULT_AUTH: &str = "phase0:phase0-test-only";

#[derive(Parser, Debug)]
#[command(name = "relateviz", about = "RelateViz Phase 0 prototype")]
struct Cli {
    /// Local store path (`.rl` file or directory), `:memory:`, or nothing for
    /// the connection screen.
    target: Option<String>,
    /// UI listener port; 0 picks a free port.
    #[arg(long, default_value_t = 0)]
    ui: u16,
    /// Additional standard HTTP Query API listener.
    #[arg(long)]
    http: Option<u16>,
    /// Additional standard Bolt listener.
    #[arg(long)]
    bolt: Option<u16>,
    /// Listener address.
    #[arg(long, default_value = "127.0.0.1")]
    host: IpAddr,
    /// Open the local store read-only.
    #[arg(long, conflicts_with_all = ["create", "write"])]
    read_only: bool,
    /// Open the local store read-write (the default; accepted for clarity).
    #[arg(long)]
    write: bool,
    /// Create a new local store; fails if the path exists.
    #[arg(long)]
    create: bool,
    /// Database credentials as USER:PASS.
    #[arg(long, default_value = DEFAULT_AUTH)]
    auth: String,
}

#[tokio::main]
async fn main() {
    let cli = Cli::parse();
    if let Err(message) = run(cli).await {
        eprintln!("relateviz: {message}");
        std::process::exit(2);
    }
}

async fn run(cli: Cli) -> Result<(), String> {
    let (user, password) = cli
        .auth
        .split_once(':')
        .ok_or("--auth must be USER:PASS")?;
    let auth = relate_auth::AuthConfig::basic(user, password);

    let backend = match cli.target.as_deref() {
        None => front::Backend::None,
        Some(url) if url.contains("://") => {
            return Err(format!("remote targets are not implemented yet: {url}"));
        }
        Some(store) => {
            let access = embed::Access::from_flags(cli.read_only, cli.create);
            check_store_path(store, access)?;
            let hosted = embed::host(store, access, auth, cli.host, cli.http, cli.bolt)?;
            front::Backend::Embedded(hosted)
        }
    };

    let listener = tokio::net::TcpListener::bind(SocketAddr::new(cli.host, cli.ui))
        .await
        .map_err(|e| format!("cannot bind UI port {}: {e}", cli.ui))?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    println!("RelateViz UI: http://{addr}/");

    tokio::select! {
        result = front::serve(listener, backend) => result,
        _ = tokio::signal::ctrl_c() => {
            eprintln!("relateviz: interrupted, exiting");
            Ok(())
        }
    }
}

/// Enforce the creation rules before Relate sees the path: an existing store
/// is never created implicitly and `--create` never reuses an existing path.
fn check_store_path(store: &str, access: embed::Access) -> Result<(), String> {
    if store == ":memory:" {
        return Ok(());
    }
    let exists = Path::new(store).exists();
    match access {
        embed::Access::Create if exists => Err(format!("{store} already exists; --create never overwrites")),
        embed::Access::Create => Ok(()),
        _ if !exists => Err(format!("{store} does not exist; pass --create to create a new store")),
        _ => Ok(()),
    }
}
