//! Runs the built executable and checks what it serves and how it launches a
//! browser. The web application must have been built into `web/dist/`.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

/// The longest a test waits for the executable to do something. Only an
/// upper bound: tests wait for the condition itself, never a fixed time, so a
/// busy CI runner slows them down without failing them.
const DEADLINE: Duration = Duration::from_secs(60);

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
            .recv_timeout(DEADLINE)
            .expect("relateviz printed its URL");
        Relateviz { child, url }
    }

    /// `GET path`, returning the status line, the headers (lower-cased
    /// names) and the body.
    fn get(&self, path: &str) -> (String, Vec<(String, String)>, Vec<u8>) {
        self.request("GET", path, "", "")
    }

    /// Sends one request with the given extra header lines (each ending in
    /// CRLF) and body, and returns what `get` does.
    fn request(
        &self,
        method: &str,
        path: &str,
        headers: &str,
        body: &str,
    ) -> (String, Vec<(String, String)>, Vec<u8>) {
        let authority = self.url.trim_start_matches("http://").trim_end_matches('/');
        let mut stream = TcpStream::connect(authority).expect("connect");
        stream
            .set_read_timeout(Some(DEADLINE))
            .expect("set timeout");
        write!(
            stream,
            "{method} {path} HTTP/1.1\r\nHost: {authority}\r\n{headers}Content-Length: {}\r\n\r\n{body}",
            body.len()
        )
        .expect("send request");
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

/// A new empty directory under the target directory, unique to this call:
/// tests run in parallel and must not share one.
fn empty_dir(name: &str) -> PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let dir =
        Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("{name}-{}-{n}", std::process::id()));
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
    use std::time::Instant;

    let dir = empty_dir("browser");
    let received = dir.join("received-url");
    let script = dir.join("fake-browser");
    std::fs::write(
        &script,
        // Write elsewhere, then rename: the file appears only once complete.
        format!(
            "#!/bin/sh\nprintf '%s' \"$1\" > '{0}.partial' && mv '{0}.partial' '{0}'\n",
            received.display()
        ),
    )
    .expect("write fake browser");
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).expect("chmod");

    let app = Relateviz::start(&[], &[("BROWSER", &script)]);

    let deadline = Instant::now() + DEADLINE;
    while !received.exists() {
        assert!(Instant::now() < deadline, "$BROWSER was not run");
        thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(
        std::fs::read_to_string(&received).expect("read URL"),
        app.url
    );
}

/// Runs the executable to completion and returns its exit success and
/// standard error.
fn run_to_exit(args: &[&str], cwd: &Path) -> (bool, String) {
    let output = Command::new(env!("CARGO_BIN_EXE_relateviz"))
        .args(["--no-browser", "--ui", "0"])
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .output()
        .expect("run relateviz");
    (
        output.status.success(),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    )
}

const QUERY_HEADERS: &str =
    "Content-Type: application/vnd.neo4j.query\r\nAccept: application/vnd.neo4j.query\r\n";

