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
    _child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    sequence: u64,
}

impl Worker {
    fn spawn(data: &PathBuf, python: &PathBuf) -> Result<Self, ApiError> {
        let mut child = Command::new(python)
            .arg("-u")
            .arg(concat!(env!("CARGO_MANIFEST_DIR"), "/backend/worker.py"))
            .env("MNEMO_DATA_DIR", data)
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
            _child: child,
            stdin,
            stdout,
            sequence: 0,
        })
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
        let (sender, mut receiver) = mpsc::channel::<Call>(8);
        // The actor completes exchanges even if an HTTP caller disconnects.
        // This avoids abandoning a response in the middle of the stdio stream.
        tokio::spawn(async move {
            let mut worker: Option<Worker> = None;
            while let Some(call) = receiver.recv().await {
                if worker.is_none() {
                    match Worker::spawn(&data, &python) {
                        Ok(started) => worker = Some(started),
                        Err(error) => {
                            let _ = call.result.send(Err(error));
                            continue;
                        }
                    }
                }
                let result = tokio::time::timeout(
                    Duration::from_secs(30),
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
                            worker = None;
                            Err(error)
                        }
                        Err(_) => {
                            worker = None;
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
