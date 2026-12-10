use axum::{
    Json, Router,
    extract::{
        DefaultBodyLimit, FromRequest, FromRequestParts, Multipart, Path, Query, Request, State,
    },
    http::{HeaderMap, StatusCode, request::Parts},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::collections::HashSet;

use crate::{AppState, error::ApiError, models::*};

pub const MAX_AUDIO: usize = 10 * 1024 * 1024;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/engine", get(engine_info))
        .route("/backups", get(backups).post(create_backup))
        .route("/backups/{id}", get(download_backup))
        .route("/backups/{id}/restore", post(restore_backup))
        .route("/speech/voices", get(voices))
        .route("/speech/preview", post(speech_preview))
        .route(
            "/learners/{learner}/decks/{id}/speech",
            axum::routing::patch(deck_speech),
        )
        .route("/learners/{learner}/dashboard", get(dashboard))
        .route("/learners/{learner}/statistics", get(statistics))
        .route(
            "/learners/{learner}/playlist",
            get(playlist).patch(playlist_edit),
        )
        .route("/learners/{learner}/playlist/query", post(playlist_page))
        .route(
            "/learners/{learner}/playlist/{id}/progress",
            post(playlist_progress),
        )
        .route(
            "/learners/{learner}/audio-library",
            get(crate::audio_library::list).patch(crate::audio_library::edit),
        )
        .route(
            "/learners/{learner}/audio-library/query",
            post(crate::audio_library::page),
        )
        .route(
            "/learners/{learner}/audio-library/upload",
            post(crate::audio_library::upload).layer(DefaultBodyLimit::max(
                crate::audio_library::MAX_UPLOAD + 8_000_000,
            )),
        )
        .route(
            "/learners/{learner}/audio-library/{id}",
            get(crate::audio_library::item)
                .patch(crate::audio_library::update)
                .delete(crate::audio_library::delete),
        )
        .route(
            "/learners/{learner}/audio-library/{id}/annotations",
            get(crate::audio_library::annotations),
        )
        .route(
            "/learners/{learner}/audio-library/{id}/image",
            get(crate::audio_library::image),
        )
        .route(
            "/learners/{learner}/audio-library/{id}/audio",
            get(crate::audio_library::file),
        )
        .route(
            "/learners/{learner}/audio-library/{id}/progress",
            post(crate::audio_library::progress),
        )
        .route("/learners/{learner}/decks", get(decks).post(create_deck))
        .route("/learners/{learner}/decks/{id}", delete(delete_deck))
        .route(
            "/learners/{learner}/phrases",
            post(create_phrase).get(list_phrases),
        )
        .route("/learners/{learner}/phrases/check", post(check_phrase))
        .route(
            "/learners/{learner}/phrases/upload",
            post(upload_phrase).layer(DefaultBodyLimit::max(MAX_AUDIO + 65536)),
        )
        .route("/learners/{learner}/queue", get(queue))
        .route("/learners/{learner}/reviews/undo", post(undo_review))
        .route(
            "/learners/{learner}/collection",
            get(export_collection)
                .post(import_collection)
                .layer(DefaultBodyLimit::max(100 * 1024 * 1024)),
        )
        .route("/learners/{learner}/examples", post(examples))
        .route("/learners/{learner}/cards/{id}", get(card))
        .route(
            "/learners/{learner}/cards/{id}/suspension",
            axum::routing::patch(suspend_card),
        )
        .route("/learners/{learner}/cards/{id}/preview", post(preview))
        .route(
            "/learners/{learner}/cards/{id}/reviews",
            post(review).get(history),
        )
        .route(
            "/learners/{learner}/cards/{id}/deck",
            axum::routing::patch(move_card),
        )
        .route(
            "/learners/{learner}/notes/{id}",
            get(note).patch(edit_note).delete(delete_note),
        )
        .route(
            "/learners/{learner}/notes/{id}/edit-upload",
            post(upload_note_edit).layer(DefaultBodyLimit::max(MAX_AUDIO + 65536)),
        )
        .route(
            "/learners/{learner}/notes/{id}/audio/upload",
            post(upload_note_audio).layer(DefaultBodyLimit::max(MAX_AUDIO + 65536)),
        )
        .route(
            "/learners/{learner}/notes/{id}/audio",
            get(audio).post(regenerate_audio),
        )
}

pub struct ApiJson<T>(pub T);
impl<S: Send + Sync, T: DeserializeOwned> FromRequest<S> for ApiJson<T> {
    type Rejection = ApiError;
    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        Json::<T>::from_request(req, state)
            .await
            .map(|Json(v)| Self(v))
            .map_err(|e| ApiError::new(e.status(), "invalid_json", e.body_text()))
    }
}
pub struct ApiPath<T>(pub T);
impl<S: Send + Sync, T: DeserializeOwned + Send> FromRequestParts<S> for ApiPath<T> {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        Path::<T>::from_request_parts(parts, state)
            .await
            .map(|Path(v)| Self(v))
            .map_err(|e| ApiError::new(e.status(), "invalid_path", e.body_text()))
    }
}
pub struct ApiQuery<T>(pub T);
impl<S: Send + Sync, T: DeserializeOwned> FromRequestParts<S> for ApiQuery<T> {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        Query::<T>::from_request_parts(parts, state)
            .await
            .map(|Query(v)| Self(v))
            .map_err(|e| ApiError::new(e.status(), "invalid_query", e.body_text()))
    }
}

