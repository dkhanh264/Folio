"""Run with Folio's Python runtime. No downloaded voice pack is required."""
from pathlib import Path
import sys
import threading
import unittest
from unittest.mock import Mock, patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "zero-tts"))
import worker
from vi_alignment import Alignment


class Endings(unittest.TestCase):
    def setUp(self):
        self.rate = 48000
        self.gated = np.zeros(self.rate, dtype=np.float32)
        self.gated[:-4800] = .15
        self.smooth = self.gated.copy()
        self.smooth[-8640:-4800] *= np.linspace(1, 0, 3840)
        self.text = "Mẹ mới được nghỉ."

    def alignment(self, count=4, duration=1.0):
        expected = ["me", "moi", "duoc", "nghi"]
        return Alignment(expected, [(w, .24 * i) for i, w in enumerate(expected[:count])],
                         [(i, i) for i in range(count)], duration)

    def test_last_word_can_end_early_even_with_silence(self):
        self.assertTrue(worker.abrupt_release(self.gated, self.rate))
        self.assertFalse(worker.abrupt_release(self.smooth, self.rate))
        self.assertFalse(worker.abrupt_release(np.zeros(100), self.rate))
        self.assertTrue(self.alignment(3, .74).missing_tail)
        self.assertFalse(self.alignment(3, 1.0).missing_tail)

    def test_retake_requires_complete_ending_and_updates_word_clock(self):
        for count in (3, 4):
            original = self.alignment()
            retry = self.alignment(count)
            retry.observed[-1] = (retry.observed[-1][0], .76)
            aligner = Mock()
            aligner.analyze.side_effect = [original, retry, retry]
            with patch.object(worker, "render_parts", return_value=[self.gated]), \
                    patch.object(worker, "repair_ending", return_value=self.smooth):
                wave, cues = worker.render(Mock(sample_rate=self.rate), None, self.text,
                                           threading.Event(), aligner, self.text)
            wanted = self.smooth if count == 4 else self.gated
            self.assertEqual(wave, worker.encode_wave(wanted, self.rate))
            self.assertEqual(cues[-1]["millis"], 760 if count == 4 else 720)

    def test_repair_keeps_the_original_breath_before_the_new_clause(self):
        original = self.gated.copy()
        original[12000:21600] = 0
        replacement = self.smooth.copy()
        replacement[:1200] = 0
        alignment = Mock()
        alignment.quiet_cut.return_value = 14400
        with patch.object(worker, "synthesize_phrase", return_value=replacement):
            fixed = worker.repair_ending(Mock(sample_rate=self.rate), None,
                                         "Mưa tạnh. Mẹ mới được nghỉ.", original,
                                         alignment, threading.Event(), abrupt=True)
        np.testing.assert_array_equal(original[:21600], fixed[:21600])
        self.assertEqual(fixed[21600], replacement[1200])


if __name__ == "__main__":
    unittest.main()
