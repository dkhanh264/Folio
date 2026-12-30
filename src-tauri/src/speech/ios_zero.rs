use super::{
    native_zero::{
        renderer::{MobileRenderer, Renderer, VinaRenderer},
        stage_voice,
    },
    neural::{Audio, Engine},
    packs::verify_zero_tts,
};
use crate::model::{ErrorCode, LibraryError, LibraryResult, VieNeuModel};
use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

pub struct Runtime {
    micro: PathBuf,
    alignment: PathBuf,
}

impl Runtime {
    pub fn find(resources: Option<&Path>) -> Option<Self> {
        let resources = resources?;
        let runtime = Self {
            micro: resources.join("zero-tts/micro"),
            alignment: resources.join("zero-tts/vi-align"),
        };
        runtime
            .micro
            .join("speech.vina")
            .is_file()
            .then_some(runtime)
    }

    pub fn micro(&self) -> PathBuf {
        self.micro.clone()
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

pub enum Synthesizer {
    Vina(Box<VinaRenderer>),
    Default(Box<Renderer>),
    Mobile(Box<MobileRenderer>),
}

impl Runtime {
    pub fn prepare_speakers(&self, folder: &Path, model: VieNeuModel) -> std::io::Result<()> {
        let source = self.micro.with_file_name("speakers");
        for file in [
            "phones.json",
            "sea-g2p-LICENSE",
            "vieneu-LICENSE",
            "vieneu-NOTICE",
        ] {
            std::fs::copy(source.join(file), folder.join(file))?;
        }
        for entry in std::fs::read_dir(source.join(model.mode()))? {
            let entry = entry?;
            std::fs::copy(entry.path(), folder.join(entry.file_name()))?;
        }
        Ok(())
    }
}

pub fn verify_speakers(root: &Path, model: VieNeuModel) -> Result<(), String> {
    let (extension, shared) = match model {
        VieNeuModel::Nano => ("f32", "null.f32"),
        VieNeuModel::Turbo => ("json", "projection.onnx"),
    };
    if !root.join("phones.json").is_file()
        || !root.join(shared).is_file()
        || !model
            .presets()
            .iter()
            .all(|name| root.join(format!("{name}.{extension}")).is_file())
    {
        return Err("Missing speaker data".into());
    }
    Ok(())
}

impl Synthesizer {
    pub fn open(
        store: &super::packs::VoicePacks,
        model: Engine,
        release: &AtomicBool,
    ) -> Result<Self, String> {
        if model == Engine::Vina {
            return VinaRenderer::open(&store.runtime().micro(), &store.runtime().alignment)
                .map(|renderer| Self::Vina(Box::new(renderer)))
                .map_err(|e| e.to_string());
        }
        if let Engine::VieNeu(model) = model {
            let root = store.vieneu(model);
            super::packs::verify_vieneu(model, &root)?;
            return MobileRenderer::open(&root, model, &store.runtime().alignment, &|| {
                release.load(Ordering::Relaxed)
            })
            .map(|r| Self::Mobile(Box::new(r)))
            .map_err(|e| e.to_string());
        }
        let root = store.zero_tts();
        verify_zero_tts(&root)?;
        Renderer::open(
            &root,
            &store.imported_root(),
            &store.runtime().alignment,
            &|| release.load(Ordering::Relaxed),
        )
        .map(|r| Self::Default(Box::new(r)))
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
        let cancelled = || cancel.load(Ordering::Relaxed) || release.load(Ordering::Relaxed);
        match self {
            Self::Vina(renderer) => renderer.generate(text, voice, &cancelled),
            Self::Default(renderer) => renderer.generate(text, voice, &cancelled),
            Self::Mobile(renderer) => renderer.generate(text, voice, &cancelled),
        }
        .map_err(|error| error.to_string())
    }
}
