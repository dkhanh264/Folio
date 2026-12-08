use super::{CODEBOOKS, Result, check_cancel, graph, output};
use ort::{
    environment::Environment,
    session::{Session, SessionInputValue},
    value::{DynValue, Tensor},
};
use serde::Deserialize;
use std::{fs, path::Path};

#[derive(Deserialize)]
struct Metadata {
    streaming_decode: Streaming,
}

#[derive(Deserialize)]
struct Streaming {
    transformer_offsets: Vec<Offset>,
    attention_caches: Vec<Attention>,
}

#[derive(Deserialize)]
struct Offset {
    input_name: String,
    output_name: String,
    shape: Vec<usize>,
}

#[derive(Deserialize)]
struct Attention {
    offset_input_name: String,
    offset_output_name: String,
    cached_keys_input_name: String,
    cached_keys_output_name: String,
    cached_values_input_name: String,
    cached_values_output_name: String,
    cached_positions_input_name: String,
    cached_positions_output_name: String,
    offset_shape: Vec<usize>,
    cache_shape: Vec<usize>,
    positions_shape: Vec<usize>,
}

pub(super) struct Codec {
    session: Session,
    metadata: Streaming,
}

impl Codec {
    pub(super) fn open(environment: &Environment, root: &Path) -> Result<Self> {
        let meta: Metadata =
            serde_json::from_slice(&fs::read(root.join("codec_browser_onnx_meta.json"))?)?;
        let session = graph(
            environment,
            &root.join("moss_audio_tokenizer_decode_step.onnx"),
            2,
            false,
        )?;
        Ok(Self {
            session,
            metadata: meta.streaming_decode,
        })
    }

    pub(super) fn decode(
        &mut self,
        frames: &[i32],
        cancelled: &impl Fn() -> bool,
    ) -> Result<Vec<f32>> {
        let mut state = self.metadata.initial_state()?;
        let mut pcm = Vec::new();
        for block in frames.chunks(48 * CODEBOOKS) {
            check_cancel(cancelled)?;
            let count = block.len() / CODEBOOKS;
            let mut inputs: Vec<(&str, SessionInputValue<'_>)> = state
                .iter()
                .map(|(input, _, value)| (*input, value.into()))
                .collect();
            inputs.push((
                "audio_codes",
                Tensor::from_array(([1, count, CODEBOOKS], block.to_vec()))?.into(),
            ));
            inputs.push((
                "audio_code_lengths",
                Tensor::from_array(([1], vec![count as i32]))?.into(),
            ));
            let mut result = self.session.run(inputs)?;
            let (shape, samples) = result["audio"].try_extract_tensor::<f32>()?;
            let (_, length) = result["audio_lengths"].try_extract_tensor::<i32>()?;
            if shape.len() != 3
                || shape[0] != 1
                || shape[1] != 2
                || length.len() != 1
                || length[0] <= 0
                || i64::from(length[0]) > shape[2]
            {
                return Err("Invalid PCM dimensions from the ZeroTTS codec".into());
            }
            let stride = shape[2] as usize;
            let length = length[0] as usize;
            pcm.extend(
                samples[..length]
                    .iter()
                    .zip(&samples[stride..stride + length])
                    .map(|(left, right)| (left + right) * 0.5),
            );
            for (_, name, value) in &mut state {
                *value = output(&mut result, name)?;
            }
        }
        Ok(pcm)
    }
}

impl Streaming {
    fn initial_state(&self) -> Result<Vec<(&str, &str, DynValue)>> {
        let mut state = Vec::new();
        for offset in &self.transformer_offsets {
            state.push((
                offset.input_name.as_str(),
                offset.output_name.as_str(),
                filled(&offset.shape, 0_i32)?,
            ));
        }
        for cache in &self.attention_caches {
            state.extend([
                (
                    cache.offset_input_name.as_str(),
                    cache.offset_output_name.as_str(),
                    filled(&cache.offset_shape, 0_i32)?,
                ),
                (
                    cache.cached_keys_input_name.as_str(),
                    cache.cached_keys_output_name.as_str(),
                    filled(&cache.cache_shape, 0_f32)?,
                ),
                (
                    cache.cached_values_input_name.as_str(),
                    cache.cached_values_output_name.as_str(),
                    filled(&cache.cache_shape, 0_f32)?,
                ),
                // Ring entries are initially empty. Position zero is a real frame.
                (
                    cache.cached_positions_input_name.as_str(),
                    cache.cached_positions_output_name.as_str(),
                    filled(&cache.positions_shape, -1_i32)?,
                ),
            ]);
        }
        Ok(state)
    }
}

fn filled<T: ort::value::PrimitiveTensorElementType + Clone + std::fmt::Debug + 'static>(
    shape: &[usize],
    fill: T,
) -> Result<DynValue> {
    let size = shape
        .iter()
        .try_fold(1_usize, |size, dim| size.checked_mul(*dim))
        .ok_or("Invalid codec cache shape")?;
    if size > 1_000_000 {
        return Err("ZeroTTS codec cache exceeds the expected limits".into());
    }
    Ok(Tensor::from_array((shape.to_vec(), vec![fill; size]))?.into_dyn())
}
