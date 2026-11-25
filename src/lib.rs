pub mod api;
pub mod application;
pub mod domain;
pub mod error;
pub mod infrastructure;
pub mod models;
pub mod web;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Request, State},
    http::{StatusCode, header::AUTHORIZATION},
    middleware::{self, Next},
    response::Response,
    routing::{get, post},
};
use error::ApiError;
use sqlx::PgPool;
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
    pub pool: PgPool,
    authorization: Arc<Vec<u8>>,
}

impl AppState {
    pub fn new(pool: PgPool, api_key: &str) -> Result<Self, &'static str> {
        if api_key.len() < 32 || !api_key.bytes().all(|c| c.is_ascii_graphic()) {
            return Err(
                "MNEMO_API_KEY must contain at least 32 printable ASCII characters without spaces",
            );
        }
        Ok(Self {
            pool,
            authorization: Arc::new(format!("Bearer {api_key}").into_bytes()),
        })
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
        .map(|value| value.as_bytes())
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
    let protected = Router::new()
        .route("/items", post(api::create_item))
        .route("/items/{item_id}", get(api::get_item))
        .route(
            "/learners/{learner_id}/enrollments",
            post(api::create_enrollment),
        )
        .route("/learners/{learner_id}/queue", get(api::queue))
        .route(
            "/learners/{learner_id}/study-policy",
            get(api::get_policy).put(api::put_policy),
        )
        .route("/enrollments/{enrollment_id}", get(api::get_enrollment))
        .route("/enrollments/{enrollment_id}/preview", post(api::preview))
        .route(
            "/enrollments/{enrollment_id}/reviews",
            get(api::history).post(api::review),
        )
        .fallback(not_found)
        .method_not_allowed_fallback(method_not_allowed)
        .route_layer(middleware::from_fn_with_state(state.clone(), authenticate));
    Router::new()
        .merge(web::routes())
        .route(
            "/health",
            get(|| async { Json(serde_json::json!({"status":"ok"})) }),
        )
        .route("/ready", get(ready))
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

async fn ready(State(state): State<AppState>) -> Result<Json<serde_json::Value>, ApiError> {
    sqlx::query("SELECT 1")
        .execute(&state.pool)
        .await
        .map_err(|_| {
            ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "unavailable",
                "Database unavailable",
            )
        })?;
    Ok(Json(serde_json::json!({"status":"ready"})))
}

struct Security;
impl Modify for Security {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        if let Some(components) = openapi.components.as_mut() {
            components.add_security_scheme(
                "bearer",
                SecurityScheme::Http(HttpBuilder::new().scheme(HttpAuthScheme::Bearer).build()),
            );
        }
    }
}

#[derive(OpenApi)]
#[openapi(
    info(title="Mnemo API", version="0.1.0", description="Spaced repetition API. Authenticate with a server-side bearer API key. Review timestamps are assigned by the server."),
    paths(api::create_item, api::get_item, api::create_enrollment, api::get_enrollment,
        api::queue, api::preview, api::review, api::history, api::get_policy, api::put_policy),
    modifiers(&Security)
)]
pub struct ApiDoc;

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::{Body, to_bytes},
        http::Request,
    };
    use tower::ServiceExt;

    #[tokio::test]
    async fn health_docs_and_auth_do_not_require_a_database() {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy("postgres://localhost/mnemo")
            .unwrap();
        let app = router(AppState::new(pool, "test-key-with-at-least-32-characters").unwrap());
        for (path, status) in [
            ("/health", StatusCode::OK),
            ("/openapi.json", StatusCode::OK),
            ("/v1/items", StatusCode::UNAUTHORIZED),
        ] {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(path)
                        .method(if path == "/v1/items" { "POST" } else { "GET" })
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), status);
            assert!(response.headers().contains_key("x-request-id"));
            let body = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
            let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
            if path == "/openapi.json" {
                assert!(
                    value["paths"]["/v1/enrollments/{enrollment_id}/reviews"]["post"].is_object()
                );
                assert_eq!(
                    value["components"]["securitySchemes"]["bearer"]["scheme"],
                    "bearer"
                );
            }
        }
    }
}
