use std::{path::PathBuf, process::Stdio, time::Duration};

use axum::http::StatusCode;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{mpsc, oneshot},
};

use crate::error::ApiError;

#[derive(Clone)]
pub struct Engine {
    sender: mpsc::Sender<Call>,
}

struct Call {
    operation: String,
    learner: Option<String>,
    args: Value,
    result: oneshot::Sender<Result<Value, ApiError>>,
}

struct Worker {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    sequence: u64,
}

impl Worker {
    fn spawn(
        data: &PathBuf,
        python: &PathBuf,
        script: &PathBuf,
        backups: &PathBuf,
    ) -> Result<Self, ApiError> {
        let mut child = Command::new(python)
            .arg("-u")
            .arg(script)
            .env("MNEMO_DATA_DIR", data)
            .env("MNEMO_BACKUP_DIR", backups)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true)
            .spawn()
            .map_err(ApiError::internal)?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| ApiError::internal("Worker stdin unavailable"))?;
        let stdout = BufReader::new(
            child
                .stdout
                .take()
                .ok_or_else(|| ApiError::internal("Worker stdout unavailable"))?,
        );
        Ok(Self {
            child,
            stdin,
            stdout,
            sequence: 0,
        })
    }

    async fn stop(&mut self) {
        // Wait for process exit and release of the collection lock before restarting.
        let _ = self.child.kill().await;
    }

    async fn exchange(&mut self, call: &Call) -> Result<Value, ApiError> {
        self.sequence += 1;
        let mut request=serde_json::to_vec(&json!({"id":self.sequence,"operation":call.operation,"learner":call.learner,"args":call.args})).map_err(ApiError::internal)?;
        request.push(b'\n');
        self.stdin
            .write_all(&request)
            .await
            .map_err(ApiError::internal)?;
        self.stdin.flush().await.map_err(ApiError::internal)?;
        let mut response = String::new();
        let read = self
            .stdout
            .read_line(&mut response)
            .await
            .map_err(ApiError::internal)?;
        if read == 0 || read > 16 * 1024 * 1024 {
            return Err(ApiError::internal("Invalid Anki worker response"));
        }
        let response: Value = serde_json::from_str(&response).map_err(ApiError::internal)?;
        if response["id"] != self.sequence {
            return Err(ApiError::internal("Anki worker response mismatch"));
        }
        // Domain errors are data; the actor can continue using this worker.
        Ok(response)
    }
}

impl Engine {
    pub fn start(data: PathBuf, python: PathBuf) -> Self {
        let backups = data.join("backups");
        Self::start_with_backup_dir(data, python, backups)
    }

    pub fn start_with_backup_dir(data: PathBuf, python: PathBuf, backups: PathBuf) -> Self {
        Self::start_worker(
            data,
            python,
            PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/backend/worker.py")),
            Duration::from_secs(30),
            backups,
        )
    }

    fn start_worker(
        data: PathBuf,
        python: PathBuf,
        script: PathBuf,
        timeout: Duration,
        backups: PathBuf,
    ) -> Self {
        let (sender, mut receiver) = mpsc::channel::<Call>(8);
        // The actor completes exchanges even if an HTTP caller disconnects.
        // This avoids abandoning a response in the middle of the stdio stream.
        tokio::spawn(async move {
            let mut worker: Option<Worker> = None;
            while let Some(call) = receiver.recv().await {
                if worker.is_none() {
                    match Worker::spawn(&data, &python, &script, &backups) {
                        Ok(started) => worker = Some(started),
                        Err(error) => {
                            let _ = call.result.send(Err(error));
                            continue;
                        }
                    }
                }
                let result = tokio::time::timeout(
                    if [
                        "delete_note",
                        "backup_create",
                        "backup_due",
                        "backup_restore",
                        "export_collection",
                        "import_collection",
                    ]
                    .contains(&call.operation.as_str())
                    {
                        Duration::from_secs(300)
                    } else {
                        timeout
                    },
                    worker.as_mut().unwrap().exchange(&call),
                )
                .await;
                let result =
                    match result {
                        Ok(Ok(value)) => {
                            if let Some(error) = value.get("error") {
                                Err(ApiError::new(
                                    StatusCode::from_u16(
                                        error["status"].as_u64().unwrap_or(500) as u16
                                    )
                                    .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
                                    error["code"].as_str().unwrap_or("backend_error"),
                                    error["message"].as_str().unwrap_or("Anki operation failed"),
                                ))
                            } else {
                                Ok(value["result"].clone())
                            }
                        }
                        Ok(Err(error)) => {
                            if let Some(mut stopped) = worker.take() {
                                stopped.stop().await;
                            }
                            Err(error)
                        }
                        Err(_) => {
                            if let Some(mut stopped) = worker.take() {
                                stopped.stop().await;
                            }
                            Err(ApiError::new(
                                StatusCode::SERVICE_UNAVAILABLE,
                                "backend_timeout",
                                "Anki backend timed out; retry with the same idempotency key",
                            ))
                        }
                    };
                let _ = call.result.send(result);
            }
        });
        Self { sender }
    }

