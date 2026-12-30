"""Regenerate Folio's local voice samples using the installed Windows voices."""
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unicodedata
import wave

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
TAURI = ROOT / "src-tauri"
VOICES = Path(os.environ["APPDATA"]) / "io.folio.reader/voices"
SAMPLES = ROOT / "public/voice-samples"
TEXT = "Chiều hôm ấy, nắng vàng trải nhẹ trên con đường nhỏ. Tôi chậm bước để lắng nghe tiếng chim."


def presets():
    speech = TAURI / "src/speech"
    zero = (speech / "zero_text.rs").read_text("utf8").split("];", 1)[0]
    yield "serve", "zerotts:int8:", "zero-tts-int8-v1", re.findall(r'\("([a-z]+)", "([^"]+)"\)', zero)
    other = (speech / "vieneu.rs").read_text("utf8").split("pub fn presets", 1)[1]
    for mode in ("turbo", "nano"):
        section = other.split("Self::" + mode.title() + " => &[", 1)[1].split("]", 1)[0]
        names = re.findall(r'"(.+?)"', section)
        yield "v3" + mode, f"vieneu:v3{mode}:", "vieneu-v3" + mode, [(n, n) for n in names]


def sample(data, path):
    with wave.open(io.BytesIO(data)) as f:
        rate = f.getframerate()
        assert f.getnchannels() == 1 and f.getsampwidth() == 2 and rate in (24000, 48000)
        audio = np.frombuffer(f.readframes(f.getnframes()), dtype="<i2").astype(float)
    if rate == 48000:
        taps = np.arange(-48, 49)
        kernel = np.sinc(taps / 2) * np.hamming(len(taps))
        audio = np.convolve(audio, kernel / kernel.sum(), mode="same")[::2]
    assert 2 < len(audio) / 24000 < 14 and np.max(abs(audio)) > 500
    ramp = np.linspace(0, 1, 120)
    audio[:120] *= ramp
    audio[-120:] *= ramp[::-1]
    with wave.open(str(path), "wb") as out:
        out.setparams((1, 2, 24000, 0, "NONE", ""))
        out.writeframes(np.rint(np.clip(audio, -32768, 32767)).astype("<i2").tobytes())
    return round(len(audio) / 24000, 2)


def main():
    SAMPLES.mkdir(parents=True, exist_ok=True)
    files = {}
    for mode, prefix, folder, voices in presets():
        assert voices
        model = VOICES / folder
        cmd = [sys.executable, "-B", "-X", "utf8", "-u", str(TAURI / "zero-tts/worker.py"),
               mode, str(model), str(VOICES / "zero-tts-imported")]
        with subprocess.Popen(cmd, cwd=Path(sys.executable).parent,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as process:
            ready = json.loads(process.stdout.readline())
            assert ready["type"] == "ready", ready
            for key, name in voices:
                slug = unicodedata.normalize("NFD", name.lower().replace("đ", "d"))
                slug = "".join(c for c in slug if c.isascii() and c.isalnum())
                if slug in files.values():
                    slug += "-2"
                assert slug not in files.values()
                files[prefix + key] = slug
                path = SAMPLES / (slug + ".wav")
                if "--resume" in sys.argv and path.exists():
                    continue
                request = dict(type="read", voice=key, sentence=TEXT, source=TEXT)
                process.stdin.write((json.dumps(request) + "\n").encode())
                process.stdin.flush()
                response = json.loads(process.stdout.readline())
                assert response["type"] == "wave", response
                seconds = sample(process.stdout.read(response["bytes"]), path)
                print(mode, name, seconds, len(response["words"]), flush=True)
            process.stdin.close()
            process.wait(timeout=20)
    # Vina Micro 0.2.0 and Turbo share speaker keys but not the recordings.
    with tempfile.TemporaryDirectory() as folder:
        wav = Path(folder) / "micro.wav"
        for key, slug in list(files.items()):
            if not key.startswith("vieneu:v3turbo:"):
                continue
            name = key.split(":", 2)[2]
            files["vina:micro:" + name] = "micro-" + slug
            path = SAMPLES / ("micro-" + slug + ".wav")
            if "--resume" in sys.argv and path.exists():
                continue
            subprocess.run(["vina-tts", "speak", TEXT, "--voice", name, "--seed", "1",
                            "-o", str(wav)], check=True)
            sample(wav.read_bytes(), path)
    (ROOT / "src/reader/voiceSamples.json").write_text(
        json.dumps(files, ensure_ascii=False, indent=2) + "\n", encoding="utf8", newline="\n")


if __name__ == "__main__":
    main()
