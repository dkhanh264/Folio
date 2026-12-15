use crate::model::*;
use tauri::{State, ipc::Channel};

#[cfg(any(
    target_os = "android",
    all(
        feature = "native-zerotts",
        any(target_os = "ios", all(test, any(windows, target_os = "linux")))
    )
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
#[cfg(any(folio_narration, target_os = "android"))]
mod text_norm;
#[cfg(any(windows, target_os = "linux", target_os = "android"))]
mod vieneu;
#[cfg(any(folio_narration, target_os = "android"))]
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

#[cfg(target_os = "android")]
pub use crate::android::Android as SpeechEngine;

#[cfg(target_os = "android")]
fn android_presets() -> impl Iterator<Item = SpeechVoice> {
    zero_text::PRESETS
        .into_iter()
        .map(|(key, name)| SpeechVoice {
            id: format!("zerotts:int8:{key}"),
            name: format!("ZeroTTS – {name}"),
            language: "vi-VN".into(),
        })
        .chain(
            VieNeuModel::ALL
                .into_iter()
                .flat_map(|model| model.presets().iter().map(move |name| model.describe(name))),
        )
}

#[cfg(not(any(folio_narration, target_os = "android")))]
pub struct SpeechEngine;

#[cfg(not(any(folio_narration, target_os = "android")))]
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
    #[cfg(target_os = "android")]
    {
        #[derive(serde::Deserialize)]
        struct Catalog {
            installed: Vec<String>,
            system: Vec<SpeechVoice>,
        }
        let catalog: Catalog = state
            .0
            .run_mobile_plugin_async("voices", ())
            .await
            .map_err(|_| unavailable())?;
        let installed = |key: &str| catalog.installed.iter().any(|pack| pack == key);
        let mut voices = android_presets()
            .filter(|voice| {
                let key =
                    VieNeuModel::from_voice_id(&voice.id).map_or("zero", |(model, _)| model.mode());
                installed(key)
            })
            .collect::<Vec<_>>();
        voices.extend(catalog.system);
        Ok(VoiceLibrary {
            voices,
            zero_tts_downloadable: !installed("zero"),
            vie_neu_downloadable: VieNeuModel::ALL
                .into_iter()
                .filter(|model| !installed(model.mode()))
                .collect(),
        })
    }
    #[cfg(not(any(folio_narration, target_os = "android")))]
    {
        let _ = state;
        Err(unavailable())
    }
}

#[cfg(target_os = "android")]
async fn android_download(
    state: State<'_, SpeechEngine>,
    pack: &str,
    on_progress: Channel<u8>,
) -> LibraryResult<VoiceLibrary> {
    state
        .0
        .run_mobile_plugin_async::<()>(
            "downloadPack",
            serde_json::json!({ "pack": pack, "onProgress": on_progress }),
        )
        .await
        .map_err(|e| LibraryError::new(ErrorCode::VoiceDownloadFailed, e.to_string()))?;
    speech_voices(state).await
}

#[tauri::command]
pub async fn speech_download_zero_tts(
    state: State<'_, SpeechEngine>,
    on_progress: Channel<u8>,
) -> LibraryResult<VoiceLibrary> {
    #[cfg(target_os = "android")]
    return android_download(state, "zero", on_progress).await;
    #[cfg(not(target_os = "android"))]
    let _ = on_progress;
    #[cfg(folio_narration)]
    {
        let store = state.voice_resources().ok_or_else(unavailable)?;
        crate::background(move || {
            store.install_zero_tts()?;
            Ok(engine::voices(Some(&store)))
        })
        .await
    }
    #[cfg(not(any(folio_narration, target_os = "android")))]
    {
        let _ = state;
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn speech_download_vieneu(
    state: State<'_, SpeechEngine>,
    model: VieNeuModel,
    on_progress: Channel<u8>,
) -> LibraryResult<VoiceLibrary> {
    #[cfg(target_os = "android")]
    return android_download(state, model.mode(), on_progress).await;
    #[cfg(not(target_os = "android"))]
    let _ = on_progress;
    #[cfg(any(windows, target_os = "linux"))]
    {
        let store = state.voice_resources().ok_or_else(unavailable)?;
        crate::background(move || {
            store.install_vieneu(model)?;
            Ok(engine::voices(Some(&store)))
        })
        .await
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "android")))]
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
pub async fn speech_prepare(
    state: State<'_, SpeechEngine>,
    session: String,
    batch: SpeechBatch,
    options: SpeechOptions,
) -> LibraryResult<()> {
    #[cfg(target_os = "android")]
    {
        let Some(voice) = android_presets().find(|v| Some(&v.id) == options.voice_id.as_ref())
        else {
            return Ok(());
        };
        if batch.sentences.is_empty() || batch.sentences.len() > 2 {
            return Err(unavailable());
        }
        return state
            .0
            .run_mobile_plugin_async(
                "prepare",
                serde_json::json!({"session": session, "voiceId": voice.id, "batch": batch}),
            )
            .await
            .map_err(|_| unavailable());
    }
    #[cfg(folio_narration)]
    return state.prepare(session, batch, options);
    #[cfg(not(any(folio_narration, target_os = "android")))]
    {
        let _ = (state, session, batch, options);
        Ok(())
    }
}

#[tauri::command]
pub async fn speech_start(
    state: State<'_, SpeechEngine>,
    session: String,
    batch: SpeechBatch,
    options: SpeechOptions,
    events: Channel<SpeechEvent>,
) -> LibraryResult<()> {
    #[cfg(folio_narration)]
    return state.start(session, batch, options, events);
    #[cfg(target_os = "android")]
    return state
        .0
        .run_mobile_plugin_async(
            "start",
            serde_json::json!({
                "preset": android_presets().find(|v| Some(&v.id) == options.voice_id.as_ref()),
                "session": session, "batch": batch, "options": options, "events": events
            }),
        )
        .await
        .map_err(|_| unavailable());
    #[cfg(not(any(folio_narration, target_os = "android")))]
    {
        let _ = (state, session, batch, options, events);
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn speech_enqueue(
    state: State<'_, SpeechEngine>,
    session: String,
    batch: SpeechBatch,
) -> LibraryResult<()> {
    #[cfg(folio_narration)]
    return state.enqueue(session, batch);
    #[cfg(target_os = "android")]
    return state
        .0
        .run_mobile_plugin_async(
            "enqueue",
            serde_json::json!({
                "session": session, "batch": batch
            }),
        )
        .await
        .map_err(|_| unavailable());
    #[cfg(not(any(folio_narration, target_os = "android")))]
    {
        let _ = (state, session, batch);
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn speech_control(
    state: State<'_, SpeechEngine>,
    session: String,
    control: SpeechControl,
) -> LibraryResult<()> {
    #[cfg(folio_narration)]
    return state.control(session, control);
    #[cfg(target_os = "android")]
    return state
        .0
        .run_mobile_plugin_async(
            "control",
            serde_json::json!({
                "session": session, "control": control
            }),
        )
        .await
        .map_err(|_| unavailable());
    #[cfg(not(any(folio_narration, target_os = "android")))]
    {
        let _ = (state, session, control);
        Err(unavailable())
    }
}
