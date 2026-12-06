use super::{
    failed, neural,
    packs::{VoicePacks, verify_vivos},
    piper_player::{PiperPlayer, Signal},
    unavailable,
};
use crate::model::*;
use std::{
    collections::{HashMap, VecDeque, hash_map::Entry},
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
    },
    time::{Duration, Instant},
};
use tauri::ipc::Channel;
use windows::{
    Foundation::{Collections::IVectorChangedEventArgs, TypedEventHandler},
    Media::{
        Core::{MediaCueEventArgs, MediaSource, SpeechCue, TimedMetadataTrack},
        Playback::{
            MediaPlaybackItem, MediaPlaybackSession, MediaPlaybackState, MediaPlayer,
            TimedMetadataTrackPresentationMode,
        },
        SpeechSynthesis::{SpeechSynthesizer, VoiceInformation},
    },
    Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    core::{HSTRING, IInspectable, Interface, Result as WinResult},
};

pub(super) struct WinRt;

impl WinRt {
    pub(super) fn initialize() -> WinResult<Self> {
        unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
        Ok(Self)
    }
}

impl Drop for WinRt {
    fn drop(&mut self) {
        unsafe { RoUninitialize() };
    }
}

fn describe(voice: &VoiceInformation) -> WinResult<SpeechVoice> {
    Ok(SpeechVoice {
        id: voice.Id()?.to_string(),
        name: voice.DisplayName()?.to_string(),
        language: voice.Language()?.to_string(),
        engine: VoiceEngine::System,
    })
}

fn installed_voices() -> WinResult<Vec<(SpeechVoice, VoiceInformation)>> {
    let voices = SpeechSynthesizer::AllVoices()?;
    (0..voices.Size()?)
        .map(|index| {
            let voice = voices.GetAt(index)?;
            Ok((describe(&voice)?, voice))
        })
        .collect()
}

pub fn voices(has_piper: bool, packs: Option<&VoicePacks>) -> LibraryResult<VoiceLibrary> {
    let system = WinRt::initialize().and_then(|_runtime| installed_voices());
    let mut voices = match system {
        Ok(voices) => voices.into_iter().map(|(voice, _)| voice).collect(),
        Err(_) if has_piper => Vec::new(),
        Err(error) => return Err(failed(error)),
    };
    if has_piper {
        voices.insert(0, neural::Voice::Vais1000.describe());
    }
    let pack = packs.filter(|_| has_piper);
    let vivos = pack.is_some_and(|pack| verify_vivos(&pack.vivos()).is_ok());
    if vivos {
        voices.extend(
            (0..neural::VIVOS_SPEAKERS).map(|speaker| neural::Voice::Vivos(speaker).describe()),
        );
    }
    Ok(VoiceLibrary {
        voices,
        vivos_downloadable: pack.is_some() && !vivos,
    })
}

pub struct SpeechEngine {
    sender: Option<Sender<Message>>,
    piper: bool,
    packs: Option<Arc<VoicePacks>>,
}

enum Message {
    Start(String, SpeechBatch, SpeechOptions, Channel<SpeechEvent>),
    Enqueue(String, SpeechBatch),
    Control(String, SpeechControl),
    Playing(u64),
    Word(u64, i32, i32),
    Finished(u64, bool),
    Piper(String, String, Result<neural::Wave, String>),
    PiperPlayback(u64, Signal),
}

impl SpeechEngine {
    pub fn new(resource_directory: Option<PathBuf>, data_directory: Option<PathBuf>) -> Self {
        let packs = data_directory.map(VoicePacks::new).map(Arc::new);
        let piper = resource_directory
            .and_then(neural::Pack::find)
            .and_then(|pack| neural::start(pack, packs.as_ref().map(|packs| packs.vivos())));
        let has_piper = piper.is_some();
        let (sender, receiver) = mpsc::channel();
        let callbacks = sender.clone();
        let thread = std::thread::Builder::new()
            .name("folio-system-speech".into())
            .spawn(move || run(receiver, callbacks, piper));
        Self {
            sender: thread.ok().map(|_| sender),
            piper: has_piper,
            packs,
        }
    }

    pub fn voice_resources(&self) -> (bool, Option<Arc<VoicePacks>>) {
        (self.piper, self.packs.clone())
    }

    fn send(&self, message: Message) -> LibraryResult<()> {
        self.sender
            .as_ref()
            .ok_or_else(unavailable)?
            .send(message)
            .map_err(|_| unavailable())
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
        self.send(Message::Start(session, batch, options, events))
    }

