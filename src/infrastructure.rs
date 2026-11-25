use sqlx::{PgPool, Postgres, Transaction, types::Json};
use uuid::Uuid;

use crate::{
    domain::{PolicySettings, StudyPolicy},
    error::ApiError,
    models::Enrollment,
};

pub async fn enrollment(pool: &PgPool, id: Uuid) -> Result<Enrollment, ApiError> {
    sqlx::query_scalar::<_, Json<Enrollment>>("SELECT to_jsonb(e) FROM enrollments e WHERE id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .map(|row| row.0)
        .ok_or_else(ApiError::not_found)
}

pub async fn lock_enrollment(
    tx: &mut Transaction<'_, Postgres>,
    id: Uuid,
) -> Result<Enrollment, ApiError> {
    sqlx::query_scalar::<_, Json<Enrollment>>(
        "SELECT to_jsonb(e) FROM enrollments e WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .map(|row| row.0)
    .ok_or_else(ApiError::not_found)
}

#[derive(sqlx::FromRow)]
struct PolicyRow {
    desired_retention: f32,
    maximum_interval_days: i32,
    again_delay_seconds: i32,
    version: i64,
}

pub async fn policy<'e, E>(executor: E, learner: &str) -> Result<StudyPolicy, ApiError>
where
    E: sqlx::Executor<'e, Database = Postgres>,
{
    let row = sqlx::query_as::<_, PolicyRow>("SELECT * FROM study_policies WHERE learner_id = $1")
        .bind(learner)
        .fetch_optional(executor)
        .await?;
    Ok(match row {
        Some(row) => StudyPolicy {
            learner_id: learner.into(),
            version: row.version,
            settings: PolicySettings {
                desired_retention: row.desired_retention,
                maximum_interval_days: row.maximum_interval_days,
                again_delay_seconds: row.again_delay_seconds,
            },
        },
        None => StudyPolicy {
            learner_id: learner.into(),
            version: 0,
            settings: PolicySettings::default(),
        },
    })
}
