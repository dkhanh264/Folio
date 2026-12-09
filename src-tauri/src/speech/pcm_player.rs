use super::{
    buffering::ready_to_play,
    neural::{Audio, WordTime},
};
use crate::model::SpokenSentence;
use std::{collections::VecDeque, sync::Arc};
use windows::{
    Foundation::TypedEventHandler,
    Media::{
        Core::MediaSource,
        Playback::{
            CurrentMediaPlaybackItemChangedEventArgs, MediaPlaybackItem, MediaPlaybackList,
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

    pub fn has_lookahead(&self, next_render: f64, elapsed: f64) -> bool {
        let opener = self.tracks.front().map(|track| {
            (
                track.seconds / self.rate,
                track.audio.render_time.as_secs_f64(),
            )
        });
        self.full()
            || ready_to_play(
                self.tracks.len(),
                self.buffered_seconds(),
                opener,
                next_render,
                elapsed,
            )
    }

    pub fn push(&mut self, sentence: SpokenSentence, audio: Audio) -> WinResult<()> {
        let item = wave_item(&audio.wave)?;
        self.list.Items()?.Append(&item)?;
        if self.tracks.is_empty() && !self.started {
            self.player.SetSource(&self.list)?;
        }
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
