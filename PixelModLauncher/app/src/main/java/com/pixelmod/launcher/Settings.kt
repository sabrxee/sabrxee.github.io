package com.pixelmod.launcher

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.OpenableColumns
import android.provider.Settings
import android.webkit.HttpAuthHandler
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.*
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

private val ACCENTS = listOf("#EDEDED", "#00E5FF", "#FF2BD6", "#39FF14", "#FFB000", "#9D7CFF")

@Composable
fun ModSettings(store: ConfigStore, state: State, startTab: Int, update: (State) -> Unit, onClose: () -> Unit, onExit: () -> Unit) {
    var tab by remember { mutableIntStateOf(startTab) }
    Column(Modifier.fillMaxSize().background(Color(0xFC0B0B0D))
        .pointerInput(Unit) { detectTapGestures { } }.safeDrawingPadding().padding(12.dp)) {
        EmergencyButton(onExit, Modifier.fillMaxWidth())
        Row(Modifier.padding(vertical = 8.dp).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            listOf("Mods", "Look", "Claude").forEachIndexed { i, name ->
                NeonButton(if (i == tab) "● $name" else name) { tab = i }
            }
            NeonButton("Close", onClick = onClose)
        }
        if (state.error.isNotEmpty()) Mono(state.error, color = Danger)
        AnimatedContent(tab, transitionSpec = {
            val way = if (targetState > initialState) 1 else -1
            (slideInHorizontally(spring(0.85f, 400f)) { way * it / 3 } + fadeIn()) togetherWith
                (slideOutHorizontally(spring(0.85f, 400f)) { -way * it / 3 } + fadeOut())
        }, label = "tab") { page ->
            when (page) {
                0 -> ModsTab(store, state, update)
                1 -> VisualsTab(store, state, update)
                else -> TerminalTab()
            }
        }
    }
}

@Composable
private fun ModsTab(store: ConfigStore, state: State, update: (State) -> Unit) {
    val context = LocalContext.current
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        runCatching {
            val name = context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { if (it.moveToFirst()) it.getString(0) else null } ?: "mod"
            val text = context.contentResolver.openInputStream(uri)!!.use { String(it.readNBytes(256_000)) }
            update(store.addMod(text, name))
        }.onFailure { update(state.copy(error = "Import failed: ${it.message}")) }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        NeonButton("Add mod") { picker.launch("*/*") }
        Mono("Turn mods on or off. If two change the same thing, the one enabled last wins.", size = 11)
        state.mods.forEachIndexed { index, mod ->
            val appear = remember(mod.id) { Animatable(0f) }
            LaunchedEffect(mod.id) {
                delay(index.coerceAtMost(12) * 35L)
                appear.animateTo(1f, spring(0.7f, 380f))
            }
            Row(Modifier.graphicsLayer { alpha = appear.value.coerceIn(0f, 1f); translationY = (1f - appear.value) * 40.dp.toPx() }.fillMaxWidth().background(Soft, Rounded).padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Mono(mod.name, color = LocalAccent.current, size = 16)
                    Mono(mod.description + if (mod.builtIn) "" else " (added)", size = 11)
                }
                Switch(mod.id in state.enabled, { on ->
                    update(store.save(state.base, state.enabled - mod.id + if (on) listOf(mod.id) else emptyList()))
                })
            }
        }
    }
}

@Composable
private fun Section(title: String) {
    Spacer(Modifier.height(10.dp))
    Mono(title, color = LocalAccent.current, size = 20, weight = androidx.compose.ui.text.font.FontWeight.Light)
    Box(Modifier.fillMaxWidth().height(1.dp).background(Soft))
}

@Composable
private fun <T> Choice(title: String, options: List<T>, selected: T, pick: (T) -> Unit) {
    Mono(title)
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        options.forEach { NeonButton(if (it == selected) "● $it" else "$it") { pick(it) } }
    }
}

@Composable
private fun SliderRow(title: String, value: Float, range: ClosedFloatingPointRange<Float>, done: (Float) -> Unit) {
    var live by remember(value) { mutableFloatStateOf(value) }
    val view = androidx.compose.ui.platform.LocalView.current
    val step = (range.endInclusive - range.start) / 20f
    Mono("$title: ${"%.2f".format(live)}")
    Slider(live, { if ((it / step).toInt() != (live / step).toInt()) Haptic.tick(view); live = it }, valueRange = range, onValueChangeFinished = { done(live) })
}

