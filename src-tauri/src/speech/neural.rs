use super::{packs, sherpa::Synthesizer, text_norm};
use crate::model::{SpeechVoice, VoiceEngine};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Sender},
    },
};

const VAIS1000: &str = "piper:vi-VN:vais1000";
const VIVOS: &str = "piper:vi-VN:vivos:";
pub const VIVOS_SPEAKERS: u8 = 65;

#[derive(Clone, Copy)]
pub enum Voice {
    Vais1000,
    Vivos(u8),
}

impl Voice {
    pub fn from_id(id: &str) -> Option<Self> {
        if id == VAIS1000 {
            return Some(Self::Vais1000);
        }
        let speaker = id.strip_prefix(VIVOS)?.parse::<u8>().ok()?;
        (speaker < VIVOS_SPEAKERS).then_some(Self::Vivos(speaker))
    }

    pub fn describe(self) -> SpeechVoice {
        let (id, name) = match self {
            Self::Vais1000 => (VAIS1000.into(), "Piper – VAIS1000".into()),
            Self::Vivos(speaker) => (
                format!("{VIVOS}{speaker}"),
                format!("Piper – VIVOS {:02}", speaker + 1),
            ),
        };
        SpeechVoice {
            id,
            name,
            language: "vi-VN".into(),
            engine: VoiceEngine::Piper,
        }
    }

    fn speaker(self) -> i32 {
        match self {
            Self::Vais1000 => 0,
            Self::Vivos(speaker) => i32::from(speaker),
        }
    }

    fn vivos(self) -> bool {
        matches!(self, Self::Vivos(_))
    }
}

const ASSETS: [(&str, &str); 4] = [
    (
        "vi_VN-vais1000-medium.onnx",
        "35e0badc785107777df22fc632dace10804c211142962e7fc6178e83e9d619da",
    ),
    (
        "tokens.txt",
        "e8a50ae0c75612d18cfcf3f90800dca79f961e3ed97f9574f3535194469187fd",
    ),
    (
        "lexicon-vi.txt",
        "c9ba2697952d3bc68d3edb4faa83e6ba93d1d7ec799ee18db1c7b89d4163cddb",
    ),
    (
        "vietnamese_tn.fst",
        "14a7a5d044a929004d59e3460d8d044159bf5c144f0a722490397019c1b77b1d",
    ),
];

pub struct Pack {
    dll: PathBuf,
    voice: PathBuf,
}

impl Pack {
    pub fn find(resource_directory: PathBuf) -> Option<Self> {
        let pack = Self {
            dll: resource_directory.join("sherpa-onnx-c-api.dll"),
            voice: resource_directory.join("voices/piper-vi"),
        };
        if pack.dll.is_file()
            && ASSETS
                .iter()
                .all(|(name, _)| pack.voice.join(name).is_file())
        {
            return Some(pack);
        }
        #[cfg(debug_assertions)]
        {
            let assets = Path::new(env!("CARGO_MANIFEST_DIR")).join("neural-assets");
            let dev = Self {
                dll: assets.join("windows/sherpa-onnx-c-api.dll"),
                voice: assets.join("voices/piper-vi"),
            };
            if dev.dll.is_file()
                && ASSETS
                    .iter()
                    .all(|(name, _)| dev.voice.join(name).is_file())
            {
                return Some(dev);
            }
        }
        None
    }

    fn open(&self, vivos: Option<&Path>) -> Result<Synthesizer, String> {
        for &(name, expected) in &ASSETS[if vivos.is_some() { 2 } else { 0 }..] {
            if !matches_hash(&self.voice.join(name), expected).map_err(|err| err.to_string())? {
                return Err(format!("Invalid SHA-256 for voice asset {name}"));
            }
        }
        if let Some(path) = vivos {
            packs::verify_vivos(path)?;
            Synthesizer::open(
                &self.dll,
                &self.voice,
                path,
                packs::VIVOS_MODEL,
                (0.667, 0.8),
            )
        } else {
            Synthesizer::open(
                &self.dll,
                &self.voice,
                &self.voice,
                ASSETS[0].0,
                (0.5, 0.333),
            )
        }
    }
}

pub(super) fn matches_hash(path: &Path, expected: &str) -> io::Result<bool> {
    let mut file = File::open(path)?;
    let mut sha = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        sha.update(&buffer[..read]);
    }
    let actual: String = sha
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok(actual == expected)
}

pub type Wave = Vec<u8>;

pub struct Job {
    pub voice: Voice,
    pub text: String,
    pub rate: f64,
    pub cancelled: Arc<AtomicBool>,
    pub respond: Box<dyn FnOnce(Result<Wave, String>) + Send>,
}

pub fn start(pack: Pack, vivos: Option<PathBuf>) -> Option<Sender<Job>> {
    let (sender, receiver) = mpsc::channel::<Job>();
    std::thread::Builder::new()
        .name("folio-piper".into())
        .spawn(move || {
            let mut current_vivos = false;
            let mut model = pack.open(None);
            while let Ok(job) = receiver.recv() {
                if job.cancelled.load(Ordering::Relaxed) {
                    continue;
                }
                if job.voice.vivos() != current_vivos || model.is_err() {
                    current_vivos = job.voice.vivos();
                    model = if current_vivos {
                        vivos
                            .as_deref()
                            .ok_or_else(|| "VIVOS voice pack is unavailable".to_owned())
                            .and_then(|path| pack.open(Some(path)))
                    } else {
                        pack.open(None)
                    };
                }
                if job.cancelled.load(Ordering::Relaxed) {
                    continue;
                }
                let result = match &model {
                    Ok(model) => synthesize(model, &job),
                    Err(error) => Err(error.clone()),
                };
                if !job.cancelled.load(Ordering::Relaxed) {
                    (job.respond)(result);
                }
            }
        })
        .ok()
        .map(|_| sender)
}

