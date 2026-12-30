package io.folio.reader

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.view.View
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import org.json.JSONObject
import java.util.ArrayDeque
import java.util.Locale
import java.util.concurrent.Executors

@InvokeArg
class PackArgs {
    lateinit var pack: String
    lateinit var voiceId: String
    var onProgress: Channel? = null
}

@InvokeArg
class StartArgs {
    lateinit var session: String
    var title: String? = null
    lateinit var events: Channel
    lateinit var options: JSONObject
    lateinit var batch: JSONObject
}

private fun Voice.describe(available: List<Voice>): Map<String, String> {
    val variants = available.filter { it.locale == locale }.sortedBy { it.name }
    val suffix = if (variants.size > 1) " " + (variants.indexOfFirst { it.name == name } + 1) else ""
    return mapOf(
        "id" to "android:$name",
        "language" to locale.toLanguageTag(),
        "name" to locale.displayName + suffix
    )
}

private class Reading(val args: StartArgs, val voice: Map<String, String>, val neural: Boolean) {
    var playback: NarrationService.Playback? = null
    val queue = ArrayDeque<JSONObject>()
    var complete = false
    var paused = false
    var offset = 0
    var wordStart = 0
    var utterance: String? = null
    var awaitingBatch = false
    var opening = true

    fun event(type: String, vararg fields: Pair<String, Any>) {
        args.events.sendObject(mapOf("type" to type, *fields))
    }

    fun append(batch: JSONObject) {
        val sentences = batch.getJSONArray("sentences")
        for (i in 0 until sentences.length()) queue.add(sentences.getJSONObject(i))
        complete = batch.getBoolean("complete")
        awaitingBatch = false
    }
}

@TauriPlugin
class FolioPlugin(host: Activity) : Plugin(host) {
    private val context = host.applicationContext
    private var io = Executors.newSingleThreadExecutor()
    private val packs = VoicePacks(context)
    private val neural = NeuralSpeech(packs)
    private val writtenWord = Regex(
        """(?i)\b(?:n\.\s*x\.\s*b|(?:pgs|gs)\.\s*ts|tp\.\s*hcm)\b|[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:[.,:/-]\d+)*%?"""
    )
    private val main = Handler(Looper.getMainLooper())
    private val waiting = mutableListOf<(TextToSpeech?) -> Unit>()
    private var engine: TextToSpeech? = null
    private var initialized = false
    private var reading: Reading? = null
    private var background = false
    private var serial = 0L
    private val timer = Runnable { finish() }

    // Tauri keeps the plugin when Android recreates the activity. Bind the
    // insets to the current window and renew the workers after destruction.
    override fun onResume(activity: AppCompatActivity) {
        background = false
        if (io.isShutdown) io = Executors.newSingleThreadExecutor()
        applyInsets(activity)
    }

    override fun load(webView: WebView) {
        (webView.context as? Activity)?.let { applyInsets(it) }
    }