fn limit(value: Option<u32>) -> Result<u32, ApiError> {
    let value = value.unwrap_or(100);
    if !(1..=100).contains(&value) {
        return Err(ApiError::validation("limit must be between 1 and 100"));
    }
    Ok(value)
}

#[utoipa::path(get,path="/v1/engine",responses((status=200,body=EngineInfo),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn engine_info(State(state): State<AppState>) -> Result<Json<EngineInfo>, ApiError> {
    Ok(Json(state.engine.call("health", None, json!({})).await?))
}

#[utoipa::path(get,path="/v1/learners/{learner}/dashboard",params(("learner"=String,Path),("deck_id"=Option<String>,Query)),responses((status=200,body=Dashboard),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn dashboard(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiQuery(query): ApiQuery<QueueQuery>,
) -> Result<Json<Dashboard>, ApiError> {
    Ok(Json(
        state
            .engine
            .call(
                "dashboard",
                Some(&learner),
                json!({"deck_id":query.deck_id}),
            )
            .await?,
    ))
}

#[utoipa::path(get,path="/v1/learners/{learner}/statistics",params(("learner"=String,Path),("deck_id"=Option<String>,Query),("days"=Option<u32>,Query)),responses((status=200,body=Statistics),(status=400,body=crate::error::ErrorBody),(status=401,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn statistics(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiQuery(query): ApiQuery<StatisticsQuery>,
) -> Result<Json<Statistics>, ApiError> {
    let days = query.days.unwrap_or(30);
    if ![0, 30, 90, 365].contains(&days) {
        return Err(ApiError::validation(
            "Statistics period must be 0, 30, 90 or 365 days",
        ));
    }
    Ok(Json(
        state
            .engine
            .call(
                "statistics",
                Some(&learner),
                json!({"deck_id":query.deck_id,"days":days}),
            )
            .await?,
    ))
}

#[utoipa::path(get,path="/v1/learners/{learner}/decks",params(("learner"=String,Path)),responses((status=200,body=Vec<Deck>),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn decks(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
) -> Result<Json<Vec<Deck>>, ApiError> {
    Ok(Json(
        state
            .engine
            .call("decks", Some(&learner), json!({}))
            .await?,
    ))
}

#[utoipa::path(post,path="/v1/learners/{learner}/decks",params(("learner"=String,Path)),request_body=NewDeck,responses((status=201,body=Deck),(status=409,body=crate::error::ErrorBody),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn create_deck(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiJson(input): ApiJson<NewDeck>,
) -> Result<(StatusCode, Json<Deck>), ApiError> {
    Ok((
        StatusCode::CREATED,
        Json(
            state
                .engine
                .call("create_deck", Some(&learner), json!({"name":input.name}))
                .await?,
        ),
    ))
}

#[utoipa::path(delete,path="/v1/learners/{learner}/decks/{id}",params(("learner"=String,Path),("id"=String,Path)),request_body=DeleteDeck,responses((status=200,body=DeletedDeck),(status=401,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn delete_deck(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    ApiJson(input): ApiJson<DeleteDeck>,
) -> Result<Json<DeletedDeck>, ApiError> {
    if !input.confirm {
        return Err(ApiError::validation("Deletion must be confirmed"));
    }
    Ok(Json(
        state
            .engine
            .call(
                "delete_deck",
                Some(&learner),
                json!({"deck_id":id,"confirm":true}),
            )
            .await?,
    ))
}

#[utoipa::path(get,path="/v1/learners/{learner}/phrases",params(("learner"=String,Path),("deck_id"=Option<String>,Query),("before"=Option<String>,Query),("limit"=Option<u32>,Query)),responses((status=200,body=PhrasePage),(status=422,body=crate::error::ErrorBody),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn list_phrases(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiQuery(query): ApiQuery<LibraryQuery>,
) -> Result<Json<PhrasePage>, ApiError> {
    if let Some(before) = &query.before
        && before.parse::<i64>().ok().is_none_or(|id| id <= 0)
    {
        return Err(ApiError::validation("Invalid library cursor"));
    }
    Ok(Json(state.engine.call("list_phrases", Some(&learner), json!({
        "deck_id":query.deck_id,"before":query.before,"limit":limit(query.limit.or(Some(50)))?
    })).await?))
}

#[utoipa::path(post,path="/v1/learners/{learner}/phrases",params(("learner"=String,Path)),request_body=NewPhrase,responses((status=201,body=Phrase),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=401,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn create_phrase(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiJson(input): ApiJson<NewPhrase>,
) -> Result<(StatusCode, Json<Phrase>), ApiError> {
    Ok((
        StatusCode::CREATED,
        Json(create_with_audio(&state, &learner, input, None).await?),
    ))
}

