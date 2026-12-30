use super::neural::{Audio, WordTime};
use crate::model::SpokenSentence;
use std::{collections::VecDeque, sync::Arc};
use windows::{
    Foundation::TypedEventHandler,
    Media::{
        Core::MediaSource,
        Playback::{
            CurrentMediaPlaybackItemChangedEventArgs, MediaPlaybackCommandManager,
            MediaPlaybackCommandManagerPauseReceivedEventArgs,
            MediaPlaybackCommandManagerPlayReceivedEventArgs, MediaPlaybackItem, MediaPlaybackList,
            MediaPlaybackSession, MediaPlaybackState, MediaPlayer,
        },
    },
    Storage::Streams::{DataWriter, InMemoryRandomAccessStream},
    Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    core::{HSTRING, IInspectable, Result as WinResult},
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

#[derive(Debug)]
pub enum Signal {
    Changed,
    SetPaused(bool),
    Ended,
    Failed,
}

struct Track {
    item: MediaPlaybackItem,
    sentence: SpokenSentence,
    audio: Audio,
    seconds: f64,
    announced: bool,
    last_word: Option<usize>,
}

pub(super) fn wave_item(wave: &[u8]) -> WinResult<MediaPlaybackItem> {
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream)?;
    writer.WriteBytes(wave)?;
    writer.StoreAsync()?.join()?;
    writer.DetachStream()?;
    stream.Seek(0)?;
    let source = MediaSource::CreateFromStream(&stream, &HSTRING::from("audio/wav"))?;
    MediaPlaybackItem::Create(&source)
}

pub struct PcmPlayer {
    pub serial: u64,
    player: MediaPlayer,
    list: MediaPlaybackList,
    primed: Option<MediaPlaybackItem>,
    tracks: VecDeque<Track>,
    capacity: usize,
    started: bool,
    rate: f64,
}

impl PcmPlayer {
    pub fn new(
        serial: u64,
        capacity: usize,
        signal: impl Fn(Signal) + Send + Sync + 'static,
    ) -> WinResult<Self> {
        let list = MediaPlaybackList::new()?;
        let player = MediaPlayer::new()?;
        player.SetAutoPlay(false)?;
        let signal = Arc::new(signal);
        // Route media keys through the same serialized queue as the player.
        // Otherwise the system can pause the device while Folio keeps feeding it.
        if let Ok(commands) = player.CommandManager() {
            let pause = Arc::clone(&signal);
            let _ = commands.PauseReceived(&TypedEventHandler::<
                MediaPlaybackCommandManager,
                MediaPlaybackCommandManagerPauseReceivedEventArgs,
            >::new(move |_, args| {
                if let Some(args) = args.as_ref() {
                    args.SetHandled(true)?;
                }
                pause(Signal::SetPaused(true));
                Ok(())
            }));
            let play = Arc::clone(&signal);
            let _ = commands.PlayReceived(&TypedEventHandler::<
                MediaPlaybackCommandManager,
                MediaPlaybackCommandManagerPlayReceivedEventArgs,
            >::new(move |_, args| {
                if let Some(args) = args.as_ref() {
                    args.SetHandled(true)?;
                }
                play(Signal::SetPaused(false));
                Ok(())
            }));
        }
        let changed = Arc::clone(&signal);
        list.CurrentItemChanged(&TypedEventHandler::<
            MediaPlaybackList,
            CurrentMediaPlaybackItemChangedEventArgs,
        >::new(move |_, _| {
            changed(Signal::Changed);
            Ok(())
        }))?;
        let playing = Arc::clone(&signal);
        player
            .PlaybackSession()?
            .PlaybackStateChanged(
                &TypedEventHandler::<MediaPlaybackSession, IInspectable>::new(move |session, _| {
                    if session
                        .as_ref()
                        .and_then(|session| session.PlaybackState().ok())
                        == Some(MediaPlaybackState::Playing)
                    {
                        playing(Signal::Changed);
                    }
                    Ok(())
                }),
            )?;
        let ended = Arc::clone(&signal);
        player.MediaEnded(&TypedEventHandler::new(move |_, _| {
            ended(Signal::Ended);
            Ok(())
        }))?;
        let failed = Arc::clone(&signal);
        list.ItemFailed(&TypedEventHandler::new(move |_, _| {
            failed(Signal::Failed);
            Ok(())
        }))?;
        player.MediaFailed(&TypedEventHandler::new(move |_, _| {
            signal(Signal::Failed);
            Ok(())
        }))?;
        Ok(Self {
            serial,
            player,
            list,
            primed: None,
            tracks: VecDeque::new(),
            capacity,
            started: false,
            rate: 1.0,
        })
    }

    pub fn full(&self) -> bool {
        self.tracks.len() >= self.capacity
    }

