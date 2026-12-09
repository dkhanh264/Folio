use super::{
    native_zero::{renderer::Renderer, stage_voice},
    neural::Audio,
    packs::verify_zero_tts,
};
use crate::model::{ErrorCode, LibraryError, LibraryResult};
use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

pub struct Runtime {
    model: PathBuf,
    alignment: PathBuf,
}

impl Runtime {
    pub fn find(resources: Option<&Path>) -> Option<Self> {
        let resources = resources?;
        let runtime = Self {
            model: resources.join("zero-tts/model"),
            alignment: resources.join("zero-tts/vi-align"),
        };
        runtime
            .model
            .join("config.json")
            .is_file()
            .then_some(runtime)
    }

    pub fn model_path(&self) -> &Path {
        &self.model
    }

    pub fn stage_voice(&self, _: &Path, archive: &Path, destination: &Path) -> LibraryResult<()> {
        stage_voice(archive, destination).map_err(|error| {
            let code = if error.is::<std::io::Error>() {
                ErrorCode::VoiceImportFailed
            } else {
                ErrorCode::InvalidVoicePack
            };
            LibraryError::new(code, error.to_string())
        })
    }
}

pub struct Synthesizer(Renderer);

impl Synthesizer {
    pub fn open(
        store: &super::packs::VoicePacks,
        _: Option<crate::model::VieNeuModel>,
        release: &AtomicBool,
    ) -> Result<Self, String> {
        let root = store.zero_tts();
        verify_zero_tts(&root)?;
        Renderer::open(
            &root,
            &store.imported_root(),
            &store.runtime().alignment,
            &|| release.load(Ordering::Relaxed),
        )
        .map(Self)
        .map_err(|error| error.to_string())
    }

    pub fn is_running(&self) -> bool {
        true
    }

    pub fn generate(
        &mut self,
        text: &str,
        voice: &str,
        cancel: &AtomicBool,
        release: &AtomicBool,
    ) -> Result<Audio, String> {
        self.0
            .generate(text, voice, &|| {
                cancel.load(Ordering::Relaxed) || release.load(Ordering::Relaxed)
            })
            .map_err(|error| error.to_string())
    }
}