async fn create_with_audio(
    state: &AppState,
    learner: &str,
    mut input: NewPhrase,
    mut audio: Option<Value>,
) -> Result<Phrase, ApiError> {
    let speech = input.speech.take();
    if input.source_clip.is_some() && (audio.is_some() || speech.is_some()) {
        return Err(ApiError::validation(
            "Escolha apenas uma fonte de áudio para o card.",
        ));
    }
    let mut args = serde_json::to_value(&input).map_err(ApiError::internal)?;
    args.as_object_mut().unwrap().remove("speech");
    if audio.is_none()
        && let Some(settings) = speech
    {
        let _: Value = state
            .engine
            .call("prepare_phrase", Some(learner), args.clone())
            .await?;
        audio = Some(synthesize(state, &input.question, settings).await?);
    }
    if let Some(audio) = audio {
        args["audio"] = audio;
    }
    state
        .engine
        .call("create_phrase", Some(learner), args)
        .await
}

fn speech_service(state: &AppState) -> Result<&crate::speech::Speech, ApiError> {
    state.speech.as_ref().ok_or_else(|| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "speech_unavailable",
            "Speech generation is not configured",
        )
    })
}

async fn synthesize(
    state: &AppState,
    text: &str,
    settings: SpeechSettings,
) -> Result<Value, ApiError> {
    speech_service(state)?
        .call(
            "synthesize",
            json!({"text":text,"voice":settings.voice,"rate":settings.rate}),
        )
        .await
}

#[utoipa::path(post,path="/v1/learners/{learner}/phrases/check",params(("learner"=String,Path)),request_body=PhraseCheckInput,responses((status=200,body=PhraseCheck),(status=401,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn check_phrase(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiJson(input): ApiJson<PhraseCheckInput>,
) -> Result<Json<PhraseCheck>, ApiError> {
    Ok(Json(
        state
            .engine
            .call(
                "check_phrase",
                Some(&learner),
                json!({"question":input.question}),
            )
            .await?,
    ))
}

#[derive(utoipa::ToSchema)]
#[allow(dead_code)]
pub struct MultipartPhrase {
    /// JSON exact transcript selection and version.
    source_anchor: Option<String>,
    reverse: Option<bool>,
    /// JSON string with start and end in seconds.
    source_clip: Option<String>,
    /// Optional source story from this learner's audio library.
    source_audio_id: Option<String>,
    explanation: Option<String>,
    question: String,
    answer: String,
    deck_id: Option<String>,
    external_id: Option<String>,
    /// JSON string with voice and rate. Uploaded audio takes precedence.
    speech: Option<String>,
    #[schema(value_type=String,format=Binary)]
    audio: Option<String>,
}

pub fn audio_type(data: &[u8]) -> Result<&'static str, ApiError> {
    if data.len() > MAX_AUDIO {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "audio_too_large",
            "Audio must not exceed 10 MiB",
        ));
    }
    if (data.len() >= 10 && data.starts_with(b"ID3"))
        || (data.len() >= 4 && data[0] == 0xff && data[1] & 0xe0 == 0xe0)
    {
        Ok("audio/mpeg")
    } else if data.len() >= 44 && data.starts_with(b"RIFF") && &data[8..12] == b"WAVE" {
        Ok("audio/wav")
    } else if data.starts_with(b"OggS") {
        Ok("audio/ogg")
    } else if data.starts_with(b"fLaC") {
        Ok("audio/flac")
    } else if data.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        Ok("audio/webm")
    } else if data.len() >= 12 && &data[4..8] == b"ftyp" {
        Ok("audio/mp4")
    } else {
        Err(ApiError::validation("Unsupported audio file"))
    }
}

#[derive(serde::Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct FullNoteEdit {
    question: String,
    answer: String,
    explanation: Option<String>,
    expected_revision: String,
    source_clip: Option<crate::models::SourceClip>,
    source_audio_id: Option<String>,
    source_anchor: Option<crate::models::TranscriptAnchor>,
    speech: Option<SpeechSettings>,
    #[serde(skip)]
    #[allow(dead_code)]
    #[schema(value_type=String,format=Binary)]
    audio: Option<String>,
}

