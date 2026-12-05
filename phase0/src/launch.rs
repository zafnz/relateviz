//! Browser launch (L01). `$BROWSER` follows the common convention: a list of
//! commands separated by the platform path separator, each either an
//! executable (the URL is passed as its only argument) or a command line in
//! which `%s` stands for the URL. No shell is involved.

use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Try `$BROWSER`, then the platform launcher. Returns a description of the
/// launcher that accepted the URL.
pub fn open(url: &str) -> Result<String, String> {
    let mut failures = Vec::new();
    if let Some(value) = std::env::var_os("BROWSER").filter(|v| !v.is_empty()) {
        for entry in std::env::split_paths(&value) {
            let entry = entry.to_string_lossy().into_owned();
            match run(command_for(&entry, url)) {
                Ok(()) => return Ok(format!("$BROWSER ({entry})")),
                Err(e) => failures.push(format!("$BROWSER entry {entry}: {e}")),
            }
        }
    }
    match run(platform_command(url)) {
        Ok(()) => Ok("the platform launcher".to_string()),
        Err(e) => {
            failures.push(format!("platform launcher: {e}"));
            Err(failures.join("; "))
        }
    }
}

fn command_for(entry: &str, url: &str) -> Command {
    if entry.contains("%s") {
        let mut words = entry.split_whitespace().map(|w| w.replace("%s", url));
        let mut command = Command::new(words.next().unwrap_or_default());
        command.args(words);
        command
    } else {
        let mut command = Command::new(entry);
        command.arg(url);
        command
    }
}

fn platform_command(url: &str) -> Command {
    let mut command;
    if cfg!(target_os = "macos") {
        command = Command::new("open");
        command.arg(url);
    } else if cfg!(windows) {
        command = Command::new("rundll32");
        command.args(["url.dll,FileProtocolHandler", url]);
    } else {
        command = Command::new("xdg-open");
        command.arg(url);
    }
    command
}

/// Spawn the launcher. A launcher that exits non-zero within two seconds has
/// failed; one still running then (a browser started directly) is a success.
fn run(mut command: Command) -> Result<(), String> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(2);
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => return Err(format!("exited with {status}")),
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(())
}
