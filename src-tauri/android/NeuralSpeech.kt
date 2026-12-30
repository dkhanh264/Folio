package io.folio.reader

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.PlaybackParams
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.util.LruCache
import androidx.annotation.Keep
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors

@Keep
internal class NeuralSpeech(private val packs: VoicePacks) {
    private external fun invalidate(): Long
    private external fun release()
    private external fun warm(root: String, id: String)
    private external fun render(root: String, id: String, text: String, generation: Long): ShortArray?

    private var worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var track: AudioTrack? = null
    private var paused = false
    @Volatile private var generation = 0L
    private var prepared: String? = null
    private var playCurrent: (() -> Unit)? = null
    private var tick: Runnable? = null
    private var startedAt = 0L

    // Only the main looper accesses these tables. Raw samples are independent
    // of playback speed. Never keep a book's audio on disk.
    private data class Clip(val id: String, val text: String)
    private val audio = object : LruCache<Clip, ShortArray>(8 * 1024 * 1024) {
        override fun sizeOf(key: Clip, value: ShortArray) = value.size * 2
    }
    private val pending = mutableMapOf<Clip, CompletableFuture<ShortArray>>()
    private val freeModel = Runnable {
        if (!worker.isShutdown) worker.execute { release() }
    }

    private fun pack(id: String) = when {
        id.startsWith("vina:micro:") -> "micro"
        id.startsWith("zerotts:int8:") -> "zero"
        id.startsWith("vieneu:v3nano:") -> "v3nano"
        id.startsWith("vieneu:v3turbo:") -> "v3turbo"
        else -> error("Invalid voice")
    }

    private fun submit(id: String, text: String): CompletableFuture<ShortArray> {
        val key = Clip(id, text)
        audio.get(key)?.let { return CompletableFuture.completedFuture(it) }
        pending[key]?.let { return it }
        val token = generation
        val task = CompletableFuture.supplyAsync({
            check(token == generation)
            val root = packs.forSpeech(pack(id))
            checkNotNull(render(root.absolutePath, id, text, token))
        }, worker)
        pending[key] = task
        task.whenComplete { pcm, error ->
            main.post {
                if (pending[key] !== task) return@post
                pending.remove(key)
                if (token == generation && error == null) audio.put(key, pcm)
            }
        }
        return task
    }

    fun prepare(session: String, id: String, chunks: List<String>) {
        if (chunks.isEmpty()) {
            if (prepared != null || worker.isShutdown) return
            val token = generation
            worker.execute {
                if (generation == token) {
                    try {
                        val root = packs.forSpeech(pack(id))
                        if (generation == token) warm(root.absolutePath, id)
                    } catch (error: Exception) {
                        // Normal playback can retry a failed warm-up.
                        Log.w("FolioSpeech", "Voice preload unavailable", error)
                    }
                }
            }
            main.removeCallbacks(freeModel)
            main.postDelayed(freeModel, 60000)
            return
        }
        if (prepared == session) return
        reset()
        prepared = session
        chunks.forEach { submit(id, it) }
        // Retain the two small clips even when the user reads silently for
        // long enough that the model itself should be evicted.
        main.postDelayed(freeModel, 60000)
    }

    fun cancelPreparation(session: String) {
        if (prepared == session) stop()
    }

    fun begin(session: String) {
        startedAt = SystemClock.elapsedRealtime()
        if (prepared != session) reset()
        // A foreground request for the prepared run adopts in-flight renders.
        // submit() also verifies the actual voice and text before reusing PCM.
        main.removeCallbacks(freeModel)
        prepared = null
        paused = false
    }

    fun pause() {
        paused = true
        tick?.let { main.removeCallbacks(it) }
        track?.pause()
    }

    fun resume() {
        paused = false
        playCurrent?.invoke()
    }

    private fun reset() {
        if (worker.isShutdown) worker = Executors.newSingleThreadExecutor()
        generation = invalidate()
        prepared = null
        main.removeCallbacksAndMessages(null)
        playCurrent = null
        tick = null
        pending.clear()
        track?.release()
        track = null
    }

    fun stop() {
        reset()
        main.postDelayed(freeModel, 45000)
    }

    fun background() {
        if (prepared != null) reset()
        main.removeCallbacks(freeModel)
        freeModel.run()
    }

