//! The single public UI listener (N04): serves the bundled test page and the
//! native session endpoints, and forwards database traffic. `/db/...` goes to
//! an HTTP Query API (embedded private listener or remote server); a WebSocket
//! upgrade goes to a Bolt listener (embedded or remote), because the browser
//! driver always connects to the root path.
//!
//! Session protection (N09): every native endpoint and every `/db/` request
//! needs the session token in the `x-relateviz-session` header. WebSocket
//! handshakes cannot carry headers; Bolt relies on database authentication,
//! whose embedded credentials are only given out by the token-protected
//! session endpoint.

use std::convert::Infallible;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::Bytes;
use http_body_util::{combinators::BoxBody, BodyExt, Full, Limited};
use hyper::body::{Frame, Incoming};
use hyper::header::{HeaderValue, CACHE_CONTROL, CONTENT_TYPE, HOST, ORIGIN, UPGRADE};
use hyper::{Method, Request, Response, StatusCode, Uri};
use hyper_util::rt::TokioIo;
use tokio::net::{TcpListener, TcpStream};

use crate::embed::Hosted;
use crate::lifecycle::{Lifecycle, TabGuard};
use crate::sidecar::{Loaded, Sidecar};

type Body = BoxBody<Bytes, hyper::Error>;

const SESSION_HEADER: &str = "x-relateviz-session";
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(2);
const MAX_CONFIG_BYTES: usize = 1024 * 1024;

pub enum Backend {
    /// No database opened: the page shows its connection form.
    None,
    Embedded { hosted: Hosted, user: String, password: String },
    /// A remote HTTP Query API. `authority` is `host:port`, `base` the URL path
    /// prefix without a trailing slash.
    RemoteHttp { target: String, authority: String, base: String },
    RemoteBolt { target: String, authority: String },
}

pub struct App {
    pub token: String,
    pub backend: Backend,
    pub sidecar: Option<Sidecar>,
    pub lifecycle: Arc<Lifecycle>,
    pub keep_alive: bool,
    /// The `--host` address, accepted as a `Host` name besides loopback
    /// names; `None` (an unspecified address such as 0.0.0.0) accepts any.
    pub public_host: Option<String>,
}

struct Asset {
    path: &'static str,
    content_type: &'static str,
    bytes: &'static [u8],
}

macro_rules! asset {
    ($path:literal, $file:literal, $type:literal) => {
        Asset { path: $path, content_type: $type, bytes: include_bytes!(concat!("../web/", $file)) }
    };
}

const ASSETS: &[Asset] = &[
    asset!("/", "index.html", "text/html; charset=utf-8"),
    asset!("/lib.js", "lib.js", "text/javascript; charset=utf-8"),
    asset!("/graph.js", "graph.js", "text/javascript; charset=utf-8"),
    asset!("/compare.js", "compare.js", "text/javascript; charset=utf-8"),
    asset!("/app.js", "app.js", "text/javascript; charset=utf-8"),
    asset!("/tests/discovery.js", "tests/discovery.js", "text/javascript; charset=utf-8"),
    asset!("/tests/values.js", "tests/values.js", "text/javascript; charset=utf-8"),
    asset!("/tests/mutations.js", "tests/mutations.js", "text/javascript; charset=utf-8"),
    asset!("/tests/ontology.js", "tests/ontology.js", "text/javascript; charset=utf-8"),
    asset!("/fixtures/ontology.json", "../fixtures/ontology.json", "application/json"),
    asset!("/fixtures/styles.json", "../fixtures/styles.json", "application/json"),
    asset!("/vendor/neo4j-web.min.js", "vendor/neo4j-web.min.js", "text/javascript; charset=utf-8"),
    asset!("/vendor/d3-dispatch.min.js", "vendor/d3-dispatch.min.js", "text/javascript; charset=utf-8"),
    asset!("/vendor/d3-quadtree.min.js", "vendor/d3-quadtree.min.js", "text/javascript; charset=utf-8"),
    asset!("/vendor/d3-timer.min.js", "vendor/d3-timer.min.js", "text/javascript; charset=utf-8"),
    asset!("/vendor/d3-force.min.js", "vendor/d3-force.min.js", "text/javascript; charset=utf-8"),
];

