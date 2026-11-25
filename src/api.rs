use axum::{
    Json,
    extract::{FromRequest, FromRequestParts, Path, Query, Request, State},
    http::{HeaderMap, StatusCode, request::Parts},
};
use chrono::Utc;
use serde::de::DeserializeOwned;
use sqlx::types::Json as DbJson;
use uuid::Uuid;

use crate::{
    AppState, application,
    domain::{PolicySettings, StudyPolicy},
    error::ApiError,
    infrastructure,
    models::*,
};

pub struct ApiJson<T>(pub T);
impl<S, T> FromRequest<S> for ApiJson<T>
where
    S: Send + Sync,
    T: DeserializeOwned,
{
    type Rejection = ApiError;
    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        Json::<T>::from_request(req, state)
            .await
            .map(|Json(value)| Self(value))
            .map_err(|error| ApiError::new(error.status(), "invalid_json", error.body_text()))
    }
}

pub struct ApiPath<T>(pub T);
impl<S, T> FromRequestParts<S> for ApiPath<T>
where
    S: Send + Sync,
    T: DeserializeOwned + Send,
{
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        Path::<T>::from_request_parts(parts, state)
            .await
            .map(|Path(value)| Self(value))
            .map_err(|error| ApiError::new(error.status(), "invalid_path", error.body_text()))
    }
}

pub struct ApiQuery<T>(pub T);
impl<S, T> FromRequestParts<S> for ApiQuery<T>
where
    S: Send + Sync,
    T: DeserializeOwned,
{
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        Query::<T>::from_request_parts(parts, state)
            .await
            .map(|Query(value)| Self(value))
            .map_err(|error| ApiError::new(error.status(), "invalid_query", error.body_text()))
    }
}

#[utoipa::path(post, path="/v1/items", request_body=CreateItem,
    responses((status=201, body=Item), (status=409, body=crate::error::ErrorBody)), security(("bearer"=[])))]
pub async fn create_item(
    State(state): State<AppState>,
    ApiJson(input): ApiJson<CreateItem>,
) -> Result<(StatusCode, Json<Item>), ApiError> {
    if let Some(id) = &input.external_id {
        application::validate_identifier(id, "external_id")?;
    }
    if !input.content.is_object() {
        return Err(ApiError::validation("content must be a JSON object"));
    }
    let item = sqlx::query_scalar::<_, DbJson<Item>>(
        "INSERT INTO items (id,external_id,content) VALUES ($1,$2,$3) RETURNING to_jsonb(items.*)",
    )
    .bind(Uuid::new_v4())
    .bind(input.external_id)
    .bind(DbJson(input.content))
    .fetch_one(&state.pool)
    .await?
    .0;
    Ok((StatusCode::CREATED, Json(item)))
}

#[utoipa::path(get, path="/v1/items/{item_id}", params(("item_id"=Uuid, Path)),
    responses((status=200, body=Item), (status=404, body=crate::error::ErrorBody)), security(("bearer"=[])))]
pub async fn get_item(
    State(state): State<AppState>,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<Item>, ApiError> {
    let item = sqlx::query_scalar::<_, DbJson<Item>>("SELECT to_jsonb(i) FROM items i WHERE id=$1")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(ApiError::not_found)?
        .0;
    Ok(Json(item))
}

#[utoipa::path(post, path="/v1/learners/{learner_id}/enrollments", params(("learner_id"=String, Path)), request_body=CreateEnrollment,
    responses((status=201, body=Enrollment), (status=404, body=crate::error::ErrorBody), (status=409, body=crate::error::ErrorBody)), security(("bearer"=[])))]
pub async fn create_enrollment(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiJson(input): ApiJson<CreateEnrollment>,
) -> Result<(StatusCode, Json<Enrollment>), ApiError> {
    application::validate_identifier(&learner, "learner_id")?;
    let enrollment = sqlx::query_scalar::<_, DbJson<Enrollment>>(
        "INSERT INTO enrollments (id,learner_id,item_id) VALUES ($1,$2,$3) RETURNING to_jsonb(enrollments.*)",
    ).bind(Uuid::new_v4()).bind(learner).bind(input.item_id).fetch_one(&state.pool).await?.0;
    Ok((StatusCode::CREATED, Json(enrollment)))
}

#[utoipa::path(get, path="/v1/enrollments/{enrollment_id}", params(("enrollment_id"=Uuid, Path)),
    responses((status=200, body=Enrollment), (status=404, body=crate::error::ErrorBody)), security(("bearer"=[])))]
pub async fn get_enrollment(
    State(state): State<AppState>,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<Enrollment>, ApiError> {
    Ok(Json(infrastructure::enrollment(&state.pool, id).await?))
}

#[utoipa::path(get, path="/v1/learners/{learner_id}/queue", params(("learner_id"=String, Path), ("limit"=Option<i64>, Query, minimum=1, maximum=100)),
    responses((status=200, body=QueueResponse)), security(("bearer"=[])))]
