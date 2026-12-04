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
        json!({"question":" Hello world! "}),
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
    assert!(dashboard.get("items").is_none());
    let (_, card) = call(
        &app.router,
        "GET",
        &format!(
            "/v1/learners/alice/cards/{}",
            phrase["card"]["id"].as_str().unwrap()
        ),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(card["version"], 0);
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
            json!({"question":" Hello  world! ","answer":"Outra tradução"}),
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
            router: router(AppState::new(engine.clone(), KEY).unwrap().with_speech(
                mnemo::speech::Speech::new(
                    PathBuf::from(concat!(
                        env!("CARGO_MANIFEST_DIR"),
                        "/tests/fixtures/python_with_speech.py"
                    )),
                    directory.path().join("speech-cache"),
                ),
            )),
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
    assert!(a.1["engine"].as_str().unwrap().contains("scheduler=sm2"));
    assert!(a.1["card"]["memory_state"].is_null());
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
    let mut successful = 0;
    for attempt in 0..54 {
        let (status, queue) = call(
            &app.router,
            "GET",
            "/v1/learners/alice/queue",
            Value::Null,
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let next = queue["items"].as_array().unwrap().first();
        if attempt >= 30 && next.is_none() {
            break;
        }
        let next = next.unwrap_or_else(|| panic!("Native session ended after {attempt} failures"));
        let id = next["card"]["id"].as_str().unwrap();
        seen.insert(id.to_owned());
        let result = answer(
            &app.router,
            id,
            if attempt < 30 { "again" } else { "good" },
            &format!("review-{attempt}"),
        )
        .await;
        assert!(result["engine"].as_str().unwrap().contains("scheduler=sm2"));
        assert!(result["card"]["memory_state"].is_null());
        if attempt < 30 {
            assert_eq!(result["card"]["state"], "learning");
        } else {
            successful += 1;
        }
    }
    assert!(successful >= 6);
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

#[tokio::test]
async fn library_is_paginated_independently_from_statistics() {
    let app = App::new().await;
    for i in 0..55 {
        create(&app.router, "alice", &format!("Phrase {i}")).await;
    }
    let (status, first) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/phrases?limit=50",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["items"].as_array().unwrap().len(), 50);
    let (status, second) = call(
        &app.router,
        "GET",
        &format!(
            "/v1/learners/alice/phrases?limit=50&before={}",
            first["next_cursor"].as_str().unwrap()
        ),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(second["items"].as_array().unwrap().len(), 5);
    assert!(second["next_cursor"].is_null());
    let (_, dashboard) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/dashboard",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(dashboard["phrases"], 55);
    assert!(dashboard.get("items").is_none());
    for query in ["limit=0", "limit=101", "before=-1", "before=oops"] {
        let (status, _) = call(
            &app.router,
            "GET",
            &format!("/v1/learners/alice/phrases?{query}"),
            Value::Null,
            None,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{query}");
    }
    app.close().await;
}

#[tokio::test]
async fn openapi_describes_all_existing_operations_and_their_client_contracts() {
    let app = App::new().await;
    let (status, doc) = call(&app.router, "GET", "/openapi.json", Value::Null, None).await;
    assert_eq!(status, StatusCode::OK);
    let paths = doc["paths"].as_object().unwrap();
    let operations = [
        ("/v1/backups", "get"),
        ("/v1/backups", "post"),
        ("/v1/backups/{id}", "get"),
        ("/v1/backups/{id}/restore", "post"),
        ("/v1/learners/{learner}/reviews/undo", "post"),
        ("/v1/learners/{learner}/collection", "get"),
        ("/v1/learners/{learner}/collection", "post"),
        ("/v1/learners/{learner}/notes/{id}", "patch"),
        ("/v1/learners/{learner}/notes/{id}", "delete"),
        ("/v1/learners/{learner}/cards/{id}/suspension", "patch"),
        ("/v1/speech/voices", "get"),
        ("/v1/speech/preview", "post"),
        ("/v1/learners/{learner}/decks/{id}/speech", "patch"),
        ("/v1/learners/{learner}/notes/{id}/audio", "post"),
        ("/v1/engine", "get"),
        ("/v1/learners/{learner}/dashboard", "get"),
        ("/v1/learners/{learner}/statistics", "get"),
        ("/v1/learners/{learner}/playlist", "get"),
        ("/v1/learners/{learner}/playlist/query", "post"),
        ("/v1/learners/{learner}/audio-library", "get"),
        ("/v1/learners/{learner}/audio-library", "patch"),
        ("/v1/learners/{learner}/audio-library/query", "post"),
        ("/v1/learners/{learner}/audio-library/upload", "post"),
        ("/v1/learners/{learner}/audio-library/{id}", "patch"),
        ("/v1/learners/{learner}/audio-library/{id}", "delete"),
        ("/v1/learners/{learner}/audio-library/{id}/audio", "get"),
        ("/v1/learners/{learner}/audio-library/{id}/progress", "post"),
        ("/v1/learners/{learner}/playlist", "patch"),
        ("/v1/learners/{learner}/playlist/{id}/progress", "post"),
        ("/v1/learners/{learner}/decks", "get"),
        ("/v1/learners/{learner}/decks", "post"),
        ("/v1/learners/{learner}/decks/{id}", "delete"),
        ("/v1/learners/{learner}/phrases", "get"),
        ("/v1/learners/{learner}/phrases", "post"),
        ("/v1/learners/{learner}/phrases/check", "post"),
        ("/v1/learners/{learner}/phrases/upload", "post"),
        ("/v1/learners/{learner}/queue", "get"),
        ("/v1/learners/{learner}/examples", "post"),
        ("/v1/learners/{learner}/cards/{id}", "get"),
        ("/v1/learners/{learner}/cards/{id}/preview", "post"),
        ("/v1/learners/{learner}/cards/{id}/reviews", "post"),
        ("/v1/learners/{learner}/cards/{id}/reviews", "get"),
        ("/v1/learners/{learner}/cards/{id}/deck", "patch"),
        ("/v1/learners/{learner}/notes/{id}", "get"),
        ("/v1/learners/{learner}/notes/{id}/audio", "get"),
    ];
    for (path, method) in operations {
        let operation = &paths[path][method];
        assert!(operation.is_object(), "Missing {method} {path}");
        assert_eq!(operation["security"], json!([{"bearer":[]}]));
        assert!(
            operation["responses"]["401"]["content"]["application/json"]["schema"].is_object(),
            "Missing auth error schema: {method} {path}"
        );
        for parameter in operation["parameters"].as_array().into_iter().flatten() {
            if parameter["in"] == "path" {
                assert_eq!(parameter["required"], true);
            }
        }
    }
    let reviews = &paths["/v1/learners/{learner}/cards/{id}/reviews"]["post"];
    assert!(
        reviews["parameters"]
            .as_array()
            .unwrap()
            .iter()
            .any(|param| param["name"] == "Idempotency-Key"
                && param["in"] == "header"
                && param["required"] == true)
    );
    assert_eq!(
        reviews["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/ReviewInput"
    );
    assert_eq!(
        paths["/v1/learners/{learner}/phrases"]["get"]["responses"]["200"]["content"]["application/json"]
            ["schema"]["$ref"],
        "#/components/schemas/PhrasePage"
    );
    assert_eq!(
        paths["/v1/learners/{learner}/examples"]["post"]["responses"]["200"]["content"]["application/json"]
            ["schema"]["$ref"],
        "#/components/schemas/ExamplesResult"
    );
    assert!(
        doc["components"]["schemas"]["Dashboard"]["properties"]
            .get("items")
            .is_none()
    );
    assert_eq!(
        doc["components"]["schemas"]["Card"]["properties"]["id"]["type"],
        "string"
    );
    let (status, result) = call(
        &app.router,
        "POST",
        "/v1/learners/alice/examples",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let _: mnemo::models::ExamplesResult = serde_json::from_value(result).unwrap();
    app.close().await;
}

#[tokio::test]
async fn known_ids_and_review_tokens_do_not_cross_profile_boundaries() {
    let app = App::new().await;
    let phrase = create(&app.router, "alice", "Private phrase").await;
    let card = phrase["card"]["id"].as_str().unwrap();
    let note = phrase["note"]["id"].as_str().unwrap();
    let (_, preview) = call(
        &app.router,
        "POST",
        &format!("/v1/learners/alice/cards/{card}/preview"),
        Value::Null,
        None,
    )
    .await;
    for (method, path, body) in [
        ("GET", format!("cards/{card}"), Value::Null),
        ("GET", format!("cards/{card}/reviews"), Value::Null),
        ("POST", format!("cards/{card}/preview"), Value::Null),
        ("GET", format!("notes/{note}"), Value::Null),
        ("GET", format!("notes/{note}/audio"), Value::Null),
        (
            "PATCH",
            format!("cards/{card}/deck"),
            json!({"deck_id":phrase["card"]["deck_id"]}),
        ),
        (
            "POST",
            format!("cards/{card}/reviews"),
            json!({"rating":"again","expected_version":0,"review_token":preview["review_token"]}),
        ),
    ] {
        let (status, error) = call(
            &app.router,
            method,
            &format!("/v1/learners/bob/{path}"),
            body,
            Some("borrowed-token"),
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{method} {path}: {error}");
        assert_eq!(error["error"]["code"], "not_found");
    }
    let (_, unchanged) = call(
        &app.router,
        "GET",
        &format!("/v1/learners/alice/cards/{card}"),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(unchanged["version"], 0);
    app.close().await;
}

#[tokio::test]
async fn concurrent_distinct_operations_cannot_answer_the_same_version_twice() {
    let app = App::new().await;
    let phrase = create(&app.router, "alice", "One answer per version").await;
    let card = phrase["card"]["id"].as_str().unwrap();
    let (_, preview) = call(
        &app.router,
        "POST",
        &format!("/v1/learners/alice/cards/{card}/preview"),
        Value::Null,
        None,
    )
    .await;
    let path = format!("/v1/learners/alice/cards/{card}/reviews");
    let body =
        json!({"rating":"again","expected_version":0,"review_token":preview["review_token"]});
    let (first, second) = tokio::join!(
        call(
            &app.router,
            "POST",
            &path,
            body.clone(),
            Some("attempt-one")
        ),
        call(&app.router, "POST", &path, body, Some("attempt-two"))
    );
    let mut statuses = [first.0.as_u16(), second.0.as_u16()];
    statuses.sort();
    assert_eq!(statuses, [200, 409]);
    let (_, history) = call(&app.router, "GET", &path, Value::Null, None).await;
    assert_eq!(history["items"].as_array().unwrap().len(), 1);
    app.close().await;
}

#[tokio::test]
async fn local_browser_rejects_remote_peers_cross_origins_and_missing_client_header() {
    let app = App::new().await;
    for (peer, origin, site, client, expected) in [
        (
            "127.0.0.1:12345",
            Some("http://localhost:3000"),
            "same-origin",
            true,
            200,
        ),
        (
            "192.0.2.1:12345",
            Some("http://localhost:3000"),
            "same-origin",
            true,
            403,
        ),
        (
            "127.0.0.1:12345",
            Some("http://evil.example"),
            "cross-site",
            true,
            403,
        ),
        (
            "127.0.0.1:12345",
            Some("http://localhost:4000"),
            "same-origin",
            true,
            403,
        ),
        (
            "127.0.0.1:12345",
            Some("http://localhost:3000"),
            "cross-site",
            true,
            403,
        ),
        ("127.0.0.1:12345", None, "none", false, 403),
    ] {
        let mut request = Request::builder()
            .uri("/web-api/learners/alice/dashboard")
            .header("host", "localhost:3000")
            .header("sec-fetch-site", site)
            .extension(ConnectInfo(peer.parse::<SocketAddr>().unwrap()));
        if let Some(origin) = origin {
            request = request.header("origin", origin);
        }
        if client {
            request = request.header("x-mnemo-client", "web");
        }
        let response = app
            .router
            .clone()
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(
            response.status().as_u16(),
            expected,
            "peer={peer} origin={origin:?} site={site} client={client}"
        );
    }
    app.close().await;
}

#[tokio::test]
async fn container_browser_access_keeps_host_origin_and_client_checks() {
    let app = App::new().await;
    let router = router(
        AppState::new(app.engine.clone(), KEY)
            .unwrap()
            .with_container_browser_access(),
    );
    for (host, origin, client, expected) in [
        ("localhost:3000", "http://localhost:3000", true, 200),
        ("127.0.0.1:3212", "http://127.0.0.1:3212", true, 200),
        ("evil.example", "http://evil.example", true, 403),
        ("localhost:3000", "http://evil.example", true, 403),
        ("localhost:3000", "http://localhost:3000", false, 403),
    ] {
        let mut request = Request::builder()
            .uri("/web-api/learners/alice/dashboard")
            .header("host", host)
            .header("origin", origin)
            .header("sec-fetch-site", "same-origin")
            .extension(ConnectInfo(
                "172.18.0.1:12345".parse::<SocketAddr>().unwrap(),
            ));
        if client {
            request = request.header("x-mnemo-client", "web");
        }
        let response = router
            .clone()
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(
            response.status().as_u16(),
            expected,
            "host={host} origin={origin} client={client}"
        );
    }
    app.close().await;
}

#[tokio::test]
async fn generated_audio_is_native_media_and_regeneration_preserves_progress() {
    let app = App::new().await;
    let (status, phrase)=call(&app.router,"POST","/v1/learners/alice/phrases",json!({"question":"Generated phrase","answer":"Frase gerada","speech":{"voice":"en-US-AvaNeural","rate":-15}}),None).await;
    assert_eq!(status, StatusCode::CREATED, "{phrase}");
    let card = phrase["card"]["id"].as_str().unwrap();
    let note = phrase["note"]["id"].as_str().unwrap();
    let path = format!("/v1/learners/alice/notes/{note}/audio");
    async fn media(app: &Router, path: &str) -> Vec<u8> {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(path)
                    .header("authorization", format!("Bearer {KEY}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["content-type"], "audio/mpeg");
        to_bytes(response.into_body(), 1024 * 1024)
            .await
            .unwrap()
            .to_vec()
    }
    let initial = media(&app.router, &path).await;
    answer(&app.router, card, "again", "before-regenerate").await;
    let (status, replaced) = call(
        &app.router,
        "POST",
        &path,
        json!({"voice":"en-GB-SoniaNeural","rate":0}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{replaced}");
    assert_ne!(initial, media(&app.router, &path).await);
    let (_, current) = call(
        &app.router,
        "GET",
        &format!("/v1/learners/alice/cards/{card}"),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(current["version"], 1);
    let (status, _) = call(
        &app.router,
        "POST",
        &format!("/v1/learners/bob/notes/{note}/audio"),
        json!({"voice":"en-US-AvaNeural"}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    app.close().await;
}

#[tokio::test]
async fn speech_failure_is_retryable_without_partial_notes_and_duplicates_are_checked_first() {
    let app = App::new().await;
    let body = json!({"question":"Speech unavailable please","answer":"Resposta","speech":{"voice":"en-US-AvaNeural"}});
    let (status, error) = call(
        &app.router,
        "POST",
        "/v1/learners/alice/phrases",
        body,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{error}");
    assert_eq!(error["error"]["code"], "speech_unavailable");
    let (_, dashboard) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/dashboard",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(dashboard["phrases"], 0);
    create(&app.router, "alice", "Speech unavailable please").await;
    let (status,error)=call(&app.router,"POST","/v1/learners/alice/phrases",json!({"question":"Speech unavailable please","answer":"Resposta","speech":{"voice":"en-US-AvaNeural"}}),None).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(error["error"]["code"], "duplicate_phrase");
    app.close().await;
}

#[tokio::test]
async fn slow_speech_does_not_block_native_review_actor() {
    let app = App::new().await;
    let phrase = create(&app.router, "alice", "A card to review").await;
    let router = app.router.clone();
    let request = tokio::spawn(async move {
        call(&router,"POST","/v1/learners/alice/phrases",json!({"question":"Slow speech test","answer":"Resposta","speech":{"voice":"en-US-AvaNeural"}}),None).await
    });
    let cache = app._directory.path().join("speech-cache");
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while !cache.join("paused").exists() {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("Speech did not reach the fixture barrier");
    let review = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        answer(
            &app.router,
            phrase["card"]["id"].as_str().unwrap(),
            "again",
            "during-synthesis",
        ),
    )
    .await
    .expect("Speech blocked the Anki actor");
    assert_eq!(review["version"], 1);
    std::fs::write(cache.join("release"), "").unwrap();
    let (status, response) = request.await.unwrap();
    assert_eq!(status, StatusCode::CREATED, "{response}");
    app.close().await;
}

#[tokio::test]
async fn management_conflicts_suspension_and_native_undo_are_exposed_over_http() {
    let app = App::new().await;
    let phrase = create(&app.router, "alice", "Hello").await;
    let cid = phrase["card"]["id"].as_str().unwrap();
    let nid = phrase["note"]["id"].as_str().unwrap();
    let note_path = format!("/v1/learners/alice/notes/{nid}");
    let (_,edited)=call(&app.router,"PATCH",&note_path,json!({"question":"Goodbye","answer":"Adeus","expected_revision":phrase["note"]["revision"]}),None).await;
    assert_eq!(edited["content"]["question"], "Goodbye");
    let (status,_)=call(&app.router,"PATCH",&note_path,json!({"question":"Stale","answer":"Antiga","expected_revision":phrase["note"]["revision"]}),None).await;
    assert_eq!(status, StatusCode::CONFLICT);
    let suspension = format!("/v1/learners/alice/cards/{cid}/suspension");
    let (status, card) = call(
        &app.router,
        "PATCH",
        &suspension,
        json!({"suspended":true}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(card["suspended"], true);
    let (_, q) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/queue",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(q["counts"]["new"], 0);
    call(
        &app.router,
        "PATCH",
        &suspension,
        json!({"suspended":false}),
        None,
    )
    .await;
    let (_, preview) = call(
        &app.router,
        "POST",
        &format!("/v1/learners/alice/cards/{cid}/preview"),
        Value::Null,
        None,
    )
    .await;
    let (_, answer) = call(
        &app.router,
        "POST",
        &format!("/v1/learners/alice/cards/{cid}/reviews"),
        json!({"rating":"easy","expected_version":0,"review_token":preview["review_token"]}),
        Some("answer"),
    )
    .await;
    let (status, _) = call(
        &app.router,
        "POST",
        "/v1/learners/alice/reviews/undo",
        json!({"review_id":answer["review_id"]}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, undone) = call(
        &app.router,
        "POST",
        "/v1/learners/alice/reviews/undo",
        json!({"review_id":answer["review_id"]}),
        Some("undo"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(undone["card"]["version"], 0);
    let (status, _) = call(
        &app.router,
        "DELETE",
        &note_path,
        json!({"expected_revision":edited["revision"],"confirm":false}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = call(
        &app.router,
        "DELETE",
        &note_path,
        json!({"expected_revision":edited["revision"],"confirm":true}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    app.close().await;
}

#[tokio::test]
async fn backup_download_restore_and_streamed_package_replace_roundtrip() {
    let app = App::new().await;
    let phrase = create(&app.router, "alice", "Original").await;
    let (status, backup) = call(&app.router, "POST", "/v1/backups", Value::Null, None).await;
    assert_eq!(status, StatusCode::CREATED);
    let response = app
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/v1/backups/{}", backup["id"].as_str().unwrap()))
                .header("authorization", format!("Bearer {KEY}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(
        response.headers()["content-disposition"]
            .to_str()
            .unwrap()
            .contains(".tar.gz")
    );
    assert_eq!(response.headers()["content-type"], "application/gzip");
    let archive = to_bytes(response.into_body(), 10 * 1024 * 1024)
        .await
        .unwrap();
    assert_eq!(&archive[..2], b"\x1f\x8b");
    create(&app.router, "alice", "Later").await;
    let restore = format!("/v1/backups/{}/restore", backup["id"].as_str().unwrap());
    let (status, _) = call(
        &app.router,
        "POST",
        &restore,
        json!({"confirm":false}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = call(&app.router, "POST", &restore, json!({"confirm":true}), None).await;
    assert_eq!(status, StatusCode::OK);
    let (_, dashboard) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/dashboard",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(dashboard["phrases"], 1);
    let response = app
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v1/learners/alice/collection")
                .header("authorization", format!("Bearer {KEY}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let package = to_bytes(response.into_body(), 10 * 1024 * 1024)
        .await
        .unwrap();
    assert_eq!(&package[..2], b"PK");
    create(&app.router, "alice", "After export").await;
    let mut multipart=b"--boundary\r\nContent-Disposition: form-data; name=\"confirm\"\r\n\r\ntrue\r\n--boundary\r\nContent-Disposition: form-data; name=\"package\"; filename=\"collection.colpkg\"\r\nContent-Type: application/octet-stream\r\n\r\n".to_vec();
    multipart.extend_from_slice(&package);
    multipart.extend_from_slice(b"\r\n--boundary--\r\n");
    let response = app
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/learners/alice/collection")
                .header("authorization", format!("Bearer {KEY}"))
                .header("content-type", "multipart/form-data; boundary=boundary")
                .body(Body::from(multipart))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let result: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap())
            .unwrap();
    assert_eq!(status, StatusCode::OK, "{result}");
    assert_eq!(result["phrases"], 1);
    let (_, note) = call(
        &app.router,
        "GET",
        &format!(
            "/v1/learners/alice/notes/{}",
            phrase["note"]["id"].as_str().unwrap()
        ),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(note["content"]["question"], "Original");
    app.close().await;
}

#[tokio::test]
async fn delete_deck_requires_confirmation_and_preserves_other_decks() {
    let app = App::new().await;
    create(&app.router, "alice", "Keep this").await;
    let (_, deck) = call(
        &app.router,
        "POST",
        "/v1/learners/alice/decks",
        json!({"name":"Remove this"}),
        None,
    )
    .await;
    assert_eq!(deck["can_delete"], true);
    let id = deck["id"].as_str().unwrap();
    let (_, phrase) = call(
        &app.router,
        "POST",
        "/v1/learners/alice/phrases",
        json!({"question":"Delete this","answer":"Apagar","deck_id":id}),
        None,
    )
    .await;
    let path = format!("/v1/learners/alice/decks/{id}");
    let (status, _) = call(&app.router, "DELETE", &path, json!({"confirm":false}), None).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = call(&app.router, "DELETE", &path, json!({}), None).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, deleted) = call(&app.router, "DELETE", &path, json!({"confirm":true}), None).await;
    assert_eq!(status, StatusCode::OK, "{deleted}");
    assert_eq!(deleted["deleted_cards"], 1);
    assert!(
        deleted["safety_backup"]
            .as_str()
            .unwrap()
            .ends_with(".tar.gz")
    );
    let (status, _) = call(
        &app.router,
        "GET",
        &format!(
            "/v1/learners/alice/cards/{}",
            phrase["card"]["id"].as_str().unwrap()
        ),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (_, dashboard) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/dashboard",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(dashboard["phrases"], 1);
    let geral = &dashboard["decks"][0];
    assert_eq!(geral["can_delete"], false);
    let (status, error) = call(
        &app.router,
        "DELETE",
        &format!("/v1/learners/alice/decks/{}", geral["id"].as_str().unwrap()),
        json!({"confirm":true}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(error["error"]["code"], "protected_deck");
    app.close().await;
}

#[tokio::test]
async fn explanations_are_separate_in_http_content_and_preserved_on_edits() {
    let app = App::new().await;
    let (status, phrase) = call(&app.router, "POST", "/v1/learners/alice/phrases",
        json!({"question":"Far East","answer":"Extremo Oriente","explanation":"Far = longe\nEast = leste"}), None).await;
    assert_eq!(status, StatusCode::CREATED, "{phrase}");
    assert_eq!(phrase["note"]["content"]["answer"], "Extremo Oriente");
    assert_eq!(
        phrase["note"]["content"]["explanation"],
        "Far = longe\nEast = leste"
    );
    let path = format!(
        "/v1/learners/alice/notes/{}",
        phrase["note"]["id"].as_str().unwrap()
    );
    let (status, edited) = call(&app.router, "PATCH", &path,
        json!({"question":"Far East","answer":"No Extremo Oriente","expected_revision":phrase["note"]["revision"]}), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        edited["content"]["explanation"],
        "Far = longe\nEast = leste"
    );
    let (status, cleared) = call(&app.router, "PATCH", &path,
        json!({"question":"Far East","answer":"Extremo Oriente","explanation":"","expected_revision":edited["revision"]}), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cleared["content"]["explanation"], "");
    app.close().await;
}

#[tokio::test]
async fn native_statistics_are_scoped_validated_and_exposed_in_openapi() {
    let app = App::new().await;
    let phrase = create(&app.router, "alice", "Statistics").await;
    answer(
        &app.router,
        phrase["card"]["id"].as_str().unwrap(),
        "easy",
        "stats-review",
    )
    .await;
    let (status, stats) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/statistics?days=30",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{stats}");
    assert_eq!(stats["graphs"]["today"]["answer_count"], 1);
    let (_, other) = call(
        &app.router,
        "GET",
        "/v1/learners/bob/statistics?days=0",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(other["graphs"]["today"]["answer_count"], 0);
    for (query, expected, code) in [
        (
            "days=7",
            StatusCode::UNPROCESSABLE_ENTITY,
            "validation_error",
        ),
        ("days=-1", StatusCode::BAD_REQUEST, "invalid_query"),
        ("days=invalid", StatusCode::BAD_REQUEST, "invalid_query"),
    ] {
        let (status, error) = call(
            &app.router,
            "GET",
            &format!("/v1/learners/alice/statistics?{query}"),
            Value::Null,
            None,
        )
        .await;
        assert_eq!(status, expected, "{query}: {error}");
        assert_eq!(error["error"]["code"], code);
    }
    let (_, doc) = call(&app.router, "GET", "/openapi.json", Value::Null, None).await;
    let operation = &doc["paths"]["/v1/learners/{learner}/statistics"]["get"];
    for status in ["200", "400", "401", "404", "422"] {
        assert!(operation["responses"].get(status).is_some(), "{status}");
    }
    let (status, _) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/statistics?deck_id=999999999999999",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    app.close().await;
}

#[tokio::test]
async fn playlist_http_contract_scopes_progress_and_retries_without_reviewing() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    let app = App::new().await;
    let phrase: Value = app.engine.call("create_phrase", Some("alice"), json!({
        "question":"Listen to this", "answer":"Ouça isto",
        "audio":{"data":STANDARD.encode(include_bytes!("fixtures/speech.mp3")),"content_type":"audio/mpeg"}
    })).await.unwrap();
    let (status, page) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/playlist",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(page["total"], 1);
    assert!(page["duration"].as_f64().unwrap() > 0.0);
    let track = &page["items"][0];
    let (status, remaining) = call(
        &app.router,
        "POST",
        "/v1/learners/alice/playlist/query",
        json!({"goal":1,"limit":10,"exclude_note_ids":[track["note_id"]]}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{remaining}");
    assert_eq!(remaining["items"], json!([]));
    assert_eq!(remaining["total"], 1);
    let (status, _) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/playlist?goal=0",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let path = format!(
        "/v1/learners/alice/playlist/{}/progress",
        track["note_id"].as_str().unwrap()
    );
    let event = json!({"version":track["version"],"event_id":"listening-event","position":0.2,"listened":0.2});
    for _ in 0..2 {
        let (status, body) = call(&app.router, "POST", &path, event.clone(), None).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["listened"], 0.2);
    }
    let (status, _) = call(
        &app.router,
        "POST",
        &path.replace("alice", "bob"),
        event.clone(),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = call(
        &app.router,
        "POST",
        &path,
        json!({"version":track["version"],"event_id":"bad","position":0,"listened":-1}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/playlist?limit=0",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = call(
        &app.router,
        "PATCH",
        "/v1/learners/alice/playlist",
        json!({"action":"remove","note_id":track["note_id"]}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (_, note) = call(
        &app.router,
        "GET",
        &format!(
            "/v1/learners/alice/notes/{}",
            phrase["note"]["id"].as_str().unwrap()
        ),
        Value::Null,
        None,
    )
    .await;
    assert_eq!(note["id"], phrase["note"]["id"]);
    let (_, stats) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/statistics",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(stats["graphs"]["today"]["answer_count"], 0);
    app.close().await;
}

#[tokio::test]
async fn independent_audio_upload_streaming_ranges_and_profile_scope() {
    let app = App::new().await;
    let payload = 11 * 1024 * 1024usize;
    let mut bytes = vec![0u8; 44 + payload];
    bytes[..4].copy_from_slice(b"RIFF");
    bytes[4..8].copy_from_slice(&((36 + payload) as u32).to_le_bytes());
    bytes[8..16].copy_from_slice(b"WAVEfmt ");
    bytes[16..20].copy_from_slice(&16u32.to_le_bytes());
    bytes[20..22].copy_from_slice(&1u16.to_le_bytes());
    bytes[22..24].copy_from_slice(&1u16.to_le_bytes());
    bytes[24..28].copy_from_slice(&8000u32.to_le_bytes());
    bytes[28..32].copy_from_slice(&16000u32.to_le_bytes());
    bytes[32..34].copy_from_slice(&2u16.to_le_bytes());
    bytes[34..36].copy_from_slice(&16u16.to_le_bytes());
    bytes[36..40].copy_from_slice(b"data");
    bytes[40..44].copy_from_slice(&(payload as u32).to_le_bytes());
    let mut multipart = b"--boundary\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"Story.wav\"\r\nContent-Type: audio/wav\r\n\r\n".to_vec();
    multipart.extend_from_slice(&bytes);
    multipart.extend_from_slice(b"\r\n--boundary--\r\n");
    let response = app
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/learners/alice/audio-library/upload")
                .header("authorization", format!("Bearer {KEY}"))
                .header("content-type", "multipart/form-data; boundary=boundary")
                .body(Body::from(multipart.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::CREATED);
    let track: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap())
            .unwrap();
    assert_eq!(track["title"], "Story");
    assert!(track["duration"].as_f64().unwrap() > 600.0);
    let id = track["id"].as_str().unwrap();
    let path = format!("/v1/learners/alice/audio-library/{id}/audio");
    for (range, expected, status) in [
        ("bytes=0-3", b"RIFF".as_slice(), StatusCode::PARTIAL_CONTENT),
        ("bytes=-4", &[0u8; 4], StatusCode::PARTIAL_CONTENT),
        (
            "bytes=999999999-",
            b"".as_slice(),
            StatusCode::RANGE_NOT_SATISFIABLE,
        ),
    ] {
        let response = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(&path)
                    .header("authorization", format!("Bearer {KEY}"))
                    .header("range", range)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), status);
        let data = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
        assert_eq!(data.as_ref(), expected);
    }
    let response = app
        .router
        .clone()
        .oneshot(Request::builder().uri(&path).body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let response = app
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri(path.replace("alice", "bob"))
                .header("authorization", format!("Bearer {KEY}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let duplicate = app
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/learners/alice/audio-library/upload")
                .header("authorization", format!("Bearer {KEY}"))
                .header("content-type", "multipart/form-data; boundary=boundary")
                .body(Body::from(multipart))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(duplicate.status(), StatusCode::CONFLICT);
    let (_, dashboard) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/dashboard",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(dashboard["phrases"], 0);
    let (status, _) = call(
        &app.router,
        "POST",
        &format!("/v1/learners/alice/audio-library/{id}/progress"),
        json!({"version":track["version"],"event_id":"audio-event","position":1,"listened":1}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (_, page) = call(
        &app.router,
        "GET",
        "/v1/learners/alice/audio-library?goal=10",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(page["listened"].as_f64(), Some(1.0));
    let (status, updated) = call(
        &app.router,
        "PATCH",
        &format!("/v1/learners/alice/audio-library/{id}"),
        json!({"title":"Story","transcript":"One day.\nA second paragraph."}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["transcript"], "One day.\nA second paragraph.");
    assert_eq!(updated["listened"].as_f64(), Some(1.0));
    assert_eq!(updated["version"], track["version"]);
    let (_, preserved) = call(
        &app.router,
        "PATCH",
        &format!("/v1/learners/alice/audio-library/{id}"),
        json!({"title":"Renamed"}),
        None,
    )
    .await;
    assert_eq!(preserved["transcript"], updated["transcript"]);
    let (status, _) = call(
        &app.router,
        "DELETE",
        &format!("/v1/learners/alice/audio-library/{id}"),
        json!({"confirm":false}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = call(
        &app.router,
        "DELETE",
        &format!("/v1/learners/alice/audio-library/{id}"),
        json!({"confirm":true}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    app.close().await;
}
