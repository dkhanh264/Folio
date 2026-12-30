use super::neural::{Audio, WordTime};
use crate::model::SpokenSentence;
use std::{
    collections::VecDeque,
    ffi::{CStr, c_char, c_int, c_void},
    ptr::{self, NonNull},
    time::{Duration, Instant},
};

const SDL_INIT_AUDIO: u32 = 0x10;
const AUDIO_S16LSB: u16 = 0x8010;
const SDL_AUDIO_PLAYING: c_int = 1;

#[repr(C)]
struct AudioSpec {
    freq: c_int,
    format: u16,
    channels: u8,
    silence: u8,
    samples: u16,
    padding: u16,
    size: u32,
    callback: Option<unsafe extern "C" fn(*mut c_void, *mut u8, c_int)>,
    userdata: *mut c_void,
}

#[link(name = "SDL2")]
unsafe extern "C" {
    fn SDL_InitSubSystem(flags: u32) -> c_int;
    fn SDL_QuitSubSystem(flags: u32);
    fn SDL_GetError() -> *const c_char;
    fn SDL_OpenAudioDevice(
        device: *const c_char,
        capture: c_int,
        desired: *const AudioSpec,
        obtained: *mut AudioSpec,
        allowed_changes: c_int,
    ) -> u32;
    fn SDL_CloseAudioDevice(device: u32);
    fn SDL_PauseAudioDevice(device: u32, pause: c_int);
    fn SDL_QueueAudio(device: u32, samples: *const c_void, size: u32) -> c_int;
    fn SDL_GetQueuedAudioSize(device: u32) -> u32;
    fn SDL_GetAudioDeviceStatus(device: u32) -> c_int;
}

#[link(name = "sonic")]
unsafe extern "C" {
    fn sonicCreateStream(rate: c_int, channels: c_int) -> *mut c_void;
    fn sonicDestroyStream(stream: *mut c_void);
    fn sonicSetSpeed(stream: *mut c_void, speed: f32);
    fn sonicWriteShortToStream(stream: *mut c_void, samples: *mut i16, count: c_int) -> c_int;
    fn sonicFlushStream(stream: *mut c_void) -> c_int;
    fn sonicSamplesAvailable(stream: *mut c_void) -> c_int;
    fn sonicReadShortFromStream(stream: *mut c_void, samples: *mut i16, count: c_int) -> c_int;
}

struct Tempo(NonNull<c_void>);

impl Drop for Tempo {
    fn drop(&mut self) {
        unsafe { sonicDestroyStream(self.0.as_ptr()) };
    }
}

fn change_tempo(pcm: &[u8], rate: f64, sample_rate: u32) -> Result<Vec<u8>, String> {
    let stream = NonNull::new(unsafe { sonicCreateStream(sample_rate as c_int, 1) })
        .map(Tempo)
        .ok_or("Cannot allocate the playback tempo buffer")?;
    let handle = stream.0.as_ptr();
    let mut input: Vec<_> = pcm
        .chunks_exact(2)
        .map(|bytes| i16::from_le_bytes([bytes[0], bytes[1]]))
        .collect();
    unsafe {
        sonicSetSpeed(handle, rate as f32);
        if sonicWriteShortToStream(handle, input.as_mut_ptr(), input.len() as c_int) == 0
            || sonicFlushStream(handle) == 0
        {
            return Err("Cannot adjust the playback tempo".into());
        }
        let mut output = vec![0; sonicSamplesAvailable(handle) as usize];
        let frames = sonicReadShortFromStream(handle, output.as_mut_ptr(), output.len() as c_int);
        output.truncate(frames as usize);
        Ok(output.into_iter().flat_map(i16::to_le_bytes).collect())
    }
}

fn device_error() -> String {
    // SDL owns this string and keeps it valid until the next SDL error.
    unsafe { CStr::from_ptr(SDL_GetError()) }
        .to_string_lossy()
        .into_owned()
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
    original_bytes: u64,
    announced: bool,
    last_word: Option<usize>,
}

pub struct PcmPlayer {
    pub serial: u64,
    device: u32,
    sample_rate: u32,
    period: u16,
    tracks: VecDeque<Track>,
    capacity: usize,
    started: bool,
    paused: bool,
    rate: f64,
    submitted: u64,
    playhead: u64,
    handed_off: u64,
    empty_since: Option<Instant>,
}

