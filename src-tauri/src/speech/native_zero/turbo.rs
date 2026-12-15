//! VieNeu v3 Turbo cached backbone and acoustic decoder. The projection weights
//! are shared with the input embeddings, as in the SDK's ONNX lite backend.
use super::{
    CODEBOOKS, CODES, DynValue, Environment, Mt, Result, Session, Tensor, Tokenizer,
    android::floats, check_cancel, codec::Codec, graph, random_unit,
};
use ort::{session::SessionInputValue, value::TensorRef};
use std::{fs, path::Path};

const DIM: usize = 768;
const TEXT: usize = 419;
const SPEECH: usize = 5;
const END: usize = 6;

#[derive(serde::Deserialize)]
struct Voice {
    anchor: Vec<f32>,
    codes: Vec<[usize; CODEBOOKS]>,
}

pub(super) struct Turbo {
    prefill: Session,
    decode: Session,
    acoustic: Session,
    projection: Session,
    codec: Codec,
    tokenizer: Tokenizer,
    text: Vec<f32>,
    audio: Vec<f32>,
    voice: Voice,
}

// Output order is hidden, all key tensors, then all value tensors.
struct State {
    hidden: Vec<f32>,
    past: Vec<DynValue>,
}

impl State {
    fn run(session: &mut Session, inputs: Vec<(String, SessionInputValue<'_>)>) -> Result<Self> {
        let mut outputs = session.run(inputs)?.into_iter().map(|(_, v)| v);
        let first = outputs.next().ok_or("Missing hidden state")?;
        let hidden = first.try_extract_tensor::<f32>()?.1.to_vec();
        Ok(Self {
            hidden,
            past: outputs.collect(),
        })
    }

    fn step(
        &self,
        session: &mut Session,
        name: &str,
        data: &[f32],
        positions: Vec<i64>,
    ) -> Result<Self> {
        let n = positions.len();
        let mut inputs: Vec<(String, SessionInputValue<'_>)> = vec![
            (
                name.into(),
                TensorRef::from_array_view(([1, n, DIM], data))?.into(),
            ),
            (
                "position_ids".into(),
                Tensor::from_array(([1, n], positions))?.into(),
            ),
        ];
        let layers = self.past.len() / 2;
        for i in 0..layers {
            inputs.push((format!("past_k_{i}"), (&self.past[i]).into()));
            inputs.push((format!("past_v_{i}"), (&self.past[layers + i]).into()));
        }
        Self::run(session, inputs)
    }

    fn last(&self) -> &[f32] {
        &self.hidden[self.hidden.len() - DIM..]
    }
}

fn scores(session: &mut Session, x: &[f32], weights: &[f32]) -> Result<Vec<f32>> {
    let out = session.run(ort::inputs! {
        "x" => TensorRef::from_array_view(([1,DIM],x))?,
        "weights" => TensorRef::from_array_view(([weights.len()/DIM,DIM],weights))?,
    })?;
    Ok(out[0].try_extract_tensor::<f32>()?.1.to_vec())
}

fn sample(mut logits: Vec<f32>, seen: &mut [bool], rng: &mut Mt) -> usize {
    for (value, &used) in logits.iter_mut().zip(seen.iter()) {
        if used {
            *value *= if *value < 0.0 { 1.2 } else { 1.0 / 1.2 };
        }
    }
    let mut top: Vec<_> = logits.into_iter().enumerate().collect();
    let desc = |a: &(usize, f32), b: &(usize, f32)| b.1.total_cmp(&a.1);
    top.select_nth_unstable_by(25, desc);
    top.truncate(25);
    top.sort_unstable_by(desc);
    let max = top[0].1;
    let mut sum = 0.0;
    for (_, score) in &mut top {
        sum += ((*score - max) / 0.8).exp();
        *score = sum;
    }
    let limit = top
        .iter()
        .find(|(_, s)| *s >= sum * 0.95)
        .map_or(sum, |v| v.1);
    let target = random_unit(rng) * limit;
    let id = top.iter().find(|(_, s)| *s >= target).unwrap_or(&top[0]).0;
    seen[id] = true;
    id
}

fn row(table: &[f32], index: usize) -> &[f32] {
    &table[index * DIM..(index + 1) * DIM]
}

impl Voice {
    fn load(root: &Path, name: &str) -> Result<Self> {
        let voice: Voice = serde_json::from_slice(&fs::read(root.join(format!("{name}.json")))?)?;
        if voice.anchor.len() != DIM || voice.codes.iter().flatten().any(|&v| v >= CODES) {
            return Err("Invalid Turbo reference".into());
        }
        Ok(voice)
    }
}

impl Turbo {
    pub(super) fn select(&mut self, root: &Path, name: &str) -> Result<()> {
        self.voice = Voice::load(root, name)?;
        Ok(())
    }

