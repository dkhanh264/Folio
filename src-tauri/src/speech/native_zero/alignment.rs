use super::{RATE, Result};
use crate::speech::neural::WordTime;
use regex::Regex;
use sherpa_onnx::{OfflineRecognizer, OfflineRecognizerConfig, OfflineTransducerModelConfig};
use std::{path::Path, sync::LazyLock};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

static WORD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:[.,:/-]\d+)*%?").expect("Vietnamese word regex")
});
static WRITTEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:n\.\s*x\.\s*b|(?:pgs|gs)\.\s*ts|tp\.\s*hcm)\b|[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:[.,:/-]\d+)*%?",
    )
    .expect("Vietnamese written word regex")
});

pub(super) struct Aligner(OfflineRecognizer);

impl Aligner {
    pub(super) fn open(root: &Path) -> Result<Self> {
        let path = |name: &str| -> Result<Option<String>> {
            let file = root.join(name);
            if !file.is_file() {
                return Err(
                    format!("Missing Vietnamese alignment asset {}", file.display()).into(),
                );
            }
            Ok(Some(
                file.to_str().ok_or("Invalid alignment path")?.to_owned(),
            ))
        };
        let mut config = OfflineRecognizerConfig::default();
        config.model_config.transducer = OfflineTransducerModelConfig {
            encoder: path("encoder-epoch-12-avg-8.int8.onnx")?,
            decoder: path("decoder-epoch-12-avg-8.onnx")?,
            joiner: path("joiner-epoch-12-avg-8.int8.onnx")?,
        };
        config.model_config.tokens = path("tokens.txt")?;
        config.model_config.num_threads = 1;
        config.model_config.provider = Some("cpu".into());
        config.decoding_method = Some("greedy_search".into());
        Ok(Self(
            OfflineRecognizer::create(&config).ok_or("Cannot open Vietnamese recognition model")?,
        ))
    }

    pub(super) fn analyze(&self, spoken: &str, samples: &[f32]) -> Result<Alignment> {
        let stream = self.0.create_stream();
        let signal = resample(samples);
        stream.accept_waveform(16_000, &signal);
        self.0.decode(&stream);
        let result = stream
            .get_result()
            .ok_or("Vietnamese alignment returned no result")?;
        let times = result
            .timestamps
            .ok_or("Vietnamese recognition timestamps are missing")?;
        let mut transcript = String::new();
        let mut bytes_to_time = Vec::new();
        for (token, time) in result.tokens.iter().zip(times) {
            let piece = token.replace('▁', " ");
            bytes_to_time.resize(bytes_to_time.len() + piece.len(), time);
            transcript.push_str(&piece);
        }
        let observed: Vec<_> = WORD
            .find_iter(&transcript)
            .filter_map(|word| {
                let time = *bytes_to_time.get(word.start())?;
                time.is_finite()
                    .then(|| (key(word.as_str()), time.max(0.0)))
            })
            .collect();
        let expected = keys(spoken);
        let heard: Vec<_> = observed.iter().map(|(word, _)| word.as_str()).collect();
        let pairs = matches(
            expected
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>()
                .as_slice(),
            &heard,
        );
        Ok(Alignment {
            expected,
            observed,
            pairs,
            duration: samples.len() as f32 / RATE as f32,
        })
    }
}

pub(super) struct Alignment {
    expected: Vec<String>,
    observed: Vec<(String, f32)>,
    pairs: Vec<(usize, usize)>,
    duration: f32,
}

impl Alignment {
    pub(super) fn missing_tail(&self) -> bool {
        let Some(&(last, heard)) = self.pairs.last() else {
            return false;
        };
        if self.expected.len() >= 4
            && last + 2 == self.expected.len()
            && heard + 1 == self.observed.len()
            && self.pairs.len() == last + 1
            && self.duration - self.observed[heard].1 < 0.32
        {
            return true;
        }
        self.expected.len() >= 18
            && self.expected.len() - last > 3
            && heard + 2 >= self.observed.len()
            && self.pairs.len() as f32 >= (last + 1) as f32 * 0.72
            && self.duration - self.observed[heard].1 < 0.95
    }