#[utoipa::path(post,path="/v1/learners/{learner}/notes/{id}/edit-upload",params(("learner"=String,Path),("id"=String,Path)),request_body(content=FullNoteEdit,content_type="multipart/form-data"),responses((status=200,body=Note),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=413,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn upload_note_edit(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    mut multipart: Multipart,
) -> Result<Json<Note>, ApiError> {
    let mut fields = serde_json::Map::new();
    let mut audio = None;
    let mut seen = HashSet::new();
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::new(e.status(), "invalid_multipart", e.body_text()))?
    {
        let name = field.name().unwrap_or("").to_owned();
        if !seen.insert(name.clone()) {
            return Err(ApiError::validation("Duplicate form field"));
        }
        if name == "audio" {
            let bytes = field
                .bytes()
                .await
                .map_err(|e| ApiError::new(e.status(), "invalid_audio", e.body_text()))?;
            if !bytes.is_empty() {
                audio = Some(
                    json!({"data":STANDARD.encode(&bytes),"content_type":audio_type(&bytes)?}),
                );
            }
        } else if [
            "question",
            "answer",
            "explanation",
            "expected_revision",
            "source_clip",
            "source_audio_id",
            "source_anchor",
            "speech",
        ]
        .contains(&name.as_str())
        {
            let text = field
                .text()
                .await
                .map_err(|e| ApiError::new(e.status(), "invalid_multipart", e.body_text()))?;
            if text.chars().count() > (if name == "source_anchor" { 16000 } else { 2000 }) {
                return Err(ApiError::validation("Form field too long"));
            }
            let value = if ["source_clip", "source_anchor", "speech"].contains(&name.as_str()) {
                serde_json::from_str(&text)
                    .map_err(|_| ApiError::validation("Invalid JSON form field"))?
            } else {
                Value::String(text)
            };
            fields.insert(name, value);
        } else {
            return Err(ApiError::validation("Unknown form field"));
        }
    }
    let input: FullNoteEdit = serde_json::from_value(Value::Object(fields))
        .map_err(|e| ApiError::validation(e.to_string()))?;
    if input.expected_revision.len() != 64
        || !input
            .expected_revision
            .bytes()
            .all(|b| b.is_ascii_hexdigit())
    {
        return Err(ApiError::validation("Invalid note revision"));
    }
    if input.source_clip.is_some() && (audio.is_some() || input.speech.is_some()) {
        return Err(ApiError::validation("Escolha apenas uma fonte de áudio."));
    }
    if audio.is_none()
        && let Some(settings) = input.speech
    {
        let current: Note = state
            .engine
            .call("note", Some(&learner), json!({"note_id":id}))
            .await?;
        if current.revision != input.expected_revision {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "note_changed",
                "Phrase changed; reload before editing",
            ));
        }
        audio = Some(synthesize(&state, &input.question, settings).await?);
    }
    Ok(Json(
        state
            .engine
            .call(
                "edit_note",
                Some(&learner),
                json!({
                    "note_id":id,"question":input.question,"answer":input.answer,
                    "explanation":input.explanation,"expected_revision":input.expected_revision,
                    "source_clip":input.source_clip,"source_audio_id":input.source_audio_id,
                    "source_anchor":input.source_anchor,"audio":audio,"preserve_audio":true,
                }),
            )
            .await?,
    ))
}

#[utoipa::path(post,path="/v1/learners/{learner}/phrases/upload",params(("learner"=String,Path)),request_body(content=MultipartPhrase,content_type="multipart/form-data"),responses((status=201,body=Phrase),(status=409,body=crate::error::ErrorBody),(status=413,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=401,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn upload_phrase(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    mut multipart: Multipart,
) -> Result<(StatusCode, Json<Phrase>), ApiError> {
    let mut fields = serde_json::Map::new();
    let mut audio = None;
    let mut seen = HashSet::new();
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::new(e.status(), "invalid_multipart", e.body_text()))?
    {
        let name = field.name().unwrap_or("").to_owned();
        if !seen.insert(name.clone()) {
            return Err(ApiError::validation("Duplicate form field"));
        }
        if name == "audio" {
            let bytes = field
                .bytes()
                .await
                .map_err(|e| ApiError::new(e.status(), "invalid_audio", e.body_text()))?;
            if !bytes.is_empty() {
                audio = Some(
                    json!({"data":STANDARD.encode(&bytes),"content_type":audio_type(&bytes)?}),
                );
            }
        } else if [
            "reverse",
            "source_anchor",
            "source_clip",
            "source_audio_id",
            "question",
            "answer",
            "explanation",
            "deck_id",
            "external_id",
            "speech",
        ]
        .contains(&name.as_str())
        {
            let text = field
                .text()
                .await
                .map_err(|e| ApiError::new(e.status(), "invalid_multipart", e.body_text()))?;
            if text.chars().count() > (if name == "source_anchor" { 16000 } else { 2000 }) {
                return Err(ApiError::validation("Form field too long"));
            }
            fields.insert(
                name.clone(),
                if ["speech", "source_clip", "reverse", "source_anchor"].contains(&name.as_str()) {
                    serde_json::from_str(&text)
                        .map_err(|_| ApiError::validation("Invalid JSON form field"))?
                } else if ["deck_id", "external_id"].contains(&name.as_str()) && text.is_empty() {
                    Value::Null
                } else {
                    Value::String(text)
                },
            );
        } else {
            return Err(ApiError::validation("Unknown form field"));
        }
    }
    let input: NewPhrase = serde_json::from_value(Value::Object(fields))
        .map_err(|e| ApiError::validation(e.to_string()))?;
    Ok((
        StatusCode::CREATED,
        Json(create_with_audio(&state, &learner, input, audio).await?),
    ))
}

#[utoipa::path(get,path="/v1/learners/{learner}/queue",params(("learner"=String,Path),("deck_id"=Option<String>,Query),("limit"=Option<u32>,Query,minimum=1,maximum=100)),responses((status=200,body=Queue),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn queue(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiQuery(query): ApiQuery<QueueQuery>,
) -> Result<Json<Queue>, ApiError> {
    Ok(Json(
        state
            .engine
            .call(
                "queue",
                Some(&learner),
                json!({"deck_id":query.deck_id,"limit":limit(query.limit)?}),
            )
            .await?,
    ))
}

