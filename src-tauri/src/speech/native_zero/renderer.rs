use super::{Model, RATE, Result, alignment::Aligner, check_cancel};
use crate::speech::{
    neural::{Audio, pcm_wave},
    zero_text::normalized_sentence,
};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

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
                        words: alignment.finish(source),
                        render_time: Duration::ZERO,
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
            words: alignment.finish(source),
            render_time: Duration::ZERO,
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
