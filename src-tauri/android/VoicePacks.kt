package io.folio.reader

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.URL
import java.security.MessageDigest
import javax.net.ssl.HttpsURLConnection

// Paths and URLs come from the APK's pinned catalog. Rust passes a validated
// speaker ID. A partially downloaded voice is never selectable.
internal class VoicePacks(private val context: Context) {
    private val base = File(context.noBackupFilesDir, "voices")
    private val catalog by lazy {
        context.assets.open("speech/catalog.json").bufferedReader().use { JSONObject(it.readText()) }
    }

    // The original all-in-one APK published these directories atomically.
    private val legacy = mapOf(
        "zero" to "31570f629e5f59732a427cb01d0171cb3854e118454efbb2dd44807a809a75c4",
        "v3nano" to "529365b87e19e1749eea552743fdaf0eb0c599f619730178cae517b86af72503",
        "v3turbo" to "55859a7906e2c13c38204428ae282c9acf8e5ea1b44e827b3f11f50d084c322e"
    )

    private fun target(pack: String) = File(File(base, pack), catalog.getJSONObject(pack).getString("revision"))

    fun installed(pack: String): File? {
        val current = target(pack)
        if (current.isDirectory) return current
        val previous = File(File(base, pack), legacy[pack] ?: return null)
        return previous.takeIf { File(it, "revision.txt").isFile }
    }

    // Only Micro ships in the APK. Extract once on the synthesis worker.
    @Synchronized
    fun forSpeech(pack: String): File {
        installed(pack)?.let { return it }
        check(pack == "micro") { "Voice pack is not installed" }
        val dest = target(pack)
        val root = File(dest.parentFile, dest.name + ".bundled")
        for (entry in files(pack, "", false)) {
            val path = entry.getString("path")
            val output = File(root, path)
            output.parentFile!!.mkdirs()
            val copy = File(output.parentFile, output.name + ".copy")
            val hash = MessageDigest.getInstance("SHA-256")
            context.assets.open("speech/$pack/$path").use { source ->
                java.security.DigestInputStream(source, hash).use { input ->
                    copy.outputStream().use { input.copyTo(it, 128 * 1024) }
                }
            }
            check(copy.length() == entry.getLong("bytes"))
            val expected = entry.getString("sha256").chunked(2).map { it.toInt(16).toByte() }.toByteArray()
            check(MessageDigest.isEqual(hash.digest(), expected))
            check(copy.renameTo(output))
        }
        check(root.renameTo(dest))
        return dest
    }

    fun importedRoot() = File(forSpeech("zero"), "imported")

    fun customVoices(): List<Map<String, String>> {
        val root = installed("zero") ?: return emptyList()
        return File(root, "imported").listFiles().orEmpty().mapNotNull { folder ->
            if (!folder.name.matches(Regex("custom-[0-9a-f]{64}")) || !File(folder, "voice.npy").isFile) return@mapNotNull null
            runCatching {
                val meta = JSONObject(File(folder, "meta.json").readText())
                mapOf("id" to "zerotts:int8:${folder.name}", "name" to meta.getString("name"),
                    "language" to meta.getString("language"))
            }.getOrNull()
        }
    }

    private fun files(pack: String, key: String, ready: Boolean): List<JSONObject> {
        val manifest = catalog.getJSONObject(pack).getJSONArray("files")
        return (0 until manifest.length()).map { manifest.getJSONObject(it) }.filter {
            val path = it.getString("path")
            if (path.startsWith("voices/")) path == "voices/$key/voice.npz" else !ready
        }
    }

    fun requiredBytes(id: String): Long {
        val pack = if (id.startsWith("zerotts:")) "zero" else id.split(':')[1]
        val key = id.substringAfterLast(':')
        val root = installed(pack)
        if (pack == "micro") return -1
        if (root != null) {
            if (pack == "zero" && File(root, "voices/$key/voice.npz").isFile) return -1
            if (pack != "zero" && (!File(root, "selected").exists() || File(root, "selected/$key").isFile)) return -1
        }
        return files(pack, key, root != null).sumOf { it.getLong("bytes") }
    }

    private val downloadLock = Any()

