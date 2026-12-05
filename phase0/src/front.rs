//! The single public UI listener (N04): serves the bundled test page, a small
//! session endpoint, and forwards database traffic to the private upstream
//! listeners. `/db/...` goes to the HTTP Query API; a WebSocket upgrade on any
//! path goes to Bolt, because the browser driver always connects to the root.

use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;

use bytes::Bytes;
use http_body_util::{combinators::BoxBody, BodyExt, Full};
use hyper::body::Incoming;
use hyper::header::{HeaderValue, CONTENT_TYPE, HOST, ORIGIN, UPGRADE};
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use tokio::net::{TcpListener, TcpStream};

use crate::embed::Hosted;

type Body = BoxBody<Bytes, hyper::Error>;

pub enum Backend {
    /// No database opened: the page shows its connection form.
    None,
    Embedded(Hosted),
}

struct Asset {
    path: &'static str,
    content_type: &'static str,
    bytes: &'static [u8],
}

const ASSETS: &[Asset] = &[
    Asset { path: "/", content_type: "text/html; charset=utf-8", bytes: include_bytes!("../web/index.html") },
    Asset { path: "/test.js", content_type: "text/javascript; charset=utf-8", bytes: include_bytes!("../web/test.js") },
    Asset {
        path: "/vendor/neo4j-web.min.js",
        content_type: "text/javascript; charset=utf-8",
        bytes: include_bytes!("../web/vendor/neo4j-web.min.js"),
    },
];

pub async fn serve(listener: TcpListener, backend: Backend) -> Result<(), String> {
    let backend = Arc::new(backend);
    loop {
        let (stream, _) = listener.accept().await.map_err(|e| e.to_string())?;
        let backend = Arc::clone(&backend);
        tokio::spawn(async move {
            let service = hyper::service::service_fn(move |req| {
                let backend = Arc::clone(&backend);
                async move { Ok::<_, Infallible>(route(req, &backend).await) }
            });
            let conn = hyper::server::conn::http1::Builder::new()
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades();
            if let Err(e) = conn.await {
                eprintln!("relateviz: UI connection error: {e}");
            }
        });
    }
}

async fn route(req: Request<Incoming>, backend: &Backend) -> Response<Body> {
    if !same_origin(&req) {
        return text(StatusCode::FORBIDDEN, "cross-origin request refused");
    }
    let path = req.uri().path();
    match (backend, req.method(), path) {
        (Backend::Embedded(hosted), _, _) if req.headers().contains_key(UPGRADE) => {
            proxy_upgrade(req, hosted.bolt).await
        }
        (Backend::Embedded(hosted), _, p) if p.starts_with("/db/") => proxy_http(req, hosted.http).await,
        (_, &Method::GET, "/relateviz/session") => session(backend),
        (_, &Method::GET, p) => match ASSETS.iter().find(|a| a.path == p) {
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

fn session(backend: &Backend) -> Response<Body> {
    let body = match backend {
        Backend::None => serde_json::json!({ "mode": "none" }),
        Backend::Embedded(hosted) => serde_json::json!({
            "mode": "embedded",
            "store": hosted.store,
            "readOnly": hosted.read_only,
            // Both transports are reached through this page's own origin.
            "transports": ["http", "bolt"],
        }),
    };
    bytes_response(StatusCode::OK, "application/json", body.to_string().into_bytes())
}

/// Forward one request to the private HTTP listener. `Origin` was checked
/// above and is removed so the upstream treats the proxy as a non-browser
/// client; `Host` is kept so upstream-generated URLs name the public origin.
async fn proxy_http(mut req: Request<Incoming>, upstream: SocketAddr) -> Response<Body> {
    req.headers_mut().remove(ORIGIN);
    let mut sender = match connect(upstream).await {
        Ok(sender) => sender,
        Err(e) => return text(StatusCode::BAD_GATEWAY, &e),
    };
    match sender.send_request(req).await {
        Ok(resp) => resp.map(|b| b.boxed()),
        Err(e) => text(StatusCode::BAD_GATEWAY, &format!("upstream request failed: {e}")),
    }
}

/// Forward a WebSocket handshake to the private Bolt listener and, once both
/// sides have switched protocols, copy bytes in both directions. Bolt frames
/// are not inspected.
async fn proxy_upgrade(mut req: Request<Incoming>, upstream: SocketAddr) -> Response<Body> {
    req.headers_mut().remove(ORIGIN);
    let client_upgrade = hyper::upgrade::on(&mut req);
    let stream = match TcpStream::connect(upstream).await {
        Ok(stream) => stream,
        Err(e) => return text(StatusCode::BAD_GATEWAY, &format!("cannot reach upstream: {e}")),
    };
    let (mut sender, conn) = match hyper::client::conn::http1::handshake(TokioIo::new(stream)).await {
        Ok(pair) => pair,
        Err(e) => return text(StatusCode::BAD_GATEWAY, &format!("upstream handshake failed: {e}")),
    };
    tokio::spawn(conn.with_upgrades());
    let mut resp = match sender.send_request(req).await {
        Ok(resp) => resp,
        Err(e) => return text(StatusCode::BAD_GATEWAY, &format!("upstream upgrade failed: {e}")),
    };
    if resp.status() != StatusCode::SWITCHING_PROTOCOLS {
        return resp.map(|b| b.boxed());
    }
    let upstream_upgrade = hyper::upgrade::on(&mut resp);
    tokio::spawn(async move {
        match tokio::try_join!(client_upgrade, upstream_upgrade) {
            Ok((client, upstream)) => {
                let (mut client, mut upstream) = (TokioIo::new(client), TokioIo::new(upstream));
                let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
            }
            Err(e) => eprintln!("relateviz: WebSocket upgrade failed: {e}"),
        }
    });
    resp.map(|_| empty())
}

async fn connect(upstream: SocketAddr) -> Result<hyper::client::conn::http1::SendRequest<Incoming>, String> {
    let stream = TcpStream::connect(upstream).await.map_err(|e| format!("cannot reach upstream: {e}"))?;
    let (sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
        .await
        .map_err(|e| format!("upstream handshake failed: {e}"))?;
    tokio::spawn(conn);
    Ok(sender)
}

fn bytes_response(status: StatusCode, content_type: &'static str, bytes: impl Into<Bytes>) -> Response<Body> {
    let mut resp = Response::new(Full::new(bytes.into()).map_err(|never| match never {}).boxed());
    *resp.status_mut() = status;
    resp.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
    resp
}

fn text(status: StatusCode, message: &str) -> Response<Body> {
    bytes_response(status, "text/plain; charset=utf-8", message.to_string())
}

fn empty() -> Body {
    Full::new(Bytes::new()).map_err(|never| match never {}).boxed()
}