    pub fn enqueue(&self, session: String, batch: SpeechBatch) -> LibraryResult<()> {
        check_batch(&batch)?;
        self.send(Message::Enqueue(session, batch))
    }

    pub fn control(&self, session: String, control: SpeechControl) -> LibraryResult<()> {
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

struct ActiveSentence {
    serial: u64,
    id: String,
    voice: SpeechVoice,
    player: MediaPlayer,
    announced: bool,
}

impl Drop for ActiveSentence {
    fn drop(&mut self) {
        let _ = self.player.Close();
    }
}

struct Session {
    id: String,
    options: SpeechOptions,
    events: Channel<SpeechEvent>,
    queue: VecDeque<SpokenSentence>,
    active: Option<ActiveSentence>,
    piper: Option<PiperPlayer>,
    complete: bool,
    paused: bool,
    requested: bool,
    deadline: Option<Instant>,
    cancelled: Arc<AtomicBool>,
    prepared: HashMap<String, Option<Result<neural::Wave, String>>>,
}

impl Session {
    fn new(
        id: String,
        batch: SpeechBatch,
        options: SpeechOptions,
        events: Channel<SpeechEvent>,
    ) -> Self {
        let deadline = options
            .stop_after_minutes
            .map(|minutes| Instant::now() + Duration::from_secs(u64::from(minutes) * 60));
        Self {
            id,
            options,
            events,
            queue: batch.sentences.into(),
            active: None,
            piper: None,
            complete: batch.complete,
            paused: false,
            requested: false,
            deadline,
            cancelled: Arc::new(AtomicBool::new(false)),
            prepared: HashMap::new(),
        }
    }

    fn notify(&self, event: SpeechEvent) {
        let _ = self.events.send(event);
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Relaxed);
    }
}

fn language_base(tag: &str) -> &str {
    tag.split(['-', '_']).next().unwrap_or(tag)
}

fn use_piper(sentence: &SpokenSentence, options: &SpeechOptions, installed: bool) -> bool {
    if let Some(chosen) = options.voice_id.as_deref() {
        return neural::Voice::from_id(chosen).is_some();
    }
    let language = language_base(&sentence.language);
    installed
        && (language.eq_ignore_ascii_case("vi")
            || (language.is_empty() || language.eq_ignore_ascii_case("und"))
                && sentence
                    .text
                    .chars()
                    .flat_map(char::to_lowercase)
                    .any(|letter| "ăđơưạảấầẩẫậếềểễệốồổỗộớờởỡợứừửữự".contains(letter)))
}

fn selected_piper(options: &SpeechOptions) -> neural::Voice {
    options
        .voice_id
        .as_deref()
        .and_then(neural::Voice::from_id)
        .unwrap_or(neural::Voice::Vais1000)
}

fn prepare_piper(session: &mut Session, worker: &Sender<neural::Job>, sender: &Sender<Message>) {
    for sentence in session.queue.iter().take(3) {
        if !use_piper(sentence, &session.options, true) {
            continue;
        }
        let Entry::Vacant(entry) = session.prepared.entry(sentence.id.clone()) else {
            continue;
        };
        let output = sender.clone();
        let id = sentence.id.clone();
        let run = session.id.clone();
        let request = neural::Job {
            voice: selected_piper(&session.options),
            text: sentence.text.clone(),
            rate: session.options.rate,
            cancelled: Arc::clone(&session.cancelled),
            respond: Box::new(move |result| {
                let _ = output.send(Message::Piper(run, id, result));
            }),
        };
        if worker.send(request).is_ok() {
            entry.insert(None);
        } else {
            entry.insert(Some(Err("Piper worker stopped".to_owned())));
        }
    }
}

fn matching_voice<'a>(
    available: &'a [(SpeechVoice, VoiceInformation)],
    language: &str,
    chosen: Option<&str>,
) -> Option<&'a (SpeechVoice, VoiceInformation)> {
    if let Some(chosen) = chosen {
        return available.iter().find(|(voice, _)| voice.id == chosen);
    }
    available
        .iter()
        .find(|(voice, _)| voice.language.eq_ignore_ascii_case(language))
        .or_else(|| {
            available.iter().find(|(voice, _)| {
                language_base(&voice.language).eq_ignore_ascii_case(language_base(language))
            })
        })
}

struct Player {
    synthesizer: SpeechSynthesizer,
    voices: Vec<(SpeechVoice, VoiceInformation)>,
    default_voice: (SpeechVoice, VoiceInformation),
}