fn synthesize(model: &Synthesizer, request: &Job) -> Result<Wave, String> {
    let text = text_norm::vietnamese(&request.text);
    let speed = request.rate.clamp(0.5, 3.0) as f32;
    let (samples, rate) =
        model.generate(&text, speed, request.voice.speaker(), &request.cancelled)?;
    pcm_wave(trim_silence(&samples, rate), rate)
}

fn trim_silence(samples: &[f32], rate: u32) -> &[f32] {
    let active = |sample: &f32| sample.abs() >= 0.002;
    let Some(first) = samples.iter().position(active) else {
        return samples;
    };
    let Some(last) = samples.iter().rposition(active) else {
        return samples;
    };
    let start = first.saturating_sub((rate / 50) as usize);
    let end = (last + 1 + (rate / 10) as usize).min(samples.len());
    &samples[start..end]
}

pub(super) fn pcm_wave(samples: &[f32], rate: u32) -> Result<Wave, String> {
    let data_size = u32::try_from(samples.len())
        .ok()
        .and_then(|size| size.checked_mul(2))
        .filter(|&size| size <= u32::MAX - 36)
        .ok_or_else(|| "Piper output exceeds WAV size limit".to_owned())?;
    let bytes_per_second = rate
        .checked_mul(2)
        .ok_or_else(|| "Invalid Piper sample rate".to_owned())?;
    let mut wave = Vec::with_capacity(data_size as usize + 44);
    wave.extend(b"RIFF");
    wave.extend((36 + data_size).to_le_bytes());
    wave.extend(b"WAVEfmt ");
    wave.extend(16_u32.to_le_bytes());
    wave.extend(1_u16.to_le_bytes());
    wave.extend(1_u16.to_le_bytes());
    wave.extend(rate.to_le_bytes());
    wave.extend(bytes_per_second.to_le_bytes());
    wave.extend(2_u16.to_le_bytes());
    wave.extend(16_u16.to_le_bytes());
    wave.extend(b"data");
    wave.extend(data_size.to_le_bytes());
    for &sample in samples {
        let pcm = (sample.clamp(-1.0, 1.0) * f32::from(i16::MAX)).round() as i16;
        wave.extend(pcm.to_le_bytes());
    }
    Ok(wave)
}

#[cfg(test)]
mod tests {
    use super::{Pack, pcm_wave, synthesize, trim_silence};
    use std::{
        path::PathBuf,
        sync::{Arc, atomic::AtomicBool},
        time::Instant,
    };

    #[test]
    fn encodes_a_winrt_pcm_stream() {
        let wave = pcm_wave(&[-1.5, 0.0, 0.5, 1.5], 22_050).unwrap();
        assert_eq!(&wave[..4], b"RIFF");
        assert_eq!(&wave[8..12], b"WAVE");
        assert_eq!(&wave[24..28], &22_050_u32.to_le_bytes());
        assert_eq!(&wave[36..40], b"data");
        assert_eq!(&wave[40..44], &8_u32.to_le_bytes());
        assert_eq!(&wave[44..46], &(-32_767_i16).to_le_bytes());
        assert_eq!(&wave[50..52], &32_767_i16.to_le_bytes());
    }

    #[test]
    fn trims_padding_and_preserves_the_spoken_frames() {
        let mut samples = vec![0.0; 250];
        samples[100..120].fill(0.02);
        let trimmed = trim_silence(&samples, 1_000);
        assert_eq!(trimmed.len(), 140);
        assert_eq!(&trimmed[20..40], &samples[100..120]);
        assert_eq!(trim_silence(&samples[..100], 1_000).len(), 100);
    }

    #[test]
    #[ignore = "requires the downloaded Piper voice and sherpa-onnx DLL"]
    fn bundled_piper_generates_real_vietnamese_pcm() {
        let assets = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("neural-assets");
        let pack = Pack {
            dll: assets.join("windows/sherpa-onnx-c-api.dll"),
            voice: assets.join("voices/piper-vi"),
        };
        let start = Instant::now();
        let model = pack.open(None).unwrap();
        let load = start.elapsed();
        let start = Instant::now();
        let wave = synthesize(
            &model,
            &super::Job {
                voice: super::Voice::Vais1000,
                text: "Hôm nay là ngày 15/03/2026. Gió nhẹ thổi qua một cánh đồng xanh.".into(),
                rate: 1.0,
                cancelled: Arc::new(AtomicBool::new(false)),
                respond: Box::new(|_| {}),
            },
        )
        .unwrap();
        let synthesis = start.elapsed();
        let duration = (wave.len() - 44) as f64 / 44_100.0;
        assert!(duration >= 1.5);
        assert!(
            wave[44..]
                .windows(2)
                .any(|bytes| bytes[0] != 0 && bytes[1] != 0)
        );
        println!(
            "Piper load {load:?}, synthesis {synthesis:?}, audio {duration:.2} s, RTF {:.3}",
            synthesis.as_secs_f64() / duration
        );
    }
}
