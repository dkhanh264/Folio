package io.folio.reader

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.URL
import java.security.MessageDigest
import javax.net.ssl.HttpsURLConnection

// Paths and URLs come exclusively from the APK's pinned catalog. The webview
// can request only a pack ID. A partially downloaded pack is never selectable.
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
        val previous = File(File(base, pack), legacy.getValue(pack))
        return previous.takeIf { File(it, "revision.txt").isFile }
    }

    fun available() = legacy.keys.filter { installed(it) != null }

    @Synchronized
    fun install(pack: String, progress: (Int) -> Unit) {
        if (installed(pack) != null) return
        val destination = target(pack)
        val stage = File(destination.parentFile, destination.name + ".part")
        check(stage.mkdirs() || stage.isDirectory)
        val manifest = catalog.getJSONObject(pack).getJSONArray("files")
        val files = (0 until manifest.length()).map { manifest.getJSONObject(it) }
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
            asset("LICENSE")
            asset("NOTICE")
        } else {
            asset("phones.json")
            asset("sea-g2p-LICENSE")
            if (pack == "v3turbo") asset("gemm", "projection.onnx")
            VieNeuAssets.prepare(stage, pack)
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
