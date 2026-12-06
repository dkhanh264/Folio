use super::{failed, unavailable};
use crate::model::*;
use std::{
    collections::VecDeque,
    sync::mpsc::{self, Receiver, RecvTimeoutError, Sender},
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

struct WinRt;

impl WinRt {
    fn initialize() -> WinResult<Self> {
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

pub fn voices() -> LibraryResult<Vec<SpeechVoice>> {
    let _runtime = WinRt::initialize().map_err(failed)?;
    Ok(installed_voices()
        .map_err(failed)?
        .into_iter()
        .map(|(voice, _)| voice)
        .collect())
}

pub struct SpeechEngine(Option<Sender<Message>>);

enum Message {
    Start(String, SpeechBatch, SpeechOptions, Channel<SpeechEvent>),
    Enqueue(String, SpeechBatch),
    Control(String, SpeechControl),
    Playing(u64),
    Word(u64, i32, i32),
    Finished(u64, bool),
}

impl SpeechEngine {
    pub fn new() -> Self {
        let (sender, receiver) = mpsc::channel();
        let callbacks = sender.clone();
        let thread = std::thread::Builder::new()
            .name("folio-system-speech".into())
            .spawn(move || run(receiver, callbacks));
        Self(thread.ok().map(|_| sender))
    }

    fn send(&self, message: Message) -> LibraryResult<()> {
        self.0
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
    complete: bool,
    paused: bool,
    requested: bool,
    deadline: Option<Instant>,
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
            complete: batch.complete,
            paused: false,
            requested: false,
            deadline,
        }
    }

    fn notify(&self, event: SpeechEvent) {
        let _ = self.events.send(event);
    }
}

fn language_base(tag: &str) -> &str {
    tag.split(['-', '_']).next().unwrap_or(tag)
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

    fn play(
        &self,
        sentence: SpokenSentence,
        options: &SpeechOptions,
        serial: u64,
        sender: &Sender<Message>,
    ) -> WinResult<ActiveSentence> {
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
            .SynthesizeTextToStreamAsync(&HSTRING::from(sentence.text))?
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
            id: sentence.id,
            voice: voice.clone(),
            player,
            announced: false,
        })
    }
}

fn run(receiver: Receiver<Message>, sender: Sender<Message>) {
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
            if player.is_none() {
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
                Message::Control(id, SpeechControl::Stop) if id == current.id => {
                    current.active = None;
                    current.notify(SpeechEvent::Ended);
                    session = None;
                    continue;
                }
                Message::Control(id, control) if id == current.id => {
                    current.paused = matches!(control, SpeechControl::Pause);
                    let result = current.active.as_ref().map_or(Ok(()), |active| {
                        if current.paused {
                            active.player.Pause()
                        } else {
                            active.player.Play()
                        }
                    });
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

        let (Some(current), Some(player)) = (session.as_mut(), player.as_ref()) else {
            continue;
        };
        if current.queue.len() <= 12 && !current.complete && !current.requested {
            current.requested = true;
            current.notify(SpeechEvent::QueueLow);
        }
        if current.paused || current.active.is_some() {
            continue;
        }
        if let Some(sentence) = current.queue.pop_front() {
            serial += 1;
            match player.play(sentence, &current.options, serial, &sender) {
                Ok(active) => current.active = Some(active),
                Err(error) => {
                    eprintln!("Folio system speech: {error}");
                    current.notify(SpeechEvent::Error {
                        code: ErrorCode::SpeechFailed,
                    });
                    session = None;
                }
            }
        } else if current.complete {
            current.notify(SpeechEvent::Ended);
            session = None;
        }
    }
}
