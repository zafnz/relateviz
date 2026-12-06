//! RelateViz: serves the browser application, optionally with a local
//! database, and opens it in a browser.

mod assets;
mod database;
mod launch;
mod server;

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::process::ExitCode;

use bytes::Bytes;
use clap::Parser;
use tokio::net::TcpListener;

use database::{Access, Hosted};

#[derive(Parser)]
#[command(
    name = "relateviz",
    version,
    about = "Browser-based graph explorer for Relate"
)]
struct Cli {
    /// A local database to open (a `.rl` file, a store directory or
    /// `:memory:`), or a database URL to prefill the connection screen.
    #[arg(value_name = "DATABASE")]
    target: Option<String>,

    /// Open the local database read-only.
    #[arg(long, conflicts_with_all = ["write", "create"])]
    read_only: bool,

    /// Open the local database read-write. This is the default.
    #[arg(long)]
    write: bool,

    /// Create a new local database. Fails if the path already exists.
    #[arg(long)]
    create: bool,

    /// Port for the UI listener. By default an available port is chosen.
    #[arg(long = "ui", value_name = "PORT", default_value_t = 0)]
    ui_port: u16,

    /// Address to listen on. Defaults to loopback.
    #[arg(long, value_name = "ADDRESS", default_value_t = IpAddr::V4(Ipv4Addr::LOCALHOST))]
    host: IpAddr,

    /// Do not try to open a browser.
    #[arg(long)]
    no_browser: bool,
}

#[tokio::main]
async fn main() -> ExitCode {
    let cli = Cli::parse();
    let target = match Target::from_cli(&cli) {
        Ok(target) => target,
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::FAILURE;
        }
    };
    let listener = match TcpListener::bind(SocketAddr::new(cli.host, cli.ui_port)).await {
        Ok(listener) => listener,
        Err(e) => {
            eprintln!("Could not listen on {}:{}: {e}", cli.host, cli.ui_port);
            return ExitCode::FAILURE;
        }
    };
    let address = match listener.local_addr() {
        Ok(address) => address,
        Err(e) => {
            eprintln!("Could not read the listening address: {e}");
            return ExitCode::FAILURE;
        }
    };
    // Open the database only once listening has succeeded, so that a failed
    // start never leaves a newly created database behind.
    let (db, url) = match target {
        Target::None => (None, None),
        Target::Url(url) => (None, Some(url)),
        Target::Local(path, access) => match database::open(&path, access) {
            Ok(db) => (Some((path, db)), None),
            Err(e) => {
                eprintln!("{e}");
                return ExitCode::FAILURE;
            }
        },
    };

    let hosted = db.map(|(path, db)| (path, Hosted::new(db, address)));
    let session = session_json(
        hosted
            .as_ref()
            .map(|(path, hosted)| (path.as_str(), hosted.read_only())),
        url.as_deref(),
    );
    if let Some((path, hosted)) = &hosted {
        let mode = if hosted.read_only() {
            "read-only"
        } else {
            "read-write"
        };
        println!("Opened {path} {mode}.");
    }
    let front = server::Front {
        hosted: hosted.map(|(_, hosted)| hosted),
        session,
    };

    let url = format!("http://{}/", browsable(address));
    println!("RelateViz is serving at {url}");

    if cli.no_browser {
        println!("Browser launch disabled; open the URL above.");
    } else {
        let launch_url = url.clone();
        // The launcher waits briefly to see whether the command fails.
        let launching = tokio::task::spawn_blocking(move || launch::open(&launch_url));
        tokio::spawn(async move {
            match launching.await {
                Ok(Ok(how)) => println!("Opened the browser with {how}."),
                Ok(Err(e)) => println!("Could not open a browser ({e}); open the URL above."),
                Err(e) => println!("Could not open a browser ({e}); open the URL above."),
            }
        });
    }
    println!("Press Ctrl+C to stop.");

    tokio::select! {
        () = server::run(listener, front) => ExitCode::SUCCESS,
        result = tokio::signal::ctrl_c() => match result {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("Could not wait for Ctrl+C: {e}");
                ExitCode::FAILURE
            }
        },
    }
}

/// What the command line asked RelateViz to open.
enum Target {
    None,
    /// A database URL for the connection screen.
    Url(String),
    /// A local database path, or `:memory:`.
    Local(String, Access),
}

/// URL schemes the connection screen accepts.
const URL_SCHEMES: &[&str] = &[
    "http",
    "https",
    "bolt",
    "bolt+s",
    "bolt+ssc",
    "neo4j",
    "neo4j+s",
    "neo4j+ssc",
];

impl Target {
    fn from_cli(cli: &Cli) -> Result<Self, String> {
        let access = if cli.read_only {
            Access::ReadOnly
        } else if cli.create {
            Access::Create
        } else {
            Access::ReadWrite
        };
        let Some(target) = &cli.target else {
            if cli.read_only || cli.write || cli.create {
                return Err("--read-only, --write and --create need a local database".into());
            }
            return Ok(Self::None);
        };
        match target.split_once("://") {
            Some((scheme, _)) if URL_SCHEMES.contains(&scheme.to_ascii_lowercase().as_str()) => {
                if cli.read_only || cli.write || cli.create {
                    return Err(format!(
                        "--read-only, --write and --create apply to local databases, not {target}"
                    ));
                }
                Ok(Self::Url(target.clone()))
            }
            Some((scheme, _)) => Err(format!(
                "{target}: unsupported URL scheme {scheme}; use one of {}",
                URL_SCHEMES.join(", ")
            )),
            None => Ok(Self::Local(target.clone(), access)),
        }
    }
}

/// The body of `GET /relateviz/session`, which tells the page it has a
/// native host and what to connect to.
fn session_json(database: Option<(&str, bool)>, url: Option<&str>) -> Bytes {
    let database = database
        .map(|(name, read_only)| serde_json::json!({ "name": name, "readOnly": read_only }));
    Bytes::from(serde_json::json!({ "database": database, "url": url }).to_string())
}

/// An address a browser can open: an unspecified listening address
/// (`0.0.0.0` or `::`) is reached through loopback.
fn browsable(address: SocketAddr) -> SocketAddr {
    match address.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => {
            SocketAddr::new(Ipv4Addr::LOCALHOST.into(), address.port())
        }
        IpAddr::V6(ip) if ip.is_unspecified() => {
            SocketAddr::new(Ipv6Addr::LOCALHOST.into(), address.port())
        }
        _ => address,
    }
}