pub async fn serve(listener: TcpListener, app: Arc<App>) -> Result<(), String> {
    loop {
        let (stream, _) = listener.accept().await.map_err(|e| e.to_string())?;
        let app = Arc::clone(&app);
        tokio::spawn(async move {
            let service = hyper::service::service_fn(move |req| {
                let app = Arc::clone(&app);
                async move { Ok::<_, Infallible>(route(req, &app).await) }
            });
            let conn = hyper::server::conn::http1::Builder::new()
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades();
            // Errors here are client disconnects, including closed heartbeat tabs.
            let _ = conn.await;
        });
    }
}

async fn route(req: Request<Incoming>, app: &App) -> Response<Body> {
    if !host_allowed(&req, app.public_host.as_deref()) {
        return text(StatusCode::FORBIDDEN, "unrecognised Host; open the URL printed by relateviz");
    }
    if !same_origin(&req) {
        return text(StatusCode::FORBIDDEN, "cross-origin request refused");
    }
    let path = req.uri().path().to_string();
    let method = req.method().clone();

    if req.headers().contains_key(UPGRADE) {
        return match &app.backend {
            Backend::Embedded { hosted, .. } => proxy_upgrade(req, &hosted.bolt.to_string()).await,
            Backend::RemoteBolt { authority, .. } => proxy_upgrade(req, authority).await,
            _ => text(StatusCode::NOT_FOUND, "no Bolt target for this session"),
        };
    }

    if path.starts_with("/db/") || path.starts_with("/relateviz/") {
        if !has_token(&req, &app.token) {
            return json(StatusCode::UNAUTHORIZED, serde_json::json!({ "error": "session token required" }));
        }
    }

    if path.starts_with("/db/") {
        return match &app.backend {
            Backend::Embedded { hosted, .. } => proxy_http(req, &hosted.http.to_string(), "", false).await,
            Backend::RemoteHttp { authority, base, .. } => proxy_http(req, authority, base, true).await,
            _ => text(StatusCode::NOT_FOUND, "no HTTP target for this session"),
        };
    }

    match (method, path.as_str()) {
        (Method::GET, "/relateviz/session") => session(app),
        (Method::GET, "/relateviz/heartbeat") => heartbeat(app.lifecycle.connect()),
        (Method::GET, "/relateviz/config") => config_get(app),
        (Method::PUT, "/relateviz/config") => config_put(req, app).await,
        (Method::GET, p) => match ASSETS.iter().find(|a| a.path == p) {
            Some(asset) => bytes_response(StatusCode::OK, asset.content_type, asset.bytes),
            None => text(StatusCode::NOT_FOUND, "not found"),
        },
        _ => text(StatusCode::NOT_FOUND, "not found"),
    }
}

/// Browsers send `Origin` on cross-origin requests, state-changing requests
/// and WebSocket handshakes. When present it must name the same host and port
/// the browser addressed (`Host`), whatever that is after port forwarding. A
/// request without `Origin` is a non-browser client and is allowed here.
fn same_origin(req: &Request<Incoming>) -> bool {
    let Some(origin) = req.headers().get(ORIGIN) else { return true };
    let (Ok(origin), Some(Ok(host))) = (origin.to_str(), req.headers().get(HOST).map(|h| h.to_str())) else {
        return false;
    };
    let authority = origin.strip_prefix("http://").or_else(|| origin.strip_prefix("https://"));
    authority.is_some_and(|a| a.eq_ignore_ascii_case(host))
}

