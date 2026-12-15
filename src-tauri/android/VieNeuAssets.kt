package io.folio.reader

import org.json.JSONArray
import org.json.JSONObject
import java.io.DataInputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.ZipFile
import kotlin.math.sqrt

// Read only known data members from the verified SDK wheel and NPZ archives.
// No Python or downloaded executable code is needed on Android.
internal object VieNeuAssets {
    fun prepare(root: File, pack: String) {
        val sdk = File(root, "presets.zip")
        val presets = ZipFile(sdk).use { zip ->
            for (name in listOf("LICENSE", "NOTICE")) {
                val entry = zip.getEntry("vieneu-3.8.7.dist-info/licenses/$name")
                zip.getInputStream(entry).use { input ->
                    File(root, "vieneu-$name").outputStream().use { input.copyTo(it) }
                }
            }
            val entry = zip.getEntry("vieneu/assets/voices_v3_${pack.removePrefix("v3")}.json")
            zip.getInputStream(entry).bufferedReader().use {
                JSONObject(it.readText()).getJSONObject("presets")
            }
        }
        if (pack == "v3nano") nano(root, presets) else turbo(root, presets)
        check(sdk.delete())
    }

    // All arrays in the pinned releases are contiguous little-endian float32
    // with a 128-byte NPY v1 header. Stream large tables straight to disk.
    private fun <T> ZipFile.array(name: String, count: Int, read: (DataInputStream) -> T): T {
        val entry = requireNotNull(getEntry("$name.npy"))
        require(entry.size == 128L + count * 4L)
        return DataInputStream(getInputStream(entry)).use { input ->
            val header = ByteArray(128)
            input.readFully(header)
            require(header[6].toInt() == 1 && header[8].toInt() == 118 &&
                String(header, Charsets.US_ASCII).contains("'<f4'"))
            read(input)
        }
    }

    private fun ZipFile.floats(name: String, count: Int) = array(name, count) { input ->
        val buffer = ByteBuffer.allocate(count * 4).order(ByteOrder.LITTLE_ENDIAN)
        input.readFully(buffer.array())
        FloatArray(count).also { buffer.asFloatBuffer().get(it) }
    }

    private fun nano(root: File, presets: JSONObject) {
        ZipFile(File(root, "constants.npz")).use { zip ->
            File(root, "null.f32").outputStream().use { out ->
                zip.array("null_spk", 192) { it.copyTo(out) }
                zip.array("null_style", 50 * 256) { it.copyTo(out) }
            }
        }
        for (name in presets.keys()) {
            val data = ByteBuffer.allocate((192 + 50 * 256) * 4).order(ByteOrder.LITTLE_ENDIAN)
            fun put(row: JSONArray) {
                for (i in 0 until row.length()) data.putFloat(row.getDouble(i).toFloat())
            }
            val voice = presets.getJSONObject(name)
            put(voice.getJSONArray("speaker_emb"))
            val style = voice.getJSONArray("style")
            for (i in 0 until style.length()) put(style.getJSONArray(i))
            check(!data.hasRemaining())
            File(root, "$name.f32").writeBytes(data.array())
        }
    }

    private fun turbo(root: File, presets: JSONObject) {
        val heads = File(root, "vieneu_v3_heads.npz")
        ZipFile(heads).use { zip ->
            for ((name, rows) in listOf("audio_emb" to 16 * 1024, "text_emb" to 419)) {
                zip.array(name, rows * 768) { input ->
                    File(root, "$name.f32").outputStream().use { input.copyTo(it) }
                }
            }
            val weights = zip.floats("xvec_w", 768 * 192)
            val bias = zip.floats("xvec_b", 768)
            val scale = zip.floats("xvec_ln_w", 768)
            val shift = zip.floats("xvec_ln_b", 768)
            val epsilon = zip.floats("xvec_ln_eps", 1)[0]
            for (name in presets.keys()) {
                val voice = presets.getJSONObject(name)
                val speaker = voice.getJSONArray("speaker_emb")
                val x = FloatArray(192) { speaker.getDouble(it).toFloat() }
                // Project the reference speaker once per preset, then apply LayerNorm.
                val projected = FloatArray(768) { i ->
                    var value = bias[i]
                    for (j in x.indices) value += weights[i * 192 + j] * x[j]
                    value
                }
                val mean = projected.average()
                val std = sqrt(projected.sumOf { (it - mean) * (it - mean) } / projected.size + epsilon)
                val anchor = JSONArray()
                for (i in projected.indices) {
                    anchor.put((projected[i] - mean) / std * scale[i] + shift[i])
                }
                val result = JSONObject().put("anchor", anchor).put("codes", voice.getJSONArray("codes"))
                File(root, "$name.json").writeText(result.toString())
            }
        }
        check(heads.delete())
    }
}
