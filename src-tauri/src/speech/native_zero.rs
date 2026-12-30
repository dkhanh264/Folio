//! ONNX Runtime implementation of the pinned ZeroTTS graph contract.
//! The ZeroWeight AI reference implementation is MIT licensed. See zero-tts/NOTICE.

#[cfg(not(target_os = "android"))]
mod alignment;
#[cfg(target_os = "android")]
mod android;
mod arrays;
mod codec;
mod mobile;
mod nano;
#[cfg(not(target_os = "android"))]
pub(super) mod renderer;
mod turbo;

#[cfg(any(target_os = "ios", target_os = "android"))]
pub(super) use arrays::stage_voice;

use ort::{
    environment::Environment,
    session::{
        Session,
        builder::{GraphOptimizationLevel, SessionBuilder},
    },
    value::{DynValue, Tensor},
};
use rand_mt::Mt;
use serde::Deserialize;
use std::{error::Error, fs, path::Path};
use tokenizers::Tokenizer;
use unicode_normalization::UnicodeNormalization;

type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;

const BATCH: usize = 2;
const CODEBOOKS: usize = 16;
const CODES: usize = 1024;
const MAX_TOKENS: usize = 512;
const RATE: u32 = 48_000;

#[derive(Deserialize)]
struct Config {
    n_voice_queries: usize,
    d_model: usize,
    n_heads: usize,
    n_layers: usize,
    num_codebooks: usize,
    codebook_size: usize,
    sample_rate: u32,
}

pub(super) struct Model {
    config: Config,
    tokenizer: Tokenizer,
    encoder: Session,
    prefix: Session,
    local: Session,
    codec: codec::Codec,
    null_voice: Vec<f32>,
}

fn environment() -> Result<Environment> {
    static ENV: std::sync::LazyLock<std::result::Result<Environment, String>> =
        std::sync::LazyLock::new(|| {
            #[cfg(target_os = "android")]
            ort::init_from("libonnxruntime.so").map_err(|e| e.to_string())?;
            ort::init()
                .with_name("Folio Native")
                .with_telemetry(false)
                .build()
                .map_err(|e| e.to_string())
        });
    Ok(ENV.clone()?)
}

fn graph(environment: &Environment, path: &Path, threads: usize, arena: bool) -> Result<Session> {
    let setting_error = |error: ort::Error<SessionBuilder>| error.to_string();
    let mut builder = Session::builder(environment)?
        .with_intra_threads(threads)
        .map_err(setting_error)?
        .with_inter_threads(1)
        .map_err(setting_error)?
        .with_memory_pattern(false)
        .map_err(setting_error)?
        .with_config_entry("session.intra_op.spin_duration_us", "300")
        .map_err(setting_error)?
        .with_execution_providers([ort::ep::CPU::default().with_arena_allocator(arena).build()])
        .map_err(setting_error)?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(setting_error)?;
    Ok(builder.commit_from_file(path)?)
}

fn check_cancel(cancelled: &impl Fn() -> bool) -> Result<()> {
    if cancelled() {
        return Err(std::io::Error::from(std::io::ErrorKind::Interrupted).into());
    }
    Ok(())
}

impl Model {
    pub(super) fn open(root: &Path, cancelled: &impl Fn() -> bool) -> Result<Self> {
        check_cancel(cancelled)?;
        let config: Config = serde_json::from_slice(&fs::read(root.join("config.json"))?)?;
        if (
            config.n_voice_queries,
            config.d_model,
            config.n_heads,
            config.n_layers,
            config.num_codebooks,
            config.codebook_size,
            config.sample_rate,
        ) != (10, 768, 12, 9, CODEBOOKS, CODES, RATE)
        {
            return Err("Unsupported ZeroTTS model configuration".into());
        }
        let tokenizer = Tokenizer::from_file(root.join("tokenizer.json"))?;
        if tokenizer.token_to_id("<bos>") != Some(1) || tokenizer.token_to_id("<eot>") != Some(2) {
            return Err("Invalid ZeroTTS tokenizer".into());
        }
        let onnx = root.join("onnx");
        let environment = environment()?;
        let threads = std::thread::available_parallelism().map_or(2, |count| count.get().min(4));
        let encoder = graph(
            &environment,
            &onnx.join("text_encoder.onnx"),
            threads,
            false,
        )?;
        check_cancel(cancelled)?;
        let prefix = graph(&environment, &onnx.join("prefix_step.onnx"), threads, false)?;
        check_cancel(cancelled)?;
        let local = graph(
            &environment,
            &onnx.join("local_frame_decode.onnx"),
            threads,
            true,
        )?;
        check_cancel(cancelled)?;
        let codec = codec::Codec::open(&environment, &onnx.join("codec"))?;
        let null_voice = arrays::embedding(&fs::read(root.join("null_voice_emb.npy"))?, false)?;
        Ok(Self {
            config,
            tokenizer,
            encoder,
            prefix,
            local,
            codec,
            null_voice,
        })
    }

