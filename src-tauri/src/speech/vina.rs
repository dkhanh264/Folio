//! Vina Micro 0.2.0 embeds the same 25 preset keys as VieNeu v3 Turbo.
use crate::model::{SpeechVoice, VieNeuModel};
use std::path::Path;
use vina_tts::{Options, Tts};

pub const PREFIX: &str = "vina:micro:";
pub const DEFAULT: &str = "Mai Anh";

pub fn preset(id: &str) -> Option<&'static str> {
    let name = id.strip_prefix(PREFIX)?;
    VieNeuModel::Turbo
        .presets()
        .iter()
        .copied()
        .find(|&p| p == name)
}

pub fn describe(name: &str) -> SpeechVoice {
    SpeechVoice {
        id: format!("{PREFIX}{name}"),
        name: format!("{name} · Vina Micro"),
        language: "vi-VN".into(),
    }
}

pub fn catalog() -> impl Iterator<Item = SpeechVoice> {
    std::iter::once(DEFAULT)
        .chain(
            VieNeuModel::Turbo
                .presets()
                .iter()
                .copied()
                .filter(|&name| name != DEFAULT),
        )
        .map(describe)
}

pub fn open(root: &Path) -> Result<Box<Tts>, String> {
    Tts::open(root).map(Box::new).map_err(|e| e.to_string())
}

pub fn render(
    tts: &Tts,
    name: &str,
    sentence: &str,
    cancelled: &impl Fn() -> bool,
) -> Result<Vec<f32>, String> {
    let options = Options {
        voice: name.into(),
        seed: 1,
        ..Default::default()
    };
    // Keep bracketed text and speaker labels in books from changing voices.
    let text = sentence.replace([super::text_norm::SPOKEN_SPACE, '[', ']', '@'], " ");
    let mut samples = Vec::new();
    let mut overflow = false;
    tts.stream(&text, &options, |chunk| {
        overflow = samples.len() + chunk.len() > (16 * 1024 * 1024 - 44) / 2;
        if overflow || cancelled() {
            return false;
        }
        samples.extend_from_slice(chunk);
        true
    })
    .map_err(|e| e.to_string())?;
    if cancelled()
        || overflow
        || !samples.iter().all(|s| s.is_finite())
        || !samples.iter().any(|s| s.abs() > 0.002)
    {
        return Err("Cancelled or invalid Vina Micro audio".into());
    }
    Ok(samples)
}