#[utoipa::path(post,path="/v1/learners/{learner}/examples",params(("learner"=String,Path),("deck_id"=Option<String>,Query)),responses((status=200,body=ExamplesResult),(status=404,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn examples(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiQuery(query): ApiQuery<QueueQuery>,
) -> Result<Json<ExamplesResult>, ApiError> {
    Ok(Json(
        state
            .engine
            .call("examples", Some(&learner), json!({"deck_id":query.deck_id}))
            .await?,
    ))
}

#[utoipa::path(get,path="/v1/learners/{learner}/cards/{id}",params(("learner"=String,Path),("id"=String,Path)),responses((status=200,body=Card),(status=404,body=crate::error::ErrorBody),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn card(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
) -> Result<Json<Card>, ApiError> {
    Ok(Json(
        state
            .engine
            .call("card", Some(&learner), json!({"card_id":id}))
            .await?,
    ))
}

#[utoipa::path(post,path="/v1/learners/{learner}/cards/{id}/preview",params(("learner"=String,Path),("id"=String,Path),("deck_id"=Option<String>,Query)),responses((status=200,body=Preview),(status=409,body=crate::error::ErrorBody),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn preview(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    ApiQuery(query): ApiQuery<QueueQuery>,
) -> Result<Json<Preview>, ApiError> {
    Ok(Json(
        state
            .engine
            .call(
                "preview",
                Some(&learner),
                json!({"card_id":id,"deck_id":query.deck_id}),
            )
            .await?,
    ))
}

#[utoipa::path(post,path="/v1/learners/{learner}/cards/{id}/reviews",params(("learner"=String,Path),("id"=String,Path),("Idempotency-Key"=String,Header)),request_body=ReviewInput,responses((status=200,body=Review),(status=409,body=crate::error::ErrorBody),(status=401,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn review(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    headers: HeaderMap,
    ApiJson(input): ApiJson<ReviewInput>,
) -> Result<Json<Review>, ApiError> {
    let key = headers
        .get("idempotency-key")
        .and_then(|h| h.to_str().ok())
        .ok_or_else(|| ApiError::validation("Idempotency-Key is required"))?;
    if key.is_empty() || key.len() > 200 || key.trim() != key {
        return Err(ApiError::validation("Invalid Idempotency-Key"));
    }
    let mut args = serde_json::to_value(input).map_err(ApiError::internal)?;
    args["card_id"] = json!(id);
    args["key"] = json!(key);
    Ok(Json(
        state.engine.call("review", Some(&learner), args).await?,
    ))
}

#[utoipa::path(get,path="/v1/learners/{learner}/cards/{id}/reviews",params(("learner"=String,Path),("id"=String,Path),("after"=Option<String>,Query),("limit"=Option<u32>,Query)),responses((status=200,body=History),(status=401,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn history(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    ApiQuery(query): ApiQuery<HistoryQuery>,
) -> Result<Json<History>, ApiError> {
    let after = query
        .after
        .as_deref()
        .unwrap_or("0")
        .parse::<u64>()
        .map_err(|_| ApiError::validation("Invalid history cursor"))?;
    if after > i64::MAX as u64 {
        return Err(ApiError::validation("Invalid history cursor"));
    }
    Ok(Json(
        state
            .engine
            .call(
                "history",
                Some(&learner),
                json!({"card_id":id,"after":after,"limit":limit(query.limit)?}),
            )
            .await?,
    ))
}

#[utoipa::path(patch,path="/v1/learners/{learner}/cards/{id}/deck",params(("learner"=String,Path),("id"=String,Path)),request_body=MoveCard,responses((status=200,body=Card),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn move_card(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    ApiJson(input): ApiJson<MoveCard>,
) -> Result<Json<Card>, ApiError> {
    Ok(Json(
        state
            .engine
            .call(
                "move_card",
                Some(&learner),
                json!({"card_id":id,"deck_id":input.deck_id}),
            )
            .await?,
    ))
}

#[utoipa::path(get,path="/v1/learners/{learner}/notes/{id}",params(("learner"=String,Path),("id"=String,Path)),responses((status=200,body=Note),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn note(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
) -> Result<Json<Note>, ApiError> {
    Ok(Json(
        state
            .engine
            .call("note", Some(&learner), json!({"note_id":id}))
            .await?,
    ))
}

#[utoipa::path(get,path="/v1/learners/{learner}/notes/{id}/audio",params(("learner"=String,Path),("id"=String,Path)),responses((status=200,description="Anki media file"),(status=404,body=crate::error::ErrorBody),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn audio(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
) -> Result<Response, ApiError> {
    let data: Value = state
        .engine
        .call("audio", Some(&learner), json!({"note_id":id}))
        .await?;
    audio_response(data)
}