    pub fn can_buffer(&self) -> bool {
        // Queue a successor even when a single long sentence fills the reserve.
        if self.full() {
            return false;
        }
        if self.tracks.len() < 2 {
            return true;
        }
        let played = self
            .player
            .PlaybackSession()
            .and_then(|session| session.Position())
            .map_or(0.0, |position| position.Duration as f64 / 10_000_000.0);
        self.buffered_seconds() - played / self.rate < 14.0
    }

    pub fn buffered_seconds(&self) -> f64 {
        self.tracks.iter().map(|track| track.seconds).sum::<f64>() / self.rate
    }

    fn append(&self, wave: &[u8]) -> WinResult<MediaPlaybackItem> {
        let item = wave_item(wave)?;
        self.list.Items()?.Append(&item)?;
        if self.tracks.is_empty() && !self.started {
            self.player.SetSource(&self.list)?;
        }
        Ok(item)
    }

    // AutoPlay is off. Only the matching promoted session can consume this item.
    pub fn prime(&mut self, wave: &[u8]) -> WinResult<()> {
        self.primed = Some(self.append(wave)?);
        Ok(())
    }

    pub fn push(&mut self, sentence: SpokenSentence, audio: Audio) -> WinResult<()> {
        let item = match self.primed.take() {
            Some(first) => first,
            None => self.append(&audio.wave)?,
        };
        // ZeroTTS supplies PCM WAV with the standard 44-byte header.
        let bytes_per_second = u32::from_le_bytes(audio.wave[28..32].try_into().unwrap());
        self.tracks.push_back(Track {
            item,
            sentence,
            seconds: (audio.wave.len() - 44) as f64 / f64::from(bytes_per_second),
            audio,
            announced: false,
            last_word: None,
        });
        Ok(())
    }

    pub fn start(&mut self) -> WinResult<()> {
        if !self.started {
            if self.rate != 1.0 {
                self.player.PlaybackSession()?.SetPlaybackRate(self.rate)?;
            }
            self.player.Play()?;
            self.started = true;
        }
        Ok(())
    }

    pub fn set_rate(&mut self, rate: f64) {
        self.rate = rate;
    }

    pub fn pause(&mut self, paused: bool) -> WinResult<()> {
        if !self.started {
            return Ok(());
        }
        if paused {
            self.player.Pause()
        } else {
            self.player.Play()
        }
    }

    pub fn current(&mut self) -> WinResult<Option<String>> {
        if self.player.PlaybackSession()?.PlaybackState()? != MediaPlaybackState::Playing {
            return Ok(None);
        }
        let Ok(item) = self.list.CurrentItem() else {
            return Ok(None);
        };
        let Some(index) = self.tracks.iter().position(|track| track.item == item) else {
            return Ok(None);
        };
        for _ in 0..index {
            self.list.Items()?.RemoveAt(0)?;
            self.tracks.pop_front();
        }
        Ok(self.tracks.front_mut().and_then(|track| {
            if track.announced {
                return None;
            }
            track.announced = true;
            // WinRT owns the stream. Only tracks that have never started need
            // the original WAV for recovery if the queue runs out.
            track.audio.wave = Vec::new();
            Some(track.sentence.id.clone())
        }))
    }

    pub fn needs_word_clock(&self) -> bool {
        self.tracks.front().is_some_and(|track| {
            track.announced
                && track.last_word.map_or(0, |index| index + 1) < track.audio.words.len()
        })
    }

    pub fn spoken_word(&mut self) -> WinResult<Option<(String, WordTime)>> {
        let Some(track) = self.tracks.front_mut() else {
            return Ok(None);
        };
        let playback = self.player.PlaybackSession()?;
        if playback.PlaybackState()? != MediaPlaybackState::Playing
            || self.list.CurrentItem()? != track.item
        {
            return Ok(None);
        }
        let millis = playback.Position()?.Duration / 10_000;
        let Some(index) = track
            .audio
            .words
            .partition_point(|word| i64::from(word.millis) <= millis)
            .checked_sub(1)
        else {
            return Ok(None);
        };
        if track.last_word == Some(index) {
            return Ok(None);
        }
        track.last_word = Some(index);
        Ok(Some((track.sentence.id.clone(), track.audio.words[index])))
    }

    pub fn drain_unplayed(&mut self) -> impl Iterator<Item = (SpokenSentence, Audio)> + '_ {
        self.tracks
            .drain(..)
            .rev()
            .filter_map(|track| (!track.announced).then_some((track.sentence, track.audio)))
    }
}

