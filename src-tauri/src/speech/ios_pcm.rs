use super::{
    buffering::ready_to_play,
    neural::{Audio, WordTime},
};
use crate::model::SpokenSentence;
use std::{collections::VecDeque, ffi::c_void, ptr::NonNull};

const RATE: u32 = 48_000;

unsafe extern "C" {
    fn folio_ios_audio_new() -> *mut c_void;
    fn folio_ios_audio_free(handle: *mut c_void);
    fn folio_ios_audio_push(handle: *mut c_void, pcm: *const u8, frames: u32) -> bool;
    fn folio_ios_audio_play(handle: *mut c_void, rate: f64) -> bool;
    fn folio_ios_audio_pause(handle: *mut c_void);
    fn folio_ios_audio_reset_queue(handle: *mut c_void);
    fn folio_ios_audio_position(handle: *mut c_void) -> i64;
    fn folio_ios_narration_marker(event: u8);
}

pub fn marker(event: u8) {
    // The signpost API is thread safe and this bridge retains no caller memory.
    unsafe { folio_ios_narration_marker(event) }
}

#[derive(Debug)]
pub enum Signal {
    Changed,
    Ended,
    Failed,
}

struct Track {
    sentence: SpokenSentence,
    audio: Audio,
    start: u64,
    end: u64,
    announced: bool,
    last_word: Option<usize>,
}

pub struct PcmPlayer {
    pub serial: u64,
    handle: NonNull<c_void>,
    tracks: VecDeque<Track>,
    capacity: usize,
    submitted: u64,
    playhead: u64,
    started: bool,
    paused: bool,
    rate: f64,
}

impl PcmPlayer {
    pub fn new(
        serial: u64,
        capacity: usize,
        _: impl Fn(Signal) + Send + Sync + 'static,
    ) -> Result<Self, String> {
        // All AVAudioEngine commands run on the PCM playback coordinator thread.
        let handle = NonNull::new(unsafe { folio_ios_audio_new() })
            .ok_or("Cannot create iPhone audio output")?;
        Ok(Self {
            serial,
            handle,
            capacity,
            tracks: VecDeque::new(),
            submitted: 0,
            playhead: 0,
            started: false,
            paused: false,
            rate: 1.0,
        })
    }

    pub fn can_buffer(&self) -> bool {
        self.tracks.len() < self.capacity
            && (self.tracks.len() < 2 || self.buffered_seconds() < 14.0)
    }

    fn buffered_seconds(&self) -> f64 {
        self.submitted.saturating_sub(self.playhead) as f64 / f64::from(RATE) / self.rate
    }

    pub fn has_lookahead(&self, next_render: f64, elapsed: f64) -> bool {
        let opener = self.tracks.front().map(|track| {
            (
                (track.end - track.start) as f64 / f64::from(RATE) / self.rate,
                track.audio.render_time.as_secs_f64(),
            )
        });
        self.tracks.len() >= self.capacity
            || ready_to_play(
                self.tracks.len(),
                self.buffered_seconds(),
                opener,
                next_render,
                elapsed,
            )
    }

    pub fn push(&mut self, sentence: SpokenSentence, audio: Audio) -> Result<(), String> {
        let (header, pcm) = audio
            .wave
            .split_at_checked(44)
            .ok_or("Missing ZeroTTS PCM header")?;
        if header[20..24] != [1, 0, 1, 0]
            || header[24..28] != RATE.to_le_bytes()
            || header[34..36] != [16, 0]
            || &header[36..40] != b"data"
            || pcm.is_empty()
            || !pcm.len().is_multiple_of(2)
        {
            return Err("Unexpected ZeroTTS PCM format".into());
        }
        let frames = u32::try_from(pcm.len() / 2).map_err(|error| error.to_string())?;
        // A buffer can finish between two coordinator ticks. Start a fresh
        // player timeline when it has already run past all scheduled audio.
        let restart = self.started
            && !self.paused
            && unsafe { folio_ios_audio_position(self.handle.as_ptr()) } >= self.submitted as i64;
        if restart {
            unsafe { folio_ios_audio_reset_queue(self.handle.as_ptr()) };
            self.started = false;
            self.playhead = 0;
            self.submitted = 0;
            self.tracks.clear();
        }
        // The bridge copies the PCM before returning and the player retains its buffer.
        if !unsafe { folio_ios_audio_push(self.handle.as_ptr(), pcm.as_ptr(), frames) } {
            return Err("Cannot enqueue iPhone PCM buffer".into());
        }
        let end = self.submitted + u64::from(frames);
        self.tracks.push_back(Track {
            sentence,
            audio,
            start: self.submitted,
            end,
            announced: false,
            last_word: None,
        });
        self.submitted = end;
        if restart {
            self.start()?;
        }
        Ok(())
    }