fn subscribe_words(
    item: &MediaPlaybackItem,
    serial: u64,
    sender: &Sender<Message>,
) -> WinResult<()> {
    let tracks = item.TimedMetadataTracks()?;
    let mode = TimedMetadataTrackPresentationMode::ApplicationPresented;
    for index in 0..tracks.Size()? {
        let track = tracks.GetAt(index)?;
        if track.Label()? != "SpeechWord" || tracks.GetPresentationMode(index)? == mode {
            continue;
        }
        let messages = sender.clone();
        track.CueEntered(
            &TypedEventHandler::<TimedMetadataTrack, MediaCueEventArgs>::new(move |_, args| {
                if let Some(args) = args.as_ref()
                    && let Ok(cue) = args.Cue().and_then(|cue| cue.cast::<SpeechCue>())
                    && let (Ok(start), Ok(end)) = (
                        cue.StartPositionInInput().and_then(|value| value.Value()),
                        cue.EndPositionInInput().and_then(|value| value.Value()),
                    )
                {
                    let _ = messages.send(Message::Word(serial, start, end.saturating_add(1)));
                }
                Ok(())
            }),
        )?;
        tracks.SetPresentationMode(index, mode)?;
    }
    Ok(())
}

impl Player {
    fn new() -> WinResult<Self> {
        let information = SpeechSynthesizer::DefaultVoice()?;
        Ok(Self {
            synthesizer: SpeechSynthesizer::new()?,
            voices: installed_voices()?,
            default_voice: (describe(&information)?, information),
        })
    }

    fn synthesize(
        &self,
        sentence: &SpokenSentence,
        options: &SpeechOptions,
        serial: u64,
        sender: &Sender<Message>,
    ) -> WinResult<(SpeechVoice, MediaPlaybackItem)> {
        let (voice, information) = matching_voice(
            &self.voices,
            &sentence.language,
            options.voice_id.as_deref(),
        )
        .unwrap_or(&self.default_voice);
        self.synthesizer.SetVoice(information)?;
        let settings = self.synthesizer.Options()?;
        settings.SetSpeakingRate(options.rate)?;
        let _ = settings.SetIncludeWordBoundaryMetadata(true);
        let stream = self
            .synthesizer
            .SynthesizeTextToStreamAsync(&HSTRING::from(&sentence.text))?
            .join()?;
        let source = MediaSource::CreateFromStream(&stream, &stream.ContentType()?)?;
        let item = MediaPlaybackItem::Create(&source)?;
        let words = sender.clone();
        item.TimedMetadataTracksChanged(&TypedEventHandler::<
            MediaPlaybackItem,
            IVectorChangedEventArgs,
        >::new(move |item, _| {
            if let Some(item) = item.as_ref() {
                let _ = subscribe_words(item, serial, &words);
            }
            Ok(())
        }))?;
        let _ = subscribe_words(&item, serial, sender);
        Ok((voice.clone(), item))
    }
}

fn play_item(
    id: String,
    voice: SpeechVoice,
    item: MediaPlaybackItem,
    serial: u64,
    sender: &Sender<Message>,
) -> WinResult<ActiveSentence> {
    let player = MediaPlayer::new()?;
    let playing = sender.clone();
    player
        .PlaybackSession()?
        .PlaybackStateChanged(
            &TypedEventHandler::<MediaPlaybackSession, IInspectable>::new(move |session, _| {
                if session
                    .as_ref()
                    .and_then(|session| session.PlaybackState().ok())
                    == Some(MediaPlaybackState::Playing)
                {
                    let _ = playing.send(Message::Playing(serial));
                }
                Ok(())
            }),
        )?;
    let ended = sender.clone();
    player.MediaEnded(&TypedEventHandler::new(move |_, _| {
        let _ = ended.send(Message::Finished(serial, true));
        Ok(())
    }))?;
    let failed = sender.clone();
    player.MediaFailed(&TypedEventHandler::new(move |_, _| {
        let _ = failed.send(Message::Finished(serial, false));
        Ok(())
    }))?;
    player.SetSource(&item)?;
    player.Play()?;
    Ok(ActiveSentence {
        serial,
        id,
        voice,
        player,
        announced: false,
    })
}

fn piper_error(detail: impl ToString) -> LibraryError {
    LibraryError::new(ErrorCode::PiperUnavailable, detail.to_string())
}

