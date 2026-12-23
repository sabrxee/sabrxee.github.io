package com.pixelmod.launcher

import android.content.Intent
import androidx.compose.ui.draw.drawBehind
import kotlinx.coroutines.flow.drop
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.geometry.Offset
import android.provider.MediaStore
import android.os.UserHandle
import android.os.Looper
import android.os.Handler
import android.net.Uri
import android.content.pm.LauncherApps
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
    private lateinit var layoutStore: LayoutStore
    private var arrangement by mutableStateOf(Layout())
    private var menu by mutableStateOf<MenuTarget?>(null)
    private var folder by mutableStateOf<String?>(null)
    private var folderOrigin by mutableStateOf(TransformOrigin.Center)
    private var appsChanged by mutableIntStateOf(0)
    private var settingsTab = 0
    private var todayRequest by mutableIntStateOf(0)
    private lateinit var todayStore: TodayStore
    private var today by mutableStateOf(TodayState())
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
        layoutStore = LayoutStore(applicationContext)
        todayStore = TodayStore(applicationContext)
        today = todayStore.load()
        arrangement = layoutStore.load() ?: Layout()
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
        if (intent.hasCategory(Intent.CATEGORY_HOME)) { homeSignal++; settings = false; menu = null; folder = null }
    }

    private fun exit() {
        homeSignal++
        settings = false
        menu = null
        folder = null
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
        DisposableEffect(Unit) {
            val launcherApps = getSystemService(LauncherApps::class.java)
            val callback = object : LauncherApps.Callback() {
                override fun onPackageAdded(name: String, user: UserHandle) { appsChanged++ }
                override fun onPackageRemoved(name: String, user: UserHandle) { appsChanged++ }
                override fun onPackageChanged(name: String, user: UserHandle) { appsChanged++ }
                override fun onPackagesAvailable(names: Array<String>, user: UserHandle, replacing: Boolean) { appsChanged++ }
                override fun onPackagesUnavailable(names: Array<String>, user: UserHandle, replacing: Boolean) { appsChanged++ }
            }
            launcherApps.registerCallback(callback, Handler(Looper.getMainLooper()))
            onDispose { launcherApps.unregisterCallback(callback) }
        }
        LaunchedEffect(started, appsChanged) {
            if (started) apps = withContext(Dispatchers.IO) { runCatching { loadApps(applicationContext) }.getOrDefault(apps) }
        }
    }

    private fun arrange(next: Layout) {
        arrangement = next
        layoutStore.save(next)
    }

    /** First run: put the everyday apps in the dock. */
    private fun starterLayout(installed: List<String>): Layout {
        val wanted = listOf(
            Intent(Intent.ACTION_DIAL),
            Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_APP_MESSAGING),
            Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com")),
            Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA),
        ).mapNotNull { packageManager.resolveActivity(it, 0)?.activityInfo?.packageName }
        val claude = installed.find { it.endsWith(".ClaudeActivity") }
        val dock = (listOfNotNull(claude) + wanted.mapNotNull { name -> installed.find { it.startsWith("$name/") } }).distinct().take(4)
        return Layout(dock = dock.map { Item.app(it) })
    }

    @Composable
    private fun Launcher() {
        AppLoader()
        val config = state.effective
        val accent = parseColor(config.accent)
        val particles = remember { Particles() }
        val corner = remember { Triple3() }
        val tap: (Offset) -> Unit = { if (config.particles) particles.burst(it, config.particleCount) }
        val view = LocalView.current
        val byKey = remember(apps) { apps.associateBy { it.component.flattenToString() } }
        val open: (AppEntry, Offset) -> Unit = { app, at -> tap(at); openFrom(this, view, app, at) }
        LaunchedEffect(apps) {
            if (apps.isNotEmpty()) {
                val installed = apps.map { it.component.flattenToString() }
                val base = if (arrangement.home.isEmpty() && arrangement.dock.isEmpty() && arrangement.hidden.isEmpty())
                    starterLayout(installed) else arrangement
                var next = base.reconcile(installed)
                // Put the bundled Claude Code app in the dock once, if there is room.
                val prefs = getSharedPreferences("config", MODE_PRIVATE)
                installed.find { it.endsWith(".ClaudeActivity") }?.let { claude ->
                    if (!prefs.getBoolean("claudeDocked", false)) {
                        next = next.move(claude, true, 0, config.columns)
                        prefs.edit().putBoolean("claudeDocked", true).apply()
                    }
                }
                arrange(next)
            }
        }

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
        Haptic.enabled = config.haptics
        // Page 0 is Today (when enabled); home sits to its right.
        val homePage = if (config.today) 1 else 0
        val screens = rememberPagerState(homePage) { if (config.today) 2 else 1 }
        LaunchedEffect(homeSignal) { if (homeSignal > 0) { sheet.settle(false); screens.animateScrollToPage(homePage) } }
        // Land on home, also when the Today page is switched on later.
        LaunchedEffect(config.today) { screens.scrollToPage(homePage) }
        LaunchedEffect(screens) { snapshotFlow { screens.currentPage }.drop(1).collect { Haptic.tick(view) } }
        LaunchedEffect(todayRequest) { if (todayRequest > 0) screens.animateScrollToPage(0) }
        // A click when the drawer passes the point where it will stay open, and when it lands.
        val top = remember { Sheet(scope) }
        top.speed = config.animationSpeed
        LaunchedEffect(homeSignal) { if (homeSignal > 0) top.settle(false) }
        val panelClosed by remember { derivedStateOf { top.progress == 0f } }
        val past by remember { derivedStateOf { sheet.progress > 0.4f } }
        var wasPast by remember { mutableStateOf(false) }
        LaunchedEffect(past) { if (past != wasPast) { wasPast = past; Haptic.edge(view) } }
        val drawerClosed by remember { derivedStateOf { sheet.progress == 0f } }
        // Home is the root screen: Back closes panels and otherwise does nothing.
        BackHandler {
            if (menu != null) menu = null else if (folder != null) folder = null
            else if (settings) settings = false else if (!panelClosed) top.settle(false) else if (!drawerClosed) sheet.settle(false)
            else scope.launch { screens.animateScrollToPage(homePage) }
        }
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
                    Box(Modifier.fillMaxSize().drawBehind {
                    drawRect(Color.Black, alpha = config.dim + (0.9f - config.dim) * sheet.progress)
                })
                }
                HorizontalPager(screens, Modifier.fillMaxSize(), userScrollEnabled = drawerClosed, beyondViewportPageCount = 1) { screen ->
                if (screen < homePage) {
                    TodayPage(today, started && screens.currentPage == screen, { today = it; todayStore.save(it) }, ::exit)
                } else Column(Modifier.fillMaxSize()
                    .graphicsLayer {
                        val away = sheet.progress
                        alpha = (1f - away) * (0.3f + 0.7f * entry.value)
                        scaleX = (1f - 0.06f * away) * (0.92f + 0.08f * entry.value)
                        scaleY = scaleX
                    }
                    .draggable(rememberDraggableState {
                        if (sheet.progress == 0f && (top.progress > 0f || it > 0f)) top.drag(-it) else sheet.drag(it)
                    }, Orientation.Vertical, startDragImmediately = sheet.moving || top.moving,
                        onDragStopped = { if (top.progress > 0f) top.release(-it) else sheet.release(it) })
                    .safeDrawingPadding()
                    .padding(horizontal = 16.dp, vertical = 12.dp)
                ) {
                    if (state.error.isNotEmpty()) Mono(state.error, color = Danger, size = 11, lines = 2)
                    if (config.pill) StatusPill(started)
                    Board(byKey, arrangement, config, started, ::arrange,
                        onMenu = { id, at -> menu = MenuTarget(id, at) },
                        onFolder = { id, at ->
                            tap(at)
                            folderOrigin = TransformOrigin((at.x / view.width).coerceIn(0f, 1f), (at.y / view.height).coerceIn(0f, 1f))
                            folder = id
                        },
                        onTap = tap, modifier = Modifier.fillMaxWidth().weight(1f)) {
                        if (started) Hud(config.hudStyle, config.clock24) else Spacer(Modifier.height(1.dp))
                    }
                    DefaultHomeButton(started)
                    Row(Modifier.fillMaxWidth().padding(top = 10.dp).graphicsLayer { translationY = (1f - entry.value) * 120.dp.toPx() },
                        horizontalArrangement = Arrangement.SpaceBetween) {
                        NeonButton("Apps") { sheet.settle(true) }
                        EmergencyButton(::exit)
                        NeonButton("Mods") { settingsTab = 0; settings = true }
                    }
                }
                }
                Drawer(apps, config.columns, config.listEffect, sheet, ::exit, open) { app, at ->
                    menu = MenuTarget(app.component.flattenToString(), at, drawer = true)
                }
                ControlPanel(top, ::exit)
                val slide = spring<IntOffset>(0.9f, 380f * config.animationSpeed)
                AnimatedVisibility(settings, enter = slideInVertically(slide) { it / 4 } + fadeIn(), exit = slideOutVertically(slide) { it / 4 } + fadeOut()) {
                    ModSettings(store, state, settingsTab, { state = it }, { settings = false }, ::exit)
                }
                Folder(folder?.let { arrangement.find(it) }?.takeIf { it.isFolder }, folderOrigin, byKey,
                    onClose = { folder = null },
                    onRename = { name -> folder?.let { arrange(arrangement.rename(it, name)) } },
                    onOpen = { app, at -> folder = null; open(app, at) },
                    onMenu = { key, at -> menu = MenuTarget(key, at, folder = folder) })
                menu?.let { target -> ItemMenu(target, byKey, sheet) }
                particles.Layer(accent, config.animationSpeed)
            }
        }
    }

    @Composable
    private fun ItemMenu(target: MenuTarget, byKey: Map<String, AppEntry>, sheet: Sheet) {
        val item = arrangement.find(target.id)
        val app = byKey[target.id]
        val actions = mutableListOf<Pair<String, () -> Unit>>()
        if (target.id.isEmpty()) {
            actions += "Wallpaper & look" to { settingsTab = 1; settings = true }
            if (state.effective.today) actions += "Widgets" to { todayRequest++ }
            actions += "Mods" to { settingsTab = 0; settings = true }
        }
        if (target.drawer) actions += "Add to home" to { arrange(arrangement.add(target.id)); sheet.settle(false) }
        if (target.folder != null) actions += "Move out of folder" to { arrange(arrangement.takeOut(target.folder, target.id)) }
        if (app != null) {
            actions += "App info" to { appInfo(this, app) }
            actions += "Uninstall" to { uninstall(this, app) }
        }
        if (!target.drawer && target.folder == null) {
            if (item?.isFolder == true) actions += "Ungroup folder" to { arrange(arrangement.dissolve(target.id)) }
            actions += "Remove from home" to { arrange(arrangement.remove(target.id)) }
        }
        PopupMenu(target.at, item?.name ?: app?.label ?: "Home screen", actions) { menu = null }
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
