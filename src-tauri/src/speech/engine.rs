use super::{
    failed, neural,
    packs::{VoicePacks, verify_zero_tts},
    pcm_player::{PcmPlayer, Signal},
    unavailable, zero_tts,
};
use crate::model::*;
use std::{
    collections::{HashMap, VecDeque, hash_map::Entry},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
    },
    time::{Duration, Instant},
};
use tauri::ipc::Channel;

const PREPARATION_LEASE: Duration = Duration::from_secs(60);

pub fn voices(pack: Option<&VoicePacks>) -> VoiceLibrary {
    let mut library = VoiceLibrary::default();
    let Some(store) = pack else { return library };
    let ready = verify_zero_tts(&store.zero_tts()).is_ok();
    for voice in neural::Voice::catalog() {
        let key = voice
            .id
            .strip_prefix(neural::ZERO_TTS)
            .expect("built-in preset");
        if let Some(bytes) = store.preset_size(key, ready) {
            library.downloads.push(VoiceDownload { voice, bytes });
        } else {
            library.voices.push(voice);
        }
    }
    if ready {
        library.voices.extend(store.imported_voices());
    }
    for model in VieNeuModel::ALL {
        let root = store.vieneu(model);
        let present = super::packs::verify_vieneu(model, &root).is_ok();
        let bytes = if present {
            0
        } else {
            super::packs::shared_bytes(model)
        };
        let selected = root.join("selected");
        for name in model.presets() {
            let voice = model.describe(name);
            if present && (!selected.is_dir() || selected.join(name).is_file()) {
                library.voices.push(voice);
            } else {
                library.downloads.push(VoiceDownload { voice, bytes });
            }
        }
    }
    if store.runtime().micro().join("speech.vina").is_file() {
        library.voices.extend(super::vina::catalog());
    }
    library
}

pub struct SpeechEngine {
    sender: Option<Sender<Message>>,
    packs: Option<Arc<VoicePacks>>,
}

enum Message {
    Prepare(String, SpeechBatch, SpeechOptions, neural::Voice),
    Start(
        String,
        SpeechBatch,
        SpeechOptions,
        neural::Voice,
        Channel<SpeechEvent>,
    ),
    Enqueue(String, SpeechBatch),
    Control(String, SpeechControl),
    WaveReady(Arc<AtomicBool>, String, Result<neural::Audio, String>),
    PcmPlayback(u64, Signal),
    Tick,
}

impl SpeechEngine {
    pub fn new(resource_directory: Option<PathBuf>, data_directory: Option<PathBuf>) -> Self {
        let runtime = zero_tts::Runtime::find(resource_directory.as_deref());
        let packs = data_directory
            .zip(runtime)
            .map(|(data, runtime)| Arc::new(VoicePacks::new(data, runtime)));
        let sender = packs.clone().and_then(neural::start).and_then(|worker| {
            let (sender, receiver) = mpsc::channel();
            let callbacks = sender.clone();
            std::thread::Builder::new()
                .name("folio-pcm-playback".into())
                .spawn(move || run(receiver, callbacks, worker))
                .ok()
                .map(|_| sender)
        });
        Self { sender, packs }
    }

    pub fn voice_resources(&self) -> Option<Arc<VoicePacks>> {
        self.sender.as_ref().and(self.packs.as_ref()).cloned()
    }

    fn send(&self, message: Message) -> LibraryResult<()> {
        self.sender
            .as_ref()
            .ok_or_else(unavailable)?
            .send(message)
            .map_err(|_| unavailable())
    }

    pub fn prepare(
        &self,
        session: String,
        batch: SpeechBatch,
        options: SpeechOptions,
    ) -> LibraryResult<()> {
        check_batch(&batch)?;
        if session.is_empty() || batch.sentences.len() > 2 {
            return Err(failed("Invalid speech preparation"));
        }
        let voice = self.resolve_voice(options.voice_id.as_deref())?;
        #[cfg(any(windows, target_os = "linux"))]
        {
            let store = self.packs.as_ref().ok_or_else(unavailable)?;
            let path = match voice.engine() {
                neural::Engine::Zero => store.zero_tts(),
                neural::Engine::VieNeu(id) => store.vieneu(id),
                neural::Engine::Vina => store.runtime().micro(),
            };
            if !path.is_dir() {
                return Err(unavailable());
            }
        }
        self.send(Message::Prepare(session, batch, options, voice))
    }