fn start_sentence(
    current: &mut Session,
    player: Option<&Player>,
    serial: u64,
    sender: &Sender<Message>,
) -> LibraryResult<Option<ActiveSentence>> {
    let Some(sentence) = current.queue.front() else {
        return Ok(None);
    };
    let (voice, item) = player
        .ok_or_else(unavailable)?
        .synthesize(sentence, &current.options, serial, sender)
        .map_err(failed)?;
    let id = sentence.id.clone();
    current.queue.pop_front();
    play_item(id, voice, item, serial, sender)
        .map(Some)
        .map_err(failed)
}

fn refill_piper(
    current: &mut Session,
    worker: Option<&Sender<neural::Job>>,
    serial: &mut u64,
    sender: &Sender<Message>,
) -> LibraryResult<()> {
    let has_piper = worker.is_some();
    while !current.piper.as_ref().is_some_and(PiperPlayer::full) {
        let Some(sentence) = current.queue.front() else {
            break;
        };
        if !use_piper(sentence, &current.options, has_piper) {
            break;
        }
        if !has_piper {
            return Err(piper_error("Piper voice pack is missing"));
        }
        if !current
            .prepared
            .get(&sentence.id)
            .is_some_and(Option::is_some)
        {
            break;
        }
        let wave = current
            .prepared
            .remove(&sentence.id)
            .flatten()
            .ok_or_else(|| piper_error("Piper waveform is missing"))?
            .map_err(piper_error)?;
        if current.piper.is_none() {
            *serial += 1;
            let generation = *serial;
            let commands = sender.clone();
            current.piper = Some(
                PiperPlayer::new(generation, move |event| {
                    let _ = commands.send(Message::PiperPlayback(generation, event));
                })
                .map_err(failed)?,
            );
        }
        let sentence = current.queue.pop_front().expect("queued sentence");
        current
            .piper
            .as_mut()
            .expect("Piper player")
            .push(sentence, &wave)
            .map_err(failed)?;
    }
    if let Some(piper) = &mut current.piper {
        piper.start().map_err(failed)?;
    }
    Ok(())
}

