//! RelateViz: serves the browser application and opens it in a browser.

mod assets;
mod launch;
mod server;

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::process::ExitCode;

use clap::Parser;
use tokio::net::TcpListener;

#[derive(Parser)]
#[command(
    name = "relateviz",
    version,
    about = "Browser-based graph explorer for Relate"
)]
struct Cli {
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
        () = server::run(listener) => ExitCode::SUCCESS,
        result = tokio::signal::ctrl_c() => match result {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("Could not wait for Ctrl+C: {e}");
                ExitCode::FAILURE
            }
        },
    }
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