fn audio_response(data: Value) -> Result<Response, ApiError> {
    let bytes = STANDARD
        .decode(
            data["data"]
                .as_str()
                .ok_or_else(|| ApiError::internal("Missing audio"))?,
        )
        .map_err(ApiError::internal)?;
    let mime = data["content_type"]
        .as_str()
        .ok_or_else(|| ApiError::internal("Missing audio type"))?;
    Ok((
        [
            ("content-type", mime),
            ("cache-control", "private, no-store"),
            ("x-content-type-options", "nosniff"),
        ],
        bytes,
    )
        .into_response())
}

#[utoipa::path(get,path="/v1/speech/voices",responses((status=200,body=Vec<Voice>),(status=401,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn voices(State(state): State<AppState>) -> Result<Json<Vec<Voice>>, ApiError> {
    Ok(Json(
        speech_service(&state)?.call("voices", json!({})).await?,
    ))
}

#[utoipa::path(post,path="/v1/speech/preview",request_body=SpeechPreview,responses((status=200,description="MP3 preview",content_type="audio/mpeg"),(status=401,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn speech_preview(
    State(state): State<AppState>,
    ApiJson(input): ApiJson<SpeechPreview>,
) -> Result<Response, ApiError> {
    audio_response(
        synthesize(
            &state,
            &input.text,
            SpeechSettings {
                voice: input.voice,
                rate: input.rate,
            },
        )
        .await?,
    )
}

#[utoipa::path(patch,path="/v1/learners/{learner}/decks/{id}/speech",params(("learner"=String,Path),("id"=String,Path)),request_body=SpeechSettings,responses((status=200,body=SpeechSettings),(status=401,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn deck_speech(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    ApiJson(input): ApiJson<SpeechSettings>,
) -> Result<Json<SpeechSettings>, ApiError> {
    Ok(Json(
        state
            .engine
            .call(
                "speech_settings",
                Some(&learner),
                json!({"deck_id":id,"voice":input.voice,"rate":input.rate}),
            )
            .await?,
    ))
}

#[derive(utoipa::ToSchema)]
#[allow(dead_code)]
pub struct NoteAudioUpload {
    #[schema(value_type=String,format=Binary)]
    audio: String,
    expected_revision: String,
}
#[utoipa::path(post,path="/v1/learners/{learner}/notes/{id}/audio/upload",params(("learner"=String,Path),("id"=String,Path)),request_body(content=NoteAudioUpload,content_type="multipart/form-data"),responses((status=200,body=Note),(status=409,body=crate::error::ErrorBody),(status=413,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn upload_note_audio(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    mut multipart: Multipart,
) -> Result<Json<Note>, ApiError> {
    let mut audio = None;
    let mut revision = None;
    let mut seen = HashSet::new();
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::new(e.status(), "invalid_multipart", e.body_text()))?
    {
        let name = field.name().unwrap_or("").to_owned();
        if !seen.insert(name.clone()) {
            return Err(ApiError::validation("Duplicate form field"));
        }
        match name.as_str() {
            "audio" => {
                let bytes = field
                    .bytes()
                    .await
                    .map_err(|e| ApiError::new(e.status(), "invalid_audio", e.body_text()))?;
                if bytes.is_empty() {
                    return Err(ApiError::validation("An audio file is required"));
                }
                audio = Some(
                    json!({"data": STANDARD.encode(&bytes), "content_type": audio_type(&bytes)?}),
                );
            }
            "expected_revision" => {
                let value = field
                    .text()
                    .await
                    .map_err(|e| ApiError::new(e.status(), "invalid_multipart", e.body_text()))?;
                if value.len() != 64 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err(ApiError::validation("Invalid note revision"));
                }
                revision = Some(value);
            }
            _ => return Err(ApiError::validation("Unknown form field")),
        }
    }
    let audio = audio.ok_or_else(|| ApiError::validation("An audio file is required"))?;
    let revision = revision.ok_or_else(|| ApiError::validation("expected_revision is required"))?;
    let context: Value = state
        .engine
        .call("audio_context", Some(&learner), json!({"note_id": id}))
        .await?;
    Ok(Json(state.engine.call("replace_audio", Some(&learner), json!({
        "note_id": id, "question": context["question"], "expected_audio": context["expected_audio"],
        "expected_revision": revision, "audio": audio,
    })).await?))
}

#[utoipa::path(post,path="/v1/learners/{learner}/notes/{id}/audio",params(("learner"=String,Path),("id"=String,Path)),request_body=SpeechSettings,responses((status=200,body=Note),(status=401,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn regenerate_audio(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    ApiJson(input): ApiJson<SpeechSettings>,
) -> Result<Json<Note>, ApiError> {
    let context: Value = state
        .engine
        .call("audio_context", Some(&learner), json!({"note_id":id}))
        .await?;
    let audio = synthesize(
        &state,
        context["question"].as_str().unwrap_or_default(),
        input,
    )
    .await?;
    Ok(Json(state.engine.call("replace_audio",Some(&learner),json!({"note_id":id,"question":context["question"],"expected_audio":context["expected_audio"],"audio":audio})).await?))
}

