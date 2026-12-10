pub mod api;
pub mod audio_library;
pub mod engine;
pub mod error;
pub mod models;
pub mod speech;
pub mod web;

use crate::{engine::Engine, error::ApiError};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Request, State},
    http::{StatusCode, header::AUTHORIZATION},
    middleware::{self, Next},
    response::Response,
    routing::get,
};
use serde_json::json;
use std::sync::Arc;
use subtle::ConstantTimeEq;
use tower_http::{
    request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer},
    trace::TraceLayer,
};
use utoipa::{
    Modify, OpenApi,
    openapi::security::{HttpAuthScheme, HttpBuilder, SecurityScheme},
};

#[derive(Clone)]
pub struct AppState {
    pub engine: Engine,
    pub speech: Option<speech::Speech>,
    authorization: Arc<Vec<u8>>,
    pub(crate) allow_non_loopback_web: bool,
}

impl AppState {
    pub fn new(engine: Engine, key: &str) -> Result<Self, &'static str> {
        if key.len() < 32 || !key.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(
                "MNEMO_API_KEY must contain at least 32 printable ASCII characters without spaces",
            );
        }
        Ok(Self {
            engine,
            speech: None,
            authorization: Arc::new(format!("Bearer {key}").into_bytes()),
            allow_non_loopback_web: false,
        })
    }

    pub fn with_speech(mut self, speech: speech::Speech) -> Self {
        self.speech = Some(speech);
        self
    }

    /// For a Docker bridge when the published port is restricted to host loopback.
    /// Host, Origin, Fetch Metadata and client-header checks still apply.
    pub fn with_container_browser_access(mut self) -> Self {
        self.allow_non_loopback_web = true;
        self
    }
}

async fn authenticate(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let supplied = request
        .headers()
        .get(AUTHORIZATION)
        .map(|h| h.as_bytes())
        .unwrap_or_default();
    if !bool::from(supplied.ct_eq(state.authorization.as_slice())) {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            "A valid bearer API key is required",
        ));
    }
    Ok(next.run(request).await)
}

async fn not_found() -> ApiError {
    ApiError::not_found()
}
async fn method_not_allowed() -> ApiError {
    ApiError::new(
        StatusCode::METHOD_NOT_ALLOWED,
        "method_not_allowed",
        "Method not allowed",
    )
}

pub fn router(state: AppState) -> Router {
    let protected =
        api::routes().route_layer(middleware::from_fn_with_state(state.clone(), authenticate));
    Router::new()
        .merge(web::routes(state.clone()))
        .route("/health", get(|| async { Json(json!({"status":"ok"})) }))
        .route("/ready", get(api::engine_info))
        .route("/openapi.json", get(|| async { Json(ApiDoc::openapi()) }))
        .nest("/v1", protected)
        .fallback(not_found)
        .method_not_allowed_fallback(method_not_allowed)
        .layer(DefaultBodyLimit::max(256 * 1024))
        .layer(TraceLayer::new_for_http())
        .layer(PropagateRequestIdLayer::x_request_id())
        .layer(SetRequestIdLayer::x_request_id(MakeRequestUuid))
        .with_state(state)
}

struct Security;
impl Modify for Security {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        if let Some(c) = openapi.components.as_mut() {
            c.add_security_scheme(
                "bearer",
                SecurityScheme::Http(HttpBuilder::new().scheme(HttpAuthScheme::Bearer).build()),
            );
        }
    }
}

#[derive(OpenApi)]
#[openapi(info(title="Mnemo API",version="0.2.0",description="Rust API backed by the official Anki Rust backend. IDs are strings, scoped by learner. Obtain a preview token before answering. Review POSTs require Idempotency-Key."),
paths(audio_library::annotations,audio_library::item,audio_library::list,audio_library::page,audio_library::edit,audio_library::upload,audio_library::update,audio_library::delete,audio_library::progress,audio_library::file,api::playlist_page,api::playlist,api::playlist_edit,api::playlist_progress,api::statistics,api::delete_deck,api::undo_review,api::export_collection,api::import_collection,api::edit_note,api::delete_note,api::suspend_card,api::backups,api::create_backup,api::download_backup,api::restore_backup,api::voices,api::speech_preview,api::deck_speech,api::regenerate_audio,api::upload_note_audio,api::upload_note_edit,api::engine_info,api::dashboard,api::decks,api::create_deck,api::create_phrase,api::list_phrases,api::check_phrase,api::upload_phrase,api::queue,api::examples,api::card,api::preview,api::review,api::history,api::move_card,api::note,api::audio),modifiers(&Security))]
pub struct ApiDoc;
