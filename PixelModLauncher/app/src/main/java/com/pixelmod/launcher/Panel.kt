package com.pixelmod.launcher

import android.app.role.RoleManager
import android.content.Context
import android.content.Intent
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Slider
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private fun Context.go(intent: Intent) { runCatching { startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }

private fun torch(context: Context, on: Boolean): Boolean = runCatching {
    val cameras = context.getSystemService(CameraManager::class.java)
    val id = cameras.cameraIdList.first { cameras.getCameraCharacteristics(it).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true }
    cameras.setTorchMode(id, on)
    on
}.getOrDefault(false)

/** Shown until this launcher is the home app; one tap opens Android's confirmation. */
@Composable
fun DefaultHomeButton(active: Boolean) {
    val context = LocalContext.current
    val roles = context.getSystemService(RoleManager::class.java) ?: return
    var held by remember { mutableStateOf(true) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        held = roles.isRoleHeld(RoleManager.ROLE_HOME)
    }
    LaunchedEffect(active) { held = !roles.isRoleAvailable(RoleManager.ROLE_HOME) || roles.isRoleHeld(RoleManager.ROLE_HOME) }
    if (!held) Box(Modifier.fillMaxWidth().padding(bottom = 8.dp), contentAlignment = Alignment.Center) {
        NeonButton("Make this my home screen") { ask.launch(roles.createRequestRoleIntent(RoleManager.ROLE_HOME)) }
    }
}

/** Our own pull-down: quick controls and notifications, dragged down from the home screen. */
@Composable
fun ControlPanel(sheet: Sheet, onExit: () -> Unit) {
    val context = LocalContext.current
    val view = LocalView.current
    val audio = remember { context.getSystemService(AudioManager::class.java) }
    val open by remember { derivedStateOf { sheet.progress > 0f } }
    var torchOn by remember { mutableStateOf(false) }
    var volume by remember { mutableFloatStateOf(0f) }
    var brightness by remember { mutableFloatStateOf(0.5f) }
    var canWrite by remember { mutableStateOf(false) }
    var listening by remember { mutableStateOf(false) }
    var now by remember { mutableStateOf(Date()) }
    val maxVolume = remember { audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1) }
    LaunchedEffect(open) {
        while (open) {
            now = Date()
            volume = audio.getStreamVolume(AudioManager.STREAM_MUSIC).toFloat()
            canWrite = Settings.System.canWrite(context)
            brightness = Settings.System.getInt(context.contentResolver, Settings.System.SCREEN_BRIGHTNESS, 128) / 255f
            listening = Live.allowed(context)
            delay(1000)
        }
    }
    // Pushing up past the end of the notification list slides the panel away.
    val connection = remember(sheet) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (source != NestedScrollSource.UserInput || sheet.progress >= 1f || sheet.progress <= 0f) return Offset.Zero
                sheet.drag(-available.y)
                return Offset(0f, available.y)
            }
            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                if (source != NestedScrollSource.UserInput || available.y >= 0f) return Offset.Zero
                sheet.drag(-available.y)
                return Offset(0f, available.y)
            }
            override suspend fun onPreFling(available: Velocity): Velocity {
                if (sheet.progress >= 1f) return Velocity.Zero
                sheet.release(-available.y)
                return available
            }
        }
    }
    Column(
        Modifier.fillMaxSize()
            .graphicsLayer {
                sheet.height = size.height.coerceAtLeast(1f)
                translationY = -(1f - sheet.progress) * size.height
                alpha = if (sheet.progress == 0f) 0f else 1f
            }
            .background(Panel)
            .draggable(rememberDraggableState { sheet.drag(-it) }, Orientation.Vertical,
                startDragImmediately = sheet.moving, onDragStopped = { sheet.release(-it) })
            .pointerInput(Unit) { detectTapGestures { } }
            .testTag("panel")
            .nestedScroll(connection)
            .safeDrawingPadding()
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (!open) return@Column
        Mono(SimpleDateFormat("h:mm  ·  EEE d MMM", Locale.getDefault()).format(now), size = 24)
        val tiles = listOf<Pair<String, () -> Unit>>(
            (if (torchOn) "● Torch" else "Torch") to { torchOn = torch(context, !torchOn) },
            "Internet" to { context.go(Intent(Settings.Panel.ACTION_INTERNET_CONNECTIVITY)) },
            "Bluetooth" to { context.go(Intent(Settings.ACTION_BLUETOOTH_SETTINGS)) },
            "Do not disturb" to { context.go(Intent("android.settings.ZEN_MODE_SETTINGS")) },
            "Claude Code" to { context.go(Intent(context, ClaudeActivity::class.java)) },
            "Settings" to { context.go(Intent(Settings.ACTION_SETTINGS)) },
        )
        tiles.chunked(2).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                row.forEach { (label, run) -> NeonButton(label, Modifier.weight(1f)) { Haptic.confirm(view); run() } }
            }
        }
        Mono("Volume", size = 12)
        Slider(volume, { volume = it; runCatching { audio.setStreamVolume(AudioManager.STREAM_MUSIC, it.toInt(), 0) } },
            valueRange = 0f..maxVolume.toFloat())
        if (canWrite) {
            Mono("Brightness", size = 12)
            Slider(brightness, {
                brightness = it
                Settings.System.putInt(context.contentResolver, Settings.System.SCREEN_BRIGHTNESS, (it * 255).toInt().coerceIn(1, 255))
            })
        } else NeonButton("Allow brightness slider") {
            context.go(Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, Uri.parse("package:${context.packageName}")))
        }
        Mono("Notifications", size = 18)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (!listening) NeonButton("Show my notifications here") { context.go(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
            else if (Live.all.isEmpty()) Mono("All clear", color = Color.Gray)
            Live.all.forEach { item ->
                Row(Modifier.fillMaxWidth().background(Soft, Rounded).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f).pressable { runCatching { item.open?.send() } }) {
                        Mono(item.title, lines = 1)
                        if (item.text.isNotEmpty()) Mono(item.text, color = Color.Gray, size = 12, lines = 2)
                    }
                    Mono("✕", Modifier.pressable { Haptic.tick(view); LiveService.dismiss(item.key) }.padding(10.dp), Color.Gray)
                }
            }
        }
        EmergencyButton(onExit, Modifier.align(Alignment.CenterHorizontally))
    }
}