    pub fn start(
        &self,
        session: String,
        batch: SpeechBatch,
        options: SpeechOptions,
        events: Channel<SpeechEvent>,
    ) -> LibraryResult<()> {
        check_batch(&batch)?;
        if session.is_empty() || !(0.5..=3.0).contains(&options.rate) {
            return Err(failed("Invalid speech session or rate"));
        }
        if options
            .stop_after_minutes
            .is_some_and(|minutes| ![15, 30, 45, 60].contains(&minutes))
        {
            return Err(failed("Invalid sleep timer"));
        }
        let voice = self.resolve_voice(options.voice_id.as_deref())?;
        #[cfg(target_os = "ios")]
        super::pcm_player::marker(0);
        self.send(Message::Start(session, batch, options, voice, events))
    }

    fn resolve_voice(&self, id: Option<&str>) -> LibraryResult<neural::Voice> {
        let id = id.unwrap_or_default();
        if let Some(key) = neural::Voice::custom_key(id) {
            self.packs
                .as_ref()
                .and_then(|packs| packs.imported_voice(key))
                .map(neural::Voice::Imported)
                .ok_or_else(|| failed("Imported ZeroTTS voice is unavailable"))
        } else if id.starts_with("vieneu:") || id.starts_with("vina:") {
            neural::Voice::from_id(id).ok_or_else(|| failed("Unknown offline voice"))
        } else {
            Ok(neural::Voice::from_id(id).unwrap_or_default())
        }
    }

    pub fn enqueue(&self, session: String, batch: SpeechBatch) -> LibraryResult<()> {
        check_batch(&batch)?;
        self.send(Message::Enqueue(session, batch))
    }

    pub fn control(&self, session: String, control: SpeechControl) -> LibraryResult<()> {
        #[cfg(target_os = "ios")]
        if matches!(control, SpeechControl::Stop) {
            super::pcm_player::marker(2);
        }
        self.send(Message::Control(session, control))
    }
}

fn check_batch(batch: &SpeechBatch) -> LibraryResult<()> {
    if batch.sentences.len() > 64
        || batch.sentences.iter().any(|sentence| {
            sentence.id.is_empty()
                || sentence.text.trim().is_empty()
                || sentence.text.len() > 96_000
        })
    {
        return Err(failed("Invalid sentence batch"));
    }
    Ok(())
}

struct Session {
    id: String,
    options: SpeechOptions,
    events: Option<Channel<SpeechEvent>>,
    queue: VecDeque<SpokenSentence>,
    voice: neural::Voice,
    neural: Option<PcmPlayer>,
    playback_started: bool,
    #[cfg(target_os = "ios")]
    first_pcm_reported: bool,
    complete: bool,
    paused: bool,
    requested: bool,
    deadline: Option<Instant>,
    cancelled: Arc<AtomicBool>,
    flow: Arc<Mutex<super::phrasing::ReadingFlow>>,
    prepared: HashMap<String, Option<Result<neural::Audio, String>>>,
}

impl Session {
    fn new(
        id: String,
        batch: SpeechBatch,
        options: SpeechOptions,
        voice: neural::Voice,
        events: Option<Channel<SpeechEvent>>,
    ) -> Self {
        let deadline = if events.is_some() {
            Self::sleep_deadline(&options)
        } else {
            Some(Instant::now() + PREPARATION_LEASE)
        };
        Self {
            id,
            events,
            queue: batch.sentences.into(),
            voice,
            options,
            neural: None,
            playback_started: false,
            #[cfg(target_os = "ios")]
            first_pcm_reported: false,
            complete: batch.complete,
            paused: false,
            // Narrator feeds the next batch immediately after start.
            requested: !batch.complete,
            deadline,
            cancelled: Arc::new(AtomicBool::new(false)),
            flow: Default::default(),
            prepared: HashMap::new(),
        }
    }

    fn sleep_deadline(options: &SpeechOptions) -> Option<Instant> {
        options
            .stop_after_minutes
            .map(|minutes| Instant::now() + Duration::from_secs(u64::from(minutes) * 60))
    }

