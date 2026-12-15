use super::{packs::VoicePacks, zero_text::PRESETS, zero_tts};
use crate::model::{SpeechVoice, VieNeuModel};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, Read},
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Sender},
    },
};

pub(super) const ZERO_TTS: &str = "zerotts:int8:";

#[derive(Clone)]
pub enum Voice {
    Preset(usize),
    Imported(SpeechVoice),
    #[cfg(any(windows, target_os = "linux"))]
    VieNeu(VieNeuModel, &'static str),
}

impl Default for Voice {
    fn default() -> Self {
        Self::Preset(0)
    }
}

impl Voice {
    pub fn from_id(id: &str) -> Option<Self> {
        #[cfg(any(windows, target_os = "linux"))]
        if let Some((model, preset)) = VieNeuModel::from_voice_id(id) {
            return Some(Self::VieNeu(model, preset));
        }
        let preset = id.strip_prefix(ZERO_TTS)?;
        PRESETS
            .iter()
            .position(|&(id, _)| id == preset)
            .map(Self::Preset)
    }

    pub fn catalog() -> impl Iterator<Item = SpeechVoice> {
        (0..PRESETS.len()).map(|index| Self::Preset(index).describe())
    }

    pub fn describe(&self) -> SpeechVoice {
        match self {
            Self::Preset(index) => {
                let (preset, name) = PRESETS[*index];
                SpeechVoice {
                    id: format!("{ZERO_TTS}{preset}"),
                    name: format!("ZeroTTS – {name}"),
                    language: "vi-VN".into(),
                }
            }
            Self::Imported(voice) => voice.clone(),
            #[cfg(any(windows, target_os = "linux"))]
            Self::VieNeu(model, name) => model.describe(name),
        }
    }

    pub fn custom_key(id: &str) -> Option<&str> {
        id.strip_prefix(ZERO_TTS)
            .filter(|id| id.starts_with("custom-"))
    }

    pub fn vieneu(&self) -> Option<VieNeuModel> {
        match self {
            #[cfg(any(windows, target_os = "linux"))]
            Self::VieNeu(model, _) => Some(*model),
            _ => None,
        }
    }

