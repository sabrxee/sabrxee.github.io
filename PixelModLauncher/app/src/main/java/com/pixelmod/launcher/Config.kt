package com.pixelmod.launcher

import android.content.Context
import android.os.Environment
import android.os.FileObserver
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

val SCROLL_EFFECTS = listOf("smooth", "slide", "cube", "stack", "wheel", "tilt", "zoom", "flip")
val LIST_EFFECTS = listOf("smooth", "none", "fade", "flip", "bounce", "color", "permanent color",
    "glitch", "rotate", "zoom", "drop", "stretch", "slide", "grid")
val HUD_STYLES = listOf("card", "compact", "hidden")

data class Config(
    val animationSpeed: Float = 1f,
    val accent: String = "#EDEDED",
    val particles: Boolean = false,
    val particleTrails: Boolean = false,
    val particleCount: Int = 18,
    val hudStyle: String = "card",
    val scrollEffect: String = "smooth",
    val columns: Int = 4,
    val video: String = "",
    val listEffect: String = "smooth",
    val iconSize: Int = 56,
    val labels: Boolean = true,
    val clock24: Boolean = false,
    val dim: Float = 0.3f,
    val haptics: Boolean = true,
    val pill: Boolean = true,
    val today: Boolean = true,
)

data class Mod(val id: String, val name: String, val description: String, val settings: JSONObject, val builtIn: Boolean)

/** Applies the keys present in [j] on top of [base]. Unknown or bad values keep the base value. */
fun merge(base: Config, j: JSONObject): Config {
    fun number(k: String, d: Float, min: Float, max: Float): Float {
        val v = j.optDouble(k, d.toDouble()).toFloat()
        return if (v.isNaN()) d else v.coerceIn(min, max)
    }
    val accent = j.optString("accent", base.accent)
    return Config(
        animationSpeed = number("animationSpeed", base.animationSpeed, 0.25f, 3f),
        accent = if (Regex("#[0-9a-fA-F]{6}").matches(accent)) accent else base.accent,
        particles = j.optBoolean("particles", base.particles),
        particleTrails = j.optBoolean("particleTrails", base.particleTrails),
        particleCount = number("particleCount", base.particleCount.toFloat(), 4f, 60f).toInt(),
        hudStyle = j.optString("hudStyle", base.hudStyle).takeIf { it in HUD_STYLES } ?: base.hudStyle,
        scrollEffect = j.optString("scrollEffect", base.scrollEffect).takeIf { it in SCROLL_EFFECTS } ?: base.scrollEffect,
        columns = number("columns", base.columns.toFloat(), 3f, 6f).toInt(),
        video = j.optString("video", base.video),
        iconSize = number("iconSize", base.iconSize.toFloat(), 40f, 68f).toInt(),
        labels = j.optBoolean("labels", base.labels),
        clock24 = j.optBoolean("clock24", base.clock24),
        dim = number("dim", base.dim, 0f, 0.8f),
        haptics = j.optBoolean("haptics", base.haptics),
        pill = j.optBoolean("pill", base.pill),
        today = j.optBoolean("today", base.today),
        listEffect = j.optString("listEffect", base.listEffect).takeIf { it in LIST_EFFECTS } ?: base.listEffect,
    )
}

fun Config.toJson(enabled: List<String>): JSONObject = JSONObject()
    .put("animationSpeed", animationSpeed.toDouble()).put("accent", accent)
    .put("particles", particles).put("particleTrails", particleTrails).put("particleCount", particleCount)
    .put("hudStyle", hudStyle).put("scrollEffect", scrollEffect).put("columns", columns)
    .put("video", video).put("iconSize", iconSize).put("labels", labels).put("clock24", clock24)
    .put("dim", dim.toDouble()).put("haptics", haptics).put("pill", pill).put("today", today).put("listEffect", listEffect).put("enabledMods", JSONArray(enabled))

private fun builtIn(id: String, name: String, description: String, vararg values: Pair<String, Any>) =
    Mod(id, name, description, JSONObject(values.toMap()), true)

private val BUILT_IN = LIST_EFFECTS.filter { it !in listOf("smooth", "none", "grid") }.map { e ->
    val name = e.replaceFirstChar { it.uppercase() }
    builtIn("list-$e", "$name List", "App list scrolls with the $e effect", "listEffect" to e)
} + listOf(
    builtIn("stack", "Card Stack Scroll", "Pages stack like cards", "scrollEffect" to "stack"),
    builtIn("wheel", "Wheel Scroll", "Pages rotate around a wheel", "scrollEffect" to "wheel"),
    builtIn("flip", "Flip Scroll", "Pages flip over", "scrollEffect" to "flip"),
    builtIn("tilt", "Tilt Scroll", "Pages lean in 3D", "scrollEffect" to "tilt"),
    builtIn("zoom", "Zoom Scroll", "Pages zoom in and out", "scrollEffect" to "zoom"),
    builtIn("storm", "Particle Storm", "Big bursts and finger trails",
        "particles" to true, "particleTrails" to true, "particleCount" to 48),
    builtIn("magenta", "Neon Magenta", "Magenta accent colour", "accent" to "#FF2BD6"),
    builtIn("hyper", "Hyper Speed", "Faster springs", "animationSpeed" to 2.2),
)

