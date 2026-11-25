use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use mnemo::{AppState, router};
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;

const KEY: &str = "integration-test-key-32-characters-long";

async fn web_call(
    app: &Router,
    method: &str,
    path: &str,
    body: Value,
    key: Option<&str>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header("host", "127.0.0.1:3000")
        .header("origin", "http://127.0.0.1:3000")
        .header("x-mnemo-client", "web")
        .header("content-type", "application/json")
        .extension(axum::extract::ConnectInfo(
            "127.0.0.1:12345".parse::<std::net::SocketAddr>().unwrap(),
        ));
    if let Some(key) = key {
        builder = builder.header("idempotency-key", key);
    }
    let response = app
        .clone()
        .oneshot(builder.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires TEST_DATABASE_URL; run mise run test:integration"]
async fn browser_phrase_creation_dashboard_and_review_share_api_progress(pool: PgPool) {
    let app = app(pool);
    let (status, phrase) = web_call(
        &app,
        "POST",
        "/web-api/learners/alice/phrases",
        json!({"question":"Hello world, hello!","answer":"Olá mundo!","language":"en-US"}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{phrase}");
    let (_, dashboard) = web_call(
        &app,
        "GET",
        "/web-api/learners/alice/dashboard",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(dashboard["pending"], 1);
    assert_eq!(dashboard["phrases"], 1);
    assert_eq!(dashboard["unique_words"], 2);
    let (_, queue) = web_call(
        &app,
        "GET",
        "/web-api/learners/alice/queue",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(queue.as_array().unwrap().len(), 1);
    let id = phrase["enrollment"]["id"].as_str().unwrap();
    let path = format!("/web-api/learners/alice/enrollments/{id}");
    let (status, preview) =
        web_call(&app, "POST", &format!("{path}/preview"), Value::Null, None).await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert_eq!(preview["choices"].as_array().unwrap().len(), 4);
    let (status, result) = web_call(
        &app,
        "POST",
        &format!("{path}/reviews"),
        json!({"rating":"good","expected_version":0}),
        Some("browser-review"),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{result}");
    let (_, api_state) = call(
        &app,
        "GET",
        &format!("/v1/enrollments/{id}"),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(api_state["version"], 1);
    let (_, dashboard) = web_call(
        &app,
        "GET",
        "/web-api/learners/alice/dashboard",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(dashboard["pending"], 0);
    assert!(dashboard["next_review_at"].is_string());
    let (_, bob) = web_call(
        &app,
        "GET",
        "/web-api/learners/bob/dashboard",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(bob["phrases"], 0);
    let (status, _) = web_call(
        &app,
        "POST",
        &format!("/web-api/learners/bob/enrollments/{id}/preview"),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires TEST_DATABASE_URL; run mise run test:integration"]
async fn browser_examples_are_repeatable_and_invalid_phrase_is_atomic(pool: PgPool) {
    let app = app(pool.clone());
    let (status, _) = web_call(
        &app,
        "POST",
        "/web-api/learners/alice/phrases",
        json!({"question":" ","answer":"Olá","language":"en-US"}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM items")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
    for _ in 0..2 {
        let (status, _) = web_call(
            &app,
            "POST",
            "/web-api/learners/alice/examples",
            Value::Null,
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }
    let (_, dashboard) = web_call(
        &app,
        "GET",
        "/web-api/learners/alice/dashboard",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(dashboard["phrases"], 6);
    assert_eq!(dashboard["pending"], 6);
    assert!(dashboard["unique_words"].as_i64().unwrap() > 10);
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM items")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 6);
}

fn app(pool: PgPool) -> Router {
    router(AppState::new(pool, KEY).unwrap())
}

async fn call(
    app: &Router,
    method: &str,
    path: &str,
    body: Value,
    key: Option<&str>,
) -> (StatusCode, Value) {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header("authorization", format!("Bearer {KEY}"))
        .header("content-type", "application/json");
    if let Some(key) = key {
        request = request.header("idempotency-key", key);
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    let value =
        serde_json::from_slice(&bytes).unwrap_or_else(|_| panic!("non-JSON response: {bytes:?}"));
    (status, value)
}

async fn seed(app: &Router, learner: &str) -> (String, String) {
    let (status, item) = call(
        app,
        "POST",
        "/v1/items",
        json!({"content":{"question":"Capital do Brasil?","answer":"Brasília"}}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{item}");
    let item_id = item["id"].as_str().unwrap().to_owned();
    let (status, enrollment) = call(
        app,
        "POST",
        &format!("/v1/learners/{learner}/enrollments"),
        json!({"item_id":item_id}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{enrollment}");
    (item_id, enrollment["id"].as_str().unwrap().to_owned())
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires TEST_DATABASE_URL; run mise run test:integration"]
async fn full_study_flow_and_persisted_history(pool: PgPool) {
    let app = app(pool.clone());
    let (item_id, id) = seed(&app, "alice").await;
    let (status, item) = call(
        &app,
        "GET",
        &format!("/v1/items/{item_id}"),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(item["content"]["answer"], "Brasília");
    let (_, queue) = call(&app, "GET", "/v1/learners/alice/queue", Value::Null, None).await;
    assert_eq!(queue["items"].as_array().unwrap().len(), 1);
    let (status, preview) = call(
        &app,
        "POST",
        &format!("/v1/enrollments/{id}/preview"),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert_eq!(preview["choices"].as_array().unwrap().len(), 4);
    assert_eq!(preview["version"], 0);
    let (_, before) = call(
        &app,
        "GET",
        &format!("/v1/enrollments/{id}"),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(before["version"], 0, "preview must not mutate state");
    let (status, result) = call(
        &app,
        "POST",
        &format!("/v1/enrollments/{id}/reviews"),
        json!({"rating":"good","expected_version":0}),
        Some("first-review"),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{result}");
    assert_eq!(result["version"], 1);
    assert!(result["interval_seconds"].as_i64().unwrap() >= 60);
    let restarted = self::app(pool.clone());
    let (_, current) = call(
        &restarted,
        "GET",
        &format!("/v1/enrollments/{id}"),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(current["version"], 1);
    assert!(current["memory"]["stability_fast"].as_f64().unwrap() > 0.0);
    let (_, queue) = call(&app, "GET", "/v1/learners/alice/queue", Value::Null, None).await;
    assert!(queue["items"].as_array().unwrap().is_empty());
    let (_, history) = call(
        &app,
        "GET",
        &format!("/v1/enrollments/{id}/reviews"),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(history["items"].as_array().unwrap().len(), 1);
    assert_eq!(history["items"][0]["before_state"]["version"], 0);
    assert_eq!(history["items"][0]["after_state"]["version"], 1);
    assert_eq!(history["items"][0]["response"], result);
    assert_eq!(history["items"][0]["policy"]["version"], 0);
    assert_eq!(history["items"][0]["engine"], mnemo::domain::ENGINE);
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires TEST_DATABASE_URL; run mise run test:integration"]
async fn concurrent_identical_retries_apply_once(pool: PgPool) {
    let app = app(pool.clone());
    let (_, id) = seed(&app, "alice").await;
    let path = format!("/v1/enrollments/{id}/reviews");
    let body = json!({"rating":"again","expected_version":0});
    let (first, second) = tokio::join!(
        call(&app, "POST", &path, body.clone(), Some("same-key")),
        call(&app, "POST", &path, body.clone(), Some("same-key")),
    );
    assert_eq!(first.0, StatusCode::OK, "{:?}", first.1);
    assert_eq!(first, second);
    assert_eq!(first.1["interval_seconds"], 60);
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM reviews")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 1);
    let (status, _) = call(
        &app,
        "POST",
        &path,
        json!({"rating":"easy","expected_version":0}),
        Some("same-key"),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, _) = call(&app, "POST", &path, body, Some("stale-key")).await;
    assert_eq!(status, StatusCode::CONFLICT);
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires TEST_DATABASE_URL; run mise run test:integration"]
async fn concurrent_distinct_reviews_reject_stale_version(pool: PgPool) {
    let app = app(pool.clone());
    let (_, id) = seed(&app, "alice").await;
    let path = format!("/v1/enrollments/{id}/reviews");
    let body = json!({"rating":"good","expected_version":0});
    let (a, b) = tokio::join!(
        call(&app, "POST", &path, body.clone(), Some("key-a")),
        call(&app, "POST", &path, body, Some("key-b")),
    );
    assert!(
        (a.0 == StatusCode::OK && b.0 == StatusCode::CONFLICT)
            || (b.0 == StatusCode::OK && a.0 == StatusCode::CONFLICT)
    );
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM reviews")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires TEST_DATABASE_URL; run mise run test:integration"]
async fn learner_progress_is_independent_and_policies_are_snapshotted(pool: PgPool) {
    let app = app(pool);
    let (item, alice) = seed(&app, "alice").await;
    let (_, bob) = call(
        &app,
        "POST",
        "/v1/learners/bob/enrollments",
        json!({"item_id":item}),
        None,
    )
    .await;
    assert_eq!(bob["version"], 0);
    let (status, policy) = call(
        &app,
        "PUT",
        "/v1/learners/alice/study-policy",
        json!({"desired_retention":0.95,"maximum_interval_days":10,"again_delay_seconds":120}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{policy}");
    assert_eq!(policy["version"], 1);
    let (_, result) = call(
        &app,
        "POST",
        &format!("/v1/enrollments/{alice}/reviews"),
        json!({"rating":"again","expected_version":0}),
        Some("alice-first"),
    )
    .await;
    assert_eq!(result["interval_seconds"], 120);
    assert_eq!(result["policy_version"], 1);
    call(
        &app,
        "PUT",
        "/v1/learners/alice/study-policy",
        json!({"desired_retention":0.9,"maximum_interval_days":100,"again_delay_seconds":60}),
        None,
    )
    .await;
    let (_, history) = call(
        &app,
        "GET",
        &format!("/v1/enrollments/{alice}/reviews"),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(
        history["items"][0]["policy"]["settings"]["again_delay_seconds"],
        120
    );
    let (_, queue) = call(&app, "GET", "/v1/learners/bob/queue", Value::Null, None).await;
    assert_eq!(queue["items"].as_array().unwrap().len(), 1);
    assert_eq!(queue["items"][0]["version"], 0);
    let (_, policy) = call(
        &app,
        "GET",
        "/v1/learners/bob/study-policy",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(policy["version"], 0);
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires TEST_DATABASE_URL; run mise run test:integration"]
async fn validation_missing_resources_and_duplicate_keys(pool: PgPool) {
    let app = app(pool);
    for body in [
        json!({"content":[]}),
        json!({"external_id":" "}),
        json!({"typo":"field"}),
    ] {
        let (status, error) = call(&app, "POST", "/v1/items", body, None).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(error["error"]["code"].is_string());
    }
    let missing = uuid::Uuid::new_v4();
    let (status, _) = call(
        &app,
        "POST",
        "/v1/learners/alice/enrollments",
        json!({"item_id":missing}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = call(&app, "GET", "/v1/items/not-a-uuid", Value::Null, None).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, error) = call(
        &app,
        "GET",
        "/v1/learners/alice/queue?limit=101",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(error["error"]["code"], "validation_error");
    let body = json!({"external_id":"external-1"});
    let (status, _) = call(&app, "POST", "/v1/items", body.clone(), None).await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, _) = call(&app, "POST", "/v1/items", body, None).await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (_, id) = seed(&app, "alice").await;
    let path = format!("/v1/enrollments/{id}/reviews");
    let (status, _) = call(
        &app,
        "POST",
        &path,
        json!({"rating":"good","expected_version":0}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires TEST_DATABASE_URL; run mise run test:integration"]
async fn history_pagination_and_cross_enrollment_key_conflict_roll_back(pool: PgPool) {
    let app = app(pool);
    let (_, id) = seed(&app, "alice").await;
    let path = format!("/v1/enrollments/{id}/reviews");
    for version in 0..3 {
        let (status, body) = call(
            &app,
            "POST",
            &path,
            json!({"rating":"good","expected_version":version}),
            Some(&format!("review-{version}")),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
    }
    let (_, page1) = call(&app, "GET", &format!("{path}?limit=2"), Value::Null, None).await;
    assert_eq!(page1["items"].as_array().unwrap().len(), 2);
    assert_eq!(page1["next_after_version"], 2);
    let (_, page2) = call(
        &app,
        "GET",
        &format!("{path}?limit=2&after_version=2"),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(page2["items"].as_array().unwrap().len(), 1);
    assert!(page2["next_after_version"].is_null());
    let (_, other) = seed(&app, "bob").await;
    let (status, _) = call(
        &app,
        "POST",
        &format!("/v1/enrollments/{other}/reviews"),
        json!({"rating":"good","expected_version":0}),
        Some("review-0"),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (_, state) = call(
        &app,
        "GET",
        &format!("/v1/enrollments/{other}"),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(
        state["version"], 0,
        "failed review must not update progress"
    );
}
