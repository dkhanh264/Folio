//! Mobile VieNeu inference. Android and iOS share weights, pronunciation and tensors.
use super::{Result, check_cancel, nano::Nano, turbo::Turbo};
use crate::model::VieNeuModel;
use std::{collections::HashMap, fs, io::Read, path::Path};

pub(super) fn floats(path: &Path, count: usize) -> Result<Vec<f32>> {
    // Mobile ABIs are little endian. Read the 50 MB Turbo embedding table
    // directly into aligned storage, avoiding a second full-size allocation.
    #[cfg(not(target_os = "android"))]
    if !path.is_file()
        && matches!(
            path.file_stem().and_then(|s| s.to_str()),
            Some("text_emb" | "audio_emb")
        )
    {
        // The two tables are contiguous little-endian NPY members of the
        // verified archive. Avoid storing a second copy on the device.
        let mut archive =
            zip::ZipArchive::new(fs::File::open(path.with_file_name("vieneu_v3_heads.npz"))?)?;
        let mut array = archive.by_name(
            path.with_extension("npy")
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or("Missing tensor name")?,
        )?;
        let mut header = [0u8; 128];
        array.read_exact(&mut header)?;
        if array.size() != 128 + (count as u64) * 4
            || !header.starts_with(b"\x93NUMPY\x01\x00\x76\x00")
            || !std::str::from_utf8(&header[10..])?.contains("'<f4'")
        {
            return Err("Invalid embedding table".into());
        }
        let mut values = vec![0.0; count];
        array.read_exact(bytemuck::cast_slice_mut(&mut values))?;
        return Ok(values);
    }
    let mut file = fs::File::open(path)?;
    if file.metadata()?.len() != (count * 4) as u64 {
        return Err("Invalid VieNeu tensor".into());
    }
    let mut values = vec![0.0; count];
    file.read_exact(bytemuck::cast_slice_mut(&mut values))?;
    Ok(values)
}

enum Model {
    Nano(Box<Nano>),
    Turbo(Box<Turbo>),
}

pub(super) struct Speaker {
    model: Model,
    phones: HashMap<String, String>,
    current: String,
}

impl Speaker {
    pub(super) fn open(
        root: &Path,
        model: VieNeuModel,
        name: &str,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Self> {
        check_cancel(cancelled)?;
        let phones = serde_json::from_slice(&fs::read(root.join("phones.json"))?)?;
        let env = super::environment()?;
        check_cancel(cancelled)?;
        let model = match model {
            VieNeuModel::Nano => Model::Nano(Box::new(Nano::open(&env, root, name)?)),
            VieNeuModel::Turbo => Model::Turbo(Box::new(Turbo::open(&env, root, name)?)),
        };
        Ok(Self {
            model,
            phones,
            current: name.into(),
        })
    }

    pub(super) fn select(&mut self, root: &Path, model: VieNeuModel, name: &str) -> Result<bool> {
        match (&mut self.model, model) {
            (Model::Nano(m), VieNeuModel::Nano) => {
                if self.current != name {
                    m.select(root, name)?
                }
            }
            (Model::Turbo(m), VieNeuModel::Turbo) => {
                if self.current != name {
                    m.select(root, name)?
                }
            }
            _ => return Ok(false),
        }
        self.current = name.to_owned();
        Ok(true)
    }

    pub(super) fn render(
        &mut self,
        text: &str,
        cancelled: &impl Fn() -> bool,
    ) -> Result<(Vec<f32>, usize)> {
        let phones = self.phonemes(text);
        check_cancel(cancelled)?;
        let (audio, hz) = match &mut self.model {
            Model::Nano(m) => (m.render(&phones, cancelled)?, 24_000),
            Model::Turbo(m) => (m.render(&phones, cancelled)?, 48_000),
        };
        if !audio.iter().all(|v| v.is_finite()) || !audio.iter().any(|v| v.abs() > 0.002) {
            return Err("Invalid speech audio".into());
        }
        Ok((audio, hz))
    }
    fn phonemes(&self, text: &str) -> String {
        let mut result = String::new();
        let mut word = String::new();
        for c in text.to_lowercase().chars().chain([' ']) {
            if c.is_alphabetic() {
                word.push(c);
                continue;
            }
            if !word.is_empty() {
                if !result.is_empty() {
                    result.push(' ');
                }
                if let Some(phones) = self.phones.get(&word) {
                    result.push_str(phones);
                } else {
                    // Spell out foreign words absent from the Vietnamese syllable table.
                    for letter in word.chars() {
                        if let Some(sound) = self.phones.get(&letter.to_string()) {
                            result.push_str(sound);
                        }
                    }
                }
                word.clear();
            }
            match c {
                '.' | '!' | '?' | ',' => result.push(c),
                ';' | ':' | '—' => result.push(','),
                _ => (),
            }
        }
        result
    }
}
