use crate::{
    AppState,
    api::{ApiJson, ApiPath, ApiQuery},
    error::ApiError,
    models::ListeningProgress,
};
use axum::{
    Json,
    body::Body,
    extract::{Multipart, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use utoipa::ToSchema;

pub const MAX_UPLOAD: usize = 100 * 1024 * 1024;
#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct AudioTrack {
    pub transcript: String,
    pub transcript_version: String,
    pub image: String,
    pub id: String,
    pub title: String,
    pub description: String,
    pub version: String,
    pub duration: Option<f64>,
    pub position: f64,
    pub listened: f64,
    pub plays: u32,
}
#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct AudioPage {
    pub items: Vec<AudioTrack>,
    pub next_offset: Option<u32>,
    pub total: usize,
    pub excluded: usize,
    pub duration: f64,
    pub unknown_duration: usize,
    pub listened: f64,
    pub resume_audio_id: Option<String>,
}
#[derive(Debug, Deserialize, ToSchema)]
pub struct AudioQuery {
    pub sort: Option<String>,
    pub goal: Option<u64>,
    pub offset: Option<u32>,
    pub limit: Option<u32>,
}
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AudioPageRequest {
    pub sort: Option<String>,
    pub goal: u64,
    pub limit: Option<u32>,
    #[serde(default)]
    pub exclude_audio_ids: Vec<String>,
}
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AudioEdit {
    pub action: String,
    pub audio_id: Option<String>,
    pub before_audio_id: Option<String>,
    pub after_audio_id: Option<String>,
}
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AudioDetails {
    pub transcript: Option<String>,
    pub title: String,
    #[serde(default)]
    pub description: String,
}
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ConfirmDelete {
    pub confirm: bool,
}
#[derive(ToSchema)]
#[allow(dead_code)]
pub struct AudioUpload {
    #[schema(value_type=String, format=Binary)]
    audio: String,
    title: Option<String>,
    description: Option<String>,
    transcript: Option<String>,
    image: Option<String>,
}
fn limit(value: Option<u32>) -> Result<u32, ApiError> {
    let value = value.unwrap_or(10);
    if !(1..=100).contains(&value) {
        return Err(ApiError::validation("limit must be between 1 and 100"));
    }
    Ok(value)
}
#[utoipa::path(get,path="/v1/learners/{learner}/audio-library",params(("learner"=String,Path),("goal"=Option<u64>,Query),("sort"=Option<String>,Query),("offset"=Option<u32>,Query),("limit"=Option<u32>,Query)),responses((status=200,body=AudioPage),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn list(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiQuery(query): ApiQuery<AudioQuery>,
) -> Result<Json<AudioPage>, ApiError> {
    Ok(Json(state.engine.call("audio_library",Some(&learner),json!({"goal":query.goal,"sort":query.sort,"offset":query.offset.unwrap_or(0),"limit":limit(query.limit)?})).await?))
}
#[utoipa::path(post,path="/v1/learners/{learner}/audio-library/query",params(("learner"=String,Path)),request_body=AudioPageRequest,responses((status=200,body=AudioPage),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn page(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiJson(input): ApiJson<AudioPageRequest>,
) -> Result<Json<AudioPage>, ApiError> {
    Ok(Json(state.engine.call("audio_library",Some(&learner),json!({"goal":input.goal,"limit":limit(input.limit)?,"exclude_note_ids":input.exclude_audio_ids,"sort":input.sort})).await?))
}
#[utoipa::path(patch,path="/v1/learners/{learner}/audio-library",params(("learner"=String,Path)),request_body=AudioEdit,responses((status=200,description="Audio queue saved"),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn edit(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiJson(input): ApiJson<AudioEdit>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(state.engine.call("audio_library_edit",Some(&learner),json!({"action":input.action,"note_id":input.audio_id,"before_note_id":input.before_audio_id,"after_note_id":input.after_audio_id})).await?))
}
#[utoipa::path(patch,path="/v1/learners/{learner}/audio-library/{id}",params(("learner"=String,Path),("id"=String,Path)),request_body=AudioDetails,responses((status=200,body=AudioTrack),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn update(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    ApiJson(input): ApiJson<AudioDetails>,
) -> Result<Json<AudioTrack>, ApiError> {
    Ok(Json(
        state
            .engine
            .call(
                "audio_library_update",
                Some(&learner),
                json!({"audio_id":id,"title":input.title,"description":input.description,"transcript":input.transcript}),
            )
            .await?,
    ))
}
#[utoipa::path(delete,path="/v1/learners/{learner}/audio-library/{id}",params(("learner"=String,Path),("id"=String,Path)),request_body=ConfirmDelete,responses((status=200,description="Audio file deleted"),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn delete(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    ApiJson(input): ApiJson<ConfirmDelete>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        state
            .engine
            .call(
                "audio_library_delete",
                Some(&learner),
                json!({"audio_id":id,"confirm":input.confirm}),
            )
            .await?,
    ))
}
#[utoipa::path(post,path="/v1/learners/{learner}/audio-library/{id}/progress",params(("learner"=String,Path),("id"=String,Path)),request_body=ListeningProgress,responses((status=200,description="Listening progress saved"),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn progress(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    ApiJson(input): ApiJson<ListeningProgress>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(state.engine.call("audio_library_progress",Some(&learner),json!({"note_id":id,"version":input.version,"event_id":input.event_id,"position":input.position,"listened":input.listened,"completed":input.completed,"duration":input.duration})).await?))
}
#[utoipa::path(post,path="/v1/learners/{learner}/audio-library/upload",params(("learner"=String,Path)),request_body(content=AudioUpload,content_type="multipart/form-data"),responses((status=201,body=AudioTrack),(status=401,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=413,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn upload(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    mut multipart: Multipart,
) -> Result<impl IntoResponse, ApiError> {
    let temporary = tempfile::NamedTempFile::new().map_err(ApiError::internal)?;
    let mut output = tokio::fs::File::from_std(temporary.reopen().map_err(ApiError::internal)?);
    let mut size = 0usize;
    let mut header = Vec::new();
    let mut filename = String::new();
    let mut title = None;
    let mut description = String::new();
    let mut transcript = String::new();
    let mut image = String::new();
    let mut seen = std::collections::HashSet::new();
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::new(e.status(), "invalid_multipart", e.body_text()))?
    {
        let name = field.name().unwrap_or("").to_string();
        if !seen.insert(name.clone()) {
            return Err(ApiError::validation("Duplicate form field"));
        }
        match name.as_str() {
            "audio" => {
                filename = field.file_name().unwrap_or("Áudio").to_owned();
                while let Some(chunk) = field
                    .chunk()
                    .await
                    .map_err(|e| ApiError::new(e.status(), "invalid_multipart", e.body_text()))?
                {
                    size += chunk.len();
                    if size > MAX_UPLOAD {
                        return Err(ApiError::new(
                            StatusCode::PAYLOAD_TOO_LARGE,
                            "audio_too_large",
                            "Audio must not exceed 100 MiB",
                        ));
                    }
                    if header.len() < 64 {
                        header.extend_from_slice(&chunk[..chunk.len().min(64 - header.len())]);
                    }
                    output.write_all(&chunk).await.map_err(ApiError::internal)?;
                }
            }
            "title" | "description" | "transcript" | "image" => {
                let mut bytes = Vec::new();
                while let Some(chunk) = field
                    .chunk()
                    .await
                    .map_err(|e| ApiError::new(e.status(), "invalid_multipart", e.body_text()))?
                {
                    let maximum = match name.as_str() {
                        "transcript" => 800000,
                        "image" => 7_000_000,
                        _ => 4000,
                    };
                    if bytes.len() + chunk.len() > maximum {
                        return Err(ApiError::validation("Audio details too long"));
                    }
                    bytes.extend_from_slice(&chunk);
                }
                let value = String::from_utf8(bytes)
                    .map_err(|_| ApiError::validation("Invalid audio details"))?;
                if name == "title" {
                    title = Some(value);
                } else if name == "transcript" {
                    transcript = value;
                } else if name == "image" {
                    image = value;
                } else {
                    description = value;
                }
            }
            _ => return Err(ApiError::validation("Unknown form field")),
        }
    }
    if size == 0 {
        return Err(ApiError::validation("An audio file is required"));
    }
    let mime = crate::api::audio_type(&header)?;
    output.flush().await.map_err(ApiError::internal)?;
    let default_name = filename.rsplit(['/', '\\']).next().unwrap_or("Áudio");
    let default_title = default_name
        .rsplit_once('.')
        .map(|(stem, _)| stem)
        .unwrap_or(default_name);
    let title = title
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| default_title.chars().take(200).collect());
    let result: AudioTrack=state.engine.call("audio_library_upload",Some(&learner),json!({"path":temporary.path(),"content_type":mime,"title":title,"description":description,"transcript":transcript,"image":image})).await?;
    Ok((StatusCode::CREATED, Json(result)))
}
#[utoipa::path(get,path="/v1/learners/{learner}/audio-library/{id}",params(("learner"=String,Path),("id"=String,Path)),responses((status=200,body=AudioTrack),(status=404,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn item(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
) -> Result<Json<AudioTrack>, ApiError> {
    Ok(Json(
        state
            .engine
            .call(
                "audio_library_item",
                Some(&learner),
                json!({"audio_id": id}),
            )
            .await?,
    ))
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct TranscriptAnnotation {
    pub note_id: String,
    pub anchor: crate::models::TranscriptAnchor,
    pub clip: Option<crate::models::SourceClip>,
}
#[utoipa::path(get,path="/v1/learners/{learner}/audio-library/{id}/annotations",params(("learner"=String,Path),("id"=String,Path)),responses((status=200,body=Vec<TranscriptAnnotation>)),security(("bearer"=[])))]
pub async fn annotations(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
) -> Result<Json<Vec<TranscriptAnnotation>>, ApiError> {
    Ok(Json(
        state
            .engine
            .call(
                "audio_library_annotations",
                Some(&learner),
                json!({"audio_id": id}),
            )
            .await?,
    ))
}

pub async fn image(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
) -> Result<Response, ApiError> {
    use base64::Engine as _;
    let data: Value = state
        .engine
        .call(
            "audio_library_image",
            Some(&learner),
            json!({"audio_id": id}),
        )
        .await?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(
            data["data"]
                .as_str()
                .ok_or_else(|| ApiError::internal("Missing image"))?,
        )
        .map_err(ApiError::internal)?;
    Response::builder()
        .header(
            "content-type",
            data["content_type"]
                .as_str()
                .unwrap_or("application/octet-stream"),
        )
        .header("cache-control", "private, no-store")
        .header("x-content-type-options", "nosniff")
        .body(Body::from(bytes))
        .map_err(ApiError::internal)
}
#[utoipa::path(get,path="/v1/learners/{learner}/audio-library/{id}/audio",params(("learner"=String,Path),("id"=String,Path)),responses((status=200,description="Audio stream"),(status=206,description="Audio range"),(status=401,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn file(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let data: Value = state
        .engine
        .call(
            "audio_library_audio",
            Some(&learner),
            json!({"audio_id":id}),
        )
        .await?;
    let mut file = tokio::fs::File::open(
        data["path"]
            .as_str()
            .ok_or_else(|| ApiError::internal("Missing audio path"))?,
    )
    .await
    .map_err(|_| ApiError::not_found())?;
    let size = file.metadata().await.map_err(ApiError::internal)?.len();
    if size == 0 {
        return Err(ApiError::not_found());
    }
    let range = headers
        .get("range")
        .map(|value| value.to_str().unwrap_or(""));
    let parsed = range.map(|value| parse_range(value, size));
    if matches!(parsed, Some(None)) {
        return Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header("content-range", format!("bytes */{size}"))
            .body(Body::empty())
            .map_err(ApiError::internal);
    }
    let (start, end) = parsed.flatten().unwrap_or((0, size.saturating_sub(1)));
    let length = end - start + 1;
    file.seek(std::io::SeekFrom::Start(start))
        .await
        .map_err(ApiError::internal)?;
    let mut response = Response::builder()
        .status(if range.is_some() {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        })
        .header(
            "content-type",
            data["content_type"]
                .as_str()
                .unwrap_or("application/octet-stream"),
        )
        .header("content-length", length)
        .header("accept-ranges", "bytes")
        .header("cache-control", "private, no-store")
        .header("x-content-type-options", "nosniff");
    if range.is_some() {
        response = response.header("content-range", format!("bytes {start}-{end}/{size}"));
    }
    response
        .body(Body::from_stream(tokio_util::io::ReaderStream::new(
            file.take(length),
        )))
        .map_err(ApiError::internal)
}
fn parse_range(value: &str, size: u64) -> Option<(u64, u64)> {
    if size == 0 {
        return None;
    }
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    if start.is_empty() {
        let suffix: u64 = end.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        return Some((size.saturating_sub(suffix), size - 1));
    }
    let start: u64 = start.parse().ok()?;
    let end = if end.is_empty() {
        size - 1
    } else {
        end.parse::<u64>().ok()?.min(size - 1)
    };
    (start < size && start <= end).then_some((start, end))
}
