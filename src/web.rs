//! Local browser client. The server calls the same application layer as the API;
//! the installation credential never leaves the server.
use std::{collections::HashSet, net::SocketAddr};

use axum::{
    Json, Router,
    extract::{ConnectInfo, Request, State},
    http::{HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::types::Json as DbJson;
use uuid::Uuid;

use crate::{
    AppState,
    api::{ApiJson, ApiPath},
    application,
    error::ApiError,
    infrastructure,
    models::{Enrollment, Item, ReviewRequest, ReviewResponse},
};

pub fn routes() -> Router<AppState> {
    let data = Router::new()
        .route("/learners/{learner}/dashboard", get(dashboard))
        .route("/learners/{learner}/phrases", post(add_phrase))
        .route("/learners/{learner}/examples", post(add_examples))
        .route("/learners/{learner}/queue", get(queue))
        .route(
            "/learners/{learner}/enrollments/{id}/preview",
            post(preview),
        )
        .route("/learners/{learner}/enrollments/{id}/reviews", post(review))
        .route_layer(middleware::from_fn(local_browser_only));
    Router::new()
        .route(
            "/",
            get(|| async { Html(include_str!("../web/index.html")) }),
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
        .nest("/web-api", data)
        .layer(middleware::from_fn(browser_headers))
}

async fn browser_headers(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self' https: http:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    ));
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

async fn local_browser_only(request: Request, next: Next) -> Result<Response, ApiError> {
    let local_peer = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .is_some_and(|peer| peer.0.ip().is_loopback());
    // Reject DNS rebinding and cross-origin browser requests. The required custom
    // header cannot be sent by a cross-origin form; no CORS access is granted.
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.parse::<axum::http::uri::Authority>().ok());
    let local_host = host
        .as_ref()
        .is_some_and(|h| matches!(h.host(), "127.0.0.1" | "localhost" | "[::1]"));
    let same_origin = request.headers().get(header::ORIGIN).is_none_or(|origin| {
        origin
            .to_str()
            .ok()
            .and_then(|s| s.parse::<axum::http::Uri>().ok())
            .is_some_and(|uri| uri.scheme_str() == Some("http") && uri.authority() == host.as_ref())
    });
    let fetch_site = request
        .headers()
        .get("sec-fetch-site")
        .is_none_or(|value| value == "same-origin" || value == "none");
    let client = request
        .headers()
        .get("x-mnemo-client")
        .is_some_and(|h| h == "web");
    if !(local_peer && local_host && same_origin && fetch_site && client) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "local_access_only",
            "The browser client is available only from this computer",
        ));
    }
    Ok(next.run(request).await)
}

#[derive(Serialize)]
struct Phrase {
    enrollment: Enrollment,
    item: Item,
    last_rating: Option<String>,
}

#[derive(Serialize)]
struct Dashboard {
    pending: i64,
    phrases: usize,
    unique_words: usize,
    next_review_at: Option<DateTime<Utc>>,
    items: Vec<Phrase>,
}

async fn phrases(state: &AppState, learner: &str, due_only: bool) -> Result<Vec<Phrase>, ApiError> {
    application::validate_identifier(learner, "learner_id")?;
    let rows = sqlx::query_as::<_, (DbJson<Enrollment>, DbJson<Item>, Option<String>)>(
        "SELECT to_jsonb(e),to_jsonb(i),r.request->>'rating' FROM enrollments e
         JOIN items i ON i.id=e.item_id
         LEFT JOIN reviews r ON r.enrollment_id=e.id AND r.version=e.version
         WHERE e.learner_id=$1 AND (NOT $2 OR e.next_review_at <= now())
         ORDER BY e.next_review_at,e.id",
    )
    .bind(learner)
    .bind(due_only)
    .fetch_all(&state.pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(e, i, last_rating)| Phrase {
            enrollment: e.0,
            item: i.0,
            last_rating,
        })
        .collect())
}

async fn dashboard(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
) -> Result<Json<Dashboard>, ApiError> {
    let mut items = phrases(&state, &learner, false).await?;
    let now = Utc::now();
    let pending = items
        .iter()
        .filter(|p| p.enrollment.next_review_at <= now)
        .count() as i64;
    let next_review_at = items
        .iter()
        .map(|p| p.enrollment.next_review_at)
        .filter(|date| *date > now)
        .min();
    let words: HashSet<String> = items
        .iter()
        .filter_map(|phrase| phrase.item.content.get("question").and_then(Value::as_str))
        .flat_map(|question| {
            question.split(|c: char| !c.is_alphanumeric() && c != '\'' && c != '’')
        })
        .filter(|word| word.chars().any(char::is_alphanumeric))
        .map(str::to_lowercase)
        .collect();
    let unique_words = words.len();
    let count = items.len();
    // The library shows the most recently added phrases; the study queue uses due order.
    items.sort_by_key(|p| std::cmp::Reverse(p.enrollment.created_at));
    Ok(Json(Dashboard {
        pending,
        phrases: count,
        unique_words,
        next_review_at,
        items,
    }))
}