    fn matches_preparation(&self, id: &str, batch: &SpeechBatch, voice: &neural::Voice) -> bool {
        self.events.is_none()
            && self.id == id
            && self.voice.engine() == voice.engine()
            && self.voice.key() == voice.key()
            && self.queue.len() <= batch.sentences.len()
            && self
                .queue
                .iter()
                .zip(&batch.sentences)
                .all(|(prepared, requested)| {
                    prepared.id == requested.id
                        && prepared.text == requested.text
                        && prepared.pause_ms == requested.pause_ms
                        && prepared.delivery == requested.delivery
                })
    }

    fn promote(
        &mut self,
        batch: SpeechBatch,
        options: SpeechOptions,
        events: Channel<SpeechEvent>,
    ) {
        self.deadline = Self::sleep_deadline(&options);
        self.options = options;
        self.complete = batch.complete;
        self.requested = !batch.complete;
        self.queue = batch.sentences.into();
        self.events = Some(events);
    }

    fn notify(&self, event: SpeechEvent) {
        if let Some(events) = &self.events {
            let _ = events.send(event);
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Relaxed);
    }
}

fn prepare_neural(session: &mut Session, worker: &neural::Worker, sender: &Sender<Message>) {
    if session
        .neural
        .as_ref()
        .is_some_and(|player| !player.can_buffer())
        || session.prepared.values().any(Option::is_none)
    {
        return;
    }
    // While paused, keep at most the next two clips ready without touching the playhead.
    let sentence = if session.events.is_none() || session.paused {
        session
            .queue
            .iter()
            .take(2)
            .find(|sentence| !session.prepared.contains_key(&sentence.id))
    } else {
        session.queue.front()
    };
    let Some(sentence) = sentence else {
        return;
    };
    let Entry::Vacant(entry) = session.prepared.entry(sentence.id.clone()) else {
        return;
    };
    let output = sender.clone();
    let id = sentence.id.clone();
    let run = Arc::clone(&session.cancelled);
    let pause_ms = sentence.pause_ms.unwrap_or(130).min(800);
    let source = sentence.text.clone();
    let delivery = sentence.delivery;
    let flow = Arc::clone(&session.flow);
    let request = neural::Job {
        voice: session.voice.clone(),
        text: sentence.text.clone(),
        cancelled: Arc::clone(&session.cancelled),
        respond: Box::new(move |mut result| {
            // The cache holds the original clip. Its position in this paragraph
            // determines the pause, including when Windows primes the player.
            if let Ok(audio) = &mut result {
                flow.lock()
                    .expect("speech flow")
                    .prepare(audio, &source, delivery, pause_ms);
            }
            let _ = output.send(Message::WaveReady(run, id, result));
        }),
    };
    if worker.submit(request) {
        entry.insert(None);
    } else {
        entry.insert(Some(Err("Offline voice worker stopped".to_owned())));
    }
}

fn open_player(
    session: &Session,
    serial: &mut u64,
    sender: &Sender<Message>,
) -> LibraryResult<PcmPlayer> {
    *serial += 1;
    let generation = *serial;
    let commands = sender.clone();
    #[cfg(target_os = "ios")]
    let adjust_tempo = session.options.rate != 1.0;
    let mut playback = PcmPlayer::new(
        generation,
        8,
        #[cfg(target_os = "linux")]
        if session.voice.engine() == neural::Engine::VieNeu(VieNeuModel::Nano) {
            24_000
        } else {
            48_000
        },
        #[cfg(target_os = "ios")]
        adjust_tempo,
        move |event| {
            let _ = commands.send(Message::PcmPlayback(generation, event));
        },
    )
    .map_err(failed)?;
    playback.set_rate(session.options.rate);
    Ok(playback)
}

