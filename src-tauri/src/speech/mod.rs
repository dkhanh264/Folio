use crate::model::*;
use tauri::{State, ipc::Channel};

#[cfg(windows)]
mod neural;
#[cfg(windows)]
mod sherpa;
#[cfg(windows)]
mod text_norm;
#[cfg(windows)]
mod windows;

fn unavailable() -> LibraryError {
    LibraryError::new(
        ErrorCode::SpeechUnavailable,
        "System voices are unavailable",
    )
}

#[cfg(windows)]
fn failed(detail: impl ToString) -> LibraryError {
    LibraryError::new(ErrorCode::SpeechFailed, detail.to_string())
}

#[cfg(windows)]
pub use windows::SpeechEngine;

#[cfg(not(windows))]
pub struct SpeechEngine;

#[cfg(not(windows))]
impl SpeechEngine {
    pub fn new(_: Option<std::path::PathBuf>) -> Self {
        Self
    }
}

#[tauri::command]
pub async fn speech_voices(state: State<'_, SpeechEngine>) -> LibraryResult<Vec<SpeechVoice>> {
    #[cfg(windows)]
    {
        let piper = state.has_piper();
        crate::background(move || windows::voices(piper)).await
    }
    #[cfg(not(windows))]
    {
        let _ = state;
        Err(unavailable())
    }
}

#[tauri::command]
pub fn speech_start(
    state: State<'_, SpeechEngine>,
    session: String,
    batch: SpeechBatch,
    options: SpeechOptions,
    events: Channel<SpeechEvent>,
) -> LibraryResult<()> {
    #[cfg(windows)]
    return state.start(session, batch, options, events);
    #[cfg(not(windows))]
    {
        let _ = (state, session, batch, options, events);
        Err(unavailable())
    }
}

#[tauri::command]
pub fn speech_enqueue(
    state: State<'_, SpeechEngine>,
    session: String,
    batch: SpeechBatch,
) -> LibraryResult<()> {
    #[cfg(windows)]
    return state.enqueue(session, batch);
    #[cfg(not(windows))]
    {
        let _ = (state, session, batch);
        Err(unavailable())
    }
}

#[tauri::command]
pub fn speech_control(
    state: State<'_, SpeechEngine>,
    session: String,
    control: SpeechControl,
) -> LibraryResult<()> {
    #[cfg(windows)]
    return state.control(session, control);
    #[cfg(not(windows))]
    {
        let _ = (state, session, control);
        Err(unavailable())
    }
}
