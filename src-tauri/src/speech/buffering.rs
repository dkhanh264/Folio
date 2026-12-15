use super::neural::{Audio, Voice};
use std::collections::VecDeque;

const MAX_BYTES: usize = 8 * 1024 * 1024;

struct Clip {
    voice: String,
    text: String,
    audio: Audio,
    bytes: usize,
}

// Keep PCM and its word timings together. Playback rate is applied by each
// output device, so changing speed does not invalidate the original samples.
#[derive(Default)]
pub(super) struct AudioCache {
    entries: VecDeque<Clip>,
    bytes: usize,
}

impl AudioCache {
    pub fn get(&mut self, voice: &Voice, text: &str) -> Option<Audio> {
        let id = voice.describe().id;
        let index = self
            .entries
            .iter()
            .position(|clip| clip.voice == id && clip.text == text)?;
        let clip = self.entries.remove(index)?;
        let audio = clip.audio.clone();
        self.entries.push_back(clip);
        Some(audio)
    }

    pub fn insert(&mut self, voice: &Voice, text: String, audio: &Audio) {
        let voice = voice.describe().id;
        let bytes = size_of::<Clip>()
            + voice.capacity()
            + text.capacity()
            + audio.wave.len()
            + size_of_val(audio.words.as_slice());
        if bytes > MAX_BYTES {
            return;
        }
        while self.bytes + bytes > MAX_BYTES {
            self.bytes -= self
                .entries
                .pop_front()
                .expect("non-empty audio cache")
                .bytes;
        }
        self.bytes += bytes;
        self.entries.push_back(Clip {
            voice,
            text,
            audio: audio.clone(),
            bytes,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::speech::neural::WordTime;

    #[test]
    fn matches_exact_source_and_voice_and_keeps_word_positions() {
        let mut cache = AudioCache::default();
        let voice = Voice::default();
        let mut audio = Audio::from(vec![42]);
        audio.words.push(WordTime {
            start: 0,
            end: 3,
            millis: 20,
        });
        cache.insert(&voice, "Xin chào".into(), &audio);
        assert!(cache.get(&Voice::Preset(1), "Xin chào").is_none());
        assert!(cache.get(&voice, "Xin  chào").is_none());
        let hit = cache.get(&voice, "Xin chào").unwrap();
        assert_eq!(hit.words[0].millis, 20);
        assert_eq!(hit.wave, [42]);
        #[cfg(any(windows, target_os = "linux"))]
        {
            let turbo = Voice::from_id("vieneu:v3turbo:Mai Anh").unwrap();
            let nano = Voice::from_id("vieneu:v3nano:Mai Anh").unwrap();
            cache.insert(&turbo, "Xin chào".into(), &audio);
            assert!(cache.get(&nano, "Xin chào").is_none());
        }
    }

    #[test]
    fn evicts_least_recent_and_skips_oversized_audio() {
        let mut cache = AudioCache::default();
        let voice = Voice::default();
        let audio = Audio::from(vec![0; MAX_BYTES / 3]);
        cache.insert(&voice, "1".into(), &audio);
        cache.insert(&voice, "2".into(), &audio);
        assert!(cache.get(&voice, "1").is_some());
        cache.insert(&voice, "3".into(), &audio);
        cache.insert(&voice, "4".into(), &Audio::from(vec![0; MAX_BYTES]));
        assert!(cache.get(&voice, "2").is_none());
        assert!(cache.get(&voice, "4").is_none());
        assert!(cache.get(&voice, "1").is_some());
        assert!(cache.get(&voice, "3").is_some());
        assert!(cache.bytes <= MAX_BYTES);
    }
}