    fun install(pack: String, id: String, progress: (Int) -> Unit) = synchronized(downloadLock) {
        val key = id.substringAfterLast(':')
        require(key.isNotBlank() && key != "." && key != ".." && '/' !in key && '\\' !in key)
        if (requiredBytes(id) < 0) return
        val ready = installed(pack)
        val files = files(pack, key, ready != null)
        if (ready != null) {
            if (pack == "zero") {
                val entry = files.single()
                val output = File(ready, entry.getString("path"))
                output.parentFile!!.mkdirs()
                val partial = File(output.parentFile, "voice.npz.part")
                fetch(entry, partial) { progress((it * 99 / entry.getLong("bytes")).toInt()) }
                check(partial.renameTo(output))
            } else {
                File(ready, "selected/$key").createNewFile()
            }
            progress(100)
            return
        }
        val destination = target(pack)
        val stage = File(destination.parentFile, destination.name + ".part")
        check(stage.mkdirs() || stage.isDirectory)
        val total = files.sumOf { it.getLong("bytes") }
        var completed = 0L
        var previous = -1
        fun report(bytes: Long) {
            val percent = ((completed + bytes) * 100 / total).toInt().coerceAtMost(99)
            if (percent != previous) {
                previous = percent
                progress(percent)
            }
        }
        for (entry in files) {
            val output = File(stage, entry.getString("path"))
            output.parentFile!!.mkdirs()
            fetch(entry, output, ::report)
            completed += entry.getLong("bytes")
        }
        fun asset(name: String, path: String = name) {
            context.assets.open("speech/$name").use { input ->
                File(stage, path).outputStream().use { input.copyTo(it) }
            }
        }
        asset("MOSS-Apache-2.0.txt")
        if (pack == "zero") {
            // A failed earlier request for a different preset must not publish
            // an incomplete file when the shared model becomes available.
            File(stage, "voices").listFiles()?.filter { it.name != key }?.forEach {
                File(it, "voice.npz").takeIf { f -> f.exists() }?.let { f -> check(f.delete()) }
            }
            asset("LICENSE")
            asset("NOTICE")
        } else {
            asset("phones.json")
            asset("sea-g2p-LICENSE")
            if (pack == "v3turbo") asset("gemm", "projection.onnx")
            VieNeuAssets.prepare(stage, pack)
            File(stage, "selected").mkdirs()
            File(stage, "selected/$key").createNewFile()
        }
        check(stage.renameTo(destination))
        progress(100)
    }

    private fun fetch(entry: JSONObject, file: File, progress: (Long) -> Unit) {
        val size = entry.getLong("bytes")
        val expected = entry.getString("sha256").chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        val url = URL(entry.getString("url"))
        val buffer = ByteArray(128 * 1024)
        repeat(3) { attempt ->
            try {
                var offset = file.length()
                if (offset > size) {
                    check(file.delete())
                    offset = 0
                }
                val digest = MessageDigest.getInstance("SHA-256")
                if (offset > 0) {
                    file.inputStream().use { input ->
                        while (true) {
                            val count = input.read(buffer)
                            if (count < 0) break
                            digest.update(buffer, 0, count)
                        }
                    }
                }
                progress(offset)
                if (offset < size) {
                    val conn = url.openConnection() as HttpsURLConnection
                    try {
                        conn.connectTimeout = 20000
                        conn.readTimeout = 60000
                        conn.useCaches = false
                        conn.setRequestProperty("Accept-Encoding", "identity")
                        if (offset > 0) conn.setRequestProperty("Range", "bytes=$offset-")
                        when (val status = conn.responseCode) {
                            200 -> {
                                digest.reset()
                                offset = 0
                            }
                            206 -> if (conn.getHeaderField("Content-Range")?.startsWith("bytes $offset-") != true)
                                throw IOException("Invalid download range")
                            else -> throw IOException("HTTP $status for ${file.name}")
                        }
                        conn.inputStream.use { input ->
                            FileOutputStream(file, offset > 0).use { stream ->
                                while (true) {
                                    val count = input.read(buffer)
                                    if (count < 0) break
                                    offset += count
                                    if (offset > size) throw IOException("Oversized ${file.name}")
                                    stream.write(buffer, 0, count)
                                    digest.update(buffer, 0, count)
                                    progress(offset)
                                }
                            }
                        }
                    } finally {
                        conn.disconnect()
                    }
                }
                if (offset != size) throw IOException("Incomplete ${file.name}")
                if (!MessageDigest.isEqual(digest.digest(), expected)) {
                    check(file.delete())
                    throw IOException("Checksum mismatch for ${file.name}")
                }
                return
            } catch (error: IOException) {
                if (attempt == 2) throw error
                Thread.sleep(1000L * (attempt + 1))
            }
        }
    }
}
