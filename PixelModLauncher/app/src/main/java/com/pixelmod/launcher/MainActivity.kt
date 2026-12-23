package com.pixelmod.launcher

import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToDown
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/** Three events within 1.2 seconds. */
private class Triple3 {
    private val times = ArrayDeque<Long>()
    fun hit(): Boolean {
        val now = SystemClock.uptimeMillis()
        times.addLast(now)
        while (times.isNotEmpty() && now - times.first() > 1200) times.removeFirst()
        return (times.size >= 3).also { if (it) times.clear() }
    }
}

class MainActivity : ComponentActivity() {
    private val volumeTaps = Triple3()
    private lateinit var store: ConfigStore
    private var state by mutableStateOf(State())
    private var apps by mutableStateOf<List<AppEntry>>(emptyList())
    private var safe by mutableStateOf(false)
    private var started by mutableStateOf(false)
    private var drawer by mutableStateOf(false)
    private var settings by mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        preferHighRefreshRate()
        store = ConfigStore(applicationContext)
        installDefaultWallpaper()
        setContent {
            MaterialTheme(darkColorScheme()) {
                if (safe) SafeScreen() else Launcher()
            }
        }
    }

    /** Copies the bundled wallpaper (if this build has one) to a file the player can read. */
    private fun installDefaultWallpaper() = runCatching {
        val target = File(filesDir, "default_wallpaper.mp4")
        if (target.exists()) return@runCatching
        val tmp = File(filesDir, "default_wallpaper.tmp")
        assets.open("default_wallpaper.mp4").use { input -> tmp.outputStream().use { input.copyTo(it) } }
        tmp.renameTo(target)
    }

    private fun preferHighRefreshRate() = runCatching {
        val current = display ?: return@runCatching
        val best = current.supportedModes
            .filter { it.physicalWidth == current.mode.physicalWidth && it.physicalHeight == current.mode.physicalHeight }
            .maxByOrNull { it.refreshRate } ?: return@runCatching
        window.attributes = window.attributes.apply { preferredDisplayModeId = best.modeId }
    }

    private fun refresh() {
        state = runCatching { store.load() }.getOrElse { State(error = "Config unavailable: ${it.message}") }
    }

    override fun onStart() {
        super.onStart()
        safe = Safety.isSafeMode(this)
        if (!safe) {
            refresh()
            runCatching { store.watch { runOnUiThread { if (started) refresh() } } }
        }
        started = true
    }

    override fun onStop() {
        started = false
        store.stop()
        super.onStop()
    }

    override fun onDestroy() {
        store.stop()
        super.onDestroy()
    }

    // Home button while already home returns to the first screen.
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.hasCategory(Intent.CATEGORY_HOME)) { drawer = false; settings = false }
    }

    private fun exit() {
        drawer = false
        settings = false
        safe = true
        store.stop()
        Safety.emergencyExit(this)
    }

    // Triple press of volume-down. The key still changes the volume as usual.
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN &&
            event.repeatCount == 0 && volumeTaps.hit()
        ) exit()
        return super.onKeyDown(keyCode, event)
    }

    @Composable
    private fun AppLoader() {
        LaunchedEffect(started) {
            if (started) apps = withContext(Dispatchers.IO) { runCatching { loadApps(applicationContext) }.getOrDefault(apps) }
        }
    }

    @Composable
    private fun Launcher() {
        AppLoader()
        val config = state.effective
        val accent = parseColor(config.accent)
        val particles = remember { Particles() }
        val corner = remember { Triple3() }
        val tap: (androidx.compose.ui.geometry.Offset) -> Unit = { if (config.particles) particles.burst(it, config.particleCount) }

        LaunchedEffect(started) {
            var last = withContext(Dispatchers.IO) { runCatching { store.signature() }.getOrDefault("") }
            while (started) {
                delay(3000)
                val next = withContext(Dispatchers.IO) { runCatching { store.signature() }.getOrDefault(last) }
                if (next != last) { last = next; refresh() }
            }
        }
        // Home is the root screen: Back closes panels and otherwise does nothing.
        BackHandler { if (settings) settings = false else drawer = false }

        CompositionLocalProvider(LocalAccent provides accent) {
            Box(Modifier.fillMaxSize()
                .pointerInput(config.particleTrails) {
                    awaitPointerEventScope {
                        while (true) {
                            // Observe only; events are never consumed.
                            val event = awaitPointerEvent(PointerEventPass.Initial)
                            event.changes.forEach { c ->
                                if (c.changedToDown() && c.position.x > size.width - 72.dp.toPx() &&
                                    c.position.y < 110.dp.toPx() && corner.hit()
                                ) exit()
                                if (config.particleTrails && c.pressed) particles.burst(c.position, 2, 0.2f)
                            }
                        }
                    }
                }
            ) {
                if (started) {
                    val video = when (config.video) {
                        "" -> File(filesDir, "default_wallpaper.mp4")
                        "none" -> null
                        "imported" -> File(filesDir, "background_video")
                        else -> File(config.video).let { if (it.isAbsolute) it else File(store.dir, config.video) }
                    }
                    Background(video)
                    // Dim bright videos so text stays readable.
                    Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.3f)))
                }
                Column(Modifier.fillMaxSize().safeDrawingPadding().padding(12.dp)
                    .pointerInput(Unit) {
                        var total = 0f
                        detectVerticalDragGestures(onDragStart = { total = 0f }) { _, dy ->
                            total += dy
                            if (total < -80.dp.toPx()) drawer = true
                        }
                    }
                ) {
                    // Extra right padding leaves the triple-tap corner free.
                    if (started) Hud(config.hudStyle)
                    EmergencyButton(::exit, Modifier.fillMaxWidth().padding(vertical = 6.dp))
                    if (state.error.isNotEmpty()) Mono(state.error, color = Danger, size = 11, lines = 2)
                    HomePages(apps, config, tap, Modifier.fillMaxWidth().weight(1f))
                    Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                        NeonButton("▲ ALL APPS") { drawer = true }
                        NeonButton("⚙ MOD SETTINGS") { settings = true }
                    }
                }
                val slide = spring<IntOffset>(0.82f, Spring.StiffnessMediumLow * config.animationSpeed)
                AnimatedVisibility(drawer, enter = slideInVertically(slide) { it }, exit = slideOutVertically(slide) { it }) {
                    Drawer(apps, config.columns, config.listEffect, { drawer = false }, ::exit, tap)
                }
                AnimatedVisibility(settings, enter = slideInVertically(slide) { it }, exit = slideOutVertically(slide) { it }) {
                    ModSettings(store, state, { state = it }, { settings = false }, ::exit)
                }
                particles.Layer(accent, config.animationSpeed)
            }
        }
    }

    /** Deliberately plain: no config, video, animation or icons. */
    @Composable
    private fun SafeScreen() {
        AppLoader()
        val context = LocalContext.current
        BackHandler { }
        Column(Modifier.fillMaxSize().background(Color.Black).safeDrawingPadding().padding(16.dp)) {
            Mono("SAFE MODE", size = 22)
            Mono(Safety.reason(context), color = Color.LightGray, lines = 4)
            EmergencyButton(::exit, Modifier.fillMaxWidth().padding(vertical = 8.dp))
            NeonButton("RESTART FULL LAUNCHER") {
                Safety.setSafeMode(context, false)
                safe = false
                recreate()
            }
            LazyColumn {
                items(apps) { Mono(it.label, Modifier.fillMaxWidth().clickable { launchApp(context, it) }.padding(14.dp), size = 16) }
            }
        }
    }
}
