//! Phrase a cached mono clip for its current dialogue context, keeping the
//! playback clock and the EPUB's original UTF-16 positions together.
use super::neural::{Audio, WordTime};
use crate::model::Delivery;
use regex::Regex;
use std::sync::LazyLock;

static WORD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:n\.\s*x\.\s*b|(?:pgs|gs)\.\s*ts|tp\.\s*hcm)\b|[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:[.,:/-]\d+)*%?").unwrap()
});

struct Syllable<'a> {
    text: &'a str,
    start: i32,
    end: i32,
    millis: Option<u32>,
}

fn syllables<'a>(source: &'a str, cues: &[WordTime]) -> Vec<Syllable<'a>> {
    let mut offset = 0;
    let mut cursor = 0;
    let mut cues = cues.iter().peekable();
    WORD.find_iter(source)
        .map(|word| {
            let start = offset + source[cursor..word.start()].encode_utf16().count() as i32;
            cursor = word.end();
            offset = start + word.as_str().encode_utf16().count() as i32;
            while cues.peek().is_some_and(|cue| cue.start < start) {
                cues.next();
            }
            let millis = cues.next_if(|cue| cue.start < offset).map(|cue| cue.millis);
            Syllable {
                text: word.as_str(),
                start,
                end: offset,
                millis,
            }
        })
        .collect()
}