fn refill_neural(
    current: &mut Session,
    serial: &mut u64,
    sender: &Sender<Message>,
) -> LibraryResult<()> {
    while current.neural.as_ref().is_none_or(PcmPlayer::can_buffer) {
        let Some(sentence) = current.queue.front() else {
            break;
        };
        if !current
            .prepared
            .get(&sentence.id)
            .is_some_and(Option::is_some)
        {
            break;
        }
        let offline_error = |detail: String| {
            let code = if current.voice.engine() != neural::Engine::Zero {
                ErrorCode::SpeechFailed
            } else {
                ErrorCode::ZeroTtsUnavailable
            };
            LibraryError::new(code, detail)
        };
        let wave = current
            .prepared
            .remove(&sentence.id)
            .flatten()
            .ok_or_else(|| offline_error("Offline waveform is missing".into()))?
            .map_err(offline_error)?;
        if current.neural.is_none() {
            current.neural = Some(open_player(current, serial, sender)?);
        }
        let sentence = current.queue.pop_front().expect("queued sentence");
        let player = current.neural.as_mut().expect("PCM player");
        player.push(sentence, wave).map_err(failed)?;
        // Start the first queued clip before copying or stretching its successors.
        // start() is idempotent and is never called with an empty queue.
        player.start().map_err(failed)?;
        current.playback_started = true;
    }
    Ok(())
}

