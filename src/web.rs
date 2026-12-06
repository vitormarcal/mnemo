use crate::{AppState, api, error::ApiError};
use axum::{
    Router,
    extract::{ConnectInfo, Request, State},
    http::{HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{Html, Response},
    routing::get,
};
use std::net::SocketAddr;

pub fn routes(state: AppState) -> Router<AppState> {
    let data = api::routes().route_layer(middleware::from_fn_with_state(state, local_browser_only));
    Router::new()
        .route(
            "/",
            get(|| async { Html(include_str!("../web/index.html")) }),
        )
        .route(
            "/frases",
            get(|| async { Html(include_str!("../web/index.html")) }),
        )
        .route(
            "/playlist",
            get(|| async { Html(include_str!("../web/index.html")) }),
        )
        .route(
            "/assets/playlist.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/playlist.js"),
                )
            }),
        )
        .route(
            "/estatisticas",
            get(|| async { Html(include_str!("../web/index.html")) }),
        )
        .route(
            "/assets/statistics.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/statistics.js"),
                )
            }),
        )
        .route(
            "/assets/app.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("../web/app.css"),
                )
            }),
        )
        .route(
            "/assets/speech.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/speech.js"),
                )
            }),
        )
        .route(
            "/assets/manage.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/manage.js"),
                )
            }),
        )
        .route(
            "/assets/app.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/app.js"),
                )
            }),
        )
        .route(
            "/favicon.svg",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/svg+xml")],
                    include_str!("../web/favicon.svg"),
                )
            }),
        )
        .route(
            "/manifest.webmanifest",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "application/manifest+json")],
                    include_str!("../web/manifest.webmanifest"),
                )
            }),
        )
        .route(
            "/sw.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/sw.js"),
                )
            }),
        )
        .route(
            "/assets/pwa.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/pwa.js"),
                )
            }),
        )
        .route(
            "/offline.html",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
                    include_str!("../web/offline.html"),
                )
            }),
        )
        .route(
            "/icons/icon-192.png",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/png")],
                    include_bytes!("../web/icons/icon-192.png").as_slice(),
                )
            }),
        )
        .route(
            "/icons/icon-512.png",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/png")],
                    include_bytes!("../web/icons/icon-512.png").as_slice(),
                )
            }),
        )
        .route(
            "/icons/maskable-512.png",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/png")],
                    include_bytes!("../web/icons/maskable-512.png").as_slice(),
                )
            }),
        )
        .route(
            "/icons/apple-touch-icon.png",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/png")],
                    include_bytes!("../web/icons/apple-touch-icon.png").as_slice(),
                )
            }),
        )
        .nest("/web-api", data)
        .layer(middleware::from_fn(browser_headers))
}

async fn browser_headers(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::CONTENT_SECURITY_POLICY,HeaderValue::from_static("default-src 'self'; script-src 'self'; worker-src 'self'; manifest-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    response
}

async fn local_browser_only(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let peer = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .is_some_and(|p| p.0.ip().is_loopback() || state.allow_non_loopback_web);
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.parse::<axum::http::uri::Authority>().ok());
    let local = host
        .as_ref()
        .is_some_and(|h| matches!(h.host(), "localhost" | "127.0.0.1" | "[::1]"));
    let origin = request.headers().get(header::ORIGIN).is_none_or(|h| {
        h.to_str()
            .ok()
            .and_then(|s| s.parse::<axum::http::Uri>().ok())
            .is_some_and(|u| u.scheme_str() == Some("http") && u.authority() == host.as_ref())
    });
    let site = request
        .headers()
        .get("sec-fetch-site")
        .is_none_or(|h| h == "same-origin" || h == "none");
    let client = request
        .headers()
        .get("x-mnemo-client")
        .is_some_and(|h| h == "web");
    if !(peer && local && origin && site && client) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "local_access_only",
            "Browser access is limited to this computer",
        ));
    }
    Ok(next.run(request).await)
}
