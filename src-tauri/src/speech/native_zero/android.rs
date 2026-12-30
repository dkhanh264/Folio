//! Calls arrive on a single Kotlin worker. Only cancellation runs on the UI thread.
use super::{Model, Result, check_cancel, mobile::Speaker};
use crate::{
    model::VieNeuModel,
    speech::{text_norm::SPOKEN_SPACE, vina, zero_text},
};
use jni::{
    JNIEnv,
    objects::{JObject, JString},
    sys::{jlong, jshortArray},
};
use std::{
    cell::RefCell,
    path::Path,
    sync::atomic::{AtomicI64, Ordering},
};

enum Engine {
    Vina(Box<vina_tts::Tts>, &'static str),
    Zero(Box<Model>, Vec<f32>),
    VieNeu(Box<Speaker>),
}

struct Reader {
    id: String,
    engine: Engine,
}

thread_local! {
    static READER: RefCell<Option<Reader>> = const { RefCell::new(None) };
}
static GENERATION: AtomicI64 = AtomicI64::new(0);

fn zero_key(id: &str) -> Result<&str> {
    id.strip_prefix("zerotts:int8:")
        .filter(|key| {
            zero_text::PRESETS.iter().any(|(k, _)| k == key)
                || super::super::android_custom_key(key)
        })
        .ok_or_else(|| "Invalid ZeroTTS preset".into())
}

impl Reader {
    // Changing speaker within a pack only replaces the conditioning tensors.
    // The graph sessions, tokenizers and pronunciation table stay resident.
    fn select(&mut self, root: &Path, id: &str) -> Result<bool> {
        if self.id == id {
            return Ok(true);
        }
        if let Some(name) = vina::preset(id) {
            let Engine::Vina(_, current) = &mut self.engine else {
                return Ok(false);
            };
            *current = name;
            self.id = id.to_owned();
            return Ok(true);
        }
        match (&mut self.engine, VieNeuModel::from_voice_id(id)) {
            (Engine::Zero(_, voice), None) => {
                *voice = Model::load_voice(root, &root.join("imported"), zero_key(id)?)?
            }
            (Engine::VieNeu(speaker), Some((model, name))) => {
                if !speaker.select(root, model, name)? {
                    return Ok(false);
                }
            }
            _ => return Ok(false),
        }
        self.id = id.to_owned();
        Ok(true)
    }

    fn open(root: &Path, id: &str, cancelled: &impl Fn() -> bool) -> Result<Self> {
        check_cancel(cancelled)?;
        let engine = if let Some(name) = vina::preset(id) {
            Engine::Vina(vina::open(root)?, name)
        } else if let Some((model, name)) = VieNeuModel::from_voice_id(id) {
            Engine::VieNeu(Box::new(Speaker::open(root, model, name, cancelled)?))
        } else {
            let key = zero_key(id)?;
            Engine::Zero(
                Box::new(Model::open(root, cancelled)?),
                Model::load_voice(root, &root.join("imported"), key)?,
            )
        };
        Ok(Self {
            id: id.to_owned(),
            engine,
        })
    }

    fn render(&mut self, text: &str, cancelled: &impl Fn() -> bool) -> Result<Vec<i16>> {
        check_cancel(cancelled)?;
        let text = zero_text::normalized_sentence(text).replace(SPOKEN_SPACE, " ");
        if !text.chars().any(char::is_alphanumeric) {
            return Ok(vec![0; 4800]);
        }
        let (pcm, rate) = match &mut self.engine {
            Engine::Vina(tts, name) => (vina::render(tts, name, &text, cancelled)?, 48_000),
            Engine::Zero(model, voice) => (
                model
                    .render_phrase(&text, voice, 182, cancelled)
                    .or_else(|_| model.render_phrase(&text, voice, 43, cancelled))?,
                48_000,
            ),
            Engine::VieNeu(speaker) => speaker.render(&text, cancelled)?,
        };
        check_cancel(cancelled)?;
        if !pcm.iter().all(|v| v.is_finite()) || !pcm.iter().any(|v| v.abs() > 0.002) {
            return Err("Invalid speech audio".into());
        }
        let mut samples: Vec<i16> = pcm.into_iter().map(|v| (v * 32767.0) as i16).collect();
        let bytes =
            crate::speech::transition::finish(bytemuck::cast_slice_mut(&mut samples), rate, None);
        samples.truncate(bytes / 2);
        Ok(samples)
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
pub extern "system" fn Java_io_folio_reader_NeuralSpeech_warm(
    mut env: JNIEnv,
    _: JObject,
    root: JString,
    id: JString,
) {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<()> {
        let root: String = env.get_string(&root)?.into();
        let id: String = env.get_string(&id)?.into();
        READER.with_borrow_mut(|slot| -> Result<()> {
            if slot.is_none() {
                *slot = Some(Reader::open(Path::new(&root), &id, &|| false)?);
            }
            Ok(())
        })
    }))
    .unwrap_or_else(|_| Err("Voice preload failed".into()));
    if let Err(error) = result {
        let _ = env.throw_new("java/lang/IllegalStateException", error.to_string());
    }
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