@Composable
private fun Toggle(title: String, value: Boolean, set: (Boolean) -> Unit) {
    val view = androidx.compose.ui.platform.LocalView.current
    Row(verticalAlignment = Alignment.CenterVertically) { Mono(title, Modifier.weight(1f)); Switch(value, { Haptic.tick(view); set(it) }) }
}

@Composable
private fun VisualsTab(store: ConfigStore, state: State, update: (State) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var message by remember { mutableStateOf("") }
    val c = state.base
    fun set(new: Config) = update(store.save(new, state.enabled))

    val videoPicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri: Uri? ->
        uri ?: return@rememberLauncherForActivityResult
        message = "Importing… large videos take a while. Keep this screen open."
        scope.launch {
            // Copy into private storage: the picker's read grant does not survive a restart.
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val type = context.contentResolver.getType(uri)
                    require(type == "video/mp4" || type == "video/webm") { "choose an .mp4 or .webm file" }
                    val tmp = File(context.filesDir, "import.tmp")
                    context.contentResolver.openInputStream(uri)!!.use { input -> tmp.outputStream().use { input.copyTo(it) } }
                    val ready = downscaleForScreen(context, tmp, File(context.filesDir, "scaled.tmp"))
                    check(ready.renameTo(File(context.filesDir, "background_video"))) { "could not save" }
                    tmp.delete()
                }
            }
            message = result.exceptionOrNull()?.message ?: "Video imported"
            // Re-read so changes made during the copy are not overwritten.
            if (result.isSuccess) {
                val latest = store.load()
                update(store.save(latest.base.copy(video = "imported"), latest.enabled))
            }
        }
    }
    val videoPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        message = if (ok) "Video permission granted" else "Denied. Imported videos still work; only file paths need it."
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (state.enabled.isNotEmpty()) Mono("Enabled mods override these values.", color = LocalAccent.current, size = 11)
        SliderRow("Animation speed", c.animationSpeed, 0.25f..3f) { set(c.copy(animationSpeed = it)) }
        Section("Colour")
        Choice("Accent", ACCENTS, c.accent) { set(c.copy(accent = it)) }
        val hue = remember(c.accent) { FloatArray(3).also { android.graphics.Color.colorToHSV(android.graphics.Color.parseColor(c.accent), it) }[0] }
        SliderRow("Custom accent hue", hue, 0f..359f) {
            set(c.copy(accent = "#%06X".format(0xFFFFFF and android.graphics.Color.HSVToColor(floatArrayOf(it, 0.65f, 1f)))))
        }
        Section("Home screen")
        SliderRow("Icon size", c.iconSize.toFloat(), 40f..68f) { set(c.copy(iconSize = it.toInt())) }
        SliderRow("Wallpaper dimming", c.dim, 0f..0.8f) { set(c.copy(dim = it)) }
        Toggle("App names", c.labels) { set(c.copy(labels = it)) }
        Toggle("24-hour clock", c.clock24) { set(c.copy(clock24 = it)) }
        Section("Motion and feel")
        Toggle("Haptic clicks", c.haptics) { set(c.copy(haptics = it)) }
        Toggle("Today page (swipe right)", c.today) { set(c.copy(today = it)) }
        Toggle("Live status pill", c.pill) { set(c.copy(pill = it)) }
        if (c.pill) {
            Mono("The pill shows timers. With notification access it also shows navigation, calls, music and ride ETAs. " +
                "That access lets the app read your notifications; they are shown here and not stored or sent.", size = 11)
            NeonButton("Notification access") {
                runCatching { context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
            }
        }
        Choice("App drawer scroll", LIST_EFFECTS, c.listEffect) { set(c.copy(listEffect = it)) }
        Choice("Home page swipe", SCROLL_EFFECTS, c.scrollEffect) { set(c.copy(scrollEffect = it)) }
        Choice("HUD layout", HUD_STYLES, c.hudStyle) { set(c.copy(hudStyle = it)) }
        Choice("Columns", listOf(3, 4, 5, 6), c.columns) { set(c.copy(columns = it)) }
        Toggle("Tap particle bursts", c.particles) { set(c.copy(particles = it)) }
        Toggle("Particle trails", c.particleTrails) { set(c.copy(particleTrails = it)) }
        SliderRow("Particles per burst", c.particleCount.toFloat(), 4f..60f) { set(c.copy(particleCount = it.toInt())) }
        Section("Wallpaper")
        NeonButton("Import video") { videoPicker.launch("video/*") }
        NeonButton("Default wallpaper") { set(c.copy(video = "")) }
        NeonButton("No video") { set(c.copy(video = "none")) }
        if (c.video !in listOf("", "none", "imported") && !store.shared &&
            context.checkSelfPermission(Manifest.permission.READ_MEDIA_VIDEO) != PackageManager.PERMISSION_GRANTED
        ) NeonButton("Allow video access") { videoPermission.launch(Manifest.permission.READ_MEDIA_VIDEO) }
        if (message.isNotEmpty()) Mono(message)
        Mono("Config folder:\n${store.dir}", size = 11)
        if (!store.shared) {
            Mono("Termux cannot edit this folder. Grant All files access to move the config to Documents/PixelModLauncher.", size = 11)
            NeonButton("Grant all files access") {
                runCatching {
                    context.startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                        Uri.parse("package:${context.packageName}")))
                }.onFailure { message = "Open Android Settings > Apps > Special access > All files access" }
            }
        }
    }
}

