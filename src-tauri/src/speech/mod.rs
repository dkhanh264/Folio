use crate::model::*;
use tauri::{State, ipc::Channel};

#[cfg(all(
    feature = "native-zerotts",
    any(target_os = "ios", all(test, any(windows, target_os = "linux")))
))]
mod native_zero;

#[cfg(folio_narration)]
mod buffering;
#[cfg(folio_narration)]
mod engine;
#[cfg(folio_narration)]
mod neural;
#[cfg(folio_narration)]
mod packs;
#[cfg(windows)]
mod pcm_player;
#[cfg(target_os = "linux")]
#[path = "linux_pcm.rs"]
mod pcm_player;
#[cfg(all(target_os = "ios", feature = "native-zerotts"))]
#[path = "ios_pcm.rs"]
mod pcm_player;
#[cfg(folio_narration)]
mod text_norm;
#[cfg(any(windows, target_os = "linux"))]
mod vieneu;
#[cfg(folio_narration)]
mod zero_text;
#[cfg(any(windows, target_os = "linux"))]
mod zero_tts;
#[cfg(all(target_os = "ios", feature = "native-zerotts"))]
#[path = "ios_zero.rs"]
mod zero_tts;

fn unavailable() -> LibraryError {
    LibraryError::new(
        ErrorCode::SpeechUnavailable,
        "Offline reading is unavailable on this device",
    )
}

#[cfg(folio_narration)]
fn failed(detail: impl ToString) -> LibraryError {
    LibraryError::new(ErrorCode::SpeechFailed, detail.to_string())
}

#[cfg(folio_narration)]
pub use engine::SpeechEngine;

#[cfg(not(folio_narration))]
pub struct SpeechEngine;

#[cfg(not(folio_narration))]
impl SpeechEngine {
    pub fn new(_: Option<std::path::PathBuf>, _: Option<std::path::PathBuf>) -> Self {
        Self
    }
}

#[tauri::command]
pub async fn speech_voices(state: State<'_, SpeechEngine>) -> LibraryResult<VoiceLibrary> {
    #[cfg(folio_narration)]
    {
        let packs = state.voice_resources();
        crate::background(move || Ok(engine::voices(packs.as_deref()))).await
    }
    #[cfg(not(folio_narration))]
    {
        let _ = state;
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn speech_download_zero_tts(
    state: State<'_, SpeechEngine>,
) -> LibraryResult<VoiceLibrary> {
    #[cfg(folio_narration)]
    {
        let store = state.voice_resources().ok_or_else(unavailable)?;
        crate::background(move || {
            store.install_zero_tts()?;
            Ok(engine::voices(Some(&store)))
        })
        .await
    }
    #[cfg(not(folio_narration))]
    {
        let _ = state;
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn speech_download_vieneu(
    state: State<'_, SpeechEngine>,
    model: VieNeuModel,
) -> LibraryResult<VoiceLibrary> {
    #[cfg(any(windows, target_os = "linux"))]
    {
        let store = state.voice_resources().ok_or_else(unavailable)?;
        crate::background(move || {
            store.install_vieneu(model)?;
            Ok(engine::voices(Some(&store)))
        })
        .await
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = (state, model);
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn speech_import_voice(
    window: tauri::WebviewWindow,
    state: State<'_, SpeechEngine>,
    title: String,
) -> LibraryResult<Option<SpeechVoice>> {
    #[cfg(folio_narration)]
    {
        use tauri_plugin_dialog::{DialogExt, FileAccessMode};

        let store = state.voice_resources().ok_or_else(unavailable)?;
        crate::background(move || {
            let picker = window
                .dialog()
                .file()
                .set_title(title)
                .add_filter("ZeroWeight Audio ZIP", &["zip"])
                .set_file_access_mode(FileAccessMode::Copy);
            #[cfg(desktop)]
            let picker = picker.set_parent(&window);
            let selected = picker.blocking_pick_file();
            let Some(archive) = selected else {
                return Ok(None);
            };
            store.import_voice(&crate::picked_path(archive)?).map(Some)
        })
        .await
    }
    #[cfg(not(folio_narration))]
    {
        let _ = (window, state, title);
        Err(unavailable())
    }
}

#[tauri::command]
pub fn speech_prepare(
    state: State<'_, SpeechEngine>,
    session: String,
    batch: SpeechBatch,
    options: SpeechOptions,
) -> LibraryResult<()> {
    #[cfg(any(
        target_os = "linux",
        all(target_os = "ios", feature = "native-zerotts")
    ))]
    return state.prepare(session, batch, options);
    #[cfg(not(any(
        target_os = "linux",
        all(target_os = "ios", feature = "native-zerotts")
    )))]
    {
        let _ = (state, session, batch, options);
        Ok(())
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
    #[cfg(folio_narration)]
    return state.start(session, batch, options, events);
    #[cfg(not(folio_narration))]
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
    #[cfg(folio_narration)]
    return state.enqueue(session, batch);
    #[cfg(not(folio_narration))]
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
    #[cfg(folio_narration)]
    return state.control(session, control);
    #[cfg(not(folio_narration))]
    {
        let _ = (state, session, control);
        Err(unavailable())
    }
}