// Look near the predicted boundary for a dip followed by a voiced syllable.
// Don't fill a long recognition failure, a silent pause or a truncated ending.
fn recover(words: &mut [Syllable<'_>], pcm: &[u8], rate: usize) {
    let duration = (pcm.len() / 2 * 1000 / rate) as u32;
    let energy = |start: u32, end: u32| {
        let start = (start as usize * rate / 1000 * 2).min(pcm.len());
        let end = (end as usize * rate / 1000 * 2).min(pcm.len());
        let region = &pcm[start..end];
        region
            .chunks_exact(2)
            .map(|p| i16::from_le_bytes([p[0], p[1]]).unsigned_abs() as f32)
            .sum::<f32>()
            / (region.len() / 2).max(1) as f32
    };
    let mut i = 0;
    while i < words.len() {
        if words[i].millis.is_some() {
            i += 1;
            continue;
        }
        let first = i;
        while i < words.len() && words[i].millis.is_none() {
            i += 1;
        }
        let count = i - first;
        let edge = first == 0 || i == words.len();
        if count > 2 || (edge && count > 1) || count == words.len() {
            continue;
        }
        let left = if first == 0 {
            0
        } else {
            words[first - 1].millis.unwrap()
        };
        let right = words.get(i).and_then(|w| w.millis).unwrap_or(duration);
        let intervals = count as u32 + u32::from(first != 0);
        let step = right.saturating_sub(left) / intervals;
        if !(95..=420).contains(&step) || right > duration {
            continue;
        }
        for (j, word) in words[first..i].iter_mut().enumerate() {
            let center = left + step * (j as u32 + u32::from(first != 0));
            let radius = (step / 4).min(65);
            let score =
                |t: u32| energy(t.saturating_sub(12), t + 4) + 6.0 * t.abs_diff(center) as f32;
            let onset = (center.saturating_sub(radius)..=center + radius)
                .step_by(5)
                .min_by(|&a, &b| score(a).total_cmp(&score(b)))
                .unwrap();
            if energy(onset, (onset + 105).min(right)) > 180.0 {
                word.millis = Some(onset);
            }
        }
    }
}

#[derive(Clone, Copy)]
enum Contour {
    Question,
    OpenQuestion,
    Exclamation,
    Trailing,
    Statement,
}

struct Phrase {
    contour: Contour,
    delivery: Delivery,
    focus: f32,
    last: f32,
}

impl Phrase {
    fn plan(
        source: &str,
        delivery: Option<Delivery>,
        words: &[Syllable<'_>],
        duration: f32,
    ) -> Option<Self> {
        if matches!(delivery, Some(Delivery::Neutral)) {
            return None;
        }
        let text = source.trim_end_matches(['”', '»', '"', '’', ')', ']', ',', ' ']);
        let question = text.trim_end_matches(['!', '！']).ends_with(['?', '？']);
        let exclaimed = text.ends_with(['!', '！']);
        if delivery.is_none()
            && !question
            && !exclaimed
            && !source.starts_with(['“', '"', '«', '—', '–'])
        {
            return None;
        }
        let last = words.last()?;
        let lower = |w: &Syllable<'_>| w.text.to_lowercase();
        let interrogative = words.iter().position(|w| {
            matches!(
                lower(w).as_str(),
                "ai" | "gì" | "đâu" | "sao" | "nào" | "mấy" | "bao" | "vì"
            )
        });
        let polar = matches!(
            lower(last).as_str(),
            "không" | "chưa" | "à" | "ư" | "hả" | "chứ" | "nhỉ"
        );
        let contour = if question && !polar && interrogative.is_some() {
            Contour::OpenQuestion
        } else if question {
            Contour::Question
        } else if exclaimed {
            Contour::Exclamation
        } else if text.ends_with('…') || text.ends_with("...") {
            Contour::Trailing
        } else {
            Contour::Statement
        };
        let accent = words.iter().position(|w| {
            matches!(
                lower(w).as_str(),
                "đừng" | "ơi" | "hãy" | "chính" | "nhất" | "thật" | "quá" | "ngay" | "mãi"
            )
        });
        let focus = match contour {
            Contour::OpenQuestion => interrogative,
            Contour::Question => accent.or(Some(words.len() - 1)),
            Contour::Exclamation => accent.or(Some(0)),
            _ => accent,
        };
        let last = last
            .millis
            .map_or((duration - 250.0).max(0.0), |t| t as f32);
        let focus = focus
            .and_then(|i| words[i].millis)
            .map_or(-500.0, |t| t as f32 + 105.0);
        Some(Self {
            contour,
            delivery: delivery.unwrap_or(Delivery::Dialogue),
            focus,
            last,
        })
    }

    // Smooth, small changes over a phrase retain the model's Vietnamese tones.
    // Speed here is a local sample ratio, independent of the user's playback rate.
    fn at(&self, ms: f32, duration: f32) -> (f32, f32) {
        let smooth = |x: f32| {
            let t = x.clamp(0.0, 1.0);
            t * t * (3.0 - 2.0 * t)
        };
        let accent = smooth(1.0 - (ms - self.focus).abs() / 215.0);
        let tail = smooth((ms - self.last + 135.0) / (duration - self.last + 65.0).max(150.0));
        let entry = 1.0 - smooth(ms / 380.0);
        let (speed, gain) = match self.contour {
            Contour::Question => (0.006 + 0.021 * tail, 1.0 - 0.02 * tail),
            Contour::OpenQuestion => (0.027 * accent - 0.034 * tail, 1.0 - 0.09 * tail),
            Contour::Exclamation => (0.036 * entry - 0.028 * tail, 1.04 + 0.045 * entry),
            Contour::Trailing => (-0.052 * tail, 1.0 - 0.26 * tail),
            Contour::Statement => (0.016 * entry - 0.025 * tail, 1.0 - 0.07 * tail),
        };
        let (shift, level) = match self.delivery {
            Delivery::Soft => (-0.022, 0.82),
            Delivery::Strong => (0.018, 1.08),
            Delivery::Reply => (-0.026, 0.98),
            Delivery::Neutral | Delivery::Dialogue => (0.0, 1.0),
        };
        (1.0 + speed + shift, (gain + 0.13 * accent) * level)
    }
}

// Follow the recent speech level, not the length of the silence between
// lines. Keep deliberate whispers and exclamations out of this baseline.
#[derive(Default)]
pub(super) struct ReadingFlow {
    level: Option<f32>,
}

impl ReadingFlow {
    fn balance(&mut self, pcm: &mut [u8]) {
        let mut sum = 0.0;
        let mut count = 0;
        let mut peak = 0.0_f32;
        for pair in pcm.chunks_exact(2) {
            let value = i16::from_le_bytes([pair[0], pair[1]]) as f32;
            peak = peak.max(value.abs());
            if value.abs() > 450.0 {
                sum += value * value;
                count += 1;
            }
        }
        if count < 800 {
            return;
        }
        let level = (sum / count as f32).sqrt();
        let previous = self.level.unwrap_or(level);
        self.level = Some(0.8 * previous + 0.2 * level);
        let gain = (previous / level)
            .sqrt()
            .clamp(0.86, 1.16)
            .min((30_000.0 / peak).max(1.0));
        if (gain - 1.0).abs() < 0.02 {
            return;
        }
        for pair in pcm.chunks_exact_mut(2) {
            let value = i16::from_le_bytes([pair[0], pair[1]]) as f32;
            pair.copy_from_slice(&((value * gain).round() as i16).to_le_bytes());
        }
    }

    pub(super) fn prepare(
        &mut self,
        audio: &mut Audio,
        source: &str,
        delivery: Option<Delivery>,
        pause_ms: u16,
    ) {
        let Some((header, pcm)) = audio.wave.split_at_mut_checked(44) else {
            return;
        };
        let rate = u32::from_le_bytes(header[24..28].try_into().unwrap()) as usize;
        if !matches!(rate, 24000 | 48000) {
            return;
        }
        let bytes = super::transition::finish(pcm, rate, audio.words.last().map(|w| w.millis));
        if matches!(delivery, None | Some(Delivery::Neutral)) && !source.ends_with(['!', '?']) {
            self.balance(&mut pcm[..bytes]);
        }
        header[4..8].copy_from_slice(&(36 + bytes as u32).to_le_bytes());
        header[40..44].copy_from_slice(&(bytes as u32).to_le_bytes());
        audio.wave.truncate(44 + bytes);
        audio.phrase(source, delivery);
        audio.ensure_pause(pause_ms);
    }
}

impl Audio {
    pub(super) fn phrase(&mut self, source: &str, delivery: Option<Delivery>) {
        let Some((header, pcm)) = self.wave.split_at_checked(44) else {
            return;
        };
        let rate = u32::from_le_bytes(header[24..28].try_into().unwrap()) as usize;
        if !matches!(rate, 24000 | 48000) || pcm.len() < 4 {
            return;
        }
        let mut words = syllables(source, &self.words);
        recover(&mut words, pcm, rate);
        self.words = words
            .iter()
            .filter_map(|w| {
                Some(WordTime {
                    start: w.start,
                    end: w.end,
                    millis: w.millis?,
                })
            })
            .collect();
        let frames = pcm.len() / 2;
        let per_ms = rate / 1000;
        let duration = frames as f32 / per_ms as f32;
        let Some(phrase) = Phrase::plan(source, delivery, &words, duration) else {
            return;
        };
        let sample = |i: usize| i16::from_le_bytes([pcm[2 * i], pcm[2 * i + 1]]) as f32;
        let mut output = Vec::with_capacity(self.wave.len() + frames / 5);
        output.extend_from_slice(header);
        let mut pos = 0.0_f64;
        let mut next = 0;
        // Interpolate the control envelope every 5 ms. Retiming uses the exact
        // same phase accumulator as the audio, even for a word inside a ramp.
        let block = per_ms * 5;
        let (mut step, mut gain) = phrase.at(0.0, duration);
        while pos < frames as f64 {
            let (end_step, end_gain) = phrase.at(pos as f32 / per_ms as f32 + 5.0, duration);
            let ds = (end_step - step) / block as f32;
            let dg = (end_gain - gain) / block as f32;
            for _ in 0..block {
                let i = pos as usize;
                if i >= frames {
                    break;
                }
                while next < self.words.len() && self.words[next].millis as usize * per_ms <= i {
                    self.words[next].millis = ((output.len() - 44) / 2).div_ceil(per_ms) as u32;
                    next += 1;
                }
                let a = sample(i);
                let b = sample((i + 1).min(frames - 1));
                let value = (a + (b - a) * (pos - i as f64) as f32) * gain;
                // Smooth overload protection for strong accents.
                let excess = (value.abs() - 29500.0).max(0.0);
                let value = value - value.signum() * excess * excess / (3260.0 + excess);
                output.extend_from_slice(&(value.round() as i16).to_le_bytes());
                pos += f64::from(step);
                step += ds;
                gain += dg;
            }
            (step, gain) = (end_step, end_gain);
        }
        let len = output.len() as u32;
        output[4..8].copy_from_slice(&(len - 8).to_le_bytes());
        output[40..44].copy_from_slice(&(len - 44).to_le_bytes());
        self.wave = output;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::speech::neural::pcm_wave;

    fn clip(samples: &[f32], cues: &[(i32, u32)]) -> Audio {
        Audio {
            wave: pcm_wave(samples, 24000).unwrap(),
            words: cues
                .iter()
                .map(|&(start, millis)| WordTime {
                    start,
                    end: start + 1,
                    millis,
                })
                .collect(),
        }
    }

    #[test]
    fn restores_a_missed_syllable_only_when_audio_is_present() {
        let mut samples = vec![0.2; 18_000];
        samples[4800..9600].fill(0.0);
        let source = "📖 tiếng sóng ngoài";
        let mut audio = clip(&samples, &[(3, 0), (14, 400)]);
        audio.phrase(source, None);
        assert_eq!(audio.words.len(), 2);
        samples[5100..9400].fill(0.2);
        let mut audio = clip(&samples, &[(3, 0), (14, 400)]);
        let wave = audio.wave.clone();
        audio.phrase(source, None);
        assert_eq!(audio.words.len(), 3);
        let cue = audio.words[1];
        assert_eq!((cue.start, cue.end), (9, 13));
        assert!((190..=215).contains(&cue.millis));
        assert_eq!(audio.wave, wave);
    }

    #[test]
    fn neutral_keeps_dialogue_timing_but_still_tracks_words() {
        let mut audio = clip(&vec![0.2; 24_000], &[(2, 0), (5, 500)]);
        let original = audio.wave.clone();
        audio.phrase("— Mẹ ơi!", Some(Delivery::Neutral));
        assert_eq!(original, audio.wave);
        assert_eq!((audio.words[1].end, audio.words[1].millis), (7, 500));
        audio.phrase("— Mẹ ơi!", Some(Delivery::Reply));
        assert_ne!(original, audio.wave);
    }

    #[test]
    fn speaker_context_changes_expression_and_retimes_the_same_pcm_onset() {
        let mut samples = vec![0.0; 24_000];
        samples[12_000..13_000].fill(0.35);
        let original = clip(&samples, &[(2, 0), (5, 500)]);
        let mut soft = original.clone();
        let mut strong = original.clone();
        soft.phrase("— Mẹ ơi!", Some(Delivery::Soft));
        strong.phrase("— Mẹ ơi!", Some(Delivery::Strong));
        assert!(strong.wave.len() < soft.wave.len());
        for audio in [soft, strong] {
            let start = audio.wave[44..]
                .chunks_exact(2)
                .position(|s| s != [0, 0])
                .unwrap();
            assert!(audio.words[1].millis.abs_diff((start / 24) as u32) <= 2);
            assert_eq!(
                audio.wave[40..44],
                ((audio.wave.len() - 44) as u32).to_le_bytes()
            );
        }
    }

    #[test]
    fn dotted_titles_and_combining_marks_retain_their_full_utf16_ranges() {
        let source = "“N.X.B. Tre\u{309}”";
        let words = syllables(source, &[]);
        assert_eq!(words.len(), 2);
        assert_eq!((words[0].start, words[0].end), (1, 6));
        assert_eq!((words[1].start, words[1].end), (8, 12));
    }
}
