//! Runs the built executable and checks what it serves and how it launches a
//! browser. The web application must have been built into `web/dist/`.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

const STARTUP_TIMEOUT: Duration = Duration::from_secs(20);

/// The running executable, killed when dropped.
struct Relateviz {
    child: Child,
    url: String,
}

impl Relateviz {
    /// Starts the executable from an empty working directory and waits for
    /// it to print its URL.
    fn start(args: &[&str], envs: &[(&str, &Path)]) -> Self {
        let mut command = Command::new(env!("CARGO_BIN_EXE_relateviz"));
        command
            .args(["--ui", "0"])
            .args(args)
            .current_dir(empty_dir("cwd"))
            .env_remove("BROWSER")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        for (key, value) in envs {
            command.env(key, value);
        }
        let mut child = command.spawn().expect("start relateviz");
        let stdout = child.stdout.take().expect("piped stdout");
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Some(url) = line.strip_prefix("RelateViz is serving at ") {
                    let _ = sender.send(url.to_string());
                }
            }
        });
        let url = receiver
            .recv_timeout(STARTUP_TIMEOUT)
            .expect("relateviz printed its URL");
        Relateviz { child, url }
    }

    /// `GET path`, returning the status line, the headers (lower-cased
    /// names) and the body.
    fn get(&self, path: &str) -> (String, Vec<(String, String)>, Vec<u8>) {
        let authority = self.url.trim_start_matches("http://").trim_end_matches('/');
        let mut stream = TcpStream::connect(authority).expect("connect");
        stream
            .set_read_timeout(Some(STARTUP_TIMEOUT))
            .expect("set timeout");
        write!(stream, "GET {path} HTTP/1.1\r\nHost: {authority}\r\n\r\n").expect("send request");
        let mut response = Vec::new();
        // The server closes the connection after one response.
        stream.read_to_end(&mut response).expect("read response");
        let split = response
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("end of headers");
        let head = String::from_utf8(response[..split].to_vec()).expect("ASCII headers");
        let mut lines = head.split("\r\n");
        let status = lines.next().expect("status line").to_string();
        let headers = lines
            .filter_map(|l| l.split_once(':'))
            .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
            .collect();
        (status, headers, response[split + 4..].to_vec())
    }
}

impl Drop for Relateviz {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn header<'a>(headers: &'a [(String, String)], name: &str) -> &'a str {
    headers
        .iter()
        .find(|(k, _)| k == name)
        .map_or("", |(_, v)| v.as_str())
}

fn dist() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../web/dist")
}

/// A new empty directory under the target directory.
fn empty_dir(name: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("create directory");
    dir
}

#[test]
fn serves_the_embedded_web_application() {
    let app = Relateviz::start(&["--no-browser"], &[]);

    let (status, headers, body) = app.get("/");
    assert_eq!(status, "HTTP/1.1 200 OK");
    assert_eq!(header(&headers, "content-type"), "text/html; charset=utf-8");
    assert_eq!(header(&headers, "cache-control"), "no-cache");
    assert_eq!(
        body,
        std::fs::read(dist().join("index.html")).expect("read index.html")
    );

    for entry in std::fs::read_dir(dist().join("assets")).expect("web/dist/assets") {
        let path = entry.expect("asset entry").path();
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .expect("file name");
        let (status, headers, body) = app.get(&format!("/assets/{name}"));
        assert_eq!(status, "HTTP/1.1 200 OK", "{name}");
        let expected_type = match path.extension().and_then(|e| e.to_str()) {
            Some("js") => "text/javascript; charset=utf-8",
            Some("css") => "text/css; charset=utf-8",
            _ => continue,
        };
        assert_eq!(header(&headers, "content-type"), expected_type, "{name}");
        assert!(
            header(&headers, "cache-control").contains("immutable"),
            "{name}"
        );
        assert_eq!(body, std::fs::read(&path).expect("read asset"), "{name}");
    }

    let (status, _, _) = app.get("/.vite/license.md");
    assert_eq!(status, "HTTP/1.1 200 OK");
    let (status, _, _) = app.get("/missing.js");
    assert_eq!(status, "HTTP/1.1 404 Not Found");
}

/// `$BROWSER` receives the printed URL. The fake browser is a shell script,
/// so this runs on Unix only.
#[cfg(unix)]
#[test]
fn opens_the_url_with_the_browser_variable() {
    use std::os::unix::fs::PermissionsExt;

    let dir = empty_dir("browser");
    let received = dir.join("received-url");
    let script = dir.join("fake-browser");
    std::fs::write(
        &script,
        format!("#!/bin/sh\nprintf '%s' \"$1\" > '{}'\n", received.display()),
    )
    .expect("write fake browser");
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).expect("chmod");

    let app = Relateviz::start(&[], &[("BROWSER", &script)]);

    let deadline = Instant::now() + STARTUP_TIMEOUT;
    while !received.exists() {
        assert!(Instant::now() < deadline, "$BROWSER was not run");
        thread::sleep(Duration::from_millis(50));
    }
    thread::sleep(Duration::from_millis(100));
    assert_eq!(
        std::fs::read_to_string(&received).expect("read URL"),
        app.url
    );
}