    private fun applyInsets(host: Activity) {
        // Keep toolbars and editors clear of system UI even on WebView versions
        // that don't expose Android window insets as CSS safe-area variables.
        host.runOnUiThread {
            val content = host.findViewById<View>(android.R.id.content)
            ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
                val types = WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
                val safe = insets.getInsets(types)
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
                WindowInsetsCompat.CONSUMED
            }
            ViewCompat.requestApplyInsets(content)
        }
    }

    @Command
    fun pickDriveEpubs(invoke: Invoke) {
        if (invoke.getArgs().optBoolean("openApp")) {
            try {
                val launch = context.packageManager.getLaunchIntentForPackage("com.google.android.apps.docs")
                    ?: throw IllegalStateException("Drive unavailable")
                context.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                invoke.resolveObject(emptyList<String>())
            } catch (_: Exception) {
                invoke.reject("Cannot open Google Drive")
            }
            return
        }
        val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
            setPackage("com.google.android.apps.docs")
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_MIME_TYPES, arrayOf(
                "application/epub+zip", "application/octet-stream", "application/zip"
            ))
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        try {
            if (intent.resolveActivity(context.packageManager) == null) {
                invoke.reject("Google Drive unavailable")
                return
            }
            startActivityForResult(invoke, intent, "driveResult")
        } catch (_: Exception) {
            invoke.reject("Cannot open Google Drive")
        }
    }

    @ActivityCallback
    fun driveResult(invoke: Invoke, result: ActivityResult) {
        if (result.resultCode == Activity.RESULT_CANCELED) {
            invoke.resolveObject(emptyList<String>())
            return
        }
        val uris = linkedSetOf<Uri>()
        val data = result.data
        data?.clipData?.let { clip ->
            for (index in 0 until clip.itemCount) clip.getItemAt(index).uri?.let { uris.add(it) }
        }
        data?.data?.let { uris.add(it) }
        if (result.resultCode != Activity.RESULT_OK || uris.isEmpty() || uris.any { it.scheme != "content" }) {
            invoke.reject("Invalid Drive selection")
            return
        }
        invoke.resolveObject(uris.map { it.toString() })
    }

    @Command
    fun displayName(invoke: Invoke) {
        val uri = Uri.parse(invoke.getArgs().getString("uri"))
        io.execute {
            val name = runCatching {
                require(uri.scheme == "content")
                context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                    ?.use { if (it.moveToFirst()) it.getString(0) else null }
            }.getOrNull()
            invoke.resolveObject(name.orEmpty().substringAfterLast('/'))
        }
    }

    // Serialize engine initialization, commands and binder callbacks on one thread.
    private fun withEngine(invoke: Invoke, unavailable: () -> Unit = {
        invoke.reject("Android speech unavailable")
    }, action: (TextToSpeech) -> Unit) {
        main.post {
            val run: (TextToSpeech?) -> Unit = { tts ->
                if (tts == null) unavailable()
                else try {
                    action(tts)
                } catch (e: Exception) {
                    invoke.reject(e.message ?: "Android speech failed")
                }
            }
            if (initialized) run(engine)
            else {
                waiting.add(run)
                if (engine == null) {
                    engine = TextToSpeech(context) { status ->
                        main.post {
                            if (status == TextToSpeech.SUCCESS) {
                                initialized = true
                                engine?.setOnUtteranceProgressListener(listener)
                            } else {
                                engine?.shutdown()
                                engine = null
                            }
                            waiting.forEach { it(engine) }
                            waiting.clear()
                        }
                    }
                }
            }
        }
    }

    private fun offline(tts: TextToSpeech) = tts.voices.orEmpty()
        .filter { !it.isNetworkConnectionRequired && TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty() }
        .sortedWith(compareBy({ it.locale.language != "vi" }, { it.locale.language != Locale.getDefault().language }, { it.name }))

    @Command
    fun importDirectory(invoke: Invoke) {
        io.execute {
            try { invoke.resolveObject(packs.importedRoot().absolutePath) }
            catch (error: Exception) { invoke.reject("Voice storage unavailable") }
        }
    }

    @Command
    fun voices(invoke: Invoke) {
        val ids = invoke.getArgs().getJSONArray("ids")
        val sizes = (0 until ids.length()).map { ids.getString(it) }.associateWith { packs.requiredBytes(it) }
        fun resolve(system: List<Voice>) = invoke.resolveObject(mapOf(
            "installed" to sizes.filterValues { it < 0 }.keys.toList(),
            "sizes" to sizes.filterValues { it >= 0 }, "system" to packs.customVoices() + system.map { it.describe(system) }
        ))
        withEngine(invoke, { resolve(emptyList()) }) { resolve(offline(it)) }
    }

    @Command
    fun downloadPack(invoke: Invoke) {
        val args = invoke.parseArgs(PackArgs::class.java)
        io.execute {
            try {
                packs.install(args.pack, args.voiceId) { args.onProgress?.sendObject(it) }
                invoke.resolve()
            } catch (error: Exception) {
                android.util.Log.e("FolioSpeech", "Cannot install ${args.pack}", error)
                invoke.reject("Voice pack download failed")
            }
        }
    }

    @Command
    fun prepare(invoke: Invoke) {
        val args = invoke.getArgs()
        val sentences = args.getJSONObject("batch").getJSONArray("sentences")
        val texts = (0 until sentences.length()).asSequence().map { sentences.getJSONObject(it).getString("text") }
        main.post {
            if (!background && reading == null) {
                neural.prepare(args.getString("session"), args.getString("voiceId"), chunks(texts, 0, true, 2))
            }
            // A tap during synthesis can promote the in-flight render.
            invoke.resolve()
        }
    }

    @Command
    fun start(invoke: Invoke) {
        val args = invoke.parseArgs(StartArgs::class.java)
        val selectedId = args.options.optString("voiceId")
        val preset = invoke.getArgs().optJSONObject("preset") ?: if (selectedId.startsWith("zerotts:int8:custom-")) {
            val voice = packs.customVoices().find { it["id"] == selectedId }
            if (voice == null) {
                invoke.reject("Voice unavailable")
                return
            }
            JSONObject(voice)
        } else null
        if (preset != null) {
            val voice = listOf("id", "name", "language").associateWith { preset.getString(it) }
            main.post {
                finish()
                neural.begin(args.session)
                begin(invoke, Reading(args, voice, true))
            }
            return
        }
        withEngine(invoke) { tts ->
            val voices = offline(tts)
            val selected = voices.find { "android:${it.name}" == args.options.optString("voiceId") }
                ?: voices.firstOrNull() ?: error("No offline voice installed")
            finish()
            check(tts.setVoice(selected) == TextToSpeech.SUCCESS)
            check(tts.setSpeechRate(args.options.getDouble("rate").toFloat()) == TextToSpeech.SUCCESS)
            begin(invoke, Reading(args, selected.describe(voices), false))
        }
    }

    private fun begin(invoke: Invoke, run: Reading) {
        val args = run.args
        run.append(args.batch)
        // Narrator.start automatically sends the next batch after the start
        // acknowledgement. Don't also request it for the short opening batch.
        run.awaitingBatch = !run.complete
        reading = run
        val title = args.title
        if (!title.isNullOrBlank()) {
            val playback = NarrationService.Playback(
                title, run.voice.getValue("name"),
                pause = { if (reading === run) pause(run) },
                resume = { if (reading === run) resume(run) },
                stop = { if (reading === run) finish() }
            )
            run.playback = playback
            if (!playback.start(context)) {
                finish(true)
                invoke.reject("Cannot start audio playback")
                return
            }
        }
        val minutes = args.options.optInt("stopAfterMinutes")
        if (minutes > 0) main.postDelayed(timer, minutes * 60000L)
        invoke.resolve()
        speak(run)
    }

    @Command
    fun enqueue(invoke: Invoke) {
        val args = invoke.getArgs()
        main.post {
            val run = reading
            if (run != null && args.getString("session") == run.args.session) {
                run.append(args.getJSONObject("batch"))
                speak(run)
            }
            invoke.resolve()
        }
    }

    @Command
    fun control(invoke: Invoke) {
        val args = invoke.getArgs()
        main.post {
            val run = reading
            if (run == null) neural.cancelPreparation(args.getString("session"))
            if (run != null && args.getString("session") == run.args.session) {
                when (args.getString("control")) {
                    "pause" -> pause(run)
                    "resume" -> resume(run)
                    "cancel", "stop" -> finish()
                }
            }
            invoke.resolve()
        }
    }

    private fun finish(failed: Boolean = false) {
        val run = reading ?: return
        reading = null
        run.playback?.close(context)
        main.removeCallbacks(timer)
        if (run.neural) neural.stop() else engine?.stop()
        if (failed) run.event("error", "code" to "speechFailed") else run.event("ended")
    }

    private fun pause(run: Reading) {
        if (run.paused) return
        run.paused = true
        run.playback?.setPaused(true)
        if (run.neural) neural.pause() else {
            run.utterance = null
            engine?.stop()
            run.offset = run.wordStart
        }
        run.event("paused")
    }

    private fun resume(run: Reading) {
        if (!run.paused || run.playback?.setPaused(false) == false) return
        run.paused = false
        run.event("resumed")
        if (run.neural) neural.resume()
        if (reading === run) speak(run)
    }

    private fun speak(run: Reading) {
        if (run.paused || run.utterance != null) return
        if (run.queue.size <= 4 && !run.complete && !run.awaitingBatch) {
            run.awaitingBatch = true
            run.event("queueLow")
        }
        val sentence = run.queue.peek()
        if (sentence == null) {
            if (run.complete) finish()
            return
        }
        val text = sentence.getString("text")
        val start = run.offset
        run.utterance = (++serial).toString()
        if (run.neural) {
            val upcoming = chunks(run.queue.asSequence().map { it.getString("text") }, start, run.opening, 3)
            if (text.isEmpty() || upcoming.isEmpty()) {
                finish(true)
                return
            }
            run.opening = false
            val chunk = upcoming.first()
            chunkEnd = start + chunk.length
            val id = sentence.getString("id")
            val words = writtenWord.findAll(chunk).toList()
            // Android doesn't ship the recognizer. Allocate more speaking time
            // to multi-syllable expansions and exclude punctuation from ranges.
            var total = 0
            val ends = words.map { match ->
                val token = match.value.uppercase(Locale.ROOT).replace(".", "").replace(" ", "")
                total += when (token) {
                    "NXB", "PGS", "HCM" -> 3
                    "GS", "TS", "THS", "BS", "TP", "ĐH" -> 2
                    "PGSTS", "TPHCM" -> 5
                    "GSTS", "ĐHQG", "UBND", "THPT", "THCS", "HĐND", "TNHH" -> 4
                    else -> if (token.first().isDigit()) token.count { it.isDigit() }.coerceIn(1, 12) else 1
                }
                total
            }
            val pauseMs = when {
                chunkEnd == text.length -> sentence.optInt("pauseMs", 130)
                chunk.trimEnd().lastOrNull() in listOf(',', ';', ':', '—', '–') -> 120
                else -> 45
            }
            var previous = -1
            neural.play(run.voice.getValue("id"), upcoming, run.args.options.getDouble("rate").toFloat(),
                pauseMs = pauseMs, delivery = sentence.optString("delivery"),
                started = { run.event("sentenceStarted", "id" to id, "voice" to run.voice) },
                progress = { fraction ->
                    val index = ends.indexOfFirst { it > fraction * total }
                    if (index != previous && index in words.indices) {
                        previous = index
                        val word = words[index].range
                        run.event("wordBoundary", "id" to id, "start" to start + word.first, "end" to start + word.last + 1)
                    }
                },
                done = { if (it) advance(run) else finish(true) })
            return
        }
        var end = minOf(text.length, start + TextToSpeech.getMaxSpeechInputLength() - 1)
        if (end < text.length && text[end].isLowSurrogate()) end--
        chunkEnd = end
        if (engine?.speak(text.substring(start, end), TextToSpeech.QUEUE_FLUSH, null, run.utterance) != TextToSpeech.SUCCESS) {
            finish(true)
        }
    }

    // Speculative and foreground speech must agree on every chunk boundary.
    // A shorter opening clause helps when the reader taps before preparation.
    private fun chunks(texts: Sequence<String>, offset: Int, opening: Boolean, limit: Int): List<String> {
        val result = ArrayList<String>(limit)
        var start = offset
        for (text in texts) {
            while (start < text.length) {
                val short = opening && result.isEmpty() && text.length - start > 76
                var end = minOf(text.length, start + if (short) 64 else 112)
                if (end < text.length) {
                    val minimum = if (short) 28 else 55
                    val clause = (end - 1 downTo start + minimum).firstOrNull {
                        text[it] == ' ' && text[it - 1] in ",;:!?—–…"
                    }
                    val space = clause ?: text.lastIndexOf(' ', end - 1)
                    if (space > start) end = space + 1
                    if (text[end].isLowSurrogate()) end--
                }
                result.add(text.substring(start, end))
                if (result.size == limit) return result
                start = end
            }
            start = 0
        }
        return result
    }

    private fun advance(run: Reading) {
        run.utterance = null
        if (chunkEnd == run.queue.first.getString("text").length) {
            run.queue.removeFirst()
            run.offset = 0
        } else run.offset = chunkEnd
        run.wordStart = run.offset
        speak(run)
    }

    // Some engines deliver a late callback after stop(). Match the exact chunk.
    private var chunkEnd = 0
    private fun callback(id: String, action: (Reading, String) -> Unit) {
        main.post {
            val run = reading ?: return@post
            if (run.utterance == id) action(run, run.queue.first.getString("id"))
        }
    }

    private val listener = object : UtteranceProgressListener() {
        override fun onStart(id: String) = callback(id) { run, sentence ->
            run.event("sentenceStarted", "id" to sentence, "voice" to run.voice)
        }

        override fun onRangeStart(id: String, start: Int, end: Int, frame: Int) = callback(id) { run, sentence ->
            if (start >= 0 && end > start && end <= chunkEnd - run.offset) {
                run.wordStart = run.offset + start
                run.event("wordBoundary", "id" to sentence, "start" to run.wordStart, "end" to run.offset + end)
            }
        }

        override fun onDone(id: String) = callback(id) { run, _ -> advance(run) }

        @Deprecated("Android callback")
        override fun onError(id: String) = callback(id) { _, _ -> finish(true) }
    }

    override fun onStop(activity: AppCompatActivity) {
        background = true
        // Keep the active neural worker and AudioTrack alive for book playback.
        if (reading?.playback == null) {
            if (reading != null) finish()
            neural.background()
        }
    }

    override fun onDestroy(activity: AppCompatActivity) {
        finish()
        engine?.shutdown()
        engine = null
        initialized = false
        waiting.forEach { it(null) }
        waiting.clear()
        io.shutdown()
        neural.close()
    }
}
