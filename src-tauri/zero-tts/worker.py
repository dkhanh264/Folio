"""Private stdin/stdout adapter for Folio's embedded speech runtime."""

import io
import json
import os
import queue
import re
import sys
import threading
import wave
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path

GRAPHS = ("text_encoder.onnx", "prefix_step.onnx", "local_frame_decode.onnx")
MAX_WAVE_BYTES = 16 * 1024 * 1024
MAX_REQUEST_BYTES = 512 * 1024
TOKEN_LIMIT = 512  # BPEProcessor truncates after this many body tokens.


def quantize(model_dir):
    # As in ZeroWeight AI's MIT-licensed quantize_onnx_int8.py, fold
    # Identity nodes first so ORT can recognize constant MatMul inputs.
    import onnxruntime as ort
    from onnxruntime.quantization import QuantType, quantize_dynamic

    for name in GRAPHS:
        graph = model_dir / "onnx" / name
        folded = graph.with_suffix(".folded")
        quantized = graph.with_suffix(".int8")
        options = ort.SessionOptions()
        options.intra_op_num_threads = 4
        options.inter_op_num_threads = 1
        options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        options.optimized_model_filepath = str(folded)
        ort.InferenceSession(str(graph), options, providers=["CPUExecutionProvider"])
        try:
            quantize_dynamic(
                str(folded), str(quantized), weight_type=QuantType.QInt8,
                op_types_to_quantize=["MatMul"],
            )
            quantized.replace(graph)
        finally:
            folded.unlink(missing_ok=True)
            quantized.unlink(missing_ok=True)


def read_requests(requests, cancelled):
    try:
        while line := sys.stdin.buffer.readline(MAX_REQUEST_BYTES + 1):
            if len(line) > MAX_REQUEST_BYTES:
                raise ValueError("ZeroTTS request is too large")
            message = json.loads(line)
            if message["type"] == "cancel":
                cancelled.set()
            else:
                if message["type"] == "align":
                    size = message["bytes"]
                    if not 44 < size <= MAX_WAVE_BYTES or size % 2:
                        raise ValueError("Invalid Vina WAV size")
                    message["wave"] = sys.stdin.buffer.read(size)
                    if len(message["wave"]) != size:
                        raise EOFError("Incomplete Vina WAV")
                cancelled.clear()
                requests.put(message)
    finally:
        cancelled.set()
        requests.put(None)


def shorten_long_silences(samples, rate):
    import numpy as np

    # Look for sustained near-silence in 10 ms windows. Keep short pauses and
    # the edges of longer ones, including the releases and breaths around them.
    window = rate // 100
    span = len(samples) // window * window
    quiet = np.max(np.abs(samples[:span].reshape(-1, window)), axis=1) < 0.003
    edges = np.flatnonzero(np.diff(np.r_[False, quiet, False])) * window
    pieces = []
    cursor = 0
    for start, end in zip(edges[::2], edges[1::2]):
        if end - start >= 55 * window:
            # Let the model breathe between sentences in the same paragraph.
            pieces.append(samples[cursor:start + 20 * window])
            cursor = end - 20 * window
    return np.concatenate([*pieces, samples[cursor:]]) if pieces else samples


class IncompleteSpeech(ValueError):
    pass


class PhraseLimit(IncompleteSpeech):
    pass


