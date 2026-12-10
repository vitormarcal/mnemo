use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CardState {
    New,
    Learning,
    Review,
    Relearning,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct Card {
    // Cached review responses from older versions have no direction flag.
    #[serde(default)]
    pub reverse: bool,
    /// Native Anki card ID, represented as a string to preserve integer precision.
    pub id: String,
    pub note_id: String,
    pub deck_id: String,
    /// Number of answers recorded by Anki.
    pub version: u32,
    pub state: CardState,
    pub suspended: bool,
    pub next_review_at: String,
    pub interval_days: u32,
    pub memory_state: Option<MemoryState>,
    pub desired_retention: Option<f32>,
    pub lapses: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct Content {
    pub explanation: String,
    pub question: String,
    pub answer: String,
    pub audio_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TranscriptAnchor {
    pub start: usize,
    pub end: usize,
    pub text: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct StorySource {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor: Option<TranscriptAnchor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clip: Option<SourceClip>,
    pub audio_id: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct Note {
    #[serde(default)]
    pub reverse_enabled: bool,
    pub source: Option<StorySource>,
    pub revision: String,
    pub id: String,
    pub content: Content,
    pub external_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct Phrase {
    pub card: Card,
    pub note: Note,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct Deck {
    pub can_delete: bool,
    pub id: String,
    pub name: String,
    pub speech: SpeechSettings,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct Counts {
    pub new: u32,
    pub learning: u32,
    pub review: u32,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct Queue {
    pub undo: Option<UndoTarget>,
    pub items: Vec<Phrase>,
    pub counts: Counts,
    pub engine: String,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct Dashboard {
    pub total_cards: usize,
    pub pending: u32,
    pub phrases: usize,
    pub unique_words: usize,
    pub next_review_at: Option<String>,
    pub decks: Vec<Deck>,
    pub engine: String,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum Rating {
    Again,
    Hard,
    Good,
    Easy,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct Choice {
    pub rating: Rating,
    pub label: String,
    pub interval_seconds: u32,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct Preview {
    pub card_id: String,
    pub version: u32,
    pub review_token: String,
    pub engine: String,
    pub choices: Vec<Choice>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct Review {
    pub review_id: String,
    pub card_id: String,
    pub version: u32,
    pub reviewed_at: String,
    pub interval_seconds: u32,
    pub engine: String,
    pub card: Card,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReviewInput {
    pub rating: Rating,
    pub expected_version: u32,
    pub review_token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SourceClip {
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewPhrase {
    pub source_anchor: Option<TranscriptAnchor>,
    #[serde(default)]
    pub reverse: bool,
    pub source_clip: Option<SourceClip>,
    pub source_audio_id: Option<String>,
    pub explanation: Option<String>,
    pub speech: Option<SpeechSettings>,
    pub question: String,
    pub answer: String,
    pub deck_id: Option<String>,
    pub external_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PhraseCheckInput {
    pub question: String,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct PhraseCheck {
    pub exists: bool,
    pub note_id: Option<String>,
    pub card_id: Option<String>,
    pub deck_name: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewDeck {
    pub name: String,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MoveCard {
    pub deck_id: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct QueueQuery {
    pub deck_id: Option<String>,
    pub limit: Option<u32>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HistoryQuery {
    pub after: Option<String>,
    pub limit: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct HistoryEntry {
    pub id: String,
    pub rating: String,
    pub interval: i32,
    pub previous_interval: i32,
    /// Raw native revlog factor; interpretation depends on the scheduler.
    pub factor: u32,
    pub duration_ms: u32,
    pub review_type: u32,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct History {
    pub items: Vec<HistoryEntry>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct EngineInfo {
    pub status: String,
    pub engine: String,
    pub anki_version: String,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct PhrasePage {
    pub items: Vec<Phrase>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LibraryQuery {
    pub deck_id: Option<String>,
    pub before: Option<String>,
    pub limit: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct ExamplesResult {
    pub added: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SpeechSettings {
    pub voice: String,
    #[serde(default)]
    pub rate: i16,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SpeechPreview {
    pub text: String,
    pub voice: String,
    #[serde(default)]
    pub rate: i16,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct Voice {
    pub id: String,
    pub name: String,
    pub locale: String,
    pub gender: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct MemoryState {
    /// FSRS stability in days.
    pub stability: f32,
    /// FSRS difficulty, between 1 and 10.
    pub difficulty: f32,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct Backup {
    pub id: String,
    pub created_at: String,
    pub size: u64,
}
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RestoreBackup {
    pub confirm: bool,
}
#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct RestoreResult {
    pub restored: bool,
    pub safety_backup: String,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EditNote {
    pub explanation: Option<String>,
    pub question: String,
    pub answer: String,
    pub expected_revision: String,
}
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DeleteNote {
    pub expected_revision: String,
    pub confirm: bool,
}
#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct Deleted {
    pub deleted: bool,
}
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SuspendCard {
    pub suspended: bool,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct UndoTarget {
    pub review_id: String,
    pub card_id: String,
}
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UndoReview {
    pub review_id: String,
}
#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct UndoResult {
    pub review_id: String,
    pub card: Card,
    pub engine: String,
}
#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct ImportResult {
    pub imported: bool,
    pub phrases: usize,
    pub safety_backup: String,
}
#[derive(Debug, ToSchema)]
pub struct CollectionUpload {
    #[schema(value_type=String,format=Binary)]
    pub package: String,
    pub confirm: bool,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DeleteDeck {
    pub confirm: bool,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct DeletedDeck {
    pub deleted: bool,
    pub deleted_deck_ids: Vec<String>,
    pub deleted_cards: usize,
    pub safety_backup: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct StatisticsQuery {
    pub deck_id: Option<String>,
    pub days: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct Statistics {
    pub calendar: StatisticsCalendar,
    pub engine: String,
    pub days: u32,
    pub graphs: serde_json::Value,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct StatisticsCalendar {
    pub today: String,
    pub reviews: std::collections::HashMap<String, u32>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PlaylistQuery {
    pub sort: Option<String>,
    pub goal: Option<u64>,
    pub deck_id: Option<String>,
    pub offset: Option<u32>,
    pub limit: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct PlaylistTrack {
    pub note_id: String,
    pub question: String,
    pub answer: String,
    pub version: String,
    pub duration: Option<f64>,
    pub position: f64,
    pub listened: f64,
    pub plays: u32,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct PlaylistPage {
    pub items: Vec<PlaylistTrack>,
    pub next_offset: Option<u32>,
    pub total: usize,
    pub excluded: usize,
    pub duration: f64,
    pub unknown_duration: usize,
    pub listened: f64,
    pub resume_note_id: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PlaylistEdit {
    pub before_note_id: Option<String>,
    pub after_note_id: Option<String>,
    pub action: String,
    pub note_id: Option<String>,
    pub deck_id: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ListeningProgress {
    pub version: String,
    pub event_id: String,
    pub position: f64,
    pub listened: f64,
    #[serde(default)]
    pub completed: bool,
    pub duration: Option<f64>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PlaylistPageRequest {
    pub sort: Option<String>,
    pub deck_id: Option<String>,
    pub goal: u64,
    pub limit: Option<u32>,
    #[serde(default)]
    pub exclude_note_ids: Vec<String>,
}
