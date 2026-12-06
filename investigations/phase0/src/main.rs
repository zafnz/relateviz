//! RelateViz Phase 0 prototype: a disposable native host for the browser test
//! page. See PHASE0.md for the experiments this supports.

mod embed;
mod front;
mod launch;
mod lifecycle;
mod sidecar;

use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use clap::Parser;

#[derive(Parser, Debug)]
#[command(name = "relateviz-phase0", about = "RelateViz Phase 0 prototype")]
struct Cli {
    /// Local store path (`.rl` file or directory), `:memory:`, a remote
    /// `http://host:port/` or `bolt://host:port` URL, or nothing for the
    /// connection screen.
    target: Option<String>,
    /// UI listener port; 0 picks a free port.
    #[arg(long, default_value_t = 0)]
    ui: u16,
    /// Additional standard HTTP Query API listener (local stores only).
    #[arg(long)]
    http: Option<u16>,
    /// Additional standard Bolt listener (local stores only).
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
    /// Keep running after the last browser tab disconnects.
    #[arg(long)]
    keep_alive: bool,
    /// Do not try to open a browser.
    #[arg(long)]
    no_browser: bool,
    /// Visualisation configuration file to load and save.
    #[arg(long, value_name = "FILE")]
    ui_format: Option<PathBuf>,
    /// Relate preview features for a local store, such as `ontology`.
    #[arg(long, value_name = "LIST")]
    preview: Option<String>,
    /// Database credentials for a local store as USER:PASS. Default: a random
    /// password for user `relateviz`, new on every run.
    #[arg(long, value_name = "USER:PASS")]
    auth: Option<String>,
    /// Seconds to wait after the last tab disconnects before exiting.
    #[arg(long, default_value_t = 15)]
    grace: u64,
    /// Seconds to wait for the first tab before exiting.
    #[arg(long, default_value_t = 120)]
    startup_grace: u64,
}

#[tokio::main]
async fn main() {
    let cli = Cli::parse();
    match run(cli).await {
        Ok(reason) => {
            eprintln!("relateviz: {reason}; exiting");
            std::process::exit(0);
        }
        Err(message) => {
            eprintln!("relateviz: {message}");
            std::process::exit(2);
        }
    }
}

async fn run(cli: Cli) -> Result<String, String> {
    let token = random_hex(32)?;
    let (backend, derived_sidecar) = backend(&cli)?;
    let sidecar = match &cli.ui_format {
        Some(path) => Some(sidecar::Sidecar { path: path.clone(), explicit: true }),
        None => derived_sidecar,
    };
    if !cli.host.is_loopback() {
        eprintln!("relateviz: warning: listening on {} makes the UI reachable from other machines without TLS", cli.host);
    }

    let listener = tokio::net::TcpListener::bind(SocketAddr::new(cli.host, cli.ui))
        .await
        .map_err(|e| format!("cannot bind UI port {}: {e}", cli.ui))?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    let url = format!("http://{}/#token={token}", display_addr(addr));
    println!("RelateViz UI: {url}");
    if let Some(s) = &sidecar {
        let state = if s.exists() { "found" } else { "not present; created only when saved" };
        println!("Visualisation configuration: {} ({state})", s.path.display());
    }

    let lifecycle = lifecycle::Lifecycle::new();
    let app = Arc::new(front::App { token, backend, sidecar, lifecycle: Arc::clone(&lifecycle), keep_alive: cli.keep_alive, public_host: if cli.host.is_unspecified() { None } else { Some(cli.host.to_string()) } });
    let server = tokio::spawn(front::serve(listener, app));

    if cli.no_browser {
        println!("Browser launch disabled; open the URL above.");
    } else {
        let launch_url = url.clone();
        tokio::task::spawn_blocking(move || match launch::open(&launch_url) {
            Ok(how) => println!("Opened the browser with {how}."),
            Err(e) => println!("Could not open a browser ({e}); open the URL above manually."),
        });
    }

    let idle = async {
        if cli.keep_alive {
            std::future::pending::<String>().await
        } else {
            lifecycle.wait_until_idle(Duration::from_secs(cli.startup_grace), Duration::from_secs(cli.grace)).await
        }
    };
    tokio::select! {
        result = server => Err(match result {
            Ok(Err(e)) => format!("UI listener failed: {e}"),
            _ => "UI listener stopped".to_string(),
        }),
        reason = idle => Ok(reason),
        _ = tokio::signal::ctrl_c() => Ok("interrupted".to_string()),
    }
}

/// The backend for the command-line target, and the sidecar derived from a
/// local store path.
fn backend(cli: &Cli) -> Result<(front::Backend, Option<sidecar::Sidecar>), String> {
    let Some(target) = cli.target.as_deref() else {
        return Ok((front::Backend::None, None));
    };
    if let Some(rest) = target.strip_prefix("http://") {
        let (authority, path) = rest.split_once('/').map(|(a, p)| (a, format!("/{p}"))).unwrap_or((rest, String::new()));
        let authority = with_default_port(authority, 80);
        let base = path.trim_end_matches('/').to_string();
        return Ok((front::Backend::RemoteHttp { target: target.to_string(), authority, base }, None));
    }
    if let Some(rest) = target.strip_prefix("bolt://") {
        let authority = with_default_port(rest.trim_end_matches('/'), 7687);
        return Ok((front::Backend::RemoteBolt { target: target.to_string(), authority }, None));
    }
    if target.contains("://") {
        return Err(format!("unsupported target {target}: use a local path, :memory:, http:// or bolt://"));
    }

    let access = embed::Access::from_flags(cli.read_only, cli.create);
    check_store_path(target, access)?;
    let (user, password) = match &cli.auth {
        Some(auth) => {
            let (user, password) = auth.split_once(':').ok_or("--auth must be USER:PASS")?;
            (user.to_string(), password.to_string())
        }
        None => ("relateviz".to_string(), random_hex(16)?),
    };
    let auth = relate_auth::AuthConfig::basic(user.clone(), password.clone());
    let hosted = embed::host(target, access, auth, cli.preview.as_deref(), cli.host, cli.http, cli.bolt)?;
    if (cli.http.is_some() || cli.bolt.is_some()) && cli.auth.is_none() {
        println!("Database credentials for the additional listeners: {user} / {password}");
    }
    Ok((front::Backend::Embedded { hosted, user, password }, sidecar::Sidecar::adjacent(target)))
}

fn with_default_port(authority: &str, port: u16) -> String {
    let has_port = authority.rsplit_once(':').is_some_and(|(_, p)| p.chars().all(|c| c.is_ascii_digit()) && !authority.ends_with(']'));
    if has_port { authority.to_string() } else { format!("{authority}:{port}") }
}

fn display_addr(addr: SocketAddr) -> String {
    match addr.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => format!("127.0.0.1:{}", addr.port()),
        _ => addr.to_string(),
    }
}

fn random_hex(bytes: usize) -> Result<String, String> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|e| format!("no random source: {e}"))?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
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