#[utoipa::path(get,path="/v1/backups",responses((status=200,body=Vec<Backup>),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn backups(State(state): State<AppState>) -> Result<Json<Vec<Backup>>, ApiError> {
    Ok(Json(
        state.engine.call("backup_list", None, json!({})).await?,
    ))
}
#[utoipa::path(post,path="/v1/backups",responses((status=201,body=Backup),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn create_backup(
    State(state): State<AppState>,
) -> Result<(StatusCode, Json<Backup>), ApiError> {
    Ok((
        StatusCode::CREATED,
        Json(state.engine.call("backup_create", None, json!({})).await?),
    ))
}
#[utoipa::path(get,path="/v1/backups/{id}",params(("id"=String,Path)),responses((status=200,description="Complete Mnemo backup",content_type="application/gzip"),(status=401,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn download_backup(
    State(state): State<AppState>,
    ApiPath(id): ApiPath<String>,
) -> Result<Response, ApiError> {
    let file: Value = state
        .engine
        .call("backup_file", None, json!({"id":id}))
        .await?;
    send_file(file, false).await
}
#[utoipa::path(post,path="/v1/backups/{id}/restore",params(("id"=String,Path)),request_body=RestoreBackup,responses((status=200,body=RestoreResult),(status=401,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn restore_backup(
    State(state): State<AppState>,
    ApiPath(id): ApiPath<String>,
    ApiJson(input): ApiJson<RestoreBackup>,
) -> Result<Json<RestoreResult>, ApiError> {
    if !input.confirm {
        return Err(ApiError::validation(
            "Restoration replaces all profiles; confirm must be true",
        ));
    }
    Ok(Json(
        state
            .engine
            .call("backup_restore", None, json!({"id":id}))
            .await?,
    ))
}
async fn send_file(data: Value, disposable: bool) -> Result<Response, ApiError> {
    let path = data["path"]
        .as_str()
        .ok_or_else(|| ApiError::internal("Missing file path"))?;
    let filename = data["filename"]
        .as_str()
        .ok_or_else(|| ApiError::internal("Missing filename"))?;
    let file = tokio::fs::File::open(path)
        .await
        .map_err(ApiError::internal)?;
    let length = file.metadata().await.map_err(ApiError::internal)?.len();
    if disposable {
        tokio::fs::remove_file(path)
            .await
            .map_err(ApiError::internal)?;
    }
    Response::builder()
        .header(
            "content-type",
            if filename.ends_with(".tar.gz") {
                "application/gzip"
            } else {
                "application/octet-stream"
            },
        )
        .header("cache-control", "private, no-store")
        .header("content-length", length)
        .header(
            "content-disposition",
            format!("attachment; filename=\"{filename}\""),
        )
        .body(axum::body::Body::from_stream(
            tokio_util::io::ReaderStream::new(file),
        ))
        .map_err(ApiError::internal)
}

#[utoipa::path(patch,path="/v1/learners/{learner}/notes/{id}",params(("learner"=String,Path),("id"=String,Path)),request_body=EditNote,responses((status=200,body=Note),(status=401,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn edit_note(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    ApiJson(input): ApiJson<EditNote>,
) -> Result<Json<Note>, ApiError> {
    Ok(Json(state.engine.call("edit_note",Some(&learner),json!({"note_id":id,"question":input.question,"answer":input.answer,"explanation":input.explanation,"expected_revision":input.expected_revision})).await?))
}
#[utoipa::path(delete,path="/v1/learners/{learner}/notes/{id}",params(("learner"=String,Path),("id"=String,Path)),request_body=DeleteNote,responses((status=200,body=Deleted),(status=401,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn delete_note(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    ApiJson(input): ApiJson<DeleteNote>,
) -> Result<Json<Deleted>, ApiError> {
    if !input.confirm {
        return Err(ApiError::validation("Deletion must be confirmed"));
    }
    Ok(Json(
        state
            .engine
            .call(
                "delete_note",
                Some(&learner),
                json!({"note_id":id,"expected_revision":input.expected_revision}),
            )
            .await?,
    ))
}
#[utoipa::path(patch,path="/v1/learners/{learner}/cards/{id}/suspension",params(("learner"=String,Path),("id"=String,Path)),request_body=SuspendCard,responses((status=200,body=Card),(status=401,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn suspend_card(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    ApiJson(input): ApiJson<SuspendCard>,
) -> Result<Json<Card>, ApiError> {
    Ok(Json(
        state
            .engine
            .call(
                "suspend_card",
                Some(&learner),
                json!({"card_id":id,"suspended":input.suspended}),
            )
            .await?,
    ))
}

