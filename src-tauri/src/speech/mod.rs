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
#[cfg(folio_narration)]
mod phrasing;
#[cfg(any(folio_narration, target_os = "android"))]
mod text_norm;
#[cfg(any(folio_narration, target_os = "android"))]
mod transition;
#[cfg(any(folio_narration, target_os = "android"))]
mod vieneu;
#[cfg(any(folio_narration, target_os = "android"))]
mod vina;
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
    vina::catalog().chain(
        zero_text::PRESETS
            .into_iter()
            .map(|(key, name)| SpeechVoice {
                id: format!("zerotts:int8:{key}"),
                name: name.to_owned(),
                language: "vi-VN".into(),
            })
            .chain(
                VieNeuModel::ALL
                    .into_iter()
                    .flat_map(|model| model.presets().iter().map(move |name| model.describe(name))),
            ),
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
            sizes: std::collections::HashMap<String, u64>,
            system: Vec<SpeechVoice>,
        }
        let catalog: Catalog = state
            .0
            .run_mobile_plugin_async(
                "voices",
                serde_json::json!({
                    "ids": android_presets().map(|v| v.id).collect::<Vec<_>>()
                }),
            )
            .await
            .map_err(|_| unavailable())?;
        let mut library = VoiceLibrary::default();
        for voice in android_presets() {
            if catalog.installed.contains(&voice.id) {
                library.voices.push(voice);
            } else if let Some(&bytes) = catalog.sizes.get(&voice.id) {
                library.downloads.push(VoiceDownload { voice, bytes });
            }
        }
        library.voices.extend(catalog.system);
        Ok(library)
    }
    #[cfg(not(any(folio_narration, target_os = "android")))]
    {
        let _ = state;
        Err(unavailable())
    }
}

#[tauri::command]
pub async fn speech_download_voice(
    state: State<'_, SpeechEngine>,
    voice_id: String,
    on_progress: Channel<u8>,
) -> LibraryResult<VoiceLibrary> {
    #[cfg(target_os = "android")]
    {
        let preset = android_presets()
            .find(|v| v.id == voice_id)
            .ok_or_else(unavailable)?;
        if vina::preset(&preset.id).is_some() {
            return speech_voices(state).await;
        }
        let pack = VieNeuModel::from_voice_id(&preset.id).map_or("zero", |(m, _)| m.mode());
        state.0.run_mobile_plugin_async::<()>(
            "downloadPack",
            serde_json::json!({ "pack": pack, "voiceId": preset.id, "onProgress": on_progress }),
        ).await.map_err(|e| LibraryError::new(ErrorCode::VoiceDownloadFailed, e.to_string()))?;
        speech_voices(state).await
    }
    #[cfg(folio_narration)]
    {
        let store = state.voice_resources().ok_or_else(unavailable)?;
        let voice = neural::Voice::from_id(&voice_id).ok_or_else(unavailable)?;
        crate::background(move || {
            let _ = on_progress.send(0);
            let report = |percent| {
                let _ = on_progress.send(percent);
            };
            match voice.engine() {
                neural::Engine::Vina => {}
                neural::Engine::VieNeu(model) => {
                    store.install_vieneu(model, voice.key(), report)?
                }
                neural::Engine::Zero => store.install_preset(voice.key(), report)?,
            }
            let library = engine::voices(Some(&store));
            let _ = on_progress.send(100);
            Ok(library)
        })
        .await
    }
    #[cfg(not(any(folio_narration, target_os = "android")))]
    {
        let _ = (state, voice_id, on_progress);
        Err(unavailable())
    }
}

#[cfg(target_os = "android")]
fn android_custom_key(key: &str) -> bool {
    key.strip_prefix("custom-").is_some_and(|hash| {
        hash.len() == 64
            && hash
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    })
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
    #[cfg(target_os = "android")]
    {
        use sha2::{Digest, Sha256};
        use std::{fs, io::Read};
        use tauri::Manager;
        use tauri_plugin_dialog::{DialogExt, FileAccessMode};
        let folder: String = state
            .0
            .run_mobile_plugin_async("importDirectory", serde_json::json!({}))
            .await
            .map_err(|_| unavailable())?;
        crate::background(move || {
            let error =
                |e: std::io::Error| LibraryError::new(ErrorCode::VoiceImportFailed, e.to_string());
            let file = window
                .dialog()
                .file()
                .set_title(title)
                .add_filter(
                    "ZIP",
                    &[
                        "application/zip",
                        "application/x-zip-compressed",
                        "application/octet-stream",
                    ],
                )
                .set_file_access_mode(FileAccessMode::Copy)
                .blocking_pick_file();
            let Some(file) = file else { return Ok(None) };
            let mut input =
                crate::android::open(window.app_handle(), file)?.take(64 * 1024 * 1024 + 1);
            fs::create_dir_all(&folder).map_err(error)?;
            let temp = tempfile::tempdir_in(&folder).map_err(error)?;
            let zip = temp.path().join("Folio.zip");
            std::io::copy(&mut input, &mut fs::File::create(&zip).map_err(error)?)
                .map_err(error)?;
            let staged = temp.path().join("speaker");
            fs::create_dir(&staged).map_err(error)?;
            native_zero::stage_voice(&zip, &staged)
                .map_err(|e| LibraryError::new(ErrorCode::InvalidVoicePack, e.to_string()))?;
            let data = fs::read(staged.join("voice.npy")).map_err(error)?;
            let hash = Sha256::digest(data)
                .iter()
                .map(|v| format!("{v:02x}"))
                .collect::<String>();
            let key = format!("custom-{hash}");
            let dest = std::path::Path::new(&folder).join(&key);
            if !dest.exists() {
                fs::rename(&staged, &dest).map_err(error)?;
            }
            let meta: serde_json::Value =
                serde_json::from_slice(&fs::read(dest.join("meta.json")).map_err(error)?)
                    .map_err(|_| unavailable())?;
            Ok(Some(SpeechVoice {
                id: format!("zerotts:int8:{key}"),
                name: meta["name"].as_str().ok_or_else(unavailable)?.to_owned(),
                language: meta["language"]
                    .as_str()
                    .ok_or_else(unavailable)?
                    .to_owned(),
            }))
        })
        .await
    }
    #[cfg(not(any(folio_narration, target_os = "android")))]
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
        let id = options
            .voice_id
            .unwrap_or_else(|| vina::describe(vina::DEFAULT).id);
        if !android_presets().any(|v| v.id == id)
            && !id
                .strip_prefix("zerotts:int8:")
                .is_some_and(android_custom_key)
        {
            return Ok(());
        }
        if batch.sentences.len() > 2 {
            return Err(unavailable());
        }
        return state
            .0
            .run_mobile_plugin_async(
                "prepare",
                serde_json::json!({"session": session, "voiceId": id, "batch": batch}),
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
    title: Option<String>,
    batch: SpeechBatch,
    options: SpeechOptions,
    events: Channel<SpeechEvent>,
) -> LibraryResult<()> {
    #[cfg(not(target_os = "android"))]
    let _ = title;
    #[cfg(folio_narration)]
    return state.start(session, batch, options, events);
    #[cfg(target_os = "android")]
    return state
        .0
        .run_mobile_plugin_async(
            "start",
            serde_json::json!({
                "preset": match options.voice_id.as_deref() {
                    Some(id) => android_presets().find(|v| v.id == id),
                    None => Some(vina::describe(vina::DEFAULT)),
                },
                "title": title,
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