async fn queue(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
) -> Result<Json<Vec<Phrase>>, ApiError> {
    let mut items = phrases(&state, &learner, true).await?;
    items.truncate(100);
    Ok(Json(items))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewPhrase {
    question: String,
    answer: String,
    language: String,
}

async fn add_phrase(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiJson(input): ApiJson<NewPhrase>,
) -> Result<impl IntoResponse, ApiError> {
    application::validate_identifier(&learner, "learner_id")?;
    let question = input.question.trim();
    let answer = input.answer.trim();
    if question.is_empty()
        || answer.is_empty()
        || question.chars().count() > 2000
        || answer.chars().count() > 2000
    {
        return Err(ApiError::validation(
            "Question and answer must contain 1–2000 characters",
        ));
    }
    if !["en-US", "pt-BR", "es-ES", "fr-FR", "de-DE", "it-IT"].contains(&input.language.as_str()) {
        return Err(ApiError::validation("Unsupported phrase language"));
    }
    let mut tx = state.pool.begin().await?;
    let item = sqlx::query_scalar::<_, DbJson<Item>>(
        "INSERT INTO items (id,content) VALUES ($1,$2) RETURNING to_jsonb(items.*)",
    )
    .bind(Uuid::new_v4())
    .bind(DbJson(
        json!({"question":question,"answer":answer,"language":input.language}),
    ))
    .fetch_one(&mut *tx)
    .await?
    .0;
    let enrollment = sqlx::query_scalar::<_, DbJson<Enrollment>>(
        "INSERT INTO enrollments (id,learner_id,item_id) VALUES ($1,$2,$3) RETURNING to_jsonb(enrollments.*)",
    ).bind(Uuid::new_v4()).bind(learner).bind(item.id).fetch_one(&mut *tx).await?.0;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(Phrase {
            item,
            enrollment,
            last_rating: None,
        }),
    ))
}

async fn add_examples(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
) -> Result<Json<Value>, ApiError> {
    application::validate_identifier(&learner, "learner_id")?;
    let examples = [
        (
            "After he had traveled for some time,",
            "Depois que ele tinha viajado por algum tempo,",
        ),
        (
            "There's no place like home.",
            "Não há lugar como o nosso lar.",
        ),
        (
            "I look forward to hearing from you.",
            "Estou ansioso para receber notícias suas.",
        ),
        (
            "She has been learning something new every day.",
            "Ela tem aprendido algo novo todos os dias.",
        ),
        (
            "Take your time. There is no need to rush.",
            "Vá com calma. Não precisa ter pressa.",
        ),
        (
            "A little progress each day adds up.",
            "Um pequeno progresso a cada dia faz a diferença.",
        ),
    ];
    let mut tx = state.pool.begin().await?;
    for (index, (question, answer)) in examples.iter().enumerate() {
        let item_id = sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO items (id,external_id,content) VALUES ($1,$2,$3)
             ON CONFLICT (external_id) DO UPDATE SET external_id=EXCLUDED.external_id RETURNING id",
        )
        .bind(Uuid::new_v4())
        .bind(format!("mnemo:example:{index}"))
        .bind(DbJson(
            json!({"question":question,"answer":answer,"language":"en-US"}),
        ))
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query("INSERT INTO enrollments (id,learner_id,item_id) VALUES ($1,$2,$3) ON CONFLICT (learner_id,item_id) DO NOTHING")
            .bind(Uuid::new_v4()).bind(&learner).bind(item_id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"added":true})))
}

async fn owned_enrollment(state: &AppState, learner: &str, id: Uuid) -> Result<(), ApiError> {
    application::validate_identifier(learner, "learner_id")?;
    if infrastructure::enrollment(&state.pool, id)
        .await?
        .learner_id
        != learner
    {
        return Err(ApiError::not_found());
    }
    Ok(())
}

async fn preview(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, Uuid)>,
) -> Result<Json<crate::models::PreviewResponse>, ApiError> {
    owned_enrollment(&state, &learner, id).await?;
    Ok(Json(application::preview(&state.pool, id).await?))
}

async fn review(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, Uuid)>,
    headers: axum::http::HeaderMap,
    ApiJson(input): ApiJson<ReviewRequest>,
) -> Result<Json<ReviewResponse>, ApiError> {
    owned_enrollment(&state, &learner, id).await?;
    let key = headers
        .get("idempotency-key")
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| ApiError::validation("Idempotency-Key is required"))?;
    Ok(Json(
        application::review(&state.pool, id, key, input).await?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, http::Request};
    use tower::ServiceExt;

    #[tokio::test]
    async fn browser_access_rejects_remote_peers_rebinding_and_cross_site_requests() {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy("postgres://localhost/mnemo")
            .unwrap();
        let app = crate::router(AppState::new(pool, "local-test-key-with-32-characters").unwrap());
        for (peer, host, origin, client, site) in [
            (
                "192.0.2.1:1234",
                "localhost:3000",
                "http://localhost:3000",
                "web",
                "same-origin",
            ),
            (
                "127.0.0.1:1234",
                "evil.example",
                "http://evil.example",
                "web",
                "same-origin",
            ),
            (
                "127.0.0.1:1234",
                "localhost:3000",
                "http://evil.example",
                "web",
                "cross-site",
            ),
            (
                "127.0.0.1:1234",
                "localhost:3000",
                "http://localhost:3000",
                "",
                "same-origin",
            ),
        ] {
            let request = Request::builder()
                .uri("/web-api/learners/alice/dashboard")
                .header("host", host)
                .header("origin", origin)
                .header("x-mnemo-client", client)
                .header("sec-fetch-site", site)
                .extension(ConnectInfo(peer.parse::<SocketAddr>().unwrap()))
                .body(Body::empty())
                .unwrap();
            let response = app.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::FORBIDDEN);
        }
        let response = app
            .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        assert!(
            response.headers()[header::CONTENT_SECURITY_POLICY]
                .to_str()
                .unwrap()
                .contains("frame-ancestors 'none'")
        );
    }
}