data class State(val base: Config = Config(), val enabled: List<String> = emptyList(),
                 val mods: List<Mod> = BUILT_IN, val error: String = "") {
    val effective: Config
        get() = mods.filter { it.id in enabled }.sortedBy { enabled.indexOf(it.id) }
            .fold(base) { c, m -> merge(c, m.settings) }
}

/** Reads and writes launcher_config.json and the mods folder. Mods are data only; no code is executed. */
class ConfigStore(private val context: Context) {
    val shared: Boolean get() = runCatching { Environment.isExternalStorageManager() }.getOrDefault(false)
    val dir: File
        get() = if (shared) File(Environment.getExternalStorageDirectory(), "Documents/PixelModLauncher")
        else File(context.getExternalFilesDir(null) ?: context.filesDir, "PixelModLauncher")
    private val configFile get() = File(dir, "launcher_config.json")
    private val modsDir get() = File(dir, "mods")
    private var observers = emptyList<FileObserver>()
    private var last = State()

    private fun readSmall(f: File): String {
        require(f.length() < 256_000) { "file too large" }
        return f.readText()
    }

    fun load(): State {
        val errors = mutableListOf<String>()
        runCatching {
            modsDir.mkdirs()
            if (!configFile.exists()) configFile.writeText(Config().toJson(emptyList()).toString(2))
        }.onFailure { errors += "Storage: ${it.message}" }

        // One-time move to the version 2 look; only the chosen video is carried over.
        runCatching {
            val prefs = context.getSharedPreferences("config", Context.MODE_PRIVATE)
            if (!prefs.getBoolean("v2", false)) {
                val video = JSONObject(readSmall(configFile)).optString("video")
                configFile.copyTo(File(dir, "launcher_config.v1.bak"), overwrite = true)
                configFile.writeText(Config(video = video).toJson(emptyList()).toString(2))
                prefs.edit().putBoolean("v2", true).apply()
            }
        }

        val custom = modsDir.listFiles { f -> f.extension.equals("json", true) }.orEmpty().sortedBy { it.name }
            .mapNotNull { f ->
                runCatching {
                    val j = JSONObject(readSmall(f))
                    Mod("file:${f.name}", j.optString("name", f.nameWithoutExtension),
                        j.optString("description", f.name), j.getJSONObject("settings"), false)
                }.onFailure { errors += "Bad mod ${f.name}: ${it.message}" }.getOrNull()
            }

        var base = last.base
        var enabled = last.enabled
        runCatching {
            val j = JSONObject(readSmall(configFile))
            base = merge(Config(), j)
            val a = j.optJSONArray("enabledMods") ?: JSONArray()
            enabled = List(a.length()) { a.optString(it) }
        }.onFailure { errors += "Config error (using last good): ${it.message}" }

        last = State(base, enabled, BUILT_IN + custom, errors.joinToString("\n"))
        return last
    }

    fun save(base: Config, enabled: List<String>): State {
        runCatching {
            dir.mkdirs()
            // Never silently destroy a hand-edited file that failed to parse.
            if (configFile.exists() && runCatching { JSONObject(readSmall(configFile)) }.isFailure)
                configFile.copyTo(File(dir, "launcher_config.bak"), overwrite = true)
            val tmp = File(dir, "launcher_config.tmp")
            tmp.writeText(base.toJson(enabled).toString(2))
            check(tmp.renameTo(configFile)) { "rename failed" }
        }.onFailure { return last.copy(error = "Save failed: ${it.message}").also { s -> last = s } }
        return load()
    }

    fun addMod(text: String, fileName: String): State {
        val result = runCatching {
            require(text.length < 256_000) { "file too large" }
            JSONObject(text).getJSONObject("settings")
            modsDir.mkdirs()
            val safe = fileName.replace(Regex("[^A-Za-z0-9._-]"), "_").removeSuffix(".json")
            File(modsDir, "$safe.json").writeText(text)
        }
        val s = load()
        return result.exceptionOrNull()?.let { s.copy(error = "Not a mod file: ${it.message}") } ?: s
    }

    /** Cheap fingerprint, used as a fallback because inotify can miss writes on shared storage. */
    fun signature(): String = (listOf(configFile) + modsDir.listFiles().orEmpty())
        .joinToString { "${it.name}:${it.lastModified()}:${it.length()}" }

    fun watch(onChange: () -> Unit) {
        stop()
        val mask = FileObserver.CLOSE_WRITE or FileObserver.MOVED_TO or FileObserver.DELETE
        observers = listOf(dir, modsDir).filter { it.isDirectory }.map { d ->
            object : FileObserver(d, mask) {
                override fun onEvent(event: Int, path: String?) {
                    if (path?.endsWith(".json") == true) onChange()
                }
            }.also { it.startWatching() }
        }
    }

    fun stop() {
        observers.forEach { it.stopWatching() }
        observers = emptyList()
    }
}