    pub(super) fn finish(self, source: &str, spoken: &str) -> Vec<WordTime> {
        let source_words: Vec<_> = WRITTEN.find_iter(source).collect();
        let written: Vec<_> = source_words.iter().map(|word| key(word.as_str())).collect();
        let links = matches(
            &written.iter().map(String::as_str).collect::<Vec<_>>(),
            &self.expected.iter().map(String::as_str).collect::<Vec<_>>(),
        );
        let mut written_for_spoken = vec![None; self.expected.len()];
        let (mut previous_i, mut previous_j) = (0, 0);
        for (i, j) in links
            .into_iter()
            .chain([(written.len(), self.expected.len())])
        {
            if previous_i < i {
                let span = j - previous_j;
                for (offset, slot) in written_for_spoken[previous_j..j].iter_mut().enumerate() {
                    *slot = Some(previous_i + offset * (i - previous_i) / span);
                }
            }
            if j < self.expected.len() {
                written_for_spoken[j] = Some(i);
                previous_i = i + 1;
                previous_j = j + 1;
            }
        }
        // Adjacent expansions (e.g. "NXB ĐHQG") have unequal syllable counts.
        // Prefer exact protected groups over proportional edit-distance mapping.
        let units: Vec<_> = spoken.split(' ').collect();
        if units.len() == source_words.len() && units.iter().all(|unit| !unit.is_empty()) {
            let counts: Vec<_> = units
                .iter()
                .map(|unit| WORD.find_iter(unit).count())
                .collect();
            if counts.iter().all(|&count| count > 0)
                && counts.iter().sum::<usize>() == self.expected.len()
            {
                let mut cursor = 0;
                for (index, count) in counts.into_iter().enumerate() {
                    for slot in &mut written_for_spoken[cursor..cursor + count] {
                        *slot = Some(index);
                    }
                    cursor += count;
                }
            }
        }
        let mut cues = Vec::new();
        let mut previous_pair: Option<(usize, usize)> = None;
        let mut emit = |expected: usize, observed: usize| {
            let Some(index) = written_for_spoken[expected] else {
                return;
            };
            let word = source_words[index];
            let millis = (self.observed[observed].1 * 1000.0).round() as u32;
            let start = source[..word.start()].encode_utf16().count() as i32;
            if cues
                .last()
                .is_some_and(|last: &WordTime| last.start >= start || last.millis >= millis)
            {
                return;
            }
            cues.push(WordTime {
                start,
                end: start + word.as_str().encode_utf16().count() as i32,
                millis,
            });
        };
        if let Some(&(i, j)) = self.pairs.first()
            && i == j
            && i <= 2
        {
            // The recognizer can substitute one of the opening syllables.
            // When both streams have the same prefix length, retain its timestamp.
            for step in 0..i {
                emit(step, step);
            }
        }
        for (i, j) in self.pairs {
            if let Some((p, q)) = previous_pair
                && i - p == j - q
                && i - p <= 3
            {
                for step in 1..i - p {
                    emit(p + step, q + step);
                }
            }
            emit(i, j);
            previous_pair = Some((i, j));
        }
        if let Some((i, j)) = previous_pair {
            let tail = self.expected.len() - i - 1;
            if tail <= 2 && self.observed.len() - j - 1 == tail {
                for step in 1..=tail {
                    emit(i + step, j + step);
                }
            }
        }
        cues
    }
}

fn keys(text: &str) -> Vec<String> {
    WORD.find_iter(text)
        .map(|word| key(word.as_str()))
        .collect()
}

fn key(text: &str) -> String {
    text.nfd()
        .flat_map(char::to_lowercase)
        .filter(|&ch| ch.is_alphanumeric() && !is_combining_mark(ch))
        .map(|ch| if ch == 'đ' { 'd' } else { ch })
        .collect()
}