private val GUIDE = """
Install Termux and Termux:API from F-Droid, not the Play Store.

1) In Termux:
pkg update && pkg upgrade
pkg install ttyd proot-distro
termux-setup-storage
proot-distro install ubuntu

2) Inside Ubuntu (Claude Code does not run directly on Android):
proot-distro login ubuntu
apt update && apt install -y curl
curl -fsSL https://claude.ai/install.sh | bash
mkdir -p /root/mods
exit

3) Start the bridge (replace CHANGE_ME):
termux-wake-lock
ttyd -i lo -p 7681 -W -c pixel:CHANGE_ME proot-distro login ubuntu --bind /sdcard/Documents/PixelModLauncher:/root/mods -- bash -lc 'cd /root/mods && /root/.local/bin/claude'

4) Press Connect and sign in as pixel.
Always keep -c: other apps on this phone can reach localhost.
""".trimIndent()

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun TerminalTab() {
    var connected by remember { mutableStateOf(false) }
    var auth by remember { mutableStateOf<HttpAuthHandler?>(null) }
    var web by remember { mutableStateOf<WebView?>(null) }

    Column(Modifier.fillMaxSize()) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            NeonButton(if (connected) "Setup guide" else "Connect") { connected = !connected }
            if (connected) NeonButton("Reload") { web?.reload() }
        }
        if (!connected) {
            SelectionContainer(Modifier.verticalScroll(rememberScrollState())) { Mono(GUIDE, Modifier.padding(top = 8.dp), size = 11, font = FontFamily.Monospace) }
        } else AndroidView(
            modifier = Modifier.fillMaxWidth().weight(1f).imePadding(),
            factory = { context ->
                WebView(context).apply {
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    settings.allowFileAccess = false
                    webViewClient = object : WebViewClient() {
                        // Only the local terminal may load in this view.
                        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                            request.url.host !in setOf("localhost", "127.0.0.1") || request.url.port != 7681
                        override fun onReceivedHttpAuthRequest(view: WebView, handler: HttpAuthHandler, host: String, realm: String) {
                            auth = handler
                        }
                    }
                    loadUrl("http://localhost:7681")
                    web = this
                }
            },
            onRelease = { web = null; it.stopLoading(); it.destroy() },
        )
    }

    auth?.let { handler ->
        var password by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { handler.cancel(); auth = null },
            title = { Mono("ttyd password for user 'pixel'") },
            text = { OutlinedTextField(password, { password = it }, visualTransformation = PasswordVisualTransformation(), singleLine = true) },
            confirmButton = { TextButton({ handler.proceed("pixel", password); auth = null }) { Text("Sign in") } },
        )
    }
}
