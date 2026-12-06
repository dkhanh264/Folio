use super::{sherpa::Synthesizer, text_norm};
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

pub const VOICE_ID: &str = "piper:vi-VN:vais1000";

pub fn voice() -> SpeechVoice {
    SpeechVoice {
        id: VOICE_ID.into(),
        name: "Piper – VAIS1000".into(),
        language: "vi-VN".into(),
        engine: VoiceEngine::Piper,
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

    fn open(&self) -> Result<Synthesizer, String> {
        for (name, expected) in ASSETS {
            if !matches_hash(&self.voice.join(name), expected).map_err(|err| err.to_string())? {
                return Err(format!("Invalid SHA-256 for voice asset {name}"));
            }
        }
        Synthesizer::open(&self.dll, &self.voice)
    }
}

fn matches_hash(path: &Path, expected: &str) -> io::Result<bool> {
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
    pub text: String,
    pub rate: f64,
    pub cancelled: Arc<AtomicBool>,
    pub respond: Box<dyn FnOnce(Result<Wave, String>) + Send>,
}

pub fn start(pack: Pack) -> Option<Sender<Job>> {
    let (sender, receiver) = mpsc::channel::<Job>();
    std::thread::Builder::new()
        .name("folio-piper".into())
        .spawn(move || {
            let model = pack.open();
            while let Ok(job) = receiver.recv() {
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
    let (samples, rate) = model.generate(&text, speed, &request.cancelled)?;
    pcm_wave(&samples, rate)
}

fn pcm_wave(samples: &[f32], rate: u32) -> Result<Wave, String> {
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
    use super::{Pack, pcm_wave, synthesize};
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
    #[ignore = "requires the downloaded Piper voice and sherpa-onnx DLL"]
    fn bundled_piper_generates_real_vietnamese_pcm() {
        let assets = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("neural-assets");
        let pack = Pack {
            dll: assets.join("windows/sherpa-onnx-c-api.dll"),
            voice: assets.join("voices/piper-vi"),
        };
        let start = Instant::now();
        let model = pack.open().unwrap();
        let load = start.elapsed();
        let start = Instant::now();
        let wave = synthesize(
            &model,
            &super::Job {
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