    pub(super) fn open(env: &Environment, root: &Path, name: &str) -> Result<Self> {
        Ok(Self {
            voice: Voice::load(root, name)?,
            tokenizer: Tokenizer::from_file(root.join("tokenizer.json"))?,
            text: floats(&root.join("text_emb.f32"), TEXT * DIM)?,
            audio: floats(&root.join("audio_emb.f32"), CODEBOOKS * CODES * DIM)?,
            prefill: graph(env, &root.join("vieneu_prefill.onnx"), 4, false)?,
            decode: graph(env, &root.join("vieneu_decode_step.onnx"), 4, false)?,
            acoustic: graph(env, &root.join("vieneu_acoustic_cached.onnx"), 2, true)?,
            projection: graph(env, &root.join("projection.onnx"), 1, true)?,
            codec: Codec::open(env, root)?,
        })
    }

    fn embed(&self, token: usize, codes: &[usize]) -> Vec<f32> {
        let mut frame = row(&self.text, token).to_vec();
        for (ch, &code) in codes.iter().enumerate() {
            for (x, y) in frame.iter_mut().zip(row(&self.audio, ch * CODES + code)) {
                *x += y;
            }
        }
        for (x, y) in frame.iter_mut().zip(&self.voice.anchor) {
            *x += y;
        }
        frame
    }

    pub(super) fn render(
        &mut self,
        phones: &str,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Vec<f32>> {
        let tokens = self.tokenizer.encode(phones, false)?;
        let mut prompt = Vec::new();
        // Natural style, text start, phonemes, text end, then reference audio slots.
        for id in [16, 3]
            .into_iter()
            .chain(tokens.get_ids().iter().copied())
            .chain([4])
        {
            if id as usize >= TEXT {
                return Err("Unknown Turbo token".into());
            }
            prompt.extend(self.embed(id as usize, &[]));
        }
        for codes in &self.voice.codes {
            prompt.extend(self.embed(7, codes));
        }
        let len = prompt.len() / DIM;
        let mut state = State::run(
            &mut self.prefill,
            vec![(
                "inputs_embeds".into(),
                Tensor::from_array(([1, len, DIM], prompt))?.into(),
            )],
        )?;
        let mut rng = Mt::new(182);
        let mut seen = vec![vec![false; CODES]; CODEBOOKS];
        let mut frames = Vec::new();
        let budget = (phones.split_whitespace().count() * 7 + 32).clamp(48, 300);
        for step in 0..budget {
            check_cancel(cancelled)?;
            let empty =
                || Tensor::from_array(([1, 8, 0, 96], Vec::<f32>::new())).map(|v| v.into_dyn());
            let initial = State {
                hidden: Vec::new(),
                past: vec![empty()?, empty()?],
            };
            let input = [state.last(), row(&self.text, SPEECH)].concat();
            let mut local = initial.step(&mut self.acoustic, "token_emb", &input, vec![0, 1])?;
            let end = scores(&mut self.projection, &local.hidden[..DIM], &self.text)?
                .into_iter()
                .enumerate()
                .max_by(|a, b| a.1.total_cmp(&b.1))
                .is_some_and(|v| v.0 == END);
            let mut codes = [0; CODEBOOKS];
            for ch in 0..CODEBOOKS {
                check_cancel(cancelled)?;
                if ch > 0 {
                    let input = row(&self.audio, (ch - 1) * CODES + codes[ch - 1]);
                    local =
                        local.step(&mut self.acoustic, "token_emb", input, vec![ch as i64 + 1])?;
                }
                let weights = &self.audio[ch * CODES * DIM..(ch + 1) * CODES * DIM];
                let logits = scores(&mut self.projection, local.last(), weights)?;
                codes[ch] = sample(logits, &mut seen[ch], &mut rng);
                frames.push(codes[ch] as i32);
            }
            if end {
                break;
            }
            let input = self.embed(SPEECH, &codes);
            state = state.step(
                &mut self.decode,
                "inputs_embeds",
                &input,
                vec![(len + step) as i64],
            )?;
        }
        self.codec.decode(&frames, cancelled)
    }
}