#[test]
fn serves_a_local_database_through_the_ui_port() {
    let app = Relateviz::start(&[":memory:", "--no-browser"], &[]);

    let (status, headers, body) = app.get("/relateviz/session");
    assert_eq!(status, "HTTP/1.1 200 OK");
    assert_eq!(header(&headers, "content-type"), "application/json");
    assert_eq!(
        String::from_utf8(body).expect("UTF-8"),
        r#"{"database":{"name":":memory:","readOnly":false},"url":null}"#
    );

    let origin = format!("Origin: {}\r\n", app.url.trim_end_matches('/'));
    let (status, _, body) = app.request(
        "POST",
        "/db/neo4j/query/v2",
        &format!("{QUERY_HEADERS}{origin}"),
        r#"{"statement":"CREATE (n:T {x: 9007199254740993}) RETURN n.x AS x"}"#,
    );
    assert_eq!(status, "HTTP/1.1 200 OK");
    let body = String::from_utf8(body).expect("UTF-8");
    assert!(
        body.contains(r#"{"$type":"Integer","_value":"9007199254740993"}"#),
        "{body}"
    );

    let (status, _, _) = app.request(
        "POST",
        "/db/neo4j/query/v2",
        &format!("{QUERY_HEADERS}Origin: http://elsewhere.example\r\n"),
        r#"{"statement":"RETURN 1"}"#,
    );
    assert_eq!(status, "HTTP/1.1 403 Forbidden");
}

#[test]
fn passes_a_database_url_to_the_page_and_serves_no_database() {
    let app = Relateviz::start(&["bolt://db.example:7687", "--no-browser"], &[]);

    let (_, _, body) = app.get("/relateviz/session");
    assert_eq!(
        String::from_utf8(body).expect("UTF-8"),
        r#"{"database":null,"url":"bolt://db.example:7687"}"#
    );
    let (status, _, _) = app.request(
        "POST",
        "/db/neo4j/query/v2",
        QUERY_HEADERS,
        r#"{"statement":"RETURN 1"}"#,
    );
    assert_eq!(status, "HTTP/1.1 404 Not Found");
}

#[test]
fn refuses_to_open_a_missing_database_or_overwrite_one() {
    let dir = empty_dir("refusals");

    let (ok, stderr) = run_to_exit(&["missing.rl"], &dir);
    assert!(!ok);
    assert!(stderr.contains("missing.rl does not exist"), "{stderr}");
    assert!(!dir.join("missing.rl").exists());

    std::fs::create_dir(dir.join("existing")).expect("create directory");
    let (ok, stderr) = run_to_exit(&["existing", "--create"], &dir);
    assert!(!ok);
    assert!(stderr.contains("existing already exists"), "{stderr}");

    let (ok, stderr) = run_to_exit(&["http://db.example", "--read-only"], &dir);
    assert!(!ok);
    assert!(stderr.contains("apply to local databases"), "{stderr}");
}

impl Relateviz {
    /// Runs one statement through the UI port's `/db/` path and returns the
    /// status line and the body.
    fn query(&self, statement: &str) -> (String, String) {
        let body = format!(r#"{{"statement":{statement:?}}}"#);
        let (status, _, body) = self.request("POST", "/db/neo4j/query/v2", QUERY_HEADERS, &body);
        (status, String::from_utf8(body).expect("UTF-8"))
    }
}

/// An absolute path for a store under a new empty directory.
fn store_path(name: &str) -> String {
    empty_dir(name)
        .join(format!("{name}.rl"))
        .to_str()
        .expect("UTF-8 path")
        .to_string()
}

#[test]
fn hands_a_websocket_upgrade_to_bolt() {
    let app = Relateviz::start(&[":memory:", "--no-browser"], &[]);
    let authority = app.url.trim_start_matches("http://").trim_end_matches('/');
    let mut stream = TcpStream::connect(authority).expect("connect");
    stream
        .set_read_timeout(Some(DEADLINE))
        .expect("set timeout");
    // The browser driver opens its WebSocket at the root path (ADR-0002).
    write!(
        stream,
        "GET / HTTP/1.1\r\nHost: {authority}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
         Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
    )
    .expect("send upgrade");
    let mut head = Vec::new();
    let mut byte = [0u8];
    while !head.ends_with(b"\r\n\r\n") {
        stream.read_exact(&mut byte).expect("read upgrade response");
        head.push(byte[0]);
    }
    let head = String::from_utf8(head).expect("ASCII headers");
    assert!(head.starts_with("HTTP/1.1 101"), "{head}");

    // The Bolt handshake, offering 5.4 then 4.4, in one masked binary frame.
    let handshake: [u8; 20] = [
        0x60, 0x60, 0xB0, 0x17, 0, 0, 4, 5, 0, 0, 4, 4, 0, 0, 0, 0, 0, 0, 0, 0,
    ];
    let mask = [1u8, 2, 3, 4];
    let mut frame = vec![0x82, 0x80 | 20];
    frame.extend_from_slice(&mask);
    frame.extend(handshake.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]));
    stream.write_all(&frame).expect("send handshake");

    let mut reply = [0u8; 6];
    stream.read_exact(&mut reply).expect("read handshake reply");
    assert_eq!(reply, [0x82, 4, 0, 0, 4, 5], "Bolt 5.4 in a binary frame");
}

#[test]
fn refuses_a_store_another_process_holds() {
    let store = store_path("held");
    let _holder = Relateviz::start(&[&store, "--create", "--no-browser"], &[]);
    let dir = empty_dir("held-cwd");
    for args in [vec![store.as_str()], vec![store.as_str(), "--read-only"]] {
        let (ok, stderr) = run_to_exit(&args, &dir);
        assert!(!ok, "{args:?}");
        assert!(stderr.contains("locked"), "{args:?}: {stderr}");
    }
}

#[test]
fn keeps_committed_data_after_a_kill_and_refuses_writes_read_only() {
    let store = store_path("kept");
    {
        let app = Relateviz::start(&[&store, "--create", "--no-browser"], &[]);
        let (status, body) = app.query("CREATE (:Kept {n: 1})");
        assert_eq!(status, "HTTP/1.1 200 OK", "{body}");
        // Dropping kills the process without a clean shutdown.
    }

    let app = Relateviz::start(&[&store, "--read-only", "--no-browser"], &[]);
    let (_, _, session) = app.get("/relateviz/session");
    assert!(
        String::from_utf8(session)
            .expect("UTF-8")
            .contains(r#""readOnly":true"#)
    );
    let (status, body) = app.query("MATCH (n:Kept) RETURN count(n) AS c");
    assert_eq!(status, "HTTP/1.1 200 OK", "{body}");
    assert!(
        body.contains(r#"{"$type":"Integer","_value":"1"}"#),
        "{body}"
    );
    let (status, body) = app.query("CREATE (:Refused)");
    assert_ne!(status, "HTTP/1.1 200 OK", "{body}");
    assert!(body.contains("read-only"), "{body}");
}

#[test]
fn a_failed_start_leaves_no_new_database_behind() {
    let occupied = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = occupied.local_addr().expect("address").port().to_string();
    let store = store_path("unstarted");
    let output = Command::new(env!("CARGO_BIN_EXE_relateviz"))
        .args([&store, "--create", "--no-browser", "--ui", &port])
        .stdin(Stdio::null())
        .output()
        .expect("run relateviz");
    assert!(!output.status.success());
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("Could not listen"),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(!Path::new(&store).exists());
}
