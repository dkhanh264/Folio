//! VieNeu v3 Nano ONNX flow matching, following the pinned SDK's v3nano.py.
use super::{
    Environment, Mt, Result, Session, Tensor, check_cancel, graph, mobile::floats, random_unit,
};
use ort::value::{DynValue, TensorRef};
use std::{collections::HashMap, fs, path::Path};

struct Condition {
    speaker: Tensor<f32>,
    style: Tensor<f32>,
}

impl Condition {
    fn load(path: &Path) -> Result<Self> {
        let mut data = floats(path, 192 + 50 * 256)?;
        let style = data.split_off(192);
        Ok(Self {
            speaker: Tensor::from_array(([1, 192], data))?,
            style: Tensor::from_array(([1, 50, 256], style))?,
        })
    }

    fn encode(&self, encoder: &mut Session, ids: Vec<i64>) -> Result<(DynValue, Tensor<bool>)> {
        let len = ids.len();
        let mut out = encoder.run(ort::inputs! {
            "ids" => Tensor::from_array(([1,len], ids))?,
            "style" => &self.style,
        })?;
        Ok((
            super::output(&mut out, "ctx")?,
            Tensor::from_array(([1, len], vec![true; len]))?,
        ))
    }
}

#[derive(serde::Deserialize)]
struct Config {
    vocab: HashMap<String, i64>,
    bos_id: i64,
    eos_id: i64,
    flow_fps: f32,
}

pub(super) struct Nano {
    config: Config,
    encoder: Session,
    duration: Session,
    estimator: Session,
    decoder: Session,
    voice: Condition,
    null: Condition,
}

impl Nano {
    pub(super) fn select(&mut self, root: &Path, name: &str) -> Result<()> {
        self.voice = Condition::load(&root.join(format!("{name}.f32")))?;
        Ok(())
    }

    pub(super) fn open(env: &Environment, root: &Path, name: &str) -> Result<Self> {
        // Load the two largest independent graphs in parallel. Use one extra
        // thread only during startup, leaving the inference settings unchanged.
        std::thread::scope(|scope| {
            let estimator =
                scope.spawn(|| graph(env, &root.join("vector_estimator.onnx"), 4, true));
            Ok(Self {
                config: serde_json::from_slice(&fs::read(root.join("config.json"))?)?,
                encoder: graph(env, &root.join("text_encoder.onnx"), 3, false)?,
                duration: graph(env, &root.join("duration_predictor.onnx"), 1, false)?,
                decoder: graph(env, &root.join("codec_decoder.onnx"), 4, false)?,
                estimator: estimator
                    .join()
                    .map_err(|_| "Nano estimator failed to load")??,
                voice: Condition::load(&root.join(format!("{name}.f32")))?,
                null: Condition::load(&root.join("null.f32"))?,
            })
        })
    }

    pub(super) fn render(
        &mut self,
        phones: &str,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Vec<f32>> {
        let cfg = &self.config;
        let mut ids = vec![cfg.bos_id];
        ids.extend(
            phones
                .chars()
                .filter_map(|c| cfg.vocab.get(&c.to_string()).copied()),
        );
        ids.push(cfg.eos_id);
        let (ctx, mask) = self.voice.encode(&mut self.encoder, ids)?;
        let (empty, empty_mask) = self
            .null
            .encode(&mut self.encoder, vec![cfg.bos_id, cfg.eos_id])?;
        let dur = self.duration.run(ort::inputs! {
            "ctx" => &ctx, "ctx_mask" => &mask, "spk" => &self.voice.speaker,
        })?;
        let seconds = dur[0].try_extract_tensor::<f32>()?.1[0].exp().min(15.0);
        let frames = ((seconds * cfg.flow_fps).round() as usize).max(2);
        let mut rng = Mt::new(182);
        let mut x = vec![0.0; 144 * frames];
        for pair in x.chunks_exact_mut(2) {
            let r = (-2.0 * random_unit(&mut rng).max(f32::EPSILON).ln()).sqrt();
            let (sin, cos) = (std::f32::consts::TAU * random_unit(&mut rng)).sin_cos();
            pair.copy_from_slice(&[r * cos, r * sin]);
        }
        // Eight Euler steps with cosine spacing for the mobile CPU.
        let time = |i| 1.0 - (std::f32::consts::FRAC_PI_2 * i as f32 / 8.0).cos();
        for step in 0..8 {
            let mut velocity = |condition: &Condition,
                                context: &DynValue,
                                mask: &Tensor<bool>|
             -> Result<Vec<f32>> {
                check_cancel(cancelled)?;
                let out = self.estimator.run(ort::inputs! {
                    "x" => TensorRef::from_array_view(([1,144,frames], x.as_slice()))?,
                    "t" => Tensor::from_array(([1], vec![time(step)]))?,
                    "ctx" => context, "ctx_mask" => mask,
                    "spk" => &condition.speaker, "style" => &condition.style,
                })?;
                Ok(out[0].try_extract_tensor::<f32>()?.1.to_vec())
            };
            let v = velocity(&self.voice, &ctx, &mask)?;
            let uncond = velocity(&self.null, &empty, &empty_mask)?;
            let dt = time(step + 1) - time(step);
            for ((value, v), u) in x.iter_mut().zip(v).zip(uncond) {
                *value += dt * (u + 3.0 * (v - u));
            }
        }
        check_cancel(cancelled)?;
        let output = self
            .decoder
            .run(ort::inputs!["x" => Tensor::from_array(([1,144,frames], x))?])?;
        Ok(output[0].try_extract_tensor::<f32>()?.1.to_vec())
    }
}
