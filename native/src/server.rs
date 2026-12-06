//! The front server: one HTTP listener for the web application, the native
//! endpoints under `/relateviz/` and, with a local database, the UI's
//! database connections (ADR-0002).

use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;

use bytes::Bytes;
use http_body_util::combinators::BoxBody;
use http_body_util::{BodyExt, Full};
use hyper::body::Incoming;
use hyper::header::{CACHE_CONTROL, CONTENT_TYPE, HOST, HeaderValue, ORIGIN, UPGRADE};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use tokio::io::DuplexStream;
use tokio::net::TcpListener;

use crate::assets;
use crate::database::Hosted;

type Body = BoxBody<Bytes, hyper::Error>;

/// What the front server serves besides the web application.
pub struct Front {
    /// The local database, when one was opened.
    pub hosted: Option<Hosted>,
    /// The body of `GET /relateviz/session`.
    pub session: Bytes,
}

/// Accept connections until the process ends.
pub async fn run(listener: TcpListener, front: Front) {
    let front = Arc::new(front);
    loop {
        let (stream, peer) = match listener.accept().await {
            Ok(accepted) => accepted,
            Err(e) => {
                eprintln!("Could not accept a connection: {e}");
                continue;
            }
        };
        if let Err(e) = stream.set_nodelay(true) {
            eprintln!("Could not set TCP_NODELAY for {peer}: {e}");
        }
        let front = Arc::clone(&front);
        tokio::spawn(async move {
            let service = service_fn(move |request| {
                let front = Arc::clone(&front);
                async move { Ok::<_, Infallible>(route(request, &front).await) }
            });
            // One response per connection, as Relate's own server does, so a
            // browser never resends a statement that timed out (ADR-0002).
            let connection = http1::Builder::new()
                .keep_alive(false)
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades();
            if let Err(e) = connection.await {
                log_connection_error(peer, &e);
            }
        });
    }
}

fn log_connection_error(peer: SocketAddr, error: &hyper::Error) {
    // A browser closing a connection early is routine.
    if !error.is_incomplete_message() {
        eprintln!("Connection from {peer} failed: {error}");
    }
}

async fn route(request: Request<Incoming>, front: &Front) -> Response<Body> {
    // The rest of the request checks of ADR-0007 and ADR-0008 (session token,
    // Host allowlist) are not implemented yet.
    if !same_origin(&request) {
        return text(StatusCode::FORBIDDEN, "cross-origin request refused");
    }
    // The browser Bolt driver can only open its WebSocket at the root path,
    // so every upgrade is Bolt (ADR-0002).
    if request.headers().contains_key(UPGRADE) {
        let Some(hosted) = &front.hosted else {
            return text(StatusCode::NOT_FOUND, "no local database is open");
        };
        return match hosted.bolt_pipe() {
            Ok(Some(pipe)) => relay_upgrade(request, pipe).await,
            Ok(None) => busy(),
            Err(e) => text(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
        };
    }
    let path = request.uri().path();
    if path.starts_with("/db/") {
        let Some(hosted) = &front.hosted else {
            return text(StatusCode::NOT_FOUND, "no local database is open");
        };
        return match hosted.http_pipe() {
            Ok(Some(pipe)) => forward(request, pipe).await,
            Ok(None) => busy(),
            Err(e) => text(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
        };
    }
    let method = request.method();
    if method != Method::GET && method != Method::HEAD {
        return text(StatusCode::METHOD_NOT_ALLOWED, "method not allowed");
    }
    if path == "/relateviz/session" {
        let mut response = full(front.session.clone(), method == Method::HEAD);
        let headers = response.headers_mut();
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
        return response;
    }
    asset(method, path)
}

fn asset(method: &Method, path: &str) -> Response<Body> {
    let Some(asset) = assets::find(path) else {
        return text(StatusCode::NOT_FOUND, "not found");
    };
    // Vite gives everything under /assets/ a content-hashed name, so browsers
    // may keep it forever; the page that names them must always be revalidated.
    let cache = if asset.path.starts_with("/assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let mut response = full(Bytes::from_static(asset.bytes), method == Method::HEAD);
    let headers = response.headers_mut();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static(asset.content_type));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static(cache));
    response
}

/// A request without `Origin` comes from a non-browser client or a
/// same-origin navigation; one with `Origin` must name this server.
fn same_origin(request: &Request<Incoming>) -> bool {
    let Some(origin) = request.headers().get(ORIGIN) else {
        return true;
    };
    let (Ok(origin), Some(Ok(host))) = (
        origin.to_str(),
        request.headers().get(HOST).map(|h| h.to_str()),
    ) else {
        return false;
    };
    origin
        .strip_prefix("http://")
        .or_else(|| origin.strip_prefix("https://"))
        .is_some_and(|authority| authority.eq_ignore_ascii_case(host))
}

/// Send the request to upstream over `pipe` and return its reply. `Origin`
/// has been checked and is removed, because upstream treats a request without
/// it as a non-browser client (ADR-0002).
async fn forward(mut request: Request<Incoming>, pipe: DuplexStream) -> Response<Body> {
    request.headers_mut().remove(ORIGIN);
    let (mut sender, connection) =
        match hyper::client::conn::http1::handshake(TokioIo::new(pipe)).await {
            Ok(pair) => pair,
            Err(e) => return text(StatusCode::BAD_GATEWAY, &e.to_string()),
        };
    tokio::spawn(connection);
    match sender.send_request(request).await {
        Ok(response) => response.map(BodyExt::boxed),
        Err(e) => text(
            StatusCode::BAD_GATEWAY,
            &format!("database request failed: {e}"),
        ),
    }
}

/// Send the WebSocket handshake to upstream over `pipe` and, once both sides
/// have switched protocols, copy bytes both ways.
async fn relay_upgrade(mut request: Request<Incoming>, pipe: DuplexStream) -> Response<Body> {
    request.headers_mut().remove(ORIGIN);
    let client = hyper::upgrade::on(&mut request);
    let (mut sender, connection) =
        match hyper::client::conn::http1::handshake(TokioIo::new(pipe)).await {
            Ok(pair) => pair,
            Err(e) => return text(StatusCode::BAD_GATEWAY, &e.to_string()),
        };
    tokio::spawn(connection.with_upgrades());
    let mut response = match sender.send_request(request).await {
        Ok(response) => response,
        Err(e) => {
            return text(
                StatusCode::BAD_GATEWAY,
                &format!("database upgrade failed: {e}"),
            );
        }
    };
    if response.status() != StatusCode::SWITCHING_PROTOCOLS {
        return response.map(BodyExt::boxed);
    }
    let upstream = hyper::upgrade::on(&mut response);
    tokio::spawn(async move {
        if let Ok((client, upstream)) = tokio::try_join!(client, upstream) {
            let (mut client, mut upstream) = (TokioIo::new(client), TokioIo::new(upstream));
            let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
        }
    });
    response.map(|_| empty())
}

fn busy() -> Response<Body> {
    text(
        StatusCode::SERVICE_UNAVAILABLE,
        "too many open database connections",
    )
}

fn empty() -> Body {
    Full::new(Bytes::new())
        .map_err(|never| match never {})
        .boxed()
}

fn full(body: Bytes, head: bool) -> Response<Body> {
    let body = if head { Bytes::new() } else { body };
    Response::new(Full::new(body).map_err(|never| match never {}).boxed())
}

fn text(status: StatusCode, message: &str) -> Response<Body> {
    let mut response = full(Bytes::from(message.to_owned()), false);
    *response.status_mut() = status;
    response.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    response
}