// Align the normalized sentence to the recognition transcript, retaining order
// and duplicate words. The shorter phrases used for inference bound this table.
fn matches(expected: &[&str], heard: &[&str]) -> Vec<(usize, usize)> {
    let columns = heard.len() + 1;
    let mut lcs = vec![0_u32; (expected.len() + 1) * columns];
    for (i, &wanted) in expected.iter().enumerate().rev() {
        for (j, &actual) in heard.iter().enumerate().rev() {
            let p = i * columns + j;
            lcs[p] = if wanted == actual {
                1 + lcs[p + columns + 1]
            } else {
                lcs[p + columns].max(lcs[p + 1])
            };
        }
    }
    let mut matched = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < expected.len() && j < heard.len() {
        let p = i * columns + j;
        if expected[i] == heard[j] {
            matched.push((i, j));
            i += 1;
            j += 1;
        } else if lcs[p + columns] > lcs[p + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    matched
}

fn resample(samples: &[f32]) -> Vec<f32> {
    static TAPS: LazyLock<[f32; 49]> = LazyLock::new(|| {
        std::array::from_fn(|index| {
            let x = std::f64::consts::PI * (index as f64 - 24.0) / 3.0;
            let sinc = if index == 24 { 1.0 } else { x.sin() / x };
            let hamming = 0.54 - 0.46 * (std::f64::consts::TAU * index as f64 / 48.0).cos();
            (sinc * hamming / 3.0) as f32
        })
    });
    (0..samples.len())
        .step_by(3)
        .map(|center| {
            TAPS.iter()
                .enumerate()
                .map(|(i, weight)| {
                    let index = (center + i).checked_sub(24);
                    index
                        .and_then(|index| samples.get(index))
                        .copied()
                        .unwrap_or(0.0)
                        * weight
                })
                .sum()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retains_observed_time_for_a_substituted_opening_word() {
        let alignment = Alignment {
            expected: keys("Cái hoa gạo."),
            observed: vec![
                ("thay".into(), 0.0),
                ("hoa".into(), 0.16),
                ("gao".into(), 0.4),
            ],
            pairs: vec![(1, 1), (2, 2)],
            duration: 0.7,
        };
        let cues = alignment.finish("Cái hoa gạo.", "Cái hoa gạo.");
        assert_eq!(cues.len(), 3);
        assert_eq!((cues[0].start, cues[0].end, cues[0].millis), (0, 3, 0));
    }

    #[test]
    fn normalized_numbers_map_back_to_the_written_word_and_utf16_offsets() {
        let expected = keys("Năm hai nghìn hai mươi tư về.");
        let observed: Vec<_> = expected
            .iter()
            .enumerate()
            .map(|(i, word)| (word.clone(), i as f32 * 0.2))
            .collect();
        let pairs = (0..expected.len()).map(|i| (i, i)).collect();
        let alignment = Alignment {
            expected,
            observed,
            pairs,
            duration: 1.4,
        };
        let cues = alignment.finish("📖 Năm 2024 về.", "Năm hai nghìn hai mươi tư về.");
        assert_eq!(
            cues.iter()
                .map(|word| (word.start, word.end, word.millis))
                .collect::<Vec<_>>(),
            [(3, 6, 0), (7, 11, 200), (12, 14, 1200)]
        );
    }

    #[test]
    fn detects_short_missing_tail_and_maps_dotted_abbreviations() {
        let expected = keys("Mẹ mới được nghỉ.");
        let observed: Vec<_> = expected[..3]
            .iter()
            .enumerate()
            .map(|(i, word)| (word.clone(), i as f32 * 0.24))
            .collect();
        let pairs: Vec<_> = (0..3).map(|i| (i, i)).collect();
        let short_cut = Alignment {
            expected: expected.clone(),
            observed: observed.clone(),
            pairs: pairs.clone(),
            duration: 0.74,
        };
        assert!(short_cut.missing_tail());
        let trailing_silence = Alignment {
            expected,
            observed,
            pairs,
            duration: 1.0,
        };
        assert!(!trailing_silence.missing_tail());

        let spoken = "thành-phố-hồ-chí-minh đón xuân";
        let expected = keys(spoken);
        let observed: Vec<_> = expected
            .iter()
            .enumerate()
            .map(|(i, word)| (word.clone(), i as f32 * 0.15))
            .collect();
        let pairs = (0..expected.len()).map(|i| (i, i)).collect();
        let alignment = Alignment {
            expected,
            observed,
            pairs,
            duration: 1.4,
        };
        let cues = alignment.finish("TP.HCM đón xuân", spoken);
        assert_eq!(
            cues.iter()
                .map(|word| (word.start, word.end, word.millis))
                .collect::<Vec<_>>(),
            [(0, 6, 0), (7, 10, 750), (11, 15, 900)]
        );
    }
}