/// DNS rebinding defence: a page on an attacker's name that resolves to
/// loopback is same-origin with itself, and the Bolt WebSocket cannot carry
/// the session header, so only loopback names and `--host` are served.
fn host_allowed(req: &Request<Incoming>, public_host: Option<&str>) -> bool {
    let Some(public_host) = public_host else { return true };
    let Some(Ok(host)) = req.headers().get(HOST).map(|h| h.to_str()) else { return false };
    let name = match host.rsplit_once(':') {
        Some((name, port)) if port.bytes().all(|b| b.is_ascii_digit()) && !name.ends_with(':') => name,
        _ => host,
    };
    let name = name.to_ascii_lowercase();
    let name = name.trim_start_matches('[').trim_end_matches(']');
    name == "localhost" || name.ends_with(".localhost") || name == public_host.trim_start_matches('[').trim_end_matches(']')
        || name.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

fn has_token(req: &Request<Incoming>, token: &str) -> bool {
    let Some(given) = req.headers().get(SESSION_HEADER) else { return false };
    let (given, token) = (given.as_bytes(), token.as_bytes());
    given.len() == token.len() && given.iter().zip(token).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

fn session(app: &App) -> Response<Body> {
    let mut body = match &app.backend {
        Backend::None => serde_json::json!({ "mode": "none", "transports": [] }),
        Backend::Embedded { hosted, user, password } => serde_json::json!({
            "mode": "embedded",
            "store": hosted.store,
            "readOnly": hosted.read_only,
            "transports": ["http", "bolt"],
            "credentials": { "user": user, "password": password },
        }),
        Backend::RemoteHttp { target, .. } => serde_json::json!({ "mode": "remote", "target": target, "transports": ["http"] }),
        Backend::RemoteBolt { target, .. } => serde_json::json!({ "mode": "remote", "target": target, "transports": ["bolt"] }),
    };
    body["keepAlive"] = app.keep_alive.into();
    body["config"] = match &app.sidecar {
        None => serde_json::Value::Null,
        Some(s) => serde_json::json!({ "path": s.path.display().to_string(), "explicit": s.explicit, "exists": s.exists() }),
    };
    json(StatusCode::OK, body)
}

fn config_get(app: &App) -> Response<Body> {
    let Some(sidecar) = &app.sidecar else {
        return json(StatusCode::NOT_FOUND, serde_json::json!({ "error": "no configuration file for this session" }));
    };
    match sidecar.load() {
        Ok(Loaded::Json(bytes)) => bytes_response(StatusCode::OK, "application/json", bytes),
        Ok(Loaded::Absent) => json(StatusCode::NOT_FOUND, serde_json::json!({ "absent": true })),
        Ok(Loaded::Malformed(e)) => json(StatusCode::UNPROCESSABLE_ENTITY, serde_json::json!({ "error": format!("malformed JSON: {e}") })),
        Err(e) => json(StatusCode::INTERNAL_SERVER_ERROR, serde_json::json!({ "error": e })),
    }
}

async fn config_put(req: Request<Incoming>, app: &App) -> Response<Body> {
    let Some(sidecar) = &app.sidecar else {
        return json(StatusCode::NOT_FOUND, serde_json::json!({ "error": "no configuration file for this session" }));
    };
    let replace = req.uri().query().is_some_and(|q| q.split('&').any(|p| p == "replaceMalformed=1"));
    let bytes = match Limited::new(req.into_body(), MAX_CONFIG_BYTES).collect().await {
        Ok(collected) => collected.to_bytes(),
        Err(e) => return json(StatusCode::BAD_REQUEST, serde_json::json!({ "error": format!("cannot read body: {e}") })),
    };
    match sidecar.save(&bytes, replace) {
        Ok(()) => json(StatusCode::OK, serde_json::json!({ "saved": sidecar.path.display().to_string() })),
        Err(e) => json(StatusCode::CONFLICT, serde_json::json!({ "error": e })),
    }
}

/// A response that stays open and sends a line every two seconds. The tab's
/// guard is dropped when hyper drops the body, which happens when a write to
/// a closed connection fails.
fn heartbeat(guard: TabGuard) -> Response<Body> {
    let body = Heartbeat { interval: tokio::time::interval(HEARTBEAT_INTERVAL), _guard: guard };
    let mut resp = Response::new(body.boxed());
    resp.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static("text/plain"));
    resp.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

struct Heartbeat {
    interval: tokio::time::Interval,
    _guard: TabGuard,
}

impl hyper::body::Body for Heartbeat {
    type Data = Bytes;
    type Error = hyper::Error;

    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, hyper::Error>>> {
        match self.interval.poll_tick(cx) {
            Poll::Ready(_) => Poll::Ready(Some(Ok(Frame::data(Bytes::from_static(b"alive\n"))))),
            Poll::Pending => Poll::Pending,
        }
    }
}

/// Forward one request to an HTTP Query API. `Origin` was checked above and is
/// removed so the upstream treats the proxy as a non-browser client, and the
/// session header stays local. For a remote target `Host` names the remote
/// server; for the embedded listener it stays the public origin.
async fn proxy_http(mut req: Request<Incoming>, authority: &str, base: &str, remote: bool) -> Response<Body> {
    req.headers_mut().remove(ORIGIN);
    req.headers_mut().remove(SESSION_HEADER);
    if remote {
        if let Ok(host) = HeaderValue::from_str(authority) {
            req.headers_mut().insert(HOST, host);
        }
    }
    let path = req.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/");
    match format!("{base}{path}").parse::<Uri>() {
        Ok(uri) => *req.uri_mut() = uri,
        Err(e) => return text(StatusCode::BAD_REQUEST, &format!("bad path: {e}")),
    }
    let mut sender = match connect(authority).await {
        Ok(sender) => sender,
        Err(e) => return upstream_failure(&e),
    };
    match sender.send_request(req).await {
        Ok(resp) => resp.map(|b| b.boxed()),
        Err(e) => upstream_failure(&format!("upstream request failed: {e}")),
    }
}

/// Forward a WebSocket handshake to a Bolt listener and, once both sides have
/// switched protocols, copy bytes in both directions. Bolt frames are not
/// inspected.
async fn proxy_upgrade(mut req: Request<Incoming>, authority: &str) -> Response<Body> {
    req.headers_mut().remove(ORIGIN);
    let client_upgrade = hyper::upgrade::on(&mut req);
    let stream = match TcpStream::connect(authority).await {
        Ok(stream) => stream,
        Err(e) => return upstream_failure(&format!("cannot reach {authority}: {e}")),
    };
    let (mut sender, conn) = match hyper::client::conn::http1::handshake(TokioIo::new(stream)).await {
        Ok(pair) => pair,
        Err(e) => return upstream_failure(&format!("upstream handshake failed: {e}")),
    };
    tokio::spawn(conn.with_upgrades());
    let mut resp = match sender.send_request(req).await {
        Ok(resp) => resp,
        Err(e) => return upstream_failure(&format!("upstream upgrade failed: {e}")),
    };
    if resp.status() != StatusCode::SWITCHING_PROTOCOLS {
        return resp.map(|b| b.boxed());
    }
    let upstream_upgrade = hyper::upgrade::on(&mut resp);
    tokio::spawn(async move {
        if let Ok((client, upstream)) = tokio::try_join!(client_upgrade, upstream_upgrade) {
            let (mut client, mut upstream) = (TokioIo::new(client), TokioIo::new(upstream));
            let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
        }
    });
    resp.map(|_| empty())
}

async fn connect(authority: &str) -> Result<hyper::client::conn::http1::SendRequest<Incoming>, String> {
    let stream = TcpStream::connect(authority).await.map_err(|e| format!("cannot reach {authority}: {e}"))?;
    let (sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
        .await
        .map_err(|e| format!("upstream handshake failed: {e}"))?;
    tokio::spawn(conn);
    Ok(sender)
}

/// A failure to reach the database, marked so the page can tell it from a
/// database error response.
fn upstream_failure(message: &str) -> Response<Body> {
    let mut resp = json(StatusCode::BAD_GATEWAY, serde_json::json!({ "relatevizProxyError": message }));
    resp.headers_mut().insert("x-relateviz-proxy-error", HeaderValue::from_static("1"));
    resp
}

fn bytes_response(status: StatusCode, content_type: &'static str, bytes: impl Into<Bytes>) -> Response<Body> {
    let mut resp = Response::new(Full::new(bytes.into()).map_err(|never| match never {}).boxed());
    *resp.status_mut() = status;
    resp.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
    resp
}

fn json(status: StatusCode, value: serde_json::Value) -> Response<Body> {
    let mut resp = bytes_response(status, "application/json", value.to_string());
    resp.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

fn text(status: StatusCode, message: &str) -> Response<Body> {
    bytes_response(status, "text/plain; charset=utf-8", message.to_string())
}

fn empty() -> Body {
    Full::new(Bytes::new()).map_err(|never| match never {}).boxed()
}
