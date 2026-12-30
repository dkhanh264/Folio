use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(target_os = "android", allow(dead_code))] // Includes desktop-only voice pack errors.
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum ErrorCode {
    InvalidEpub,
    ProtectedEpub,
    Duplicate,
    FileUnavailable,
    InvalidCover,
    Storage,
    NotFound,
    EmptyTitle,
    EmptyCollection,
    DuplicateCollection,
    Picker,
    InvalidPosition,
    InvalidAnnotation,
    SpeechUnavailable,
    SpeechFailed,
    ZeroTtsUnavailable,
    VoiceDownloadFailed,
    InvalidVoicePack,
    VoiceImportFailed,
}

#[derive(Debug, Serialize, thiserror::Error)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[error("{code:?}: {detail}")]
pub struct LibraryError {
    pub code: ErrorCode,
    pub detail: String,
}

impl LibraryError {
    pub fn new(code: ErrorCode, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }
}

impl From<rusqlite::Error> for LibraryError {
    fn from(error: rusqlite::Error) -> Self {
        Self::new(ErrorCode::Storage, error.to_string())
    }
}

impl From<std::io::Error> for LibraryError {
    fn from(error: std::io::Error) -> Self {
        Self::new(ErrorCode::Storage, error.to_string())
    }
}

pub type LibraryResult<T> = Result<T, LibraryError>;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum BookStatus {
    #[default]
    Want,
    Reading,
    Finished,
}

impl BookStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Want => "want",
            Self::Reading => "reading",
            Self::Finished => "finished",
        }
    }
}

impl rusqlite::types::FromSql for BookStatus {
    fn column_result(value: rusqlite::types::ValueRef<'_>) -> rusqlite::types::FromSqlResult<Self> {
        match value.as_str()? {
            "want" => Ok(Self::Want),
            "reading" => Ok(Self::Reading),
            "finished" => Ok(Self::Finished),
            _ => Err(rusqlite::types::FromSqlError::InvalidType),
        }
    }
}

#[derive(Clone, Copy, Default, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum BookSort {
    #[default]
    Recent,
    Title,
    Author,
    Added,
}

#[derive(Default, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct LibraryFilter {
    pub query: String,
    pub sort: BookSort,
    pub status: Option<BookStatus>,
    pub collection_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct Book {
    pub id: String,
    pub title: String,
    pub author: String,
    pub language: String,
    pub cover_key: Option<String>,
    pub status: BookStatus,
    pub progress_pct: f64,
    pub collection_ids: Vec<String>,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: String,
    pub name: String,
    pub book_count: u32,
}

#[derive(Default, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct LibrarySnapshot {
    pub books: Vec<Book>,
    pub collections: Vec<Collection>,
    pub total: u32,
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct BookUpdate {
    pub id: String,
    pub title: String,
    pub author: String,
    pub language: String,
    pub status: BookStatus,
    pub collection_ids: Vec<String>,
}

#[derive(Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    pub name: String,
    pub index: u32,
    pub total: u32,
    #[cfg_attr(test, ts(type = "number"))]
    pub bytes_read: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub bytes_total: u64,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ImportFailure {
    pub name: String,
    pub error: LibraryError,
}