fn run(receiver: Receiver<Message>, sender: Sender<Message>, piper: Option<Sender<neural::Job>>) {
    let runtime = WinRt::initialize();
    let player = runtime.as_ref().ok().and_then(|_| Player::new().ok());
    let mut session: Option<Session> = None;
    let mut serial = 0;
    loop {
        let message = match session.as_ref().and_then(|session| session.deadline) {
            Some(deadline) => {
                match receiver.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                    Ok(message) => message,
                    Err(RecvTimeoutError::Timeout) => {
                        if let Some(current) = session.take() {
                            current.notify(SpeechEvent::Ended);
                        }
                        continue;
                    }
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            }
            None => match receiver.recv() {
                Ok(message) => message,
                Err(_) => break,
            },
        };
        if let Message::Start(id, batch, options, events) = message {
            session = None;
            if runtime.is_err() || player.is_none() && piper.is_none() {
                let _ = events.send(SpeechEvent::Error {
                    code: ErrorCode::SpeechUnavailable,
                });
                continue;
            }
            session = Some(Session::new(id, batch, options, events));
        } else if let Some(current) = session.as_mut() {
            let result = match message {
                Message::Enqueue(id, batch) if id == current.id => {
                    current.queue.extend(batch.sentences);
                    current.complete = batch.complete;
                    current.requested = false;
                    Ok(())
                }
                Message::Piper(run, id, result) if run == current.id => {
                    if let Some(slot) = current.prepared.get_mut(&id) {
                        *slot = Some(result);
                    }
                    Ok(())
                }
                Message::Control(id, SpeechControl::Stop) if id == current.id => {
                    current.active = None;
                    current.piper = None;
                    current.notify(SpeechEvent::Ended);
                    session = None;
                    continue;
                }
                Message::Control(id, control) if id == current.id => {
                    current.paused = matches!(control, SpeechControl::Pause);
                    let result = if let Some(piper) = &current.piper {
                        piper.pause(current.paused)
                    } else if let Some(active) = &current.active {
                        if current.paused {
                            active.player.Pause()
                        } else {
                            active.player.Play()
                        }
                    } else {
                        Ok(())
                    };
                    current.notify(if current.paused {
                        SpeechEvent::Paused
                    } else {
                        SpeechEvent::Resumed
                    });
                    result
                }
                Message::Playing(serial) => {
                    if let Some(active) = current.active.as_mut()
                        && active.serial == serial
                        && !active.announced
                    {
                        active.announced = true;
                        let event = SpeechEvent::SentenceStarted {
                            id: active.id.clone(),
                            voice: active.voice.clone(),
                        };
                        current.notify(event);
                    }
                    Ok(())
                }
                Message::Word(serial, start, end) => {
                    if let Some(active) = &current.active
                        && active.serial == serial
                        && active.announced
                        && start >= 0
                        && end > start
                    {
                        current.notify(SpeechEvent::WordBoundary {
                            id: active.id.clone(),
                            start,
                            end,
                        });
                    }
                    Ok(())
                }
                Message::PiperPlayback(serial, signal)
                    if current
                        .piper
                        .as_ref()
                        .is_some_and(|piper| piper.serial == serial) =>
                {
                    match signal {
                        Signal::Changed | Signal::Playing => {
                            let result = current
                                .piper
                                .as_mut()
                                .expect("matching Piper player")
                                .current();
                            if let Ok(Some(id)) = &result {
                                current.notify(SpeechEvent::SentenceStarted {
                                    id: id.clone(),
                                    voice: selected_piper(&current.options).describe(),
                                });
                            }
                            result.map(|_| ())
                        }
                        Signal::Ended => {
                            if let Some(mut piper) = current.piper.take() {
                                piper.restore_unplayed(&mut current.queue);
                            }
                            Ok(())
                        }
                        Signal::Failed => {
                            current.notify(SpeechEvent::Error {
                                code: ErrorCode::SpeechFailed,
                            });
                            session = None;
                            continue;
                        }
                    }
                }
                Message::Finished(serial, success)
                    if current
                        .active
                        .as_ref()
                        .is_some_and(|active| active.serial == serial) =>
                {
                    current.active = None;
                    if !success {
                        current.notify(SpeechEvent::Error {
                            code: ErrorCode::SpeechFailed,
                        });
                        session = None;
                        continue;
                    }
                    Ok(())
                }
                _ => Ok(()),
            };
            if let Err(error) = result {
                eprintln!("Folio system speech: {error}");
                current.notify(SpeechEvent::Error {
                    code: ErrorCode::SpeechFailed,
                });
                session = None;
                continue;
            }
        }

        let Some(current) = session.as_mut() else {
            continue;
        };
        if current.queue.len() <= 12 && !current.complete && !current.requested {
            current.requested = true;
            current.notify(SpeechEvent::QueueLow);
        }
        if let Some(worker) = &piper {
            prepare_piper(current, worker, &sender);
        }
        if current.paused || current.active.is_some() {
            continue;
        }
        if let Err(error) = refill_piper(current, piper.as_ref(), &mut serial, &sender) {
            eprintln!("Folio Piper playback: {error}");
            current.notify(SpeechEvent::Error { code: error.code });
            session = None;
            continue;
        }
        if current.piper.is_some()
            || current
                .queue
                .front()
                .is_some_and(|sentence| use_piper(sentence, &current.options, piper.is_some()))
        {
            continue;
        }
        if !current.queue.is_empty() {
            match start_sentence(current, player.as_ref(), serial + 1, &sender) {
                Ok(Some(active)) => {
                    serial += 1;
                    current.active = Some(active);
                }
                Ok(None) => {}
                Err(error) => {
                    eprintln!("Folio speech: {error}");
                    current.notify(SpeechEvent::Error { code: error.code });
                    session = None;
                }
            }
        } else if current.complete {
            current.notify(SpeechEvent::Ended);
            session = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::speech::{neural::pcm_wave, piper_player::wave_item};

    #[test]
    #[ignore = "requires the Windows audio output"]
    fn piper_timing_player_per_buffer() {
        let _runtime = WinRt::initialize().unwrap();
        let (send, receive) = mpsc::channel();
        let wave = pcm_wave(&vec![0.0; 11_025], 22_050).unwrap();
        let mut events = Vec::new();
        for serial in 1..=8 {
            let active = play_item(
                serial.to_string(),
                neural::Voice::Vais1000.describe(),
                wave_item(&wave).unwrap(),
                serial,
                &send,
            )
            .unwrap();
            loop {
                match receive.recv_timeout(Duration::from_secs(3)).unwrap() {
                    Message::Playing(id) if id == serial && events.len() < serial as usize => {
                        events.push(Instant::now());
                    }
                    Message::Finished(_, true) => break,
                    Message::Finished(_, false) => panic!("Windows audio playback failed"),
                    _ => {}
                }
            }
            drop(active);
        }
        assert_eq!(events.len(), 8);
        println!(
            "First-to-last starts total: {} ms",
            events.last().unwrap().duration_since(events[0]).as_millis()
        );
    }
}