fn run(receiver: Receiver<Message>, sender: Sender<Message>, mut worker: neural::Worker) {
    #[cfg(windows)]
    let runtime = super::pcm_player::WinRt::initialize();
    let mut session: Option<Session> = None;
    let mut serial = 0;
    let mut release_at: Option<Instant> = None;
    loop {
        let deadline = session
            .as_ref()
            .and_then(|session| session.deadline)
            .or(release_at);
        let mut wait = deadline.map(|time| time.saturating_duration_since(Instant::now()));
        if let Some(player) = session
            .as_ref()
            .filter(|session| session.events.is_some() && !session.paused)
            .and_then(|session| session.neural.as_ref())
        {
            let tick = Duration::from_millis(
                if player.needs_word_clock()
                    || (cfg!(any(target_os = "linux", target_os = "ios"))
                        && session
                            .as_ref()
                            .is_some_and(|session| session.playback_started))
                {
                    15
                } else {
                    250
                },
            );
            wait = Some(wait.map_or(tick, |remaining| remaining.min(tick)));
        }
        let message = match wait {
            Some(wait) => match receiver.recv_timeout(wait) {
                Ok(message) => message,
                Err(RecvTimeoutError::Timeout) => {
                    if deadline.is_some_and(|time| time <= Instant::now()) {
                        if let Some(current) = session.take() {
                            current.notify(SpeechEvent::Ended);
                        }
                        worker.release();
                        release_at = None;
                        continue;
                    }
                    poll_playback(session.as_mut())
                }
                Err(RecvTimeoutError::Disconnected) => break,
            },
            None => match receiver.recv() {
                Ok(message) => message,
                Err(_) => break,
            },
        };
        if let Message::Prepare(id, batch, options, voice) = message {
            // An empty preparation warms only the model. Never displace live audio.
            if batch.sentences.is_empty() {
                if session.is_none() {
                    worker.warm(voice);
                    release_at = Some(Instant::now() + PREPARATION_LEASE);
                }
                continue;
            }
            if session
                .as_ref()
                .is_none_or(|current| current.events.is_none())
            {
                release_at = None;
                let mut next = Session::new(id, batch, options, voice, None);
                drop(session.take());
                prepare_neural(&mut next, &worker, &sender);
                session = Some(next);
            }
            continue;
        }
        if let Message::Start(id, batch, options, voice, events) = message {
            release_at = None;
            let previous = session.take();
            #[cfg(windows)]
            if runtime.is_err() {
                let _ = events.send(SpeechEvent::Error {
                    code: ErrorCode::SpeechUnavailable,
                });
                continue;
            }
            let mut next = if let Some(mut prepared) =
                previous.filter(|current| current.matches_preparation(&id, &batch, &voice))
            {
                prepared.promote(batch, options, events);
                prepared
            } else {
                Session::new(id, batch, options, voice, Some(events))
            };
            if !next.queue.is_empty() {
                // Open the audio device while ZeroTTS prepares the first wave.
                prepare_neural(&mut next, &worker, &sender);
                if let Some(player) = &mut next.neural {
                    player.set_rate(next.options.rate);
                } else {
                    match open_player(&next, &mut serial, &sender) {
                        Ok(player) => next.neural = Some(player),
                        Err(error) => {
                            eprintln!("Folio playback: {error}");
                            next.notify(SpeechEvent::Error { code: error.code });
                            worker.release();
                            continue;
                        }
                    }
                }
            }
            session = Some(next);
        } else if session.is_none() && matches!(message, Message::Control(_, SpeechControl::Stop)) {
            worker.release();
            release_at = None;
        } else if let Some(current) = session.as_mut() {
            let result = match message {
                Message::Enqueue(id, batch) if id == current.id && current.events.is_some() => {
                    current.queue.extend(batch.sentences);
                    current.complete = batch.complete;
                    current.requested = false;
                    Ok(())
                }
                Message::WaveReady(run, id, result) if Arc::ptr_eq(&run, &current.cancelled) => {
                    if current.events.is_none() && result.is_err() {
                        session = None;
                        worker.release();
                        continue;
                    }
                    #[cfg(windows)]
                    if current.events.is_none()
                        && runtime.is_ok()
                        && current.queue.front().is_some_and(|first| first.id == id)
                        && let Ok(audio) = &result
                        && let Ok(mut player) = open_player(current, &mut serial, &sender)
                        && player.prime(&audio.wave).is_ok()
                    {
                        current.neural = Some(player);
                    }
                    if let Some(slot) = current.prepared.get_mut(&id) {
                        *slot = Some(result);
                    }
                    Ok(())
                }
                Message::Control(id, control @ (SpeechControl::Stop | SpeechControl::Cancel))
                    if id == current.id =>
                {
                    current.notify(SpeechEvent::Ended);
                    let preparation = current.events.is_none();
                    session = None;
                    if cfg!(windows) && !preparation {
                        release_at = Some(Instant::now() + Duration::from_secs(45));
                    } else if matches!(control, SpeechControl::Stop)
                        || (cfg!(target_os = "ios") && !preparation)
                    {
                        worker.release();
                    } else if preparation {
                        release_at = Some(Instant::now() + PREPARATION_LEASE);
                    }
                    continue;
                }
                Message::Control(id, control) if id == current.id => {
                    let paused = matches!(control, SpeechControl::Pause);
                    if current.paused == paused {
                        continue;
                    }
                    current.paused = paused;
                    let result = current
                        .neural
                        .as_mut()
                        .map_or(Ok(()), |player| player.pause(current.paused));
                    current.notify(if current.paused {
                        SpeechEvent::Paused
                    } else {
                        SpeechEvent::Resumed
                    });
                    result
                }
                Message::PcmPlayback(serial, signal)
                    if current
                        .neural
                        .as_ref()
                        .is_some_and(|neural| neural.serial == serial) =>
                {
                    match signal {
                        #[cfg(windows)]
                        Signal::SetPaused(paused) => {
                            if current.paused != paused && current.events.is_some() {
                                let action = if paused {
                                    SpeechControl::Pause
                                } else {
                                    SpeechControl::Resume
                                };
                                let _ = sender.send(Message::Control(current.id.clone(), action));
                            }
                            Ok(())
                        }
                        Signal::Changed if current.paused => Ok(()),
                        Signal::Changed => {
                            let result = current
                                .neural
                                .as_mut()
                                .expect("matching PCM player")
                                .current();
                            if let Ok(Some(id)) = &result {
                                #[cfg(target_os = "ios")]
                                if !current.first_pcm_reported {
                                    current.first_pcm_reported = true;
                                    super::pcm_player::marker(1);
                                }
                                current.notify(SpeechEvent::SentenceStarted {
                                    id: id.clone(),
                                    voice: current.voice.describe(),
                                });
                                notify_word(current);
                            }
                            result.map(|_| ())
                        }
                        Signal::Ended => {
                            if let Some(mut neural) = current.neural.take() {
                                for (sentence, wave) in neural.drain_unplayed() {
                                    current.prepared.insert(sentence.id.clone(), Some(Ok(wave)));
                                    current.queue.push_front(sentence);
                                }
                            }
                            Ok(())
                        }
                        Signal::Failed => {
                            current.notify(SpeechEvent::Error {
                                code: ErrorCode::SpeechFailed,
                            });
                            session = None;
                            worker.release();
                            continue;
                        }
                    }
                }
                _ => Ok(()),
            };
            if let Err(error) = result {
                eprintln!("Folio playback: {error}");
                current.notify(SpeechEvent::Error {
                    code: ErrorCode::SpeechFailed,
                });
                session = None;
                worker.release();
                continue;
            }
        }

        let Some(current) = session.as_mut() else {
            continue;
        };
        if current.events.is_none() {
            prepare_neural(current, &worker, &sender);
            continue;
        }
        if current.queue.len() <= 12 && !current.complete && !current.requested {
            current.requested = true;
            current.notify(SpeechEvent::QueueLow);
        }
        if !current.paused
            && let Err(error) = refill_neural(current, &mut serial, &sender)
        {
            eprintln!("Folio offline speech: {error}");
            current.notify(SpeechEvent::Error { code: error.code });
            session = None;
            worker.release();
            continue;
        }
        prepare_neural(current, &worker, &sender);
        if !current.paused
            && current.neural.is_none()
            && current.queue.is_empty()
            && current.complete
        {
            current.notify(SpeechEvent::Ended);
            session = None;
            #[cfg(windows)]
            {
                release_at = Some(Instant::now() + Duration::from_secs(45));
            }
            #[cfg(target_os = "ios")]
            worker.release();
        }
    }
}

