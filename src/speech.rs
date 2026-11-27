//! Network synthesis runs outside the serialized Anki actor.
use crate::error::ApiError;
use axum::http::StatusCode;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::{path::PathBuf, process::Stdio, sync::Arc, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command, sync::Semaphore};

#[derive(Clone)]
pub struct Speech {
    python: PathBuf,
    cache: PathBuf,
    permits: Arc<Semaphore>,
}

impl Speech {
    pub fn new(python: PathBuf, cache: PathBuf) -> Self {
        Self {
            python,
            cache,
            permits: Arc::new(Semaphore::new(2)),
        }
    }

    pub async fn call<T: DeserializeOwned>(
        &self,
        operation: &str,
        args: Value,
    ) -> Result<T, ApiError> {
        let _permit = tokio::time::timeout(Duration::from_secs(2), self.permits.acquire())
            .await
            .map_err(|_| {
                ApiError::new(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "speech_busy",
                    "Speech generation busy; retry shortly",
                )
            })?
            .map_err(ApiError::internal)?;
        let mut child = Command::new(&self.python)
            .arg("-u")
            .arg(concat!(env!("CARGO_MANIFEST_DIR"), "/backend/speech.py"))
            .env("MNEMO_SPEECH_CACHE", &self.cache)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true)
            .spawn()
            .map_err(ApiError::internal)?;
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| ApiError::internal("Speech stdin unavailable"))?;
        stdin
            .write_all(
                &serde_json::to_vec(&json!({"operation":operation,"args":args}))
                    .map_err(ApiError::internal)?,
            )
            .await
            .map_err(ApiError::internal)?;
        drop(stdin);
        let output = tokio::time::timeout(Duration::from_secs(45), child.wait_with_output())
            .await
            .map_err(|_| {
                ApiError::new(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "speech_unavailable",
                    "Speech generation timed out",
                )
            })?
            .map_err(ApiError::internal)?;
        if !output.status.success() || output.stdout.len() > 16 * 1024 * 1024 {
            return Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "speech_unavailable",
                "Speech provider unavailable",
            ));
        }
        let response: Value = serde_json::from_slice(&output.stdout).map_err(ApiError::internal)?;
        if let Some(error) = response.get("error") {
            return Err(ApiError::new(
                StatusCode::from_u16(error["status"].as_u64().unwrap_or(503) as u16)
                    .unwrap_or(StatusCode::SERVICE_UNAVAILABLE),
                error["code"].as_str().unwrap_or("speech_unavailable"),
                error["message"]
                    .as_str()
                    .unwrap_or("Speech generation failed"),
            ));
        }
        serde_json::from_value(response["result"].clone()).map_err(ApiError::internal)
    }
}
