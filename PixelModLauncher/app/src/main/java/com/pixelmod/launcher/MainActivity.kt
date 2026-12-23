package com.pixelmod.launcher

import android.content.Intent
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.animation.fadeOut
import androidx.compose.animation.fadeIn
import androidx.compose.animation.core.Animatable
import android.os.Bundle
import android.os.SystemClock
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.spring
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
    private var homeSignal by mutableIntStateOf(0)
    private var settings by mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        preferHighRefreshRate()
        store = ConfigStore(applicationContext)
        installDefaultWallpaper()
        setContent {
            MaterialTheme(darkColorScheme(primary = parseColor(state.effective.accent), onPrimary = Color.Black)) {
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
        if (intent.hasCategory(Intent.CATEGORY_HOME)) { homeSignal++; settings = false }
    }

    private fun exit() {
        homeSignal++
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
        val scope = rememberCoroutineScope()
        val sheet = remember { Sheet(scope) }
        sheet.speed = config.animationSpeed
        // Home is the root screen: Back closes panels and otherwise does nothing.
        BackHandler { if (settings) settings = false else sheet.settle(false) }
        LaunchedEffect(homeSignal) { sheet.settle(false) }
        // Home eases in each time you return to it.
        val entry = remember { Animatable(1f) }
        LaunchedEffect(started) {
            if (started) entry.animateTo(1f, spring(0.85f, 300f * config.animationSpeed)) else entry.snapTo(0f)
        }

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
                run {
                    val video = when (config.video) {
                        "" -> File(filesDir, "default_wallpaper.mp4")
                        "none" -> null
                        "imported" -> File(filesDir, "background_video")
                        else -> File(config.video).let { if (it.isAbsolute) it else File(store.dir, config.video) }
                    }
                    Background(video, started)
                    // Dim bright videos so text stays readable.
                    Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.3f)))
                }
                Column(Modifier.fillMaxSize()
                    .graphicsLayer {
                        val away = sheet.progress
                        alpha = (1f - away) * (0.3f + 0.7f * entry.value)
                        scaleX = (1f - 0.06f * away) * (0.92f + 0.08f * entry.value)
                        scaleY = scaleX
                    }
                    .draggable(rememberDraggableState { sheet.drag(it) }, Orientation.Vertical,
                        onDragStopped = { sheet.release(it) })
                    .safeDrawingPadding()
                    .padding(horizontal = 16.dp, vertical = 12.dp)
                ) {
                    if (started) Hud(config.hudStyle)
                    if (state.error.isNotEmpty()) Mono(state.error, color = Danger, size = 11, lines = 2)
                    Spacer(Modifier.height(16.dp))
                    HomePages(apps, config, tap, Modifier.fillMaxWidth().weight(1f))
                    Row(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                        NeonButton("Apps") { sheet.settle(true) }
                        EmergencyButton(::exit)
                        NeonButton("Mods") { settings = true }
                    }
                }
                Drawer(apps, config.columns, config.listEffect, sheet, ::exit, tap)
                val slide = spring<IntOffset>(0.9f, 380f * config.animationSpeed)
                AnimatedVisibility(settings, enter = slideInVertically(slide) { it / 4 } + fadeIn(), exit = slideOutVertically(slide) { it / 4 } + fadeOut()) {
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
