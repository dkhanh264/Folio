//! Finish each mono PCM clip before buffering it. No hard-coded times in the book.
const QUIET: u16 = 66; // about -54 dBFS in signed 16-bit PCM

fn last_sound(pcm: &[u8]) -> usize {
    pcm.rchunks_exact(2)
        .position(|p| i16::from_le_bytes([p[0], p[1]]).unsigned_abs() >= QUIET)
        .map_or(0, |silent| pcm.len() / 2 - silent)
}

// A decoder may briefly restart after a release. Only discard a short,
// isolated island at the very end, never a pause inside a line or a
// recognized final syllable. Return the retained length in bytes.
pub(super) fn finish(pcm: &mut [u8], rate: usize, last_word_ms: Option<u32>) -> usize {
    let ms = rate / 1000;
    let end = last_sound(pcm);
    let mut frames = pcm.len() / 2;
    if ms == 0 || end == 0 {
        return pcm.len();
    }
    let before = end.saturating_sub(40 * ms);
    if before > 200 * ms && frames - end <= 80 * ms {
        let previous = last_sound(&pcm[..2 * before]);
        if previous >= 100 * ms
            && before - previous >= 95 * ms
            && last_word_ms.is_none_or(|t| (t as usize + 60) * ms <= previous)
        {
            frames = previous + 30 * ms;
        }
    }

    // Meet silence at zero amplitude even for a clip that stopped mid-cycle.
    // A short smooth ramp avoids overlapping consonants at the join.
    let fade = (4 * ms).min(frames / 2);
    for i in 0..fade {
        let t = i as f32 / fade as f32;
        let gain = t * t * (3.0 - 2.0 * t);
        for frame in [i, frames - 1 - i] {
            let p = &mut pcm[2 * frame..2 * frame + 2];
            let sample = i16::from_le_bytes([p[0], p[1]]);
            p.copy_from_slice(&((sample as f32 * gain).round() as i16).to_le_bytes());
        }
    }
    frames * 2
}

#[cfg(test)]
mod tests {
    use super::*;

    fn signal(rate: usize, gap_ms: usize, tail_ms: usize) -> Vec<u8> {
        let mut pcm = Vec::new();
        for t in 0..(300 + gap_ms + tail_ms) * rate / 1000 {
            let sample: i16 = if t < 300 * rate / 1000 {
                9000
            } else if t < (300 + gap_ms) * rate / 1000 {
                0
            } else {
                -1600
            };
            pcm.extend_from_slice(&sample.to_le_bytes());
        }
        pcm
    }

    #[test]
    fn removes_only_an_isolated_restart_and_preserves_closely_attached_releases() {
        for rate in [24_000, 48_000] {
            for tail in [6, 14, 30] {
                let mut pcm = signal(rate, 180, tail);
                let len = finish(&mut pcm, rate, Some(120));
                assert_eq!(len, 330 * rate / 1000 * 2);
                assert!(pcm[300 * rate / 1000 * 2..len].iter().all(|v| *v == 0));
            }
            for (gap, tail, cue) in [(50, 25, None), (180, 85, None), (180, 30, Some(470))] {
                let mut pcm = signal(rate, gap, tail);
                let original = pcm.clone();
                let len = finish(&mut pcm, rate, cue);
                assert_eq!(len, original.len());
                assert_eq!(&pcm[..2], &[0, 0]);
                assert_eq!(&pcm[len - 2..], &[0, 0]);
                let edge = 4 * rate / 1000 * 2;
                assert_eq!(pcm[edge..len - edge], original[edge..len - edge]);
            }
        }
    }
}