    pub fn set_rate(&mut self, rate: f64) {
        self.rate = rate;
    }

    pub fn start(&mut self) -> Result<(), String> {
        if !self.started {
            self.paused = true;
            self.started = true;
            self.pause(false)?;
        }
        Ok(())
    }

    pub fn pause(&mut self, paused: bool) -> Result<(), String> {
        if self.started {
            if paused {
                unsafe { folio_ios_audio_pause(self.handle.as_ptr()) };
            } else if self.paused
                && !unsafe { folio_ios_audio_play(self.handle.as_ptr(), self.rate) }
            {
                return Err("Cannot start iPhone audio output".into());
            }
        }
        self.paused = paused;
        Ok(())
    }

    pub fn poll(&mut self) -> Option<Signal> {
        if !self.started || self.paused {
            return None;
        }
        let frames = unsafe { folio_ios_audio_position(self.handle.as_ptr()) };
        if frames == -2 {
            return Some(Signal::Failed);
        }
        if frames < 0 {
            return None;
        }
        self.playhead = self.playhead.max(frames as u64);
        if self.playhead >= self.submitted {
            return Some(Signal::Ended);
        }
        if self
            .tracks
            .iter()
            .any(|track| !track.announced && (track.start..track.end).contains(&self.playhead))
        {
            return Some(Signal::Changed);
        }
        None
    }

    pub fn current(&mut self) -> Result<Option<String>, String> {
        while self
            .tracks
            .front()
            .is_some_and(|track| self.playhead >= track.end)
        {
            self.tracks.pop_front();
        }
        Ok(self.tracks.front_mut().and_then(|track| {
            if track.announced || self.playhead < track.start {
                return None;
            }
            track.announced = true;
            track.audio.wave = Vec::new();
            Some(track.sentence.id.clone())
        }))
    }

    pub fn needs_word_clock(&self) -> bool {
        self.tracks
            .front()
            .is_some_and(|track| !track.audio.words.is_empty())
    }

    pub fn spoken_word(&mut self) -> Result<Option<(String, WordTime)>, String> {
        let Some(track) = self.tracks.front_mut().filter(|track| track.announced) else {
            return Ok(None);
        };
        let millis = self.playhead.saturating_sub(track.start) * 1000 / u64::from(RATE);
        let index = track
            .audio
            .words
            .partition_point(|word| u64::from(word.millis) <= millis)
            .checked_sub(1);
        let Some(index) = index.filter(|&index| track.last_word != Some(index)) else {
            return Ok(None);
        };
        track.last_word = Some(index);
        Ok(Some((track.sentence.id.clone(), track.audio.words[index])))
    }

    pub fn drain_unplayed(&mut self) -> impl Iterator<Item = (SpokenSentence, Audio)> + '_ {
        let playhead = self.playhead;
        self.tracks.drain(..).rev().filter_map(move |track| {
            (!track.announced && track.end > playhead).then_some((track.sentence, track.audio))
        })
    }
}

impl Drop for PcmPlayer {
    fn drop(&mut self) {
        unsafe { folio_ios_audio_free(self.handle.as_ptr()) };
    }
}