def synthesize_phrase(model, voice, text, cancelled, seed):
    import numpy as np

    rate = model.sample_rate
    words = sum(any(ch.isalnum() for ch in word) for word in text.split())
    # Bound a repetition loop while allowing much slower speech than usual.
    frame_budget = min(400, max(48, int((words / 2.2 + 2.4) * model.frame_rate)))
    if cancelled.is_set():
        raise InterruptedError("ZeroTTS request cancelled")
    np.random.seed(seed)
    # Playback receives a complete, checked sentence. On Linux, larger
    # blocks amortize the codec's per-call cost without delaying playback.
    block_frames = 48 if sys.platform == "linux" else 16
    stream = model.synthesize_stream(
        text.replace(";", ","), voice=voice, cfg_scale=2.0, audio_temperature=0.60,
        # Keep the end-of-audio frame for the consonant release. Forcing a
        # further 80 ms frame with EOA disabled can start another sound.
        eoa_extra_frames=1, first_chunk_frames=block_frames, max_chunk_frames=max(32, block_frames),
        max_frames=frame_budget,
    )
    chunks = []
    try:
        for chunk in stream:
            if cancelled.is_set():
                raise InterruptedError("ZeroTTS request cancelled")
            samples = np.asarray(chunk, dtype=np.float32).reshape(-1)
            if not np.isfinite(samples).all():
                raise IncompleteSpeech("ZeroTTS produced invalid samples")
            chunks.append(samples)
    finally:
        stream.close()
    if not chunks:
        raise IncompleteSpeech("ZeroTTS produced an empty phrase")
    samples = chunks[0] if len(chunks) == 1 else np.concatenate(chunks)
    if samples.size >= round(frame_budget * rate / model.frame_rate):
        raise PhraseLimit("ZeroTTS reached its phrase limit before stopping")
    audible = np.abs(samples) >= 0.002
    if not audible.any():
        raise IncompleteSpeech("ZeroTTS produced a silent phrase")
    first, end = audible.argmax(), samples.size - audible[::-1].argmax()
    spoken = shorten_long_silences(samples[first:end], rate)
    # This is a conservative check for a premature end, not word recognition.
    if spoken.size < rate * max(0.20, words / 9.0):
        raise IncompleteSpeech("ZeroTTS stopped early")
    # Keep quiet speech at both boundaries, including final consonants.
    head = samples[max(0, first - rate * 25 // 1000):first]
    tail = samples[end:end + rate * 45 // 1000]
    phrase = np.concatenate((head, spoken, tail))
    # Recovery may concatenate several phrases before the player sees them.
    fade = rate * 4 // 1000
    ramp = np.linspace(0, 1, fade, dtype=np.float32)
    phrase[:fade] *= ramp
    phrase[-fade:] *= ramp[::-1]
    return phrase


def render_parts(model, voice, text, cancelled):
    if cancelled.is_set():
        raise InterruptedError("ZeroTTS request cancelled")
    if len(model.tokenizer.encode_body(text.replace(";", ","))) > TOKEN_LIMIT:
        failure = PhraseLimit("Sentence exceeds the ZeroTTS input limit")
    else:
        for seed in (182, 43):
            try:
                samples = synthesize_phrase(model, voice, text, cancelled, seed)
            except PhraseLimit as error:
                failure = error
                break
            except IncompleteSpeech as error:
                failure = error
            else:
                yield samples
                return

    parts = split_sentence(text, allow_word_break=isinstance(failure, PhraseLimit))
    if not parts:
        raise failure
    for part in parts:
        yield from render_parts(model, voice, part, cancelled)


def split_sentence(text, allow_word_break=False):
    # Preserve the no-break spaces inserted in dates, times and numbers.
    words = text.split(" ")
    middle = len(words) / 2
    margin = max(1, len(words) // 4)
    bounds = range(margin, len(words) - margin + 1)
    stops = [i for i in bounds if words[i - 1].endswith((".", "!", "?"))]
    punctuation = stops or [i for i in bounds if words[i - 1].endswith((",", ";", ":", "—"))]
    choices = punctuation or (bounds if allow_word_break else ())
    cut = min(choices, key=lambda i: abs(i - middle), default=None)
    return [" ".join(words[:cut]), " ".join(words[cut:])] if cut is not None else []


def abrupt_release(samples, rate):
    """Detect a loud vowel gated off *before* the decoder's trailing silence."""
    import numpy as np

    # Compare the last 10 ms against the syllable, not the whole recording.
    window = rate // 100
    tail = samples[-24 * window:]
    active = np.abs(tail) >= .002
    end = tail.size - active[::-1].argmax()
    if end < 12 * window or not active.any():
        return False
    final = np.mean(np.square(tail[end - window:end]))
    # A smooth fade can cross the 10 ms threshold. Require substantial
    # voiced energy in the last 20 ms as well.
    release = np.mean(np.square(tail[end - 2 * window:end]))
    body = np.mean(np.square(tail[end - 12 * window:end - window]))
    return release > .03 ** 2 and final > max(.012 ** 2, .01 * body)


def repair_ending(model, voice, text, samples, alignment, cancelled, abrupt=False):
    import numpy as np
    from vi_alignment import word_matches

    words = text.split(" ")
    marks = [i for i in range(max(1, len(words) // 5), len(words) - 3)
             if words[i - 1].endswith((",", ";", ":", "—", ".", "!", "?"))]
    for mark in reversed(marks):
        prefix = " ".join(words[:mark])
        cut = alignment.quiet_cut(samples, model.sample_rate, len(word_matches(prefix)))
        if cut is None:
            continue
        ending = synthesize_phrase(model, voice, " ".join(words[mark:]), cancelled,
                                   seed=91 if abrupt and len(words) - mark <= 8 else 43)
        fade = min(model.sample_rate * 6 // 1000, cut, ending.size)
        prefix_audio = samples[:cut].copy()
        prefix_audio[-fade:] *= np.linspace(1, 0, fade)
        ending[:fade] *= np.linspace(0, 1, fade)
        # The quiet cut may be near the beginning of a breath. Preserve the
        # time to the original onset, counting the new take's own lead-in.
        original = np.abs(samples[cut:cut + model.sample_rate // 3]) >= .005
        replacement = np.abs(ending) >= .005
        hold = (max(0, int(original.argmax()) - int(replacement.argmax()))
                if original.any() and replacement.any() else 0)
        return np.concatenate((prefix_audio, np.zeros(hold, dtype=samples.dtype), ending))

    if abrupt:
        # No safe breath to splice into. Keep the complete sentence intact.
        return synthesize_phrase(model, voice, text, cancelled, seed=43)
    clauses = split_sentence(text)
    if clauses:
        return np.concatenate([part for clause in clauses
                               for part in render_parts(model, voice, clause, cancelled)])
    return synthesize_phrase(model, voice, text, cancelled, seed=43)


def render(model, voice, text, cancelled, aligner=None, source=""):
    import numpy as np

    rate = model.sample_rate
    parts = []
    sample_count = 0
    for part in render_parts(model, voice, text, cancelled):
        sample_count += part.size
        if sample_count * 2 + 44 > MAX_WAVE_BYTES:
            raise ValueError("ZeroTTS output is too long")
        parts.append(part)
    samples = parts[0] if len(parts) == 1 else np.concatenate(parts)
    cues = []
    if aligner is not None:
        from vi_alignment import word_cues

        alignment = aligner.analyze(text, samples, rate)
        abrupt = abrupt_release(samples, rate)
        if (alignment.needs_retry or abrupt) and not cancelled.is_set():
            try:
                retry = repair_ending(model, voice, text, samples, alignment, cancelled, abrupt)
                check = aligner.analyze(text, retry, rate)
                if abrupt and len(check.observed) < len(alignment.observed):
                    # Give the recognizer more right context to emit the last
                    # token. This silence is never appended to the audio.
                    padded = aligner.analyze(text, np.pad(retry, (0, rate // 5)), rate)
                    if (padded.observed and padded.observed[-1][1] < check.duration
                            and len(padded.pairs) >= len(check.pairs)):
                        padded.duration = check.duration
                        check = padded
                restored = (check.tail_matches > alignment.tail_matches
                            and len(check.pairs) >= len(alignment.pairs) - 2)
                # A re-read can change the recognizer's spelling of a name.
                # Allow one substitution outside the last eight words on a
                # long line, but no shorter transcript or weaker ending.
                smoother = (abrupt and check.tail_matches >= alignment.tail_matches
                            and len(check.pairs) >= len(alignment.pairs) - int(len(check.expected) >= 16)
                            and len(check.observed) >= len(alignment.observed)
                            and (not alignment.pairs or
                                 (check.pairs and check.pairs[-1][0] >= alignment.pairs[-1][0]))
                            and not check.missing_tail)
                if ((restored or smoother) and not abrupt_release(retry, rate)
                        and retry.size * 2 + 44 <= MAX_WAVE_BYTES):
                    samples, alignment = retry, check
            except IncompleteSpeech:
                # Keep the already rendered sentence if a retry cannot improve it.
                pass
        cues = word_cues(source, alignment, text)
    if cancelled.is_set():
        raise InterruptedError("ZeroTTS request cancelled")
    audio = encode_wave(samples, rate)
    return (audio, cues) if aligner is not None else audio


def encode_wave(samples, rate):
    import numpy as np

    # The player adds contextual silence after looking up the raw audio cache.
    pcm = np.rint(np.clip(samples, -1, 1) * 32767).astype("<i2")
    result = io.BytesIO()
    with wave.open(result, "wb") as writer:
        writer.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        writer.writeframesraw(pcm.tobytes())
    return result.getvalue()


def load_model(model_dir):
    import onnxruntime as ort
    from zerotts import ZeroTTS

    # The SDK creates separate sessions and does not expose their options.
    # The graphs run in sequence. Bound active waiting between operators so idle
    # graph threads yield without making short, repeated kernels pay every wakeup.
    session_options = ort.SessionOptions
    inference_session = ort.InferenceSession

    with ThreadPoolExecutor(max_workers=3) as loader:
        def stream_session(path, *args, **kwargs):
            # Folio only uses the streaming codec. Load the independent graphs
            # concurrently while the SDK prepares the tokenizer and voices.
            graph = Path(path).name
            if graph == "moss_audio_tokenizer_decode_full.onnx":
                return None
            # The SDK shares its options across graphs. Take a snapshot before
            # setting graph-specific options or giving it to a loader thread.
            defaults = kwargs["sess_options"]
            options = session_options()
            options.graph_optimization_level = defaults.graph_optimization_level
            options.intra_op_num_threads = defaults.intra_op_num_threads
            options.inter_op_num_threads = defaults.inter_op_num_threads
            # Reuse scratch buffers for the fixed-size local step only.
            # Prefix and codec shapes vary across sentences.
            options.enable_cpu_mem_arena = graph == "local_frame_decode.onnx"
            options.add_session_config_entry("session.intra_op.spin_duration_us", "2000")
            kwargs["sess_options"] = options
            return loader.submit(inference_session, path, *args, **kwargs)

        ort.InferenceSession = stream_session
        try:
            threads = (min(4, len(os.sched_getaffinity(0))) if sys.platform == "linux"
                       else min(6, max(1, (os.cpu_count() or 2) // 2)))
            model = ZeroTTS(
                model_dir,
                intra_op_num_threads=threads,
                codec_intra_op_num_threads=min(threads, 4),
                warmup=False,
            )
        finally:
            ort.InferenceSession = inference_session
        model.prefix_step_sess = model.prefix_step_sess.result()
        model.local_frame_decode_sess = model.local_frame_decode_sess.result()
        model.text_encoder_sess = model.text_encoder_sess.result()
        model.codec._decode_step_sess = model.codec._decode_step_sess.result()
    return model


def load_vieneu(mode, model_dir):
    # Turbo resolves its codec in this pack's private, verified Hub snapshot.
    os.environ["HF_HUB_CACHE"] = str(model_dir / "hub")
    from vieneu import Vieneu

    folder = model_dir / "onnx_update" if mode == "v3turbo" else model_dir
    if mode == "v3nano" and sys.platform == "win32":
        import onnxruntime as ort

        # The pinned SDK does not run the estimator until inference.
        # Load it alongside the decoder, keeping the SDK's inference settings.
        create = ort.InferenceSession
        with ThreadPoolExecutor(max_workers=1) as loader:
            def parallel_session(path, *args, **kwargs):
                if Path(path).name == "vector_estimator.onnx":
                    return loader.submit(create, path, *args, **kwargs)
                return create(path, *args, **kwargs)

            ort.InferenceSession = parallel_session
            try:
                model = Vieneu(mode=mode, backend="onnx", device="cpu", onnx_dir=str(folder),
                               backbone_repo=str(model_dir))
            finally:
                ort.InferenceSession = create
            model.engine.s_ve = model.engine.s_ve.result()
            return model
    return Vieneu(mode=mode, backend="onnx", device="cpu", onnx_dir=str(folder),
                  backbone_repo=str(model_dir))


def render_vieneu(model, request, cancelled, aligner):
    import numpy as np
    from vi_alignment import word_cues

    text = request["sentence"]
    rate = model.sample_rate
    chunks = []
    size = 0
    for chunk in model.infer_stream(text, voice=request["voice"]):
        if cancelled.is_set():
            raise InterruptedError("Speech request cancelled")
        samples = np.asarray(chunk, dtype=np.float32).reshape(-1)
        size += samples.size
        if size * 2 + 44 > MAX_WAVE_BYTES:
            raise ValueError("VieNeu sentence exceeds the audio limit")
        if not np.isfinite(samples).all():
            raise ValueError("VieNeu produced invalid samples")
        chunks.append(samples)
    if not chunks or cancelled.is_set():
        raise ValueError("VieNeu did not finish the sentence")
    samples = chunks[0] if len(chunks) == 1 else np.concatenate(chunks)
    audible = np.abs(samples) >= 0.002
    if not audible.any():
        raise ValueError("VieNeu produced no audible samples")
    # Trim before alignment so the word clock starts at the same point as PCM.
    first, end = audible.argmax(), samples.size - audible[::-1].argmax()
    samples = samples[max(0, first - rate * 25 // 1000):end + rate * 45 // 1000]
    audio = encode_wave(samples, rate)
    words = word_cues(request["source"], aligner.analyze(text, samples, rate), text)
    return audio, words


def prefer_playback_qos():
    if sys.platform != "win32":
        return
    import ctypes
    from ctypes import wintypes

    # The child has no window or audio endpoint of its own. Schedule its
    # synthesis for interactive audio even when the parent is out of focus.
    kernel = ctypes.WinDLL("kernel32")
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    set_process_information = kernel.SetProcessInformation
    set_process_information.argtypes = (wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD)
    process_power_throttling = 4
    version, execution_speed = 1, 1
    state = (wintypes.DWORD * 3)(version, execution_speed, 0)
    set_process_information(kernel.GetCurrentProcess(), process_power_throttling,
                            ctypes.byref(state), ctypes.sizeof(state))


def serve(model_dir, imported_voices, wait_for_verification=False, mode="serve"):
    output = sys.stdout.buffer
    sys.stdout = sys.stderr
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["ZEROTTS_VOICES_HOME"] = str(model_dir / "local-presets-disabled")

    def reply(kind, payload=b"", detail=None, words=None):
        header = {"type": kind, "bytes": len(payload), "error": detail, "words": words}
        output.write(json.dumps(header).encode("ascii") + b"\n")
        output.write(payload)
        output.flush()

    try:
        prefer_playback_qos()
        import numpy as np
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from vi_alignment import VietnameseAlignment

        with ThreadPoolExecutor(max_workers=1) as loader:
            alignment = loader.submit(VietnameseAlignment)
            # Only the bundled aligner starts before the parent has checked
            # the installed ZeroTTS assets.
            if wait_for_verification and sys.stdin.buffer.readline(8) != b"load\n":
                return
            if mode != "align":
                model = load_model(model_dir) if mode == "serve" else load_vieneu(mode, model_dir)
            aligner = alignment.result()
        presets = {name: None for name in model.list_voices()} if mode == "serve" else {}
    except Exception as error:
        reply("error", detail=str(error))
        return

    @lru_cache(maxsize=8)
    def imported_voice(name):
        path = imported_voices / name / "voice.npy"
        emb = np.load(path, allow_pickle=False, max_header_size=4096)
        if emb.shape != (1, model.n_voice_queries, model.d_model) or emb.dtype != np.float32:
            raise ValueError("Imported voice is incompatible with this ZeroTTS model")
        return emb

    requests = queue.Queue()
    cancelled = threading.Event()
    threading.Thread(target=read_requests, args=(requests, cancelled), daemon=True).start()
    reply("ready")
    while (request := requests.get()) is not None:
        try:
            if mode == "align":
                from vi_alignment import word_cues
                audio = request["wave"]
                samples = np.frombuffer(audio, dtype="<i2", offset=44).astype(np.float32) / 32768
                text = request["sentence"]
                words = word_cues(request["source"], aligner.analyze(text, samples, 48000), text)
                reply("wave", audio, words=words)
                continue
            if mode != "serve":
                audio, words = render_vieneu(model, request, cancelled, aligner)
                reply("wave", audio, words=words)
                continue
            name = request["voice"]
            if name in presets:
                if presets[name] is None:
                    presets[name] = model.load_voice(name)
                voice = presets[name]
            elif re.fullmatch(r"[a-z]+", name):
                # Per-user additions live outside the read-only bundled model.
                # Resolve on demand so an already running reader sees a new voice.
                from zerotts.voices import load_voice
                voice = load_voice(imported_voices / "voices", name, model.n_voice_queries)
                presets[name] = voice
            elif re.fullmatch(r"custom-[0-9a-f]{64}", name):
                voice = imported_voice(name)
            else:
                raise ValueError("Unknown ZeroTTS preset")
            audio, words = render(
                model, voice, request["sentence"], cancelled, aligner, request["source"],
            )
            reply("wave", audio, words=words)
        except Exception as error:
            reply("error", detail=str(error))


if __name__ == "__main__":
    mode, folder, *arguments = sys.argv[1:]
    if mode == "quantize":
        quantize(Path(folder))
    elif mode == "import-voice":
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from voice_import import run_import

        run_import(Path(folder), *(Path(argument) for argument in arguments))
    elif mode in ("serve", "v3turbo", "v3nano", "align"):
        try:
            serve(Path(folder), Path(arguments[0]), "--verify-pack" in arguments[1:], mode)
        except OSError as error:
            # The parent can close the stdout pipe during a cancelled utterance.
            if error.errno not in (22, 32):
                raise
    else:
        raise ValueError("Unknown ZeroTTS mode")