    pub async fn call<T: DeserializeOwned>(
        &self,
        operation: &str,
        learner: Option<&str>,
        args: Value,
    ) -> Result<T, ApiError> {
        let (result, receiver) = oneshot::channel();
        self.sender
            .send(Call {
                operation: operation.into(),
                learner: learner.map(str::to_owned),
                args,
                result,
            })
            .await
            .map_err(|_| ApiError::internal("Anki worker stopped"))?;
        let value = receiver
            .await
            .map_err(|_| ApiError::internal("Anki worker stopped"))??;
        serde_json::from_value(value).map_err(ApiError::internal)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    struct Harness {
        engine: Engine,
        directory: TempDir,
    }

    impl Harness {
        async fn new() -> Self {
            let directory = tempfile::tempdir().unwrap();
            let engine = Engine::start_worker(
                directory.path().into(),
                PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/.venv/bin/python")),
                PathBuf::from(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/tests/fixtures/fault_worker.py"
                )),
                Duration::from_secs(5),
                directory.path().join("backups"),
            );
            let _: Value = engine.call("health", None, json!({})).await.unwrap();
            Self { engine, directory }
        }

        async fn prepare(&self, stage: &str) -> Value {
            let phrase: Value = self
                .engine
                .call(
                    "create_phrase",
                    Some("alice"),
                    json!({"question":"Crash recovery", "answer":"Recuperação"}),
                )
                .await
                .unwrap();
            let preview: Value = self
                .engine
                .call(
                    "preview",
                    Some("alice"),
                    json!({"card_id":phrase["card"]["id"]}),
                )
                .await
                .unwrap();
            std::fs::write(
                self.directory.path().join("fault.json"),
                json!({"stage":stage}).to_string(),
            )
            .unwrap();
            json!({"card_id":phrase["card"]["id"],"rating":"again","expected_version":0,"review_token":preview["review_token"],"key":"lost-response"})
        }

        async fn paused(&self) -> Value {
            tokio::time::timeout(Duration::from_secs(4), async {
                loop {
                    if let Ok(bytes) = std::fs::read(self.directory.path().join("paused.json"))
                        && let Ok(value) = serde_json::from_slice::<Value>(&bytes)
                    {
                        break value;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .expect("Worker did not reach the native commit barrier")
        }

        async fn assert_one_review(&self, args: Value) {
            let result: Value = self
                .engine
                .call("review", Some("alice"), args.clone())
                .await
                .unwrap();
            assert_eq!(result["version"], 1);
            let replay: Value = self
                .engine
                .call("review", Some("alice"), args.clone())
                .await
                .unwrap();
            assert_eq!(replay, result);
            let history: Value = self
                .engine
                .call("history", Some("alice"), json!({"card_id":args["card_id"]}))
                .await
                .unwrap();
            assert_eq!(history["items"].as_array().unwrap().len(), 1);
            assert_eq!(history["items"][0]["id"], result["review_id"]);
            let _: Value = self.engine.call("shutdown", None, json!({})).await.unwrap();
        }
    }

    #[tokio::test]
    async fn killed_worker_before_or_after_native_commit_recovers_without_double_answer() {
        for stage in ["before_commit", "after_commit"] {
            let test = Harness::new().await;
            let args = test.prepare(stage).await;
            let engine = test.engine.clone();
            let first_args = args.clone();
            let request = tokio::spawn(async move {
                engine
                    .call::<Value>("review", Some("alice"), first_args)
                    .await
            });
            let paused = test.paused().await;
            assert!(
                std::process::Command::new("kill")
                    .args(["-KILL", &paused["pid"].to_string()])
                    .status()
                    .unwrap()
                    .success()
            );
            assert!(request.await.unwrap().is_err());
            test.assert_one_review(args).await;
        }
    }

    #[tokio::test]
    async fn timed_out_worker_releases_collection_before_retry() {
        let test = Harness::new().await;
        let args = test.prepare("after_commit").await;
        let error = test
            .engine
            .call::<Value>("review", Some("alice"), args.clone())
            .await
            .unwrap_err();
        assert!(format!("{error:?}").contains("backend_timeout"));
        test.assert_one_review(args).await;
    }

    #[tokio::test]
    async fn disconnected_http_client_does_not_abandon_worker_response() {
        use tokio::io::AsyncWriteExt;
        let test = Harness::new().await;
        let args = test.prepare("after_commit").await;
        let key = "process-test-key-with-at-least-32-characters";
        let app = crate::router(crate::AppState::new(test.engine.clone(), key).unwrap());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut socket = tokio::net::TcpStream::connect(listener.local_addr().unwrap())
            .await
            .unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let body = json!({"rating":args["rating"],"expected_version":args["expected_version"],"review_token":args["review_token"]}).to_string();
        socket.write_all(format!("POST /v1/learners/alice/cards/{}/reviews HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {key}\r\nIdempotency-Key: lost-response\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", args["card_id"].as_str().unwrap(), body.len()).as_bytes()).await.unwrap();
        test.paused().await;
        drop(socket);
        std::fs::write(test.directory.path().join("release"), "").unwrap();
        // This new call must consume its own response, after the disconnected caller's.
        let health: Value = test.engine.call("health", None, json!({})).await.unwrap();
        assert_eq!(health["status"], "ready");
        test.assert_one_review(args).await;
        server.abort();
    }
}
