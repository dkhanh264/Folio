//! Calls arrive on a single Kotlin worker. Only cancellation runs on the UI thread.
use super::{Model, Result, check_cancel, nano::Nano, turbo::Turbo};
use crate::{
    model::VieNeuModel,
    speech::{text_norm::SPOKEN_SPACE, zero_text},
};
use jni::{
    JNIEnv,
    objects::{JObject, JString},
    sys::{jlong, jshortArray},
};
use std::{
    cell::RefCell,
    collections::HashMap,
    fs,
    io::Read,
    path::Path,
    sync::atomic::{AtomicI64, Ordering},
};

enum Engine {
    Zero(Box<Model>, Vec<f32>),
    Nano(Box<Nano>),
    Turbo(Box<Turbo>),
}

struct Reader {
    id: String,
    phones: HashMap<String, String>,
    engine: Engine,
}

thread_local! {
    static READER: RefCell<Option<Reader>> = const { RefCell::new(None) };
}
static GENERATION: AtomicI64 = AtomicI64::new(0);

pub(super) fn environment() -> Result<super::Environment> {
    static ENV: std::sync::LazyLock<std::result::Result<super::Environment, String>> =
        std::sync::LazyLock::new(|| {
            ort::init_from("libonnxruntime.so").map_err(|e| e.to_string())?;
            ort::init()
                .with_name("Folio Android")
                .with_telemetry(false)
                .build()
                .map_err(|e| e.to_string())
        });
    Ok(ENV.clone()?)
}

pub(super) fn floats(path: &Path, count: usize) -> Result<Vec<f32>> {
    // Android ABIs are little endian. Read the 50 MB Turbo embedding table
    // directly into aligned storage, avoiding a second full-size allocation.
    let mut file = fs::File::open(path)?;
    if file.metadata()?.len() != (count * 4) as u64 {
        return Err("Invalid VieNeu tensor".into());
    }
    let mut values = vec![0.0; count];
    file.read_exact(bytemuck::cast_slice_mut(&mut values))?;
    Ok(values)
}

fn zero_key(id: &str) -> Result<&str> {
    id.strip_prefix("zerotts:int8:")
        .filter(|key| zero_text::PRESETS.iter().any(|(k, _)| k == key))
        .ok_or_else(|| "Invalid ZeroTTS preset".into())
}

impl Reader {
    // Changing speaker within a pack only replaces the conditioning tensors.
    // The graph sessions, tokenizers and pronunciation table stay resident.
    fn select(&mut self, root: &Path, id: &str) -> Result<bool> {
        if self.id == id {
            return Ok(true);
        }
        match (&mut self.engine, VieNeuModel::from_voice_id(id)) {
            (Engine::Zero(_, voice), None) => {
                *voice = Model::load_voice(root, root, zero_key(id)?)?
            }
            (Engine::Turbo(model), Some((VieNeuModel::Turbo, name))) => model.select(root, name)?,
            (Engine::Nano(model), Some((VieNeuModel::Nano, name))) => model.select(root, name)?,
            _ => return Ok(false),
        }
        self.id = id.to_owned();
        Ok(true)
    }

    fn open(root: &Path, id: &str, cancelled: &impl Fn() -> bool) -> Result<Self> {
        check_cancel(cancelled)?;
        let mut phones = HashMap::new();
        let engine = if let Some((model, name)) = VieNeuModel::from_voice_id(id) {
            phones = serde_json::from_slice(&fs::read(root.join("phones.json"))?)?;
            let env = environment()?;
            check_cancel(cancelled)?;
            match model {
                VieNeuModel::Nano => Engine::Nano(Box::new(Nano::open(&env, root, name)?)),
                VieNeuModel::Turbo => Engine::Turbo(Box::new(Turbo::open(&env, root, name)?)),
            }
        } else {
            let key = zero_key(id)?;
            Engine::Zero(
                Box::new(Model::open(root, cancelled)?),
                Model::load_voice(root, root, key)?,
            )
        };
        Ok(Self {
            id: id.to_owned(),
            phones,
            engine,
        })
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

    fn render(&mut self, text: &str, cancelled: &impl Fn() -> bool) -> Result<Vec<i16>> {
        check_cancel(cancelled)?;
        let text = zero_text::normalized_sentence(text).replace(SPOKEN_SPACE, " ");
        if !text.chars().any(char::is_alphanumeric) {
            return Ok(vec![0; 4800]);
        }
        let phones = if self.phones.is_empty() {
            String::new()
        } else {
            self.phonemes(&text)
        };
        let pcm = match &mut self.engine {
            Engine::Zero(model, voice) => model
                .render_phrase(&text, voice, 182, cancelled)
                .or_else(|_| model.render_phrase(&text, voice, 43, cancelled))?,
            Engine::Nano(model) => model.render(&phones, cancelled)?,
            Engine::Turbo(model) => model.render(&phones, cancelled)?,
        };
        check_cancel(cancelled)?;
        if !pcm.iter().all(|v| v.is_finite()) || !pcm.iter().any(|v| v.abs() > 0.002) {
            return Err("Invalid speech audio".into());
        }
        Ok(pcm.into_iter().map(|v| (v * 32767.0) as i16).collect())
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_folio_reader_NeuralSpeech_invalidate(
    _: JNIEnv,
    _: JObject,
) -> jlong {
    GENERATION.fetch_add(1, Ordering::Relaxed) + 1
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_folio_reader_NeuralSpeech_release(_: JNIEnv, _: JObject) {
    READER.set(None);
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_folio_reader_NeuralSpeech_render(
    mut env: JNIEnv,
    _: JObject,
    root: JString,
    id: JString,
    text: JString,
    generation: jlong,
) -> jshortArray {
    let cancelled = || GENERATION.load(Ordering::Relaxed) != generation;
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<_> {
        let root: String = env.get_string(&root)?.into();
        let id: String = env.get_string(&id)?.into();
        let text: String = env.get_string(&text)?.into();
        let pcm = READER.with_borrow_mut(|slot| -> Result<_> {
            check_cancel(&cancelled)?;
            let root = Path::new(&root);
            if let Some(reader) = slot
                && reader.select(root, &id)?
            {
                return reader.render(&text, &cancelled);
            }
            *slot = None;
            let reader = slot.insert(Reader::open(root, &id, &cancelled)?);
            reader.render(&text, &cancelled)
        })?;
        let output = env.new_short_array(pcm.len().try_into()?)?;
        env.set_short_array_region(&output, 0, &pcm)?;
        Ok(output.into_raw())
    }))
    .unwrap_or_else(|_| Err("Native synthesis failed".into()));
    result.unwrap_or_else(|error| {
        if !cancelled() {
            let _ = env.throw_new("java/lang/IllegalStateException", error.to_string());
        }
        std::ptr::null_mut()
    })
}
