use chrono::Utc;
use sqlx::{PgPool, types::Json};
use uuid::Uuid;

use crate::{
    domain::{ENGINE, FsrsScheduler, Scheduler},
    error::ApiError,
    infrastructure,
    models::{PreviewResponse, ReviewRequest, ReviewResponse},
};

pub fn validate_identifier(value: &str, field: &str) -> Result<(), ApiError> {
    if value.trim().is_empty() || value.chars().count() > 200 || value.chars().any(char::is_control)
    {
        return Err(ApiError::validation(format!(
            "{field} must have 1–200 characters and no control characters"
        )));
    }
    Ok(())
}

pub fn limit(value: Option<i64>) -> Result<i64, ApiError> {
    let value = value.unwrap_or(50);
    if !(1..=100).contains(&value) {
        return Err(ApiError::validation("limit must be between 1 and 100"));
    }
    Ok(value)
}

pub async fn preview(pool: &PgPool, id: Uuid) -> Result<PreviewResponse, ApiError> {
    let enrollment = infrastructure::enrollment(pool, id).await?;
    let policy = infrastructure::policy(pool, &enrollment.learner_id).await?;
    let now = Utc::now();
    let choices = FsrsScheduler
        .preview(
            enrollment.memory.as_ref(),
            enrollment.last_review_at,
            now,
            &policy.settings,
        )
        .map_err(ApiError::internal)?;
    Ok(PreviewResponse {
        enrollment_id: id,
        version: enrollment.version,
        calculated_at: now,
        engine: ENGINE.into(),
        policy,
        choices,
    })
}

pub async fn review(
    pool: &PgPool,
    id: Uuid,
    key: &str,
    request: ReviewRequest,
) -> Result<ReviewResponse, ApiError> {
    validate_identifier(key, "Idempotency-Key")?;
    if request.expected_version < 0 {
        return Err(ApiError::validation("expected_version cannot be negative"));
    }
    let mut tx = pool.begin().await?;
    // Serialize reviews of this enrollment, including identical concurrent retries.
    let before = infrastructure::lock_enrollment(&mut tx, id).await?;
    let payload = serde_json::to_value(&request).map_err(ApiError::internal)?;
    let previous = sqlx::query_as::<_, (Uuid, Json<serde_json::Value>, Json<ReviewResponse>)>(
        "SELECT enrollment_id, request, response FROM reviews WHERE idempotency_key = $1",
    )
    .bind(key)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((enrollment_id, original_request, original_response)) = previous {
        if enrollment_id != id || original_request.0 != payload {
            return Err(ApiError::conflict(
                "Idempotency key was used for a different request",
            ));
        }
        tx.commit().await?;
        return Ok(original_response.0);
    }
    if before.version != request.expected_version {
        return Err(ApiError::conflict(
            "Enrollment version has changed; fetch the current state",
        ));
    }
    let policy = infrastructure::policy(&mut *tx, &before.learner_id).await?;
    // Assign timestamps after taking the row lock so concurrent requests cannot
    // schedule relative to an instant earlier than the preceding review.
    let now = Utc::now();
    let selected = FsrsScheduler
        .preview(
            before.memory.as_ref(),
            before.last_review_at,
            now,
            &policy.settings,
        )
        .map_err(ApiError::internal)?
        .into_iter()
        .find(|choice| choice.rating == request.rating)
        .ok_or_else(|| ApiError::internal("missing scheduling choice"))?;
    let mut after = before.clone();
    after.version += 1;
    after.memory = Some(selected.memory);
    after.last_review_at = Some(now);
    after.next_review_at = selected.next_review_at;
    let response = ReviewResponse {
        review_id: Uuid::new_v4(),
        enrollment_id: id,
        reviewed_at: now,
        next_review_at: selected.next_review_at,
        interval_seconds: selected.interval_seconds,
        version: after.version,
        engine: ENGINE.into(),
        policy_version: policy.version,
    };
    sqlx::query("UPDATE enrollments SET memory=$2, next_review_at=$3, last_review_at=$4, version=$5 WHERE id=$1")
        .bind(id).bind(Json(&after.memory)).bind(after.next_review_at)
        .bind(now).bind(after.version).execute(&mut *tx).await?;
    sqlx::query(
        "INSERT INTO reviews (id,enrollment_id,version,idempotency_key,request,response,before_state,after_state,policy,engine,reviewed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
    ).bind(response.review_id).bind(id).bind(after.version).bind(key)
        .bind(Json(&request)).bind(Json(&response)).bind(Json(&before)).bind(Json(&after))
        .bind(Json(&policy)).bind(ENGINE).bind(now).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(response)
}
