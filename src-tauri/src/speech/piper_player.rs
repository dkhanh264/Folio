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
    core::{HSTRING, IInspectable, Result as WinResult},
};

#[derive(Debug)]
pub enum Signal {
    Playing,
    Changed,
    Ended,
    Failed,
}

struct Track {
    item: MediaPlaybackItem,
    sentence: SpokenSentence,
    announced: bool,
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

pub struct PiperPlayer {
    pub serial: u64,
    player: MediaPlayer,
    list: MediaPlaybackList,
    tracks: VecDeque<Track>,
    started: bool,
}

impl PiperPlayer {
    pub fn new(serial: u64, signal: impl Fn(Signal) + Send + Sync + 'static) -> WinResult<Self> {
        let list = MediaPlaybackList::new()?;
        let player = MediaPlayer::new()?;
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
                        playing(Signal::Playing);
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
            started: false,
        })
    }

    pub fn full(&self) -> bool {
        self.tracks.len() >= 3
    }

    pub fn push(&mut self, sentence: SpokenSentence, wave: &[u8]) -> WinResult<()> {
        let item = wave_item(wave)?;
        self.list.Items()?.Append(&item)?;
        self.tracks.push_back(Track {
            item,
            sentence,
            announced: false,
        });
        Ok(())
    }

    pub fn start(&mut self) -> WinResult<()> {
        if !self.started {
            self.player.SetSource(&self.list)?;
            self.player.Play()?;
            self.started = true;
        }
        Ok(())
    }

    pub fn pause(&self, paused: bool) -> WinResult<()> {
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
            Some(track.sentence.id.clone())
        }))
    }

    pub fn restore_unplayed(&mut self, queue: &mut VecDeque<SpokenSentence>) {
        while let Some(track) = self.tracks.pop_back() {
            if !track.announced {
                queue.push_front(track.sentence);
            }
        }
    }
}

impl Drop for PiperPlayer {
    fn drop(&mut self) {
        let _ = self.player.Close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::speech::{neural::pcm_wave, windows::WinRt};
    use std::{
        sync::mpsc,
        time::{Duration, Instant},
    };

    #[test]
    #[ignore = "requires the Windows audio output"]
    fn piper_timing_queued_player() {
        let _runtime = WinRt::initialize().unwrap();
        let (send, receive) = mpsc::channel();
        let mut playback = PiperPlayer::new(1, move |signal| {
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
                            text: "Piper".into(),
                            language: "vi".into(),
                        },
                        &wave,
                    )
                    .unwrap();
                added += 1;
            }
            playback.start().unwrap();
            match receive.recv_timeout(Duration::from_secs(3)).unwrap() {
                Signal::Ended => break,
                Signal::Failed => panic!("Windows could not play the PCM queue"),
                Signal::Changed | Signal::Playing => {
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