    pub(super) fn key(&self) -> &str {
        match self {
            Self::Preset(index) => PRESETS[*index].0,
            #[cfg(any(windows, target_os = "linux"))]
            Self::VieNeu(_, name) => name,
            Self::Imported(voice) => Self::custom_key(&voice.id).expect("imported ZeroTTS ID"),
        }
    }
}

#[cfg(any(windows, target_os = "linux"))]
pub(super) fn matches_hash(path: &Path, expected: &str) -> io::Result<bool> {
    Ok(file_hash(path)? == expected)
}

pub(super) fn file_hash(path: &Path) -> io::Result<String> {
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
    Ok(sha
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

pub type Wave = Vec<u8>;

#[derive(Clone, Copy, serde::Deserialize)]
pub struct WordTime {
    pub start: i32,
    pub end: i32,
    pub millis: u32,
}

#[derive(Clone)]
pub struct Audio {
    pub wave: Wave,
    pub words: Vec<WordTime>,
}

#[cfg(test)]
impl From<Wave> for Audio {
    fn from(wave: Wave) -> Self {
        Self {
            wave,
            words: Vec::new(),
        }
    }
}

pub struct Job {
    pub voice: Voice,
    pub text: String,
    pub cancelled: Arc<AtomicBool>,
    pub respond: Box<dyn FnOnce(Result<Audio, String>) + Send>,
}

enum Request {
    Generate(Job, Arc<AtomicBool>),
    Release,
}

pub struct Worker {
    sender: Sender<Request>,
    released: Arc<AtomicBool>,
}

impl Worker {
    pub fn submit(&self, job: Job) -> bool {
        self.sender
            .send(Request::Generate(job, Arc::clone(&self.released)))
            .is_ok()
    }

    pub fn release(&mut self) {
        self.released.store(true, Ordering::Relaxed);
        let _ = self.sender.send(Request::Release);
        self.released = Arc::new(AtomicBool::new(false));
    }
}

pub fn start(store: Arc<VoicePacks>) -> Option<Worker> {
    let (sender, receiver) = mpsc::channel();
    std::thread::Builder::new()
        .name("folio-speech".into())
        .spawn(move || {
            let mut model: Option<zero_tts::Synthesizer> = None;
            let mut loaded_vieneu = None;
            let mut cache = super::buffering::AudioCache::default();
            while let Ok(request) = receiver.recv() {
                let Request::Generate(job, released) = request else {
                    #[cfg(target_os = "ios")]
                    if model.is_some() {
                        drop(model.take());
                        super::pcm_player::marker(3);
                    }
                    #[cfg(not(target_os = "ios"))]
                    {
                        model = None;
                    }
                    continue;
                };
                let cancelled =
                    || released.load(Ordering::Relaxed) || job.cancelled.load(Ordering::Relaxed);
                if cancelled() {
                    continue;
                }
                // A cache hit needs neither model verification nor a running worker process.
                if let Some(audio) = cache.get(&job.voice, &job.text) {
                    (job.respond)(Ok(audio));
                    continue;
                }
                let vieneu = job.voice.vieneu();
                if loaded_vieneu != vieneu
                    || model.as_mut().is_some_and(|engine| !engine.is_running())
                {
                    model = None;
                }
                if model.is_none() {
                    let opened = zero_tts::Synthesizer::open(&store, vieneu, &released);
                    match opened {
                        Ok(engine) => {
                            model = Some(engine);
                            loaded_vieneu = vieneu;
                        }
                        Err(error) => {
                            if !cancelled() {
                                (job.respond)(Err(error));
                            }
                            continue;
                        }
                    }
                }
                let result = model.as_mut().expect("opened speech model").generate(
                    &job.text,
                    job.voice.key(),
                    &job.cancelled,
                    &released,
                );
                if !cancelled() {
                    if let Ok(audio) = &result {
                        cache.insert(&job.voice, job.text, audio);
                    }
                    (job.respond)(result);
                }
            }
        })
        .ok()
        .map(|_| Worker {
            sender,
            released: Arc::new(AtomicBool::new(false)),
        })
}

#[cfg(any(test, target_os = "ios"))]
pub(super) fn pcm_wave(samples: &[f32], rate: u32) -> Result<Wave, String> {
    let data_size = u32::try_from(samples.len())
        .ok()
        .and_then(|size| size.checked_mul(2))
        .filter(|&size| size <= u32::MAX - 36)
        .ok_or_else(|| "Speech output exceeds WAV size limit".to_owned())?;
    let bytes_per_second = rate
        .checked_mul(2)
        .ok_or_else(|| "Invalid speech sample rate".to_owned())?;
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
    use super::*;

    #[test]
    fn release_cancels_queued_work_and_allows_a_new_run() {
        let (sender, receiver) = mpsc::channel();
        let mut worker = Worker {
            sender,
            released: Arc::new(AtomicBool::new(false)),
        };
        let job = || Job {
            voice: Voice::default(),
            text: "Xin chào.".into(),
            cancelled: Arc::new(AtomicBool::new(false)),
            respond: Box::new(|_| {}),
        };
        assert!(worker.submit(job()));
        worker.release();
        assert!(worker.submit(job()));
        assert!(
            matches!(receiver.recv().unwrap(), Request::Generate(_, released) if released.load(Ordering::Relaxed))
        );
        assert!(matches!(receiver.recv().unwrap(), Request::Release));
        assert!(
            matches!(receiver.recv().unwrap(), Request::Generate(_, released) if !released.load(Ordering::Relaxed))
        );
    }

    #[test]
    fn uses_mai_chi_by_default_and_preserves_a_chosen_preset() {
        assert_eq!(Voice::default().describe().id, "zerotts:int8:maichi");
        assert_eq!(
            Voice::from_id("zerotts:int8:tiendat")
                .unwrap()
                .describe()
                .id,
            "zerotts:int8:tiendat"
        );
        assert!(Voice::from_id("piper:vi-VN:vais1000").is_none());
        assert_eq!(Voice::catalog().count(), 8);
    }
}