impl PcmPlayer {
    pub fn new(
        serial: u64,
        capacity: usize,
        sample_rate: u32,
        _signal: impl Fn(Signal) + Send + Sync + 'static,
    ) -> Result<Self, String> {
        if unsafe { SDL_InitSubSystem(SDL_INIT_AUDIO) } != 0 {
            return Err(device_error());
        }
        // Keep a device period near 11 ms at both Nano and Zero/Turbo rates.
        let period = if sample_rate == 24_000 { 256 } else { 512 };
        let spec = AudioSpec {
            freq: sample_rate as c_int,
            format: AUDIO_S16LSB,
            channels: 1,
            silence: 0,
            samples: period,
            padding: 0,
            size: 0,
            callback: None,
            userdata: ptr::null_mut(),
        };
        let device = unsafe { SDL_OpenAudioDevice(ptr::null(), 0, &spec, ptr::null_mut(), 0) };
        if device == 0 {
            let error = device_error();
            unsafe { SDL_QuitSubSystem(SDL_INIT_AUDIO) };
            return Err(error);
        }
        Ok(Self {
            serial,
            device,
            sample_rate,
            period,
            tracks: VecDeque::new(),
            capacity,
            started: false,
            paused: false,
            rate: 1.0,
            submitted: 0,
            playhead: 0,
            handed_off: 0,
            empty_since: None,
        })
    }

    pub fn can_buffer(&self) -> bool {
        self.tracks.len() < self.capacity
            && (self.tracks.len() < 2 || self.buffered_seconds() < 14.0)
    }

    fn buffered_seconds(&self) -> f64 {
        (self.submitted - self.playhead) as f64 / f64::from(self.sample_rate * 2)
    }

    pub fn push(&mut self, sentence: SpokenSentence, audio: Audio) -> Result<(), String> {
        let Some((header, pcm)) = audio.wave.split_at_checked(44) else {
            return Err("Speech PCM header is missing".into());
        };
        if header[20..24] != [1, 0, 1, 0]
            || header[24..28] != self.sample_rate.to_le_bytes()
            || header[34..36] != [16, 0]
            || &header[36..40] != b"data"
            || pcm.is_empty()
            || !pcm.len().is_multiple_of(2)
        {
            return Err("Unexpected Speech PCM format".into());
        }
        let adjusted;
        let output = if self.rate == 1.0 {
            pcm
        } else {
            adjusted = change_tempo(pcm, self.rate, self.sample_rate)?;
            &adjusted
        };
        if output.is_empty() {
            return Err("Speech PCM contains no audio".into());
        }
        if unsafe { SDL_QueueAudio(self.device, output.as_ptr().cast(), output.len() as u32) } != 0
        {
            return Err(device_error());
        }
        let end = self.submitted + output.len() as u64;
        let original_bytes = pcm.len() as u64;
        self.tracks.push_back(Track {
            sentence,
            audio,
            start: self.submitted,
            end,
            original_bytes,
            announced: false,
            last_word: None,
        });
        self.submitted = end;
        self.empty_since = None;
        Ok(())
    }

    pub fn start(&mut self) -> Result<(), String> {
        if !self.started {
            self.started = true;
            unsafe { SDL_PauseAudioDevice(self.device, 0) };
        }
        Ok(())
    }

    pub fn set_rate(&mut self, rate: f64) {
        self.rate = rate;
    }

    pub fn pause(&mut self, paused: bool) -> Result<(), String> {
        if self.paused == paused {
            return Ok(());
        }
        if self.started {
            unsafe { SDL_PauseAudioDevice(self.device, c_int::from(paused)) };
        }
        self.paused = paused;
        self.empty_since = None;
        Ok(())
    }

    pub fn poll(&mut self) -> Option<Signal> {
        if !self.started || self.paused {
            return None;
        }
        if unsafe { SDL_GetAudioDeviceStatus(self.device) } != SDL_AUDIO_PLAYING {
            return Some(Signal::Failed);
        }
        let queued = u64::from(unsafe { SDL_GetQueuedAudioSize(self.device) });
        self.handed_off = self.submitted.saturating_sub(queued);
        // SDL reports samples handed to the device. Account for one audio
        // period before using this cursor to update caption highlights.
        self.playhead = self.handed_off.saturating_sub(u64::from(self.period) * 2);
        if self.tracks.iter().any(|track| {
            !track.announced && track.start <= self.playhead && track.start < self.handed_off
        }) {
            return Some(Signal::Changed);
        }
        if queued == 0 {
            let empty_since = self.empty_since.get_or_insert_with(Instant::now);
            let drain =
                Duration::from_secs_f64(2.0 * f64::from(self.period) / f64::from(self.sample_rate));
            if empty_since.elapsed() >= drain {
                return Some(Signal::Ended);
            }
        } else {
            self.empty_since = None;
        }
        None
    }