#[utoipa::path(post,path="/v1/learners/{learner}/reviews/undo",params(("learner"=String,Path),("Idempotency-Key"=String,Header)),request_body=UndoReview,responses((status=200,body=UndoResult),(status=401,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn undo_review(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    headers: HeaderMap,
    ApiJson(input): ApiJson<UndoReview>,
) -> Result<Json<UndoResult>, ApiError> {
    let key = headers
        .get("idempotency-key")
        .and_then(|h| h.to_str().ok())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::validation("Idempotency-Key is required"))?;
    Ok(Json(
        state
            .engine
            .call(
                "undo_review",
                Some(&learner),
                json!({"review_id":input.review_id,"key":key}),
            )
            .await?,
    ))
}
#[utoipa::path(get,path="/v1/learners/{learner}/collection",params(("learner"=String,Path)),responses((status=200,description="Native Anki collection package, including scheduling and media",content_type="application/octet-stream"),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn export_collection(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
) -> Result<Response, ApiError> {
    let file: Value = state
        .engine
        .call("export_collection", Some(&learner), json!({}))
        .await?;
    send_file(file, true).await
}
#[utoipa::path(post,path="/v1/learners/{learner}/collection",params(("learner"=String,Path)),request_body(content=CollectionUpload,content_type="multipart/form-data"),responses((status=200,body=ImportResult),(status=401,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn import_collection(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    mut multipart: Multipart,
) -> Result<Json<ImportResult>, ApiError> {
    use tokio::io::AsyncWriteExt;
    let temporary = tempfile::NamedTempFile::new().map_err(ApiError::internal)?;
    let mut output = tokio::fs::File::from_std(temporary.reopen().map_err(ApiError::internal)?);
    let mut seen = HashSet::new();
    let mut confirmed = false;
    let mut size = 0;
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::new(e.status(), "invalid_multipart", e.body_text()))?
    {
        let name = field.name().unwrap_or("").to_owned();
        if !seen.insert(name.clone()) {
            return Err(ApiError::validation("Duplicate form field"));
        }
        match name.as_str() {
            "confirm" => {
                confirmed =
                    field.text().await.map_err(|e| {
                        ApiError::new(e.status(), "invalid_multipart", e.body_text())
                    })? == "true";
            }
            "package" => {
                while let Some(chunk) = field
                    .chunk()
                    .await
                    .map_err(|e| ApiError::new(e.status(), "invalid_multipart", e.body_text()))?
                {
                    size += chunk.len();
                    output.write_all(&chunk).await.map_err(ApiError::internal)?;
                }
            }
            _ => return Err(ApiError::validation("Unknown form field")),
        }
    }
    if !confirmed || size == 0 {
        return Err(ApiError::validation(
            "A package and confirm=true are required; import replaces this profile",
        ));
    }
    output.flush().await.map_err(ApiError::internal)?;
    Ok(Json(
        state
            .engine
            .call(
                "import_collection",
                Some(&learner),
                json!({"path":temporary.path()}),
            )
            .await?,
    ))
}

#[utoipa::path(get,path="/v1/learners/{learner}/playlist",params(("learner"=String,Path),("deck_id"=Option<String>,Query),("offset"=Option<u32>,Query),("limit"=Option<u32>,Query),("goal"=Option<u64>,Query),("sort"=Option<String>,Query)),responses((status=200,body=PlaylistPage),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn playlist(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiQuery(query): ApiQuery<PlaylistQuery>,
) -> Result<Json<PlaylistPage>, ApiError> {
    Ok(Json(state.engine.call("playlist", Some(&learner), json!({"deck_id":query.deck_id,"offset":query.offset.unwrap_or(0),"limit":limit(query.limit.or(Some(50)))?,"goal":query.goal,"sort":query.sort})).await?))
}

#[utoipa::path(patch,path="/v1/learners/{learner}/playlist",params(("learner"=String,Path)),request_body=PlaylistEdit,responses((status=200,description="Playlist saved"),(status=401,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn playlist_edit(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiJson(input): ApiJson<PlaylistEdit>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        state
            .engine
            .call(
                "playlist_edit",
                Some(&learner),
                json!({"action":input.action,"note_id":input.note_id,"deck_id":input.deck_id,"before_note_id":input.before_note_id,"after_note_id":input.after_note_id}),
            )
            .await?,
    ))
}

#[utoipa::path(post,path="/v1/learners/{learner}/playlist/{id}/progress",params(("learner"=String,Path),("id"=String,Path)),request_body=ListeningProgress,responses((status=200,description="Listening progress saved; event_id makes retries idempotent"),(status=401,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn playlist_progress(
    State(state): State<AppState>,
    ApiPath((learner, id)): ApiPath<(String, String)>,
    ApiJson(input): ApiJson<ListeningProgress>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(state.engine.call("playlist_progress", Some(&learner), json!({"note_id":id,"version":input.version,"event_id":input.event_id,"position":input.position,"listened":input.listened,"completed":input.completed,"duration":input.duration})).await?))
}

#[utoipa::path(post,path="/v1/learners/{learner}/playlist/query",params(("learner"=String,Path)),request_body=PlaylistPageRequest,responses((status=200,body=PlaylistPage),(status=401,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)),security(("bearer"=[])))]
pub async fn playlist_page(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiJson(input): ApiJson<PlaylistPageRequest>,
) -> Result<Json<PlaylistPage>, ApiError> {
    Ok(Json(state.engine.call("playlist",Some(&learner),json!({"deck_id":input.deck_id,"goal":input.goal,"limit":limit(input.limit.or(Some(10)))?,"exclude_note_ids":input.exclude_note_ids,"sort":input.sort})).await?))
}