    fn tokens(&self, text: &str) -> Result<Vec<i64>> {
        let text = text.nfc().collect::<String>();
        let encoded = self.tokenizer.encode(text, false)?;
        let body = encoded.get_ids();
        if body.len() > MAX_TOKENS {
            return Err("Sentence exceeds the ZeroTTS token limit".into());
        }
        let mut ids = Vec::with_capacity(body.len() + 2);
        ids.push(1);
        ids.extend(body.iter().map(|&id| i64::from(id)));
        ids.push(2);
        Ok(ids)
    }

    pub(super) fn load_voice(root: &Path, imported: &Path, key: &str) -> Result<Vec<f32>> {
        if key.starts_with("custom-") {
            arrays::embedding(&fs::read(imported.join(key).join("voice.npy"))?, true)
        } else {
            let voice = root.join("voices").join(key).join("voice.npz");
            let path = if voice.exists() {
                voice
            } else {
                imported.join("voices").join(key).join("voice.npz")
            };
            arrays::packed_embedding(fs::File::open(path)?)
        }
    }

    pub(super) fn render_phrase(
        &mut self,
        text: &str,
        voice: &[f32],
        seed: u32,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Vec<f32>> {
        check_cancel(cancelled)?;
        let text = text.replace(';', ",");
        let tokens = self.tokens(&text)?;
        let words = text
            .split_whitespace()
            .filter(|word| word.chars().any(char::is_alphanumeric))
            .count();
        let frame_budget = (((words as f64 / 2.2 + 2.4) * 12.5) as usize).clamp(48, 400);
        let mut frames = Vec::with_capacity(frame_budget * CODEBOOKS);
        let mut rng = Mt::new(seed);
        let mut seen = vec![false; CODEBOOKS * CODES];
        let mut state = self.begin(&tokens, voice)?;
        for frame in 0..frame_budget {
            check_cancel(cancelled)?;
            let (ended, codes) = self.next(&state.hidden, &seen, &mut rng, frame < 4)?;
            for (codebook, &code) in codes.iter().enumerate() {
                seen[codebook * CODES + code as usize] = true;
            }
            frames.extend(codes.iter().map(|&code| code as i32));
            // The stop frame already contains the release. A forced next
            // frame can start a new sound after the sentence has ended.
            if ended {
                let samples = self.codec.decode(&frames, cancelled)?;
                let pcm = trim(samples, words)?;
                // As in the desktop worker, measure the syllable before the
                // quiet padding. Only the initial take may request a retake.
                if seed == 182
                    && abrupt_release(&pcm)
                    && let Ok(retry) = self.render_phrase(&text, voice, 43, cancelled)
                    && retry.len() * 10 >= pcm.len() * 9
                    && retry.len() * 4 <= pcm.len() * 5
                    && !abrupt_release(&retry)
                {
                    return Ok(retry);
                }
                check_cancel(cancelled)?;
                return Ok(pcm);
            }
            self.advance(&mut state, &codes, frame)?;
        }
        Err("ZeroTTS reached its frame limit before finishing the sentence".into())
    }

    fn begin(&mut self, ids: &[i64], voice: &[f32]) -> Result<Prefix> {
        let n = self.config.n_voice_queries + 1;
        let dim = self.config.d_model;
        if voice.len() != (n - 1) * dim {
            return Err("Wrong ZeroTTS voice dimensions".into());
        }
        let len = ids.len();
        let mut encoded = self.encoder.run(ort::inputs! {
            "text_ids" => Tensor::from_array(([BATCH, len], ids.repeat(BATCH)))?,
            "txt_lengths" => Tensor::from_array(([BATCH], vec![len as i64; BATCH]))?,
        })?;
        let (_, soa) = encoded["soa_embed"].try_extract_tensor::<f32>()?;
        let mut external = Vec::with_capacity(BATCH * n * dim);
        for (embedding, start) in [(voice, 0), (self.null_voice.as_slice(), dim)] {
            external.extend_from_slice(embedding);
            external.extend_from_slice(&soa[start..start + dim]);
        }
        let positions: Vec<i64> = (0..n as i64).collect();
        let mut bidirectional = vec![true; BATCH * n];
        bidirectional[n - 1] = false;
        bidirectional[BATCH * n - 1] = false;
        let cross = output(&mut encoded, "cross_kv")?;
        let text_valid = output(&mut encoded, "text_valid")?;
        let mut result = self.prefix.run(ort::inputs! {
            "external_embed" => Tensor::from_array(([BATCH, n, dim], external))?,
            "use_external_embed" => Tensor::from_array(([BATCH, n], vec![true; BATCH * n]))?,
            "frame_codes" => Tensor::from_array(([BATCH, n, CODEBOOKS], vec![0_i64; BATCH*n*CODEBOOKS]))?,
            "new_pos" => Tensor::from_array(([BATCH, n], positions.repeat(BATCH)))?,
            "new_valid" => Tensor::from_array(([BATCH, n], vec![true; BATCH * n]))?,
            "new_bidirectional" => Tensor::from_array(([BATCH, n], bidirectional))?,
            "packed_kv" => Tensor::from_array((
                [self.config.n_layers, 2, BATCH, self.config.n_heads, 0, dim / self.config.n_heads],
                Vec::<f32>::new(),
            ))?,
            "past_valid" => Tensor::from_array(([BATCH, 0], Vec::<bool>::new()))?,
            "cross_kv" => &cross,
            "text_valid" => &text_valid,
        })?;
        Ok(Prefix {
            hidden: last_hidden(&result["hidden"], n, dim)?,
            past: output(&mut result, "new_packed_kv")?,
            valid: output(&mut result, "full_valid")?,
            cross,
            text_valid,
        })
    }

    fn advance(&mut self, state: &mut Prefix, codes: &[i64], frame: usize) -> Result<()> {
        let dim = self.config.d_model;
        let position = (self.config.n_voice_queries + 1 + frame) as i64;
        let mut result = self.prefix.run(ort::inputs! {
            "external_embed" => Tensor::from_array(([BATCH, 1, dim], vec![0_f32; BATCH * dim]))?,
            "use_external_embed" => Tensor::from_array(([BATCH, 1], vec![false; BATCH]))?,
            "frame_codes" => Tensor::from_array(([BATCH, 1, CODEBOOKS], codes.repeat(BATCH)))?,
            "new_pos" => Tensor::from_array(([BATCH, 1], vec![position; BATCH]))?,
            "new_valid" => Tensor::from_array(([BATCH, 1], vec![true; BATCH]))?,
            "new_bidirectional" => Tensor::from_array(([BATCH, 1], vec![false; BATCH]))?,
            "packed_kv" => &state.past,
            "past_valid" => &state.valid,
            "cross_kv" => &state.cross,
            "text_valid" => &state.text_valid,
        })?;
        state.hidden = last_hidden(&result["hidden"], 1, dim)?;
        state.past = output(&mut result, "new_packed_kv")?;
        state.valid = output(&mut result, "full_valid")?;
        Ok(())
    }

    fn next(
        &mut self,
        hidden: &DynValue,
        seen: &[bool],
        rng: &mut Mt,
        forbid: bool,
    ) -> Result<(bool, Vec<i64>)> {
        let control = random_unit(rng);
        let audio: Vec<_> = (0..CODEBOOKS).map(|_| random_unit(rng)).collect();
        let result = self.local.run(ort::inputs! {
            "global_hidden" => hidden,
            "forbid_eoa" => Tensor::from_array(([1], vec![forbid]))?,
            "text_temperature" => Tensor::from_array(([1], vec![1_f32]))?,
            "text_topk" => Tensor::from_array(([1], vec![50_i64]))?,
            "audio_temperature" => Tensor::from_array(([1], vec![0.60_f32]))?,
            "audio_topk" => Tensor::from_array(([1], vec![25_i64]))?,
            "audio_topp" => Tensor::from_array(([1], vec![0.95_f32]))?,
            "audio_repetition_penalty" => Tensor::from_array(([1], vec![1.2_f32]))?,
            "seen_mask" => Tensor::from_array(([1, CODEBOOKS, CODES], seen.to_vec()))?,
            "ctrl_random_u" => Tensor::from_array(([1], vec![control]))?,
            "audio_random_u" => Tensor::from_array(([1, CODEBOOKS], audio))?,
            "cfg_scale" => Tensor::from_array(([1], vec![2.0_f32]))?,
        })?;
        let (_, ended) = result["is_eoa"].try_extract_tensor::<i32>()?;
        let (_, codes) = result["codes"].try_extract_tensor::<i32>()?;
        if ended.len() != 1
            || codes.len() != CODEBOOKS
            || codes.iter().any(|&code| !(0..CODES as i32).contains(&code))
        {
            return Err("ZeroTTS returned invalid audio codes".into());
        }
        Ok((
            ended[0] != 0,
            codes.iter().copied().map(i64::from).collect(),
        ))
    }
}

struct Prefix {
    hidden: DynValue,
    past: DynValue,
    valid: DynValue,
    cross: DynValue,
    text_valid: DynValue,
}

fn output(result: &mut ort::session::SessionOutputs<'_>, name: &str) -> Result<DynValue> {
    result
        .remove(name)
        .ok_or_else(|| format!("ZeroTTS graph output {name} is missing").into())
}

fn last_hidden(value: &DynValue, steps: usize, dim: usize) -> Result<DynValue> {
    let (_, values) = value.try_extract_tensor::<f32>()?;
    if values.len() != BATCH * steps * dim {
        return Err("Invalid ZeroTTS hidden state dimensions".into());
    }
    let hidden = values
        .chunks_exact(steps * dim)
        .flat_map(|row| row[(steps - 1) * dim..].iter().copied())
        .collect::<Vec<_>>();
    Ok(Tensor::from_array(([BATCH, dim], hidden))?.into_dyn())
}

fn random_unit(rng: &mut Mt) -> f32 {
    // Match numpy.random.RandomState.random() for the same selected voice and seed.
    let upper = u64::from(rng.next_u32() >> 5);
    let lower = u64::from(rng.next_u32() >> 6);
    (((upper << 26) + lower) as f64 / (1_u64 << 53) as f64) as f32
}

fn abrupt_release(samples: &[f32]) -> bool {
    let window = RATE as usize / 100;
    let Some(last) = samples.iter().rposition(|v| v.abs() >= 0.002) else {
        return false;
    };
    let end = last + 1;
    if end < 12 * window {
        return false;
    }
    let power = |s: &[f32]| s.iter().map(|v| v * v).sum::<f32>() / s.len() as f32;
    let final_power = power(&samples[end - window..end]);
    let release = power(&samples[end - 2 * window..end]);
    let body = power(&samples[end - 12 * window..end - window]);
    release > 0.03 * 0.03 && final_power > (0.012_f32 * 0.012).max(0.01 * body)
}

fn trim(samples: Vec<f32>, words: usize) -> Result<Vec<f32>> {
    if !samples.iter().all(|sample| sample.is_finite()) {
        return Err("ZeroTTS returned invalid PCM".into());
    }
    let audible = |sample: &f32| sample.abs() >= 0.002;
    let first = samples
        .iter()
        .position(audible)
        .ok_or("ZeroTTS returned silent audio")?;
    let last = samples
        .iter()
        .rposition(audible)
        .expect("audio has audible samples")
        + 1;
    if ((last - first) as f64) < f64::from(RATE) * (words as f64 / 9.0).max(0.20) {
        return Err("ZeroTTS stopped before it could finish the sentence".into());
    }
    let first = first.saturating_sub(RATE as usize * 25 / 1000);
    let last = (last + RATE as usize * 45 / 1000).min(samples.len());
    let samples = &samples[first..last];
    let window = RATE as usize / 100;
    let mut pcm = Vec::with_capacity(samples.len());
    let mut cursor = 0;
    let mut quiet = None;
    for (index, frame) in samples.chunks_exact(window).enumerate() {
        if frame.iter().all(|sample| sample.abs() < 0.003) {
            quiet.get_or_insert(index);
        } else if let Some(start) = quiet.take()
            && index - start >= 55
        {
            pcm.extend_from_slice(&samples[cursor..(start + 20) * window]);
            cursor = (index - 20) * window;
        }
    }
    pcm.extend_from_slice(&samples[cursor..]);
    Ok(pcm)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn padding_does_not_mask_a_gated_vowel() {
        let mut samples = vec![0.15; RATE as usize / 3];
        let end = samples.len();
        samples.resize(end + RATE as usize / 8, 0.0);
        assert!(abrupt_release(&samples));
        samples[end - 600..end].fill(0.006);
        assert!(!abrupt_release(&samples));
    }

    #[test]
    fn sampling_matches_numpy_reference() {
        let mut rng = Mt::new(182);
        let values = [
            0.8765672, 0.06286347, 0.11993133, 0.7875787, 0.977403, 0.2718843,
        ];
        for expected in values {
            assert!((random_unit(&mut rng) - expected).abs() < 0.0000001);
        }
    }

    #[test]
    #[ignore = "requires ZeroTTS weights and the native ONNX Runtime"]
    fn native_zero_reads_vietnamese_with_the_selected_voice() -> Result<()> {
        let root = std::path::PathBuf::from(
            std::env::var_os("FOLIO_TEST_ZERO_MODEL").ok_or("Set FOLIO_TEST_ZERO_MODEL")?,
        );
        let alignment = std::path::PathBuf::from(
            std::env::var_os("FOLIO_TEST_ZERO_ALIGN").ok_or("Set FOLIO_TEST_ZERO_ALIGN")?,
        );
        #[cfg(not(target_os = "ios"))]
        if let Some(dll) = std::env::var_os("ORT_DYLIB_PATH") {
            let _ = ort::init_from(dll)?;
        }
        use std::io::Write;
        let fixture = tempfile::tempdir()?;
        let archive = fixture.path().join("qa-voice.zip");
        let mut zip = zip::ZipWriter::new(fs::File::create(&archive)?);
        let options = zip::write::SimpleFileOptions::default();
        zip.start_file("qa/voice.npz", options)?;
        zip.write_all(&fs::read(root.join("voices/maichi/voice.npz"))?)?;
        zip.start_file("qa/meta.json", options)?;
        zip.write_all(br#"{"display_name":"Mai Chi QA","language":"vi-VN"}"#)?;
        zip.finish()?;
        let imported = fixture.path().join("custom-qa");
        fs::create_dir(&imported)?;
        arrays::stage_voice(&archive, &imported)?;
        assert_eq!(
            Model::load_voice(&root, fixture.path(), "maichi")?,
            Model::load_voice(&root, fixture.path(), "custom-qa")?
        );
        let opened = std::time::Instant::now();
        let mut model = renderer::Renderer::open(&root, fixture.path(), &alignment, &|| false)?;
        let init = opened.elapsed();
        let text = std::env::var_os("FOLIO_TEST_ZERO_TEXT")
            .map(fs::read_to_string)
            .transpose()?
            .unwrap_or_else(|| {
                "Ngày 29/02/2024, hẹn lúc 07:45, tác giả đọc một đoạn trong sách.".into()
            });
        let audio = model.generate(text.trim(), "maichi", &|| false)?;
        println!(
            "Native sessions {init:?}, first PCM ready {:?}, {:.2}s audio, {} word cues",
            opened.elapsed(),
            (audio.wave.len() - 44) as f64 / (f64::from(RATE) * 2.0),
            audio.words.len()
        );
        assert!(audio.wave.len() > RATE as usize * 2);
        assert!(audio.words.len() >= 5);
        assert!(audio.wave == model.generate(text.trim(), "maichi", &|| false)?.wave);
        assert!(audio.wave != model.generate(text.trim(), "huuduc", &|| false)?.wave);
        assert!(model.generate(text.trim(), "maichi", &|| true).is_err());
        if let Some(output) = std::env::var_os("FOLIO_TEST_ZERO_WAV") {
            fs::write(output, &audio.wave)?;
        }
        Ok(())
    }
}