pub async fn queue(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiQuery(query): ApiQuery<QueueQuery>,
) -> Result<Json<QueueResponse>, ApiError> {
    application::validate_identifier(&learner, "learner_id")?;
    let limit = application::limit(query.limit)?;
    let now = Utc::now();
    let mut items = sqlx::query_scalar::<_, DbJson<Enrollment>>(
        "SELECT to_jsonb(e) FROM enrollments e WHERE learner_id=$1 AND next_review_at <= $2 ORDER BY next_review_at,id LIMIT $3",
    ).bind(learner).bind(now).bind(limit + 1).fetch_all(&state.pool).await?
        .into_iter().map(|row| row.0).collect::<Vec<_>>();
    let has_more = items.len() > limit as usize;
    items.truncate(limit as usize);
    Ok(Json(QueueResponse {
        as_of: now,
        items,
        has_more,
    }))
}

#[utoipa::path(post, path="/v1/enrollments/{enrollment_id}/preview", params(("enrollment_id"=Uuid, Path)),
    responses((status=200, body=PreviewResponse)), security(("bearer"=[])))]
pub async fn preview(
    State(state): State<AppState>,
    ApiPath(id): ApiPath<Uuid>,
) -> Result<Json<PreviewResponse>, ApiError> {
    Ok(Json(application::preview(&state.pool, id).await?))
}

#[utoipa::path(post, path="/v1/enrollments/{enrollment_id}/reviews", params(("enrollment_id"=Uuid, Path), ("Idempotency-Key"=String, Header, description="Required; 1–200 characters; unique per installation")), request_body=ReviewRequest,
    responses((status=200, body=ReviewResponse), (status=409, body=crate::error::ErrorBody)), security(("bearer"=[])))]
pub async fn review(
    State(state): State<AppState>,
    ApiPath(id): ApiPath<Uuid>,
    headers: HeaderMap,
    ApiJson(input): ApiJson<ReviewRequest>,
) -> Result<Json<ReviewResponse>, ApiError> {
    let key = headers
        .get("idempotency-key")
        .and_then(|h| h.to_str().ok())
        .ok_or_else(|| ApiError::validation("Idempotency-Key header is required"))?;
    Ok(Json(
        application::review(&state.pool, id, key, input).await?,
    ))
}

#[utoipa::path(get, path="/v1/enrollments/{enrollment_id}/reviews", params(("enrollment_id"=Uuid, Path), ("after_version"=Option<i64>, Query, minimum=0), ("limit"=Option<i64>, Query, minimum=1, maximum=100)),
    responses((status=200, body=HistoryResponse)), security(("bearer"=[])))]
pub async fn history(
    State(state): State<AppState>,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<HistoryQuery>,
) -> Result<Json<HistoryResponse>, ApiError> {
    infrastructure::enrollment(&state.pool, id).await?;
    let limit = application::limit(query.limit)?;
    let after = query.after_version.unwrap_or(0);
    if after < 0 {
        return Err(ApiError::validation("after_version cannot be negative"));
    }
    let mut items = sqlx::query_scalar::<_, DbJson<ReviewRecord>>(
        "SELECT to_jsonb(r) - 'idempotency_key' FROM reviews r WHERE enrollment_id=$1 AND version>$2 ORDER BY version LIMIT $3",
    ).bind(id).bind(after).bind(limit + 1).fetch_all(&state.pool).await?
        .into_iter().map(|row| row.0).collect::<Vec<_>>();
    let has_more = items.len() > limit as usize;
    items.truncate(limit as usize);
    let next_after_version = if has_more {
        items.last().map(|item| item.version)
    } else {
        None
    };
    Ok(Json(HistoryResponse {
        items,
        next_after_version,
    }))
}

#[utoipa::path(get, path="/v1/learners/{learner_id}/study-policy", params(("learner_id"=String, Path)),
    responses((status=200, body=StudyPolicy)), security(("bearer"=[])))]
pub async fn get_policy(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
) -> Result<Json<StudyPolicy>, ApiError> {
    application::validate_identifier(&learner, "learner_id")?;
    Ok(Json(infrastructure::policy(&state.pool, &learner).await?))
}

#[utoipa::path(put, path="/v1/learners/{learner_id}/study-policy", params(("learner_id"=String, Path)), request_body=PolicySettings,
    responses((status=200, body=StudyPolicy), (status=422, body=crate::error::ErrorBody)), security(("bearer"=[])))]
pub async fn put_policy(
    State(state): State<AppState>,
    ApiPath(learner): ApiPath<String>,
    ApiJson(input): ApiJson<PolicySettings>,
) -> Result<Json<StudyPolicy>, ApiError> {
    application::validate_identifier(&learner, "learner_id")?;
    input.validate().map_err(ApiError::validation)?;
    let version = sqlx::query_scalar::<_, i64>(
        "INSERT INTO study_policies (learner_id,desired_retention,maximum_interval_days,again_delay_seconds)
         VALUES ($1,$2,$3,$4) ON CONFLICT (learner_id) DO UPDATE SET desired_retention=$2,maximum_interval_days=$3,
         again_delay_seconds=$4,version=study_policies.version+1 RETURNING version",
    ).bind(&learner).bind(input.desired_retention).bind(input.maximum_interval_days)
        .bind(input.again_delay_seconds).fetch_one(&state.pool).await?;
    Ok(Json(StudyPolicy {
        learner_id: learner,
        version,
        settings: input,
    }))
}
