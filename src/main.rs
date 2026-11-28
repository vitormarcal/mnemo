use mnemo::{AppState, engine::Engine, models::EngineInfo, router};
use serde_json::json;
use std::{env, net::SocketAddr, path::PathBuf};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "mnemo=info,tower_http=info".into()),
        )
        .init();
    let key = env::var("MNEMO_API_KEY").map_err(|_| "MNEMO_API_KEY is required")?;
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let data = env::var_os("MNEMO_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join("data"));
    let python = env::var_os("MNEMO_PYTHON")
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join(".venv/bin/python"));
    let speech = mnemo::speech::Speech::new(python.clone(), data.join("speech-cache"));
    let backups = env::var_os("MNEMO_BACKUP_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| data.join("backups"));
    let engine = Engine::start_with_backup_dir(data, python, backups);
    let mut state = AppState::new(engine.clone(), &key)?.with_speech(speech);
    let container_web: bool = env::var("MNEMO_WEB_ALLOW_NON_LOOPBACK")
        .unwrap_or_else(|_| "false".into())
        .parse()
        .map_err(|_| "MNEMO_WEB_ALLOW_NON_LOOPBACK must be true or false")?;
    if container_web {
        state = state.with_container_browser_access();
    }
    let ready: EngineInfo = engine
        .call("health", None, json!({}))
        .await
        .map_err(|e| format!("Anki backend failed to start: {e:?}"))?;
    let backup_engine = engine.clone();
    let backup_task = tokio::spawn(async move {
        loop {
            if let Err(error) = backup_engine
                .call::<serde_json::Value>("backup_due", None, json!({}))
                .await
            {
                tracing::error!(?error, "Automatic backup failed");
            }
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        }
    });
    let bind: SocketAddr = env::var("MNEMO_BIND")
        .unwrap_or_else(|_| "127.0.0.1:3000".into())
        .parse()?;
    let listener = tokio::net::TcpListener::bind(bind).await?;
    tracing::info!(address=%listener.local_addr()?,engine=%ready.engine,"Mnemo listening");
    axum::serve(
        listener,
        router(state).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown())
    .await?;
    backup_task.abort();
    let _ = engine
        .call::<serde_json::Value>("shutdown", None, json!({}))
        .await;
    Ok(())
}

async fn shutdown() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {_=ctrl_c=>{},_=terminate=>{}}
}