fn poll_playback(session: Option<&mut Session>) -> Message {
    let Some(current) = session else {
        return Message::Tick;
    };
    #[cfg(any(target_os = "linux", target_os = "ios"))]
    if let Some(player) = &mut current.neural
        && let Some(signal) = player.poll()
    {
        return Message::PcmPlayback(player.serial, signal);
    }
    notify_word(current);
    Message::Tick
}

fn notify_word(current: &mut Session) {
    if let Some(player) = &mut current.neural
        && let Ok(Some((id, word))) = player.spoken_word()
    {
        current.notify(SpeechEvent::WordBoundary {
            id,
            start: word.start,
            end: word.end,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn every_voice_has_a_unique_display_name_and_sample() {
        let mut samples: HashMap<String, String> =
            serde_json::from_str(include_str!("../../../src/reader/voiceSamples.json")).unwrap();
        let mut names = std::collections::HashSet::new();
        let others = VieNeuModel::ALL
            .into_iter()
            .flat_map(|model| model.presets().iter().map(move |name| model.describe(name)));
        for voice in neural::Voice::catalog()
            .chain(others)
            .chain(super::super::vina::catalog())
        {
            assert!(names.insert(voice.name.clone()), "{}", voice.name);
            assert!(samples.remove(&voice.id).is_some(), "{}", voice.id);
        }
        assert!(samples.is_empty());
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    #[ignore = "needs a speech runtime and an installed Nano model in FOLIO_TEST_DATA"]
    fn shared_speakers_reuse_the_model_and_preserve_legacy_installs() {
        use std::fs;
        let data = tempfile::tempdir().unwrap();
        let runtime = zero_tts::Runtime::find(Some(&std::env::current_dir().unwrap())).unwrap();
        let store = VoicePacks::new(data.path().to_owned(), runtime);
        let model = VieNeuModel::Nano;
        let fixture = PathBuf::from(std::env::var_os("FOLIO_TEST_DATA").unwrap())
            .join("voices/vieneu-v3nano");
        let root = data.path().join("voices/vieneu-v3nano");
        fs::create_dir_all(&root).unwrap();
        for entry in fs::read_dir(fixture).unwrap() {
            let entry = entry.unwrap();
            if entry.file_type().unwrap().is_file() {
                fs::copy(entry.path(), root.join(entry.file_name())).unwrap();
            }
        }
        // Older installs have no selection folder and keep every voice.
        let legacy = voices(Some(&store));
        let is_nano = |voice: &&SpeechVoice| voice.id.starts_with("vieneu:v3nano:");
        assert_eq!(
            legacy.voices.iter().filter(is_nano).count(),
            model.presets().len()
        );
        fs::create_dir(root.join("selected")).unwrap();
        store
            .install_vieneu(model, "Ái Hân", |_| panic!("unexpected download"))
            .unwrap();
        let current = voices(Some(&store));
        let names: Vec<_> = current
            .voices
            .iter()
            .filter(is_nano)
            .map(|v| v.name.as_str())
            .collect();
        assert_eq!(names, ["Ái Hân"]);
        let others = current
            .downloads
            .iter()
            .filter(|offer| is_nano(&&offer.voice))
            .collect::<Vec<_>>();
        assert_eq!(others.len(), model.presets().len() - 1);
        assert!(others.iter().all(|offer| offer.bytes == 0));
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    #[ignore = "requires bundled Vina Micro and speech runtime"]
    fn clean_install_only_offers_vina_offline() {
        let data = tempfile::tempdir().unwrap();
        let runtime = zero_tts::Runtime::find(Some(&std::env::current_dir().unwrap())).unwrap();
        let store = VoicePacks::new(data.path().to_owned(), runtime);
        let library = voices(Some(&store));
        assert_eq!(library.voices.len(), 25);
        assert_eq!(library.voices[0].id, "vina:micro:Mai Anh");
        assert!(
            library
                .voices
                .iter()
                .all(|v| v.id.starts_with("vina:micro:"))
        );
        assert_eq!(library.downloads.len(), 44);
        assert!(library.downloads.iter().all(|v| v.bytes > 200_000_000));
        assert!(!data.path().join("voices").exists());
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    #[ignore = "requires network to download ZeroTTS and two voices"]
    fn clean_install_can_download_and_share_zero() {
        let data = tempfile::tempdir().unwrap();
        let runtime = zero_tts::Runtime::find(Some(&std::env::current_dir().unwrap())).unwrap();
        let store = VoicePacks::new(data.path().to_owned(), runtime);
        let last = std::cell::Cell::new(0);
        store
            .install_preset("maichi", |percent| assert!(percent > last.replace(percent)))
            .unwrap();
        assert_eq!(last.get(), 99);
        let library = voices(Some(&store));
        assert_eq!(library.voices.len(), 26);
        let offer = library
            .downloads
            .iter()
            .find(|v| v.voice.name == "Bảo Trang")
            .unwrap();
        assert!(offer.bytes < 32_000);
        let cancel = AtomicBool::new(false);
        let mut synth = zero_tts::Synthesizer::open(&store, neural::Engine::Zero, &cancel).unwrap();
        let text = "Nắng vàng trải nhẹ trên con đường nhỏ.";
        let first = synth.generate(text, "maichi", &cancel, &cancel).unwrap();
        store.install_preset("baotrang", |_| {}).unwrap();
        assert_eq!(voices(Some(&store)).voices.len(), 27);
        let other = synth.generate(text, "baotrang", &cancel, &cancel).unwrap();
        assert!(first.wave != other.wave);
    }

    #[test]
    fn preparation_reuses_only_the_same_voice_and_sentence_prefix() {
        let batch = |text: &str| SpeechBatch {
            sentences: vec![SpokenSentence {
                id: "opening".into(),
                pause_ms: None,
                delivery: None,
                text: text.into(),
            }],
            complete: false,
        };
        let voice = neural::Voice::default();
        let other = neural::Voice::Preset(1);
        let prepared = Session::new(
            "run".into(),
            batch("Câu đầu tiên."),
            SpeechOptions {
                voice_id: None,
                rate: 1.0,
                stop_after_minutes: None,
            },
            voice.clone(),
            None,
        );
        let mut upcoming = batch("Câu đầu tiên.");
        upcoming.sentences.push(SpokenSentence {
            id: "next".into(),
            pause_ms: None,
            delivery: None,
            text: "Câu tiếp theo.".into(),
        });
        assert!(prepared.matches_preparation("run", &upcoming, &voice));
        upcoming.sentences[0].pause_ms = Some(400);
        assert!(!prepared.matches_preparation("run", &upcoming, &voice));
        upcoming.sentences[0].pause_ms = None;
        assert!(!prepared.matches_preparation("later", &upcoming, &voice));
        assert!(!prepared.matches_preparation("run", &upcoming, &other));
        assert!(!prepared.matches_preparation("run", &batch("Nội dung đã đổi."), &voice));
        #[cfg(any(windows, target_os = "linux"))]
        {
            let turbo = neural::Voice::from_id("vieneu:v3turbo:Mai Anh").unwrap();
            let nano = neural::Voice::from_id("vieneu:v3nano:Mai Anh").unwrap();
            assert!(!prepared.matches_preparation("run", &upcoming, &turbo));
            assert!(!prepared.matches_preparation("run", &upcoming, &nano));
            let mut prepared = prepared;
            prepared.voice = turbo.clone();
            assert!(prepared.matches_preparation("run", &upcoming, &turbo));
            assert!(!prepared.matches_preparation("run", &upcoming, &nano));
        }
    }
}
