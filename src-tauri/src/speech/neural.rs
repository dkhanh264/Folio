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
    Vina(&'static str),
    Preset(usize),
    Imported(SpeechVoice),
    VieNeu(VieNeuModel, &'static str),
}

impl Default for Voice {
    fn default() -> Self {
        Self::Vina(super::vina::DEFAULT)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Engine {
    Zero,
    VieNeu(VieNeuModel),
    Vina,
}

impl Voice {
    pub(super) fn engine(&self) -> Engine {
        match self {
            Self::Vina(_) => Engine::Vina,
            Self::VieNeu(model, _) => Engine::VieNeu(*model),
            _ => Engine::Zero,
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        if let Some(name) = super::vina::preset(id) {
            return Some(Self::Vina(name));
        }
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
                    name: name.to_owned(),
                    language: "vi-VN".into(),
                }
            }
            Self::Imported(voice) => voice.clone(),
            Self::Vina(name) => super::vina::describe(name),
            Self::VieNeu(model, name) => model.describe(name),
        }
    }

    pub fn custom_key(id: &str) -> Option<&str> {
        id.strip_prefix(ZERO_TTS)
            .filter(|id| id.starts_with("custom-"))
    }

    pub(super) fn key(&self) -> &str {
        match self {
            Self::Preset(index) => PRESETS[*index].0,
            Self::VieNeu(_, name) | Self::Vina(name) => name,
            Self::Imported(voice) => Self::custom_key(&voice.id).expect("imported ZeroTTS ID"),
        }
    }
}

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

impl Audio {
    // Both synthesizers return mono, signed 16-bit PCM with a 44-byte WAV
    // header. Count the existing quiet tail so pauses never stack.
    pub fn ensure_pause(&mut self, millis: u16) {
        let Some((header, samples)) = self.wave.split_at_checked(44) else {
            return;
        };
        let rate = u32::from_le_bytes(header[24..28].try_into().unwrap());
        let target = rate as usize * usize::from(millis) / 1000;
        let quiet = samples
            .rchunks_exact(2)
            .take(target)
            .take_while(|pair| i16::from_le_bytes([pair[0], pair[1]]).unsigned_abs() < 66)
            .count();
        if quiet >= target {
            return;
        }
        let len = self.wave.len() + (target - quiet) * 2;
        if len > 16 * 1024 * 1024 {
            return;
        }
        self.wave.resize(len, 0);
        self.wave[4..8].copy_from_slice(&(len as u32 - 8).to_le_bytes());
        self.wave[40..44].copy_from_slice(&(len as u32 - 44).to_le_bytes());
    }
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
    Warm(Voice, Arc<AtomicBool>),
    Release,
}

pub struct Worker {
    sender: Sender<Request>,
    released: Arc<AtomicBool>,
}

impl Worker {
    pub fn warm(&self, voice: Voice) {
        let _ = self
            .sender
            .send(Request::Warm(voice, Arc::clone(&self.released)));
    }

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
            let mut loaded_engine = None;
            let mut cache = super::buffering::AudioCache::default();
            while let Ok(request) = receiver.recv() {
                let (job, kind, released) = match request {
                    Request::Generate(job, released) => {
                        if released.load(Ordering::Relaxed) || job.cancelled.load(Ordering::Relaxed)
                        {
                            continue;
                        }
                        // A cache hit needs neither model verification nor a running worker process.
                        if let Some(audio) = cache.get(&job.voice, &job.text) {
                            (job.respond)(Ok(audio));
                            continue;
                        }
                        let engine = job.voice.engine();
                        (Some(job), engine, released)
                    }
                    Request::Warm(voice, released) => (None, voice.engine(), released),
                    Request::Release => {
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
                    }
                };
                if released.load(Ordering::Relaxed) {
                    continue;
                }
                if loaded_engine != Some(kind)
                    || model.as_mut().is_some_and(|engine| !engine.is_running())
                {
                    model = None;
                }
                if model.is_none() {
                    let opened = zero_tts::Synthesizer::open(&store, kind, &released);
                    match opened {
                        Ok(engine) => {
                            model = Some(engine);
                            loaded_engine = Some(kind);
                        }
                        Err(error) => {
                            if let Some(job) = job
                                && !released.load(Ordering::Relaxed)
                                && !job.cancelled.load(Ordering::Relaxed)
                            {
                                (job.respond)(Err(error));
                            }
                            continue;
                        }
                    }
                }
                let Some(job) = job else { continue };
                let cancelled =
                    || released.load(Ordering::Relaxed) || job.cancelled.load(Ordering::Relaxed);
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

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    #[ignore = "requires local speech packs and FOLIO_TEST_DATA"]
    fn compare_narration_latency() {
        use std::time::{Duration, Instant};
        let data = std::env::var_os("FOLIO_TEST_DATA").unwrap();
        let inputs = [
            "Hôm nay, chúng ta cùng đọc một câu chuyện mới.",
            "Trời đã sáng, cả làng thức dậy.",
            "Chiều hôm ấy, khi nắng vừa tắt sau rặng tre, cô bé khẽ mở cánh cửa.",
            "Con có nghe thấy tiếng sóng ngoài kia không?",
        ];
        let ids = std::env::var("FOLIO_BENCH_VOICES").unwrap_or_else(|_| {
            "vina:micro:Mai Anh,zerotts:int8:baotrang,vieneu:v3nano:Mai Anh,vieneu:v3turbo:Mai Anh".into()
        });
        for round in 0..3 {
            let voices: Vec<_> = ids.split(',').collect();
            for i in 0..voices.len() {
                let id = voices[(i + round) % voices.len()];
                let runtime =
                    zero_tts::Runtime::find(Some(&std::env::current_dir().unwrap())).unwrap();
                let mut worker =
                    start(Arc::new(VoicePacks::new(data.clone().into(), runtime))).unwrap();
                for (n, text) in inputs.iter().chain(inputs.first()).enumerate() {
                    let (tx, rx) = mpsc::channel();
                    let began = Instant::now();
                    assert!(worker.submit(Job {
                        voice: Voice::from_id(id).unwrap(),
                        text: text.to_string(),
                        cancelled: Arc::new(AtomicBool::new(false)),
                        respond: Box::new(move |result| tx.send(result).unwrap()),
                    }));
                    let audio = rx.recv_timeout(Duration::from_secs(150)).unwrap().unwrap();
                    let elapsed = began.elapsed();
                    let hz = u32::from_le_bytes(audio.wave[24..28].try_into().unwrap());
                    let ms = (audio.wave.len() - 44) * 500 / hz as usize;
                    assert!(ms > 200);
                    println!("BENCH {round} {id} {n} {} {ms}", elapsed.as_millis());
                }
                worker.release();
            }
        }
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    #[ignore = "requires the installed ZeroTTS pack and FOLIO_TEST_DATA"]
    fn audiobook_pacing_and_source_offsets() {
        let data = std::env::var_os("FOLIO_TEST_DATA").unwrap();
        let runtime = zero_tts::Runtime::find(Some(&std::env::current_dir().unwrap())).unwrap();
        let store = VoicePacks::new(data.into(), runtime);
        let cancelled = AtomicBool::new(false);
        let mut model = zero_tts::Synthesizer::open(&store, Engine::Zero, &cancelled).unwrap();
        let mut demo = Vec::new();
        let mut flow = crate::speech::phrasing::ReadingFlow::default();
        for (text, pause) in [
            ("NXB Mây Xanh vừa gửi tặng tôi một cuốn sách.", 225),
            ("Tôi mở trang đầu tiên.", 340),
            ("Chương I", 385),
            ("Tiếng sóng", 385),
            (
                "Chiều hôm ấy, khi nắng vừa tắt sau rặng tre, cô bé khẽ mở cánh cửa rồi dừng lại.",
                265,
            ),
            ("Mẹ hỏi khẽ:", 140),
            ("“Con có nghe thấy tiếng sóng ngoài kia không?”", 360),
            ("Cô bé lắng nghe…", 370),
            ("Rồi em reo lên:", 140),
            ("— Con nghe thấy rồi, mẹ ơi!", 255),
            ("“Thế sóng đến từ đâu hả mẹ?”", 350),
            ("Mẹ mỉm cười.", 330),
            ("— Từ một nơi xa lắm…", 475),
            (
                "Gió lùa qua khung cửa. Căn phòng bỗng dịu lại. Ngoài sân, mấy chiếc lá khẽ rung rinh.",
                405,
            ),
        ] {
            let start = std::time::Instant::now();
            let mut audio = model
                .generate(text, "maichi", &cancelled, &cancelled)
                .unwrap();
            let delivery = match text {
                "“Con có nghe thấy tiếng sóng ngoài kia không?”" => {
                    Some(crate::model::Delivery::Soft)
                }
                "— Con nghe thấy rồi, mẹ ơi!" => Some(crate::model::Delivery::Strong),
                _ => None,
            };
            flow.prepare(&mut audio, text, delivery, pause);
            let pcm = &audio.wave[44..];
            assert_eq!(pcm[..2], [0, 0]);
            assert_eq!(pcm[pcm.len() - 2..], [0, 0]);
            // A fade to zero alone can hide a bad endpoint while leaving a
            // short extra sound after the last word. Check the audible tail.
            let samples = pcm
                .chunks_exact(2)
                .map(|p| i16::from_le_bytes([p[0], p[1]]).unsigned_abs());
            let mut tail = samples.rev().skip_while(|&v| v < 200);
            assert!(
                tail.nth(60 * 48).is_some() && tail.take(80 * 48).any(|v| v >= 66),
                "isolated sound after the final syllable in {text}"
            );
            if text.starts_with("Gió lùa") {
                assert_eq!(audio.words.len(), 18);
                assert!(audio.words.windows(2).all(|w| w[0].millis < w[1].millis));
            }
            let duration = pcm.len() as f64 / 96_000.0;
            println!("{text}  {:.2?} for {duration:.2}s", start.elapsed());
            assert!(!audio.words.is_empty());
            for cue in &audio.words {
                assert!(cue.start >= 0 && cue.start < cue.end);
                assert!(cue.end as usize <= text.encode_utf16().count());
                assert!(f64::from(cue.millis) < duration * 1000.0);
            }
            if text.starts_with("NXB") {
                let first = audio.words[0];
                assert_eq!((first.start, first.end), (0, 3));
            }
            if text.contains("tiếng sóng ngoài") {
                assert_eq!(audio.words.len(), 9);
                let cue = audio.words[5];
                assert_eq!((cue.start, cue.end), (24, 28));
                println!("sóng at {}ms", cue.millis);
            }
            demo.extend_from_slice(pcm);
        }
        if let Some(path) = std::env::var_os("FOLIO_DEMO_WAV") {
            let mut wave = pcm_wave(&[], 48_000).unwrap();
            let bytes = demo.len() as u32;
            wave[4..8].copy_from_slice(&(bytes + 36).to_le_bytes());
            wave[40..44].copy_from_slice(&bytes.to_le_bytes());
            wave.extend_from_slice(&demo);
            std::fs::write(path, wave).unwrap();
        }
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    #[ignore = "requires bundled Vina Micro and the Vietnamese alignment runtime"]
    fn vina_reads_with_word_timings_and_switches_presets() {
        let data = tempfile::tempdir().unwrap();
        let runtime = zero_tts::Runtime::find(Some(&std::env::current_dir().unwrap())).unwrap();
        let store = VoicePacks::new(data.path().to_owned(), runtime);
        let cancel = AtomicBool::new(false);
        let mut model = zero_tts::Synthesizer::open(&store, Engine::Vina, &cancel).unwrap();
        let text = "Nắng vàng trải nhẹ trên con đường nhỏ.";
        let first = model
            .generate(text, Voice::default().key(), &cancel, &cancel)
            .unwrap();
        assert_eq!(&first.wave[24..28], &48000u32.to_le_bytes());
        assert!(first.wave.len() > 96000);
        assert!(first.words.len() >= 5);
        assert!(first.words.windows(2).all(|w| w[0].millis <= w[1].millis));
        let next = model.generate(text, "Hải Đăng", &cancel, &cancel).unwrap();
        assert_ne!(first.wave, next.wave);
    }

    #[test]
    fn pause_counts_existing_tail_without_changing_speech_or_cues() {
        for rate in [24_000, 48_000] {
            let mut samples = vec![0.5; 100];
            samples.resize(100 + rate / 20, 0.0);
            let original = pcm_wave(&samples, rate as u32).unwrap();
            let mut audio = Audio::from(original.clone());
            audio.words.push(WordTime {
                start: 0,
                end: 3,
                millis: 1,
            });
            audio.ensure_pause(30);
            assert_eq!(audio.wave, original);
            audio.ensure_pause(350);
            audio.ensure_pause(350);
            assert_eq!(&audio.wave[44..original.len()], &original[44..]);
            assert_eq!(audio.words[0].millis, 1);
            let size = (100 + rate * 350 / 1000) * 2;
            assert_eq!(audio.wave.len(), 44 + size);
            assert_eq!(audio.wave[4..8], (36 + size as u32).to_le_bytes());
            assert_eq!(audio.wave[40..44], (size as u32).to_le_bytes());
        }
    }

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
    fn uses_vina_micro_by_default_and_preserves_a_chosen_preset() {
        assert_eq!(Voice::default().describe().id, "vina:micro:Mai Anh");
        assert_eq!(
            Voice::from_id("zerotts:int8:tiendat")
                .unwrap()
                .describe()
                .id,
            "zerotts:int8:tiendat"
        );
        assert!(Voice::from_id("piper:vi-VN:vais1000").is_none());
        assert_eq!(Voice::catalog().count(), 8);
        assert!(Voice::from_id("vina:micro:Unknown").is_none());
        for voice in crate::speech::vina::catalog() {
            let preset = Voice::from_id(&voice.id).unwrap();
            assert!(preset.engine() == Engine::Vina);
            assert_eq!(preset.describe().id, voice.id);
        }
    }
}
