use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

pub const ENGINE: &str = "fsrs-rs/7.0.0;model=FSRS-7;parameters=default;policy=1";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum Rating {
    Again,
    Hard,
    Good,
    Easy,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, ToSchema)]
pub struct Memory {
    pub stability: f32,
    pub difficulty: f32,
    pub stability_fast: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PolicySettings {
    pub desired_retention: f32,
    pub maximum_interval_days: i32,
    pub again_delay_seconds: i32,
}

impl Default for PolicySettings {
    fn default() -> Self {
        Self {
            desired_retention: 0.9,
            maximum_interval_days: 36500,
            again_delay_seconds: 60,
        }
    }
}

impl PolicySettings {
    pub fn validate(&self) -> Result<(), &'static str> {
        if !self.desired_retention.is_finite() || !(0.7..=0.99).contains(&self.desired_retention) {
            return Err("desired_retention must be between 0.7 and 0.99");
        }
        if !(1..=36500).contains(&self.maximum_interval_days) {
            return Err("maximum_interval_days must be between 1 and 36500");
        }
        if !(60..=86400).contains(&self.again_delay_seconds) {
            return Err("again_delay_seconds must be between 60 and 86400");
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct StudyPolicy {
    pub learner_id: String,
    /// Zero means the default policy has not been customized.
    pub version: i64,
    pub settings: PolicySettings,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct Schedule {
    pub rating: Rating,
    pub memory: Memory,
    pub interval_seconds: i64,
    pub next_review_at: DateTime<Utc>,
}

pub trait Scheduler {
    fn preview(
        &self,
        memory: Option<&Memory>,
        last_review: Option<DateTime<Utc>>,
        now: DateTime<Utc>,
        policy: &PolicySettings,
    ) -> Result<Vec<Schedule>, String>;
}

#[derive(Clone, Copy)]
pub struct FsrsScheduler;

impl Scheduler for FsrsScheduler {
    fn preview(
        &self,
        memory: Option<&Memory>,
        last_review: Option<DateTime<Utc>>,
        now: DateTime<Utc>,
        policy: &PolicySettings,
    ) -> Result<Vec<Schedule>, String> {
        policy.validate()?;
        let elapsed_seconds = last_review.map_or(0, |last| (now - last).num_seconds());
        if elapsed_seconds < 0 {
            return Err("review timestamp precedes the previous review".to_owned());
        }
        let memory = memory.map(|m| fsrs::MemoryState {
            stability: m.stability,
            difficulty: m.difficulty,
            stability_fast: m.stability_fast,
        });
        let states = fsrs::FSRS::default()
            .next_states_with_elapsed_days(
                memory,
                policy.desired_retention,
                elapsed_seconds as f32 / 86400.0,
            )
            .map_err(|error| error.to_string())?;
        [
            (Rating::Again, states.again),
            (Rating::Hard, states.hard),
            (Rating::Good, states.good),
            (Rating::Easy, states.easy),
        ]
        .into_iter()
        .map(|(rating, state)| {
            if !state.interval.is_finite() || state.interval < 0.0 {
                return Err("scheduler produced an invalid interval".to_owned());
            }
            // Explicit MVP policy: failure retries after a short delay; other
            // ratings use FSRS intervals, with a minimum of one minute.
            let seconds = if rating == Rating::Again {
                i64::from(policy.again_delay_seconds)
            } else {
                (f64::from(state.interval) * 86400.0)
                    .round()
                    .clamp(60.0, f64::from(policy.maximum_interval_days) * 86400.0)
                    as i64
            };
            let due = now
                .checked_add_signed(Duration::seconds(seconds))
                .ok_or("scheduled date exceeds the supported range")?;
            Ok(Schedule {
                rating,
                memory: Memory {
                    stability: state.memory.stability,
                    difficulty: state.memory.difficulty,
                    stability_fast: state.memory.stability_fast,
                },
                interval_seconds: seconds,
                next_review_at: due,
            })
        })
        .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failure_retries_and_intervals_are_capped() {
        let now = Utc::now();
        let policy = PolicySettings {
            maximum_interval_days: 1,
            ..PolicySettings::default()
        };
        let choices = FsrsScheduler.preview(None, None, now, &policy).unwrap();
        assert_eq!(choices.len(), 4);
        assert_eq!(choices[0].rating, Rating::Again);
        assert_eq!(choices[0].next_review_at, now + Duration::seconds(60));
        for choice in choices {
            assert!((60..=86400).contains(&choice.interval_seconds));
            assert!(choice.memory.stability > 0.0);
            assert!(choice.memory.stability_fast > 0.0);
        }
    }

    #[test]
    fn same_day_and_overdue_reviews_use_elapsed_time() {
        let now = Utc::now();
        let policy = PolicySettings::default();
        let initial = FsrsScheduler.preview(None, None, now, &policy).unwrap();
        let memory = &initial[2].memory;
        let short = FsrsScheduler
            .preview(Some(memory), Some(now), now + Duration::minutes(1), &policy)
            .unwrap();
        let overdue = FsrsScheduler
            .preview(Some(memory), Some(now), now + Duration::days(30), &policy)
            .unwrap();
        assert_ne!(short[2].memory, overdue[2].memory);
    }

    #[test]
    fn rejects_invalid_policy_and_backwards_clock() {
        let now = Utc::now();
        assert!(
            FsrsScheduler
                .preview(
                    None,
                    Some(now + Duration::hours(1)),
                    now,
                    &PolicySettings::default()
                )
                .is_err()
        );
        assert!(
            PolicySettings {
                desired_retention: f32::NAN,
                ..PolicySettings::default()
            }
            .validate()
            .is_err()
        );
    }
}
