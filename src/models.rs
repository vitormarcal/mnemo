use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::domain::{Memory, Rating, Schedule, StudyPolicy};

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateItem {
    pub external_id: Option<String>,
    #[serde(default = "empty_object")]
    pub content: Value,
}

fn empty_object() -> Value {
    serde_json::json!({})
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct Item {
    pub id: Uuid,
    pub external_id: Option<String>,
    pub content: Value,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateEnrollment {
    pub item_id: Uuid,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct Enrollment {
    pub id: Uuid,
    pub learner_id: String,
    pub item_id: Uuid,
    pub memory: Option<Memory>,
    pub next_review_at: DateTime<Utc>,
    pub last_review_at: Option<DateTime<Utc>>,
    pub version: i64,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReviewRequest {
    pub rating: Rating,
    /// Version returned by the last enrollment read or review response.
    pub expected_version: i64,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct ReviewResponse {
    pub review_id: Uuid,
    pub enrollment_id: Uuid,
    pub reviewed_at: DateTime<Utc>,
    pub next_review_at: DateTime<Utc>,
    pub interval_seconds: i64,
    pub version: i64,
    pub engine: String,
    pub policy_version: i64,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct PreviewResponse {
    pub enrollment_id: Uuid,
    pub version: i64,
    pub calculated_at: DateTime<Utc>,
    pub engine: String,
    pub policy: StudyPolicy,
    pub choices: Vec<Schedule>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct QueueQuery {
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct QueueResponse {
    pub as_of: DateTime<Utc>,
    pub items: Vec<Enrollment>,
    pub has_more: bool,
}

#[derive(Debug, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct HistoryQuery {
    pub after_version: Option<i64>,
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct ReviewRecord {
    pub id: Uuid,
    pub enrollment_id: Uuid,
    pub version: i64,
    pub request: ReviewRequest,
    pub response: ReviewResponse,
    pub before_state: Enrollment,
    pub after_state: Enrollment,
    pub policy: StudyPolicy,
    pub engine: String,
    pub reviewed_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct HistoryResponse {
    pub items: Vec<ReviewRecord>,
    pub next_after_version: Option<i64>,
}
