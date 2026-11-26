use axum::{
    Router,
    body::{Body, to_bytes},
    extract::ConnectInfo,
    http::{Request, StatusCode},
};
use mnemo::{AppState, engine::Engine, router};
use serde_json::{Value, json};
use std::{net::SocketAddr, path::PathBuf};
use tempfile::TempDir;
use tower::ServiceExt;

const KEY: &str = "integration-key-with-at-least-32-characters";

#[tokio::test]
async fn first_field_check_returns_existing_note_without_an_answer_or_mutation() {
    let app = App::new().await;
    let phrase = create(&app.router, "alice", "Hello world!").await;
    let (status, found) = call(
        &app.router,
        "POST",
        "/v1/learners/alice/phrases/check",
        json!({"question":" HELLO  world! "}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(found["exists"], true);
    assert_eq!(found["note_id"], phrase["note"]["id"]);
    let (_, missing) = call(
        &app.router,
        "POST",
        "/v1/learners/alice/phrases/check",
        json!({"question":"A different phrase"}),
        None,
    )
    .await;
    assert_eq!(missing["exists"], false);
    let (_, dashboard) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/dashboard",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(dashboard["phrases"], 1);
    assert_eq!(dashboard["items"][0]["card"]["version"], 0);
    app.close().await;
}

#[tokio::test]
async fn concurrent_duplicate_phrase_creates_only_one_native_note() {
    let app = App::new().await;
    let (first, second) = tokio::join!(
        call(
            &app.router,
            "POST",
            "/v1/learners/alice/phrases",
            json!({"question":"Hello  world!","answer":"Olá"}),
            None
        ),
        call(
            &app.router,
            "POST",
            "/v1/learners/alice/phrases",
            json!({"question":" hello WORLD! ","answer":"Outra tradução"}),
            None
        )
    );
    let duplicate = if first.0 == StatusCode::CREATED {
        assert_eq!(second.0, StatusCode::CONFLICT);
        second.1
    } else {
        assert_eq!(second.0, StatusCode::CREATED);
        assert_eq!(first.0, StatusCode::CONFLICT);
        first.1
    };
    assert_eq!(duplicate["error"]["code"], "duplicate_phrase");
    let (_, dashboard) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/dashboard",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(dashboard["phrases"], 1);
    app.close().await;
}

struct App {
    router: Router,
    engine: Engine,
    _directory: TempDir,
}
impl App {
    async fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let engine = Engine::start(
            directory.path().to_owned(),
            PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/.venv/bin/python")),
        );
        let ready: Value = engine.call("health", None, json!({})).await.unwrap();
        assert!(ready["engine"].as_str().unwrap().starts_with("anki/"));
        Self {
            router: router(AppState::new(engine.clone(), KEY).unwrap()),
            engine,
            _directory: directory,
        }
    }
    async fn close(self) {
        let _: Value = self.engine.call("shutdown", None, json!({})).await.unwrap();
    }
}

async fn call(
    app: &Router,
    method: &str,
    path: &str,
    input: Value,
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
        .oneshot(request.body(Body::from(input.to_string())).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    (
        status,
        serde_json::from_slice(&body).unwrap_or_else(|_| panic!("Non-JSON response: {body:?}")),
    )
}

async fn create(app: &Router, learner: &str, question: &str) -> Value {
    let (status, phrase) = call(
        app,
        "POST",
        &format!("/v1/learners/{learner}/phrases"),
        json!({"question":question,"answer":"Uma resposta."}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{phrase}");
    phrase
}

async fn answer(app: &Router, id: &str, rating: &str, key: &str) -> Value {
    let (_, preview) = call(
        app,
        "POST",
        &format!("/v1/learners/alice/cards/{id}/preview"),
        Value::Null,
        None,
    )
    .await;
    let (status,result)=call(app,"POST",&format!("/v1/learners/alice/cards/{id}/reviews"),json!({"rating":rating,"expected_version":preview["version"],"review_token":preview["review_token"]}),Some(key)).await;
    assert_eq!(status, StatusCode::OK, "{result}");
    result
}

#[tokio::test]
async fn health_openapi_auth_and_local_browser_boundary() {
    let app = App::new().await;
    for path in ["/health", "/ready", "/openapi.json", "/"] {
        let response = app
            .router
            .clone()
            .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert!(response.headers().contains_key("x-request-id"));
    }
    let response = app
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v1/engine")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    for host in ["localhost:3000", "evil.example"] {
        let response = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/web-api/learners/alice/dashboard")
                    .header("host", host)
                    .header("x-mnemo-client", "web")
                    .extension(ConnectInfo(
                        "127.0.0.1:12345".parse::<SocketAddr>().unwrap(),
                    ))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            response.status(),
            if host.starts_with("localhost") {
                StatusCode::OK
            } else {
                StatusCode::FORBIDDEN
            }
        );
    }
    app.close().await;
}

#[tokio::test]
async fn real_anki_review_idempotency_and_concurrency() {
    let app = App::new().await;
    let phrase = create(&app.router, "alice", "A phrase.").await;
    let id = phrase["card"]["id"].as_str().unwrap();
    let (_, preview) = call(
        &app.router,
        "POST",
        &format!("/v1/learners/alice/cards/{id}/preview"),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(preview["choices"][0]["interval_seconds"], 60);
    assert!(preview["engine"].as_str().unwrap().starts_with("anki/"));
    let path = format!("/v1/learners/alice/cards/{id}/reviews");
    let body =
        json!({"rating":"again","expected_version":0,"review_token":preview["review_token"]});
    let (a, b) = tokio::join!(
        call(
            &app.router,
            "POST",
            &path,
            body.clone(),
            Some("same-request")
        ),
        call(
            &app.router,
            "POST",
            &path,
            body.clone(),
            Some("same-request")
        )
    );
    assert_eq!(a.0, StatusCode::OK, "{:?}", a.1);
    assert_eq!(a, b);
    assert_eq!(a.1["version"], 1);
    let (status, _) = call(&app.router, "POST", &path, body, Some("stale-version")).await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (_, history) = call(&app.router, "GET", &path, Value::Null, None).await;
    assert_eq!(history["items"].as_array().unwrap().len(), 1);
    assert_eq!(history["items"][0]["id"], a.1["review_id"]);
    assert_eq!(history["items"][0]["interval"], -60);
    let (_, bob) = call(
        &app.router,
        "GET",
        "/v1/learners/bob/dashboard",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(bob["phrases"], 0);
    app.close().await;
}

#[tokio::test]
async fn entire_deck_uses_native_queue_after_thirty_failures() {
    let app = App::new().await;
    for index in 0..6 {
        create(&app.router, "alice", &format!("Phrase {index}")).await;
    }
    let mut seen = std::collections::HashSet::new();
    for attempt in 0..42 {
        let (status, queue) = call(
            &app.router,
            "GET",
            "/v1/learners/alice/queue",
            Value::Null,
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let next = queue["items"]
            .as_array()
            .unwrap()
            .first()
            .unwrap_or_else(|| panic!("Native session ended at answer {attempt}"));
        let id = next["card"]["id"].as_str().unwrap();
        seen.insert(id.to_owned());
        let result = answer(
            &app.router,
            id,
            if attempt < 30 { "again" } else { "good" },
            &format!("review-{attempt}"),
        )
        .await;
        if attempt < 30 {
            assert_eq!(result["card"]["state"], "learning");
        }
    }
    assert_eq!(seen.len(), 6);
    let (_, queue) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/queue",
        Value::Null,
        None,
    )
    .await;
    assert!(queue["items"].as_array().unwrap().is_empty());
    let (_, dashboard) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/dashboard",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(dashboard["phrases"], 6);
    assert_eq!(dashboard["pending"], 0);
    app.close().await;
}

#[tokio::test]
async fn upload_native_media_and_reject_fake_audio_without_partial_phrase() {
    let app = App::new().await;
    for (content, status) in [
        (b"not audio".to_vec(), StatusCode::UNPROCESSABLE_ENTITY),
        (
            {
                let mut bytes = vec![0; 300_000];
                bytes[..4].copy_from_slice(b"RIFF");
                bytes[8..12].copy_from_slice(b"WAVE");
                bytes
            },
            StatusCode::CREATED,
        ),
    ] {
        let mut body = Vec::new();
        for (name, value) in [
            ("question", "<img src=x onerror=alert(1)>"),
            ("answer", "Resposta"),
        ] {
            body.extend_from_slice(format!("--boundary\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").as_bytes());
        }
        body.extend_from_slice(b"--boundary\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"voice.wav\"\r\nContent-Type: audio/wav\r\n\r\n");
        body.extend_from_slice(&content);
        body.extend_from_slice(b"\r\n--boundary--\r\n");
        let response = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/learners/alice/phrases/upload")
                    .header("authorization", format!("Bearer {KEY}"))
                    .header("content-type", "multipart/form-data; boundary=boundary")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), status);
        if status == StatusCode::CREATED {
            let phrase: Value =
                serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap())
                    .unwrap();
            assert_eq!(
                phrase["note"]["content"]["question"],
                "<img src=x onerror=alert(1)>"
            );
            let note = phrase["note"]["id"].as_str().unwrap();
            let response = app
                .router
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(format!("/v1/learners/alice/notes/{note}/audio"))
                        .header("authorization", format!("Bearer {KEY}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.headers()["content-type"], "audio/wav");
            assert_eq!(
                to_bytes(response.into_body(), 400_000)
                    .await
                    .unwrap()
                    .as_ref(),
                content
            );
        }
    }
    let (_, dashboard) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/dashboard",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(dashboard["phrases"], 1);
    app.close().await;
}
