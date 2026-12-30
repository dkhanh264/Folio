use super::{Model, RATE, Result, alignment::Aligner, check_cancel};
use crate::speech::{
    neural::{Audio, pcm_wave},
    zero_text::normalized_sentence,
};
use std::path::{Path, PathBuf};

pub(in crate::speech) struct Renderer {
    pack: PathBuf,
    imported: PathBuf,
    model: Model,
    aligner: Aligner,
    voice: Option<(String, Vec<f32>)>,
}

impl Renderer {
    pub(in crate::speech) fn open(
        pack: &Path,
        imported: &Path,
        alignment: &Path,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Self> {
        let model = Model::open(pack, cancelled)?;
        check_cancel(cancelled)?;
        let aligner = Aligner::open(alignment)?;
        Ok(Self {
            pack: pack.into(),
            imported: imported.into(),
            model,
            aligner,
            voice: None,
        })
    }

    pub(in crate::speech) fn generate(
        &mut self,
        source: &str,
        key: &str,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Audio> {
        check_cancel(cancelled)?;
        let sentence = normalized_sentence(source);
        if self
            .voice
            .as_ref()
            .is_none_or(|(current, _)| current != key)
        {
            let voice = Model::load_voice(&self.pack, &self.imported, key)?;
            self.voice = Some((key.to_owned(), voice));
        }
        let voice = &self.voice.as_ref().expect("selected voice").1;
        for seed in [182, 43] {
            if let Ok(samples) = self.model.render_phrase(&sentence, voice, seed, cancelled) {
                check_cancel(cancelled)?;
                let alignment = self.aligner.analyze(&sentence, &samples)?;
                if !alignment.missing_tail() {
                    return Ok(Audio {
                        wave: pcm_wave(&samples, RATE)?,
                        words: alignment.finish(source, &sentence),
                    });
                }
            }
            check_cancel(cancelled)?;
        }
        let split = split_phrase(&sentence).ok_or("ZeroTTS could not read the full sentence")?;
        let mut samples = render_part(
            &mut self.model,
            &self.aligner,
            voice,
            &sentence[..split],
            0,
            cancelled,
        )?;
        samples.resize(samples.len() + RATE as usize * 45 / 1000, 0.0);
        samples.extend(render_part(
            &mut self.model,
            &self.aligner,
            voice,
            &sentence[split..],
            0,
            cancelled,
        )?);
        check_cancel(cancelled)?;
        let alignment = self.aligner.analyze(&sentence, &samples)?;
        if alignment.missing_tail() {
            return Err("ZeroTTS could not read the end of the sentence".into());
        }
        Ok(Audio {
            wave: pcm_wave(&samples, RATE)?,
            words: alignment.finish(source, &sentence),
        })
    }
}

fn render_part(
    model: &mut Model,
    aligner: &Aligner,
    voice: &[f32],
    text: &str,
    depth: usize,
    cancelled: &impl Fn() -> bool,
) -> Result<Vec<f32>> {
    let mut last_error = None;
    for seed in [182, 43] {
        match model.render_phrase(text.trim(), voice, seed, cancelled) {
            Ok(audio) => {
                check_cancel(cancelled)?;
                if !aligner.analyze(text, &audio)?.missing_tail() {
                    return Ok(audio);
                }
            }
            Err(error) => last_error = Some(error),
        }
        check_cancel(cancelled)?;
    }
    if depth < 4
        && let Some(split) = split_phrase(text)
    {
        let mut first = render_part(model, aligner, voice, &text[..split], depth + 1, cancelled)?;
        first.resize(first.len() + RATE as usize * 45 / 1000, 0.0);
        first.extend(render_part(
            model,
            aligner,
            voice,
            &text[split..],
            depth + 1,
            cancelled,
        )?);
        return Ok(first);
    }
    Err(last_error.unwrap_or_else(|| "ZeroTTS could not read part of the sentence".into()))
}

fn split_phrase(text: &str) -> Option<usize> {
    let middle = text.len() / 2;
    let boundaries: Vec<_> = text
        .match_indices(' ')
        .map(|(index, _)| index)
        .filter(|index| *index >= text.len() / 4 && *index <= text.len() * 3 / 4)
        .collect();
    boundaries.into_iter().min_by_key(|&index| {
        let pause = text[..index].ends_with([',', ';', ':', '—']);
        (!pause, index.abs_diff(middle))
    })
}

#[cfg(target_os = "ios")]
pub(in crate::speech) struct VinaRenderer {
    tts: Box<vina_tts::Tts>,
    aligner: Aligner,
}

#[cfg(target_os = "ios")]
impl VinaRenderer {
    pub(in crate::speech) fn open(root: &Path, alignment: &Path) -> Result<Self> {
        Ok(Self {
            tts: crate::speech::vina::open(root)?,
            aligner: Aligner::open(alignment)?,
        })
    }

    pub(in crate::speech) fn generate(
        &self,
        source: &str,
        key: &str,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Audio> {
        check_cancel(cancelled)?;
        let sentence = normalized_sentence(source);
        let samples = crate::speech::vina::render(&self.tts, key, &sentence, cancelled)?;
        let alignment = self.aligner.analyze(&sentence, &samples)?;
        check_cancel(cancelled)?;
        Ok(Audio {
            wave: pcm_wave(&samples, RATE)?,
            words: alignment.finish(source, &sentence),
        })
    }
}

pub(in crate::speech) struct MobileRenderer {
    root: PathBuf,
    model: crate::model::VieNeuModel,
    speaker: super::mobile::Speaker,
    aligner: Aligner,
}

impl MobileRenderer {
    pub(in crate::speech) fn open(
        root: &Path,
        model: crate::model::VieNeuModel,
        alignment: &Path,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Self> {
        let speaker = super::mobile::Speaker::open(root, model, model.presets()[0], cancelled)?;
        check_cancel(cancelled)?;
        Ok(Self {
            root: root.into(),
            model,
            speaker,
            aligner: Aligner::open(alignment)?,
        })
    }

    pub(in crate::speech) fn generate(
        &mut self,
        source: &str,
        key: &str,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Audio> {
        check_cancel(cancelled)?;
        if !self.model.presets().contains(&key)
            || !self.speaker.select(&self.root, self.model, key)?
        {
            return Err("Unknown speaker".into());
        }
        let sentence = normalized_sentence(source);
        let text = sentence.replace(crate::speech::text_norm::SPOKEN_SPACE, " ");
        let (samples, hz) = self.speaker.render(&text, cancelled)?;
        check_cancel(cancelled)?;
        // Both the iOS player and recognizer expect a 48 kHz time base.
        let samples = if hz == 24_000 {
            let mut expanded = Vec::with_capacity(2 * samples.len());
            for (i, &v) in samples.iter().enumerate() {
                expanded.extend([v, 0.5 * (v + samples.get(i + 1).copied().unwrap_or(v))]);
            }
            expanded
        } else {
            samples
        };
        let alignment = self.aligner.analyze(&sentence, &samples)?;
        check_cancel(cancelled)?;
        Ok(Audio {
            wave: pcm_wave(&samples, RATE)?,
            words: alignment.finish(source, &sentence),
        })
    }
}

#[cfg(test)]
#[test]
#[ignore = "requires prepared mobile profiles, downloaded weights and native ONNX libraries"]
fn mobile_voices_read_and_switch_without_reloading() -> Result<()> {
    #[cfg(not(target_os = "ios"))]
    if let Some(dll) = std::env::var_os("ORT_DYLIB_PATH") {
        let _ = ort::init_from(dll)?;
    }
    let root = PathBuf::from(std::env::var_os("FOLIO_MOBILE_QA").unwrap());
    for model in crate::model::VieNeuModel::ALL {
        let mut reader = MobileRenderer::open(
            &root.join(model.mode()),
            model,
            &root.join("vi-align"),
            &|| false,
        )?;
        let mut previous = vec![];
        for voice in &model.presets()[..2] {
            let audio = reader.generate(
                "Chiều hôm ấy, nắng vàng trải nhẹ trên con đường nhỏ.",
                voice,
                &|| false,
            )?;
            assert!(audio.wave.len() > RATE as usize && !audio.words.is_empty());
            assert_ne!(audio.wave, previous);
            println!(
                "{}: {} bytes, {} words",
                voice,
                audio.wave.len(),
                audio.words.len()
            );
            previous = audio.wave;
        }
    }
    Ok(())
}