impl Drop for PcmPlayer {
    fn drop(&mut self) {
        let _ = self.player.Close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::speech::neural::pcm_wave;
    use std::{
        sync::mpsc,
        time::{Duration, Instant},
    };

    #[test]
    #[ignore = "requires the three installed Folio packs and Windows audio output"]
    fn prepared_voice_start_and_resume() {
        use crate::speech::{neural, packs::VoicePacks, zero_tts};
        use std::sync::atomic::AtomicBool;
        let _runtime = WinRt::initialize().unwrap();
        let data = std::path::PathBuf::from(std::env::var_os("FOLIO_TEST_DATA").unwrap());
        let runtime = zero_tts::Runtime::find(Some(&std::env::current_dir().unwrap())).unwrap();
        let mut worker = neural::start(Arc::new(VoicePacks::new(data, runtime))).unwrap();
        for id in [
            "zerotts:int8:maichi",
            "vieneu:v3nano:Mai Anh",
            "vieneu:v3turbo:Mai Anh",
        ] {
            let sentence = SpokenSentence {
                id: "opening".into(),
                pause_ms: None,
                delivery: None,
                text: "Hôm nay, chúng ta cùng đọc một câu chuyện mới.".into(),
            };
            let render = || {
                let (tx, rx) = mpsc::channel();
                assert!(worker.submit(neural::Job {
                    voice: neural::Voice::from_id(id).unwrap(),
                    text: sentence.text.clone(),
                    cancelled: Arc::new(AtomicBool::new(false)),
                    respond: Box::new(move |result| tx.send(result).unwrap()),
                }));
                rx.recv_timeout(Duration::from_secs(150)).unwrap().unwrap()
            };
            let began = Instant::now();
            let original = render();
            let cold = began.elapsed();
            let cached = Instant::now();
            let audio = render();
            let hit = cached.elapsed();
            assert_eq!(original.wave.len(), audio.wave.len());
            let (tx, rx) = mpsc::channel();
            let mut player = PcmPlayer::new(1, 3, move |s| {
                let _ = tx.send(s);
            })
            .unwrap();
            player.prime(&audio.wave).unwrap();
            std::thread::sleep(Duration::from_millis(400));
            assert!(player.current().unwrap().is_none());
            assert_eq!(
                player
                    .player
                    .PlaybackSession()
                    .unwrap()
                    .Position()
                    .unwrap()
                    .Duration,
                0
            );
            let start = Instant::now();
            player.push(sentence, audio).unwrap();
            player.start().unwrap();
            while player.current().unwrap().is_none() {
                assert!(matches!(
                    rx.recv_timeout(Duration::from_secs(5)),
                    Ok(Signal::Changed)
                ));
            }
            let started = start.elapsed();
            let session = player.player.PlaybackSession().unwrap();
            std::thread::sleep(Duration::from_millis(350));
            player.pause(true).unwrap();
            std::thread::sleep(Duration::from_millis(100));
            let frame = session.Position().unwrap().Duration;
            assert!(frame > 0);
            std::thread::sleep(Duration::from_millis(150));
            assert_eq!(session.Position().unwrap().Duration, frame);
            let resume = Instant::now();
            player.pause(false).unwrap();
            while session.Position().unwrap().Duration <= frame {
                assert!(resume.elapsed() < Duration::from_secs(3));
                std::thread::sleep(Duration::from_millis(1));
            }
            println!(
                "{id} generation {cold:?}, cache {hit:?}, playing {started:?}, resume to cursor advance {:?}",
                resume.elapsed()
            );
            assert!(player.current().unwrap().is_none());
        }
        worker.release();
    }

    #[test]
    #[ignore = "requires the Windows audio output"]
    fn queued_pcm_playback_timing() {
        let _runtime = WinRt::initialize().unwrap();
        let (send, receive) = mpsc::channel();
        let mut playback = PcmPlayer::new(1, 3, move |signal| {
            let _ = send.send(signal);
        })
        .unwrap();
        let rate = 22_050;
        let frames = rate / 2;
        let wave = pcm_wave(&vec![0.0; frames as usize], rate).unwrap();
        let mut added = 0;
        let mut events = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(12);
        while Instant::now() < deadline {
            while !playback.full() && added < 8 {
                playback
                    .push(
                        SpokenSentence {
                            id: added.to_string(),
                            pause_ms: None,
                            delivery: None,
                            text: "PCM".into(),
                        },
                        wave.clone().into(),
                    )
                    .unwrap();
                added += 1;
            }
            playback.start().unwrap();
            match receive.recv_timeout(Duration::from_secs(3)).unwrap() {
                Signal::Ended => break,
                Signal::SetPaused(paused) => playback.pause(paused).unwrap(),
                Signal::Failed => panic!("Windows could not play the PCM queue"),
                Signal::Changed => {
                    if let Some(id) = playback.current().unwrap() {
                        assert_eq!(id, events.len().to_string());
                        events.push(Instant::now());
                    }
                }
            }
        }
        assert_eq!(events.len(), 8);
        let gaps: Vec<_> = events
            .windows(2)
            .map(|pair| pair[1].duration_since(pair[0]).as_millis() as i128 - 500)
            .collect();
        println!("Extra time between 500 ms PCM buffers: {gaps:?} ms");
        println!(
            "First-to-last starts total: {} ms",
            events.last().unwrap().duration_since(events[0]).as_millis()
        );
    }
}
