"""Map offline Vietnamese recognition times back to EPUB UTF-16 offsets."""

import ctypes
from dataclasses import dataclass
from difflib import SequenceMatcher
from pathlib import Path
import re
import sys
import unicodedata

import numpy as np


WORD = re.compile(r"[^\W_]+(?:[\u0300-\u036f]+[^\W_]*)*(?:[.,:/-]\d+)*%?", re.UNICODE)


def key(text):
    folded = unicodedata.normalize("NFD", text.casefold().replace("đ", "d"))
    return "".join(ch for ch in folded if ch.isalnum())


def word_matches(text):
    return list(WORD.finditer(text))


@dataclass
class Alignment:
    expected: list
    observed: list
    pairs: list
    duration: float

    @property
    def tail_matches(self):
        return sum(i >= len(self.expected) - 8 for i, _ in self.pairs)

    @property
    def needs_retry(self):
        return self.missing_tail or (
            len(self.expected) >= 30
            and len(self.pairs) >= len(self.expected) * 0.72
            and self.tail_matches <= 5
        )

    @property
    def missing_tail(self):
        if len(self.expected) < 18 or not self.pairs:
            return False
        last, heard = self.pairs[-1]
        return (
            len(self.expected) - last - 1 >= 3
            and heard >= len(self.observed) - 2
            and len(self.pairs) >= (last + 1) * 0.72
            and self.duration - self.observed[heard][1] < 0.95
        )

    def quiet_cut(self, samples, rate, expected_index):
        heard = dict(self.pairs).get(expected_index)
        if heard is None or heard == 0:
            return None
        start = self.observed[heard][1]
        previous = self.observed[heard - 1][1]
        first = int(rate * max(previous + .065, start - .16, 0))
        last = min(len(samples) - 1, int(rate * (start + .015)))
        places = range(first, last + 1, rate // 500)
        if not places:
            return None
        radius = rate // 125

        def energy(index):
            return np.mean(np.square(samples[max(0, index - radius):index + radius]))

        cut = min(places, key=energy)
        return cut if energy(cut) < .004 ** 2 else None


class VietnameseAlignment:
    def __init__(self):
        if sys.platform == "win32":
            runtime = Path(sys.executable).parent
            # Load the pinned ORT before the extension resolves the DLL.
            self.ort = ctypes.WinDLL(str(runtime / "packages/onnxruntime/capi/onnxruntime.dll"))
        else:
            runtime = Path(__file__).resolve().parent
        import sherpa_onnx

        model = runtime / "vi-align"
        self.recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
            str(model / "encoder-epoch-12-avg-8.int8.onnx"),
            str(model / "decoder-epoch-12-avg-8.onnx"),
            str(model / "joiner-epoch-12-avg-8.int8.onnx"),
            str(model / "tokens.txt"),
            num_threads=1,
        )
        taps = np.arange(-24, 25)
        self.lowpass = (np.sinc(taps / 3) * np.hamming(taps.size) / 3).astype(np.float32)

    def analyze(self, text, samples, rate):
        stream = self.recognizer.create_stream()
        if rate == 48000:
            signal = np.convolve(samples, self.lowpass, mode="same")[::3]
            stream.accept_waveform(16000, signal)
        else:
            stream.accept_waveform(rate, samples)
        self.recognizer.decode_stream(stream)
        result = stream.result
        pieces = [token.replace("▁", " ") for token in result.tokens]
        observed_text = "".join(pieces)
        times = [time for piece, time in zip(pieces, result.timestamps) for _ in piece]
        observed = [(key(word.group()), float(times[word.start()]))
                    for word in word_matches(observed_text) if word.start() < len(times)]
        expected = [key(word.group()) for word in word_matches(text)]
        matches = SequenceMatcher(None, expected, [word for word, _ in observed], autojunk=False)
        pairs = [(i + offset, j + offset) for i, j, size in matches.get_matching_blocks()
                 for offset in range(size)]
        return Alignment(expected, observed, pairs, len(samples) / rate)


def word_cues(source, alignment):
    source_words = word_matches(source)
    offsets = [0]
    for character in source:
        offsets.append(offsets[-1] + (2 if ord(character) > 0xffff else 1))

    mapping = {}
    groups = SequenceMatcher(None, [key(word.group()) for word in source_words],
                             alignment.expected, autojunk=False)
    for op, i, end_i, j, end_j in groups.get_opcodes():
        if op == "equal" or op == "replace":
            # Each spoken syllable of a written number points back to that number.
            for index in range(j, end_j):
                mapping[index] = i + (index - j) * (end_i - i) // (end_j - j)

    timed_pairs = []
    for pair in alignment.pairs:
        if timed_pairs:
            last_expected, last_heard = timed_pairs[-1]
            if pair == (last_expected + 2, last_heard + 2):
                # A single differently recognized syllable is timed by the
                # observed token between the two matching neighbors.
                timed_pairs.append((last_expected + 1, last_heard + 1))
        timed_pairs.append(pair)
    if timed_pairs:
        last_expected, last_heard = timed_pairs[-1]
        tail = len(alignment.expected) - last_expected - 1
        if 0 < tail <= 2 and len(alignment.observed) - last_heard - 1 == tail:
            timed_pairs.extend((last_expected + step, last_heard + step)
                               for step in range(1, tail + 1))

    cues = []
    previous_word = -1
    previous_time = -1
    for expected, heard in timed_pairs:
        index = mapping.get(expected)
        when = round(alignment.observed[heard][1] * 1000)
        if index is None or index <= previous_word or when <= previous_time:
            continue
        word = source_words[index]
        cues.append({"start": offsets[word.start()], "end": offsets[word.end()], "millis": when})
        previous_word, previous_time = index, when
    return cues