    pub fn current(&mut self) -> Result<Option<String>, String> {
        while self
            .tracks
            .front()
            .is_some_and(|track| track.announced && track.end <= self.playhead)
        {
            self.tracks.pop_front();
        }
        let Some(track) = self.tracks.front_mut() else {
            return Ok(None);
        };
        if track.announced || track.start > self.playhead || track.start >= self.handed_off {
            return Ok(None);
        }
        track.announced = true;
        track.audio.wave = Vec::new();
        Ok(Some(track.sentence.id.clone()))
    }

    pub fn needs_word_clock(&self) -> bool {
        self.started
    }

    pub fn spoken_word(&mut self) -> Result<Option<(String, WordTime)>, String> {
        let Some(track) = self.tracks.front_mut().filter(|track| track.announced) else {
            return Ok(None);
        };
        let played = self.playhead - track.start;
        let source_bytes =
            played as f64 * track.original_bytes as f64 / (track.end - track.start) as f64;
        let millis = source_bytes * 1000.0 / f64::from(self.sample_rate * 2);
        let Some(index) = track
            .audio
            .words
            .partition_point(|word| f64::from(word.millis) <= millis)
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
        unsafe {
            SDL_CloseAudioDevice(self.device);
            SDL_QuitSubSystem(SDL_INIT_AUDIO);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::speech::neural::pcm_wave;

    #[test]
    #[ignore = "run with SDL_AUDIODRIVER=dummy or an audio device"]
    fn queued_audio_keeps_sentence_and_word_order() {
        for sample_rate in [24_000, 48_000] {
            check_clock(sample_rate);
        }
    }

    fn check_clock(sample_rate: u32) {
        let mut player = PcmPlayer::new(1, 4, sample_rate, |_| {}).unwrap();
        player.set_rate(1.25);
        let samples: Vec<_> = (0..sample_rate / 2)
            .map(|frame| (frame as f32 * 0.047).sin() * 0.2)
            .collect();
        let wav = pcm_wave(&samples, sample_rate).unwrap();
        for index in 0..3 {
            let sentence = SpokenSentence {
                id: index.to_string(),
                pause_ms: None,
                delivery: None,
                text: "thử giọng".into(),
            };
            let mut audio = Audio::from(wav.clone());
            audio.words = vec![
                WordTime {
                    start: 0,
                    end: 3,
                    millis: 0,
                },
                WordTime {
                    start: 4,
                    end: 9,
                    millis: 200,
                },
            ];
            player.push(sentence, audio).unwrap();
        }
        assert!(player.buffered_seconds() < 1.4);
        player.start().unwrap();
        let began = Instant::now();
        let mut sentences = Vec::new();
        let mut words = Vec::new();
        let mut ended = false;
        let mut resumed = false;
        while began.elapsed() < Duration::from_secs(5) {
            if !resumed && player.playhead > 0 {
                player.pause(true).unwrap();
                let queued = unsafe { SDL_GetQueuedAudioSize(player.device) };
                std::thread::sleep(Duration::from_millis(120));
                assert!(player.poll().is_none());
                assert_eq!(unsafe { SDL_GetQueuedAudioSize(player.device) }, queued);
                let resume = Instant::now();
                player.pause(false).unwrap();
                while unsafe { SDL_GetQueuedAudioSize(player.device) } == queued {
                    assert!(resume.elapsed() < Duration::from_secs(1));
                    std::thread::sleep(Duration::from_millis(1));
                }
                println!(
                    "{sample_rate} Hz SDL queue resumed in {:?}",
                    resume.elapsed()
                );
                resumed = true;
            }
            match player.poll() {
                Some(Signal::Changed) => sentences.push(player.current().unwrap().unwrap()),
                Some(Signal::Ended) => {
                    ended = true;
                    break;
                }
                Some(Signal::Failed) => panic!("SDL audio stopped"),
                None => {}
            }
            if let Some((id, word)) = player.spoken_word().unwrap() {
                words.push((id, word.start));
            }
            std::thread::sleep(Duration::from_millis(12));
        }
        assert!(ended && resumed);
        assert_eq!(sentences, ["0", "1", "2"]);
        assert_eq!(
            words,
            (0..3)
                .flat_map(|id| [(id.to_string(), 0), (id.to_string(), 4)])
                .collect::<Vec<_>>()
        );
        assert_eq!(player.drain_unplayed().count(), 0);
    }
}
