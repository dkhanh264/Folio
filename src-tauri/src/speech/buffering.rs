pub(super) fn ready_to_play(
    tracks: usize,
    seconds: f64,
    opener: Option<(f64, f64)>,
    next_render: f64,
    elapsed: f64,
) -> bool {
    // When the opener rendered near real time, keep the full reserve until
    // another track is ready. This gives slower machines more headroom.
    let have_headroom = tracks >= 2 || opener.is_some_and(|(play, render)| render <= 0.9 * play);
    let elapsed = if have_headroom { elapsed } else { 0.0 };
    if tracks == 1
        && let Some((play, render)) = opener
        && play >= 3.5
        && (0.25..=0.6 * play).contains(&render)
    {
        // A full opener with proven headroom can cover the next render with
        // a smaller margin. Its render time includes some fixed setup cost.
        let scale = next_render / render;
        let predicted = next_render - 0.25 * (scale - 1.0).max(0.0);
        return seconds >= (predicted + 0.15 - elapsed).clamp(2.25, 10.0);
    }
    let minimum = if tracks >= 2 { 1.75 } else { 2.25 };
    let reserve = (1.25 * next_render + 0.5 - elapsed).clamp(minimum, 10.0);
    seconds >= reserve
}

#[cfg(test)]
mod tests {
    use super::ready_to_play;

    #[test]
    fn buffers_longer_when_the_next_sentence_needs_more_time() {
        assert!(ready_to_play(2, 3.0, None, 1.5, 0.0));
        assert!(!ready_to_play(2, 3.0, None, 3.0, 0.0));
        assert!(!ready_to_play(1, 2.0, None, 1.5, 0.0));
        assert!(ready_to_play(1, 3.0, None, 1.5, 0.0));
        assert!(!ready_to_play(1, 3.0, None, 3.0, 0.0));
        assert!(ready_to_play(1, 6.0, None, 3.0, 0.0));
        assert!(ready_to_play(1, 10.0, None, 12.0, 0.0));
    }

    #[test]
    fn starts_once_a_render_in_progress_can_finish_during_playback() {
        assert!(!ready_to_play(2, 4.6, None, 8.0, 5.5));
        assert!(ready_to_play(2, 4.6, None, 8.0, 6.0));
        assert!(!ready_to_play(1, 2.0, Some((2.0, 1.0)), 8.0, 9.0));
    }
}