    fun close() {
        reset()
        audio.evictAll()
        freeModel.run()
        worker.shutdown()
    }

    fun play(
        id: String, chunks: List<String>, rate: Float, pauseMs: Int, delivery: String,
        started: () -> Unit, progress: (Float) -> Unit, done: (Boolean) -> Unit
    ) {
        val token = generation
        val model = pack(id)
        val hz = if (model == "v3nano") 24000 else 48000
        val current = submit(id, chunks.first())
        val ready = current.isDone
        chunks.drop(1).forEach { submit(id, it) }
        current.whenComplete { pcm, error ->
            main.post {
                if (generation != token) return@post
                if (error != null) {
                    Log.e("FolioSpeech", "Synthesis failed for $model", error)
                    done(false)
                    return@post
                }
                try {
                    // Keep the cached samples and highlighting clock independent of
                    // paragraph context. Count silence already supplied by the voice.
                    val pause = hz * pauseMs.coerceIn(0, 800) / 1000
                    var quiet = 0
                    while (quiet < minOf(pause, pcm.size) &&
                        kotlin.math.abs(pcm[pcm.lastIndex - quiet].toInt()) < 66) quiet++
                    val frames = pcm.size + pause - quiet
                    val speed = (rate * when (delivery) {
                        "soft" -> 0.96f
                        "strong" -> 1.035f
                        "reply" -> 0.974f
                        else -> 1f
                    }).coerceIn(0.5f, 3f)
                    // Follow voiced time, not wall time, through mid-sentence
                    // silences. Sample each 10 ms window at 4 kHz.
                    val window = hz / 100
                    val speech = IntArray((pcm.size + window - 1) / window + 1)
                    for (i in 1..speech.lastIndex) {
                        val active = ((i - 1) * window until minOf(i * window, pcm.size) step hz / 4000)
                            .any { kotlin.math.abs(pcm[it].toInt()) >= 120 }
                        speech[i] = speech[i - 1] + if (active) 1 else 0
                    }
                    val output = AudioTrack.Builder()
                        .setAudioAttributes(AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                        .setAudioFormat(AudioFormat.Builder().setSampleRate(hz)
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                        .setTransferMode(AudioTrack.MODE_STATIC)
                        .setBufferSizeInBytes(frames * 2)
                        .build()
                    track = output
                    if (delivery == "soft") output.setVolume(0.82f)
                    val samples = if (frames == pcm.size) pcm else pcm.copyOf(frames)
                    check(output.write(samples, 0, frames) == frames)
                    var first = true
                    val clock = object : Runnable {
                        override fun run() {
                            if (track !== output || paused) return
                            val head = output.playbackHeadPosition
                            if (head >= frames) {
                                playCurrent = null
                                tick = null
                                track = null
                                output.release()
                                done(true)
                            } else {
                                if (head < pcm.size) {
                                    val fraction = if (speech.last() == 0) head.toFloat() / pcm.size
                                        else speech[head / window].toFloat() / speech.last()
                                    progress(fraction)
                                }
                                val remaining = (frames - head) * 1000L / (hz * speed)
                                main.postDelayed(this, remaining.toLong().coerceIn(8L, 24L))
                            }
                        }
                    }
                    tick = clock
                    // Keep the exact AudioTrack and its playback head across
                    // pauses. A render completing while paused stays silent.
                    playCurrent = {
                        try {
                            if (first && speed != 1f) {
                                output.playbackParams = PlaybackParams().setSpeed(speed).setPitch(1f)
                            }
                            output.play()
                            if (first) {
                                first = false
                                if (BuildConfig.DEBUG && startedAt != 0L) {
                                    Log.d("FolioSpeech", "$model ready=$ready startMs=${SystemClock.elapsedRealtime() - startedAt}")
                                    startedAt = 0
                                }
                                started()
                            } else if (BuildConfig.DEBUG) {
                                Log.d("FolioSpeech", "$model resumed frame=${output.playbackHeadPosition}")
                            }
                            clock.run()
                        } catch (failure: Exception) {
                            Log.e("FolioSpeech", "Playback failed", failure)
                            done(false)
                        }
                    }
                    if (!paused) playCurrent?.invoke()
                } catch (failure: Exception) {
                    Log.e("FolioSpeech", "Audio setup failed", failure)
                    done(false)
                }
            }
        }
    }
}