#[derive(Default, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ImportSummary {
    pub imported: u32,
    pub failures: Vec<ImportFailure>,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ReaderBook {
    pub title: String,
    pub language: String,
    pub cfi: Option<String>,
    pub entries: Vec<EpubEntry>,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct EpubEntry {
    pub name: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub size: u64,
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ReadingPosition {
    pub cfi: String,
    pub fraction: f64,
    pub finished: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum ReaderTheme {
    #[default]
    System,
    Light,
    Sepia,
    Gray,
    Dark,
    Black,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum ReaderFont {
    #[default]
    Original,
    Literata,
    NotoSerif,
    Inter,
    BeVietnamPro,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum ReaderFlow {
    #[default]
    Paginated,
    Scrolled,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", default)]
pub struct ReaderSettings {
    pub theme: ReaderTheme,
    pub font: ReaderFont,
    pub flow: ReaderFlow,
    pub font_size: u16,
    pub line_height: f64,
    pub margin: u16,
    pub justify: bool,
    pub hyphenate: bool,
    pub animate: bool,
}

impl Default for ReaderSettings {
    fn default() -> Self {
        Self {
            theme: ReaderTheme::System,
            font: ReaderFont::Original,
            flow: ReaderFlow::Paginated,
            font_size: 19,
            line_height: 1.55,
            margin: 30,
            justify: false,
            hyphenate: false,
            animate: true,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum AnnotationKind {
    Highlight,
    Note,
    Bookmark,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum HighlightStyle {
    Yellow,
    Green,
    Blue,
    Pink,
    Purple,
    Underline,
}

#[derive(Debug, Deserialize, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct AnnotationDraft {
    pub kind: AnnotationKind,
    pub cfi: String,
    pub text: String,
    pub note: Option<String>,
    pub color: Option<HighlightStyle>,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    pub id: String,
    #[serde(flatten)]
    pub annotation: AnnotationDraft,
    #[cfg_attr(test, ts(type = "number"))]
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(target_os = "android", derive(Deserialize))]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct SpeechVoice {
    pub id: String,
    pub name: String,
    pub language: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "lowercase")]
pub enum VieNeuModel {
    Turbo,
    Nano,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct VoiceDownload {
    pub voice: SpeechVoice,
    #[cfg_attr(test, ts(type = "number"))]
    pub bytes: u64,
}

#[derive(Debug, Default, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct VoiceLibrary {
    pub voices: Vec<SpeechVoice>,
    pub downloads: Vec<VoiceDownload>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[cfg_attr(target_os = "android", derive(Serialize))]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum Delivery {
    Neutral,
    Dialogue,
    Reply,
    Soft,
    Strong,
}

#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(target_os = "android", derive(Serialize))]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct SpokenSentence {
    pub id: String,
    pub text: String,
    #[cfg_attr(test, ts(optional))]
    pub pause_ms: Option<u16>,
    #[cfg_attr(test, ts(optional))]
    pub delivery: Option<Delivery>,
}

#[derive(Debug, Deserialize)]
#[cfg_attr(target_os = "android", derive(Serialize))]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct SpeechBatch {
    pub sentences: Vec<SpokenSentence>,
    pub complete: bool,
}

#[derive(Debug, Deserialize)]
#[cfg_attr(target_os = "android", derive(Serialize))]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct SpeechOptions {
    pub voice_id: Option<String>,
    pub rate: f64,
    pub stop_after_minutes: Option<u32>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[cfg_attr(target_os = "android", derive(Serialize))]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum SpeechControl {
    Pause,
    Resume,
    Cancel,
    Stop,
}

#[derive(Debug, Serialize)]
#[cfg_attr(target_os = "android", allow(dead_code))] // On Android the Kotlin plugin emits these events.
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SpeechEvent {
    SentenceStarted { id: String, voice: SpeechVoice },
    WordBoundary { id: String, start: i32, end: i32 },
    QueueLow,
    Paused,
    Resumed,
    Ended,
    Error { code: ErrorCode },
}

#[cfg(test)]
#[test]
fn ipc_bindings_match_rust() {
    use ts_rs::{Config, TS};
    let config = Config::default();
    let declarations = [
        ErrorCode::decl(&config),
        LibraryError::decl(&config),
        BookStatus::decl(&config),
        BookSort::decl(&config),
        LibraryFilter::decl(&config),
        Book::decl(&config),
        Collection::decl(&config),
        LibrarySnapshot::decl(&config),
        BookUpdate::decl(&config),
        ImportProgress::decl(&config),
        ImportFailure::decl(&config),
        ImportSummary::decl(&config),
        ReaderBook::decl(&config),
        EpubEntry::decl(&config),
        ReadingPosition::decl(&config),
        ReaderTheme::decl(&config),
        ReaderFont::decl(&config),
        ReaderFlow::decl(&config),
        ReaderSettings::decl(&config),
        AnnotationKind::decl(&config),
        HighlightStyle::decl(&config),
        AnnotationDraft::decl(&config),
        Annotation::decl(&config),
        SpeechVoice::decl(&config),
        VieNeuModel::decl(&config),
        VoiceDownload::decl(&config),
        VoiceLibrary::decl(&config),
        Delivery::decl(&config),
        SpokenSentence::decl(&config),
        SpeechBatch::decl(&config),
        SpeechOptions::decl(&config),
        SpeechControl::decl(&config),
        SpeechEvent::decl(&config),
    ];
    let expected = format!(
        "// Generated by the ipc_bindings_match_rust test.\n\nexport {}\n",
        declarations.join("\n\nexport ")
    );
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/ipc.generated.ts");
    if std::env::var_os("FOLIO_UPDATE_BINDINGS").is_some() {
        std::fs::write(&path, &expected).unwrap();
    }
    let actual = std::fs::read_to_string(&path)
        .unwrap()
        .replace("\r\n", "\n");
    assert_eq!(
        actual, expected,
        "Run the test with FOLIO_UPDATE_BINDINGS=1"
    );
}
