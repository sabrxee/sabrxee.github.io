package com.pixelmod.launcher

import android.app.ActivityManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.BatteryManager
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.graphics.drawable.toBitmap
import androidx.compose.material3.Text
import kotlinx.coroutines.delay
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

data class AppEntry(val label: String, val component: ComponentName, val icon: ImageBitmap?)

fun loadApps(context: Context): List<AppEntry> {
    val pm = context.packageManager
    val query = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
    return pm.queryIntentActivities(query, PackageManager.ResolveInfoFlags.of(0))
        .filter { it.activityInfo.packageName != context.packageName }
        .map { info ->
            AppEntry(
                info.loadLabel(pm).toString(),
                ComponentName(info.activityInfo.packageName, info.activityInfo.name),
                runCatching { info.loadIcon(pm).toBitmap(144, 144).asImageBitmap() }.getOrNull(),
            )
        }.sortedBy { it.label.lowercase() }
}

fun launchApp(context: Context, app: AppEntry) {
    runCatching {
        context.startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .setComponent(app.component)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED))
    }
}

/** Composed only while the activity is started, so the receiver and clock stop in the background. */
@Composable
fun Hud(style: String) {
    if (style == "hidden") return
    val context = LocalContext.current
    var battery by remember { mutableStateOf<Intent?>(null) }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    DisposableEffect(Unit) {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context?, intent: Intent?) { battery = intent }
        }
        battery = context.registerReceiver(receiver, IntentFilter(Intent.ACTION_BATTERY_CHANGED), Context.RECEIVER_NOT_EXPORTED)
        onDispose { context.unregisterReceiver(receiver) }
    }
    LaunchedEffect(Unit) { while (true) { now = System.currentTimeMillis(); delay(1000) } }

    val level = battery?.let {
        it.getIntExtra(BatteryManager.EXTRA_LEVEL, 0) * 100 / it.getIntExtra(BatteryManager.EXTRA_SCALE, 100).coerceAtLeast(1)
    } ?: 0
    val status = battery?.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
    val charging = status == BatteryManager.BATTERY_STATUS_CHARGING
    val microAmps = context.getSystemService(BatteryManager::class.java)
        .getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW)
    val milliVolts = battery?.getIntExtra(BatteryManager.EXTRA_VOLTAGE, 0) ?: 0
    val watts = if (microAmps == Int.MIN_VALUE) 0f else abs(microAmps.toFloat()) * milliVolts / 1e9f
    val memory = ActivityManager.MemoryInfo().also { context.getSystemService(ActivityManager::class.java).getMemoryInfo(it) }
    val power = if (charging) "CHG ${"%.1f".format(watts)}W"
        else if (status == BatteryManager.BATTERY_STATUS_FULL) "FULL" else "ON BATTERY"
    val ram = "RAM ${"%.1f".format((memory.totalMem - memory.availMem) / 1e9)}/${"%.1f".format(memory.totalMem / 1e9)}GB"
    val time = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date(now))
    val accent = LocalAccent.current

    Column(Modifier.fillMaxWidth().glass(accent).padding(12.dp)) {
        if (style == "compact") Mono("$time  BAT $level%  $power  $ram", size = 11)
        else {
            Mono(time, color = accent, size = 34)
            Mono(SimpleDateFormat("EEEE dd MMM yyyy", Locale.getDefault()).format(Date(now)))
            Mono("BAT $level%  $power")
            Mono(ram)
        }
    }
}

@Composable
private fun AppIcon(app: AppEntry, onTap: (androidx.compose.ui.geometry.Offset) -> Unit) {
    var center by remember { mutableStateOf(androidx.compose.ui.geometry.Offset.Zero) }
    val accent = LocalAccent.current
    val context = LocalContext.current
    Column(
        Modifier.padding(6.dp)
            .onGloballyPositioned { center = it.positionInRoot() + androidx.compose.ui.geometry.Offset(it.size.width / 2f, it.size.height / 2f) }
            .pointerInput(app) { detectTapGestures { onTap(center); launchApp(context, app) } },
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(Modifier.size(58.dp).glass(accent.copy(alpha = 0.7f)).padding(7.dp)) {
            app.icon?.let { Image(it, app.label, Modifier.fillMaxSize()) }
        }
        Text(app.label, color = androidx.compose.ui.graphics.Color.White, fontSize = 11.sp,
            fontFamily = FontFamily.Monospace, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
fun HomePages(apps: List<AppEntry>, config: Config, onTap: (androidx.compose.ui.geometry.Offset) -> Unit, modifier: Modifier) {
    BoxWithConstraints(modifier) {
        val rows = (maxHeight / 100.dp).toInt().coerceAtLeast(1)
        val pages = remember(apps, rows, config.columns) { apps.chunked(rows * config.columns) }
        val pager = rememberPagerState { pages.size.coerceAtLeast(1) }
        HorizontalPager(
            pager,
            Modifier.fillMaxSize(),
            flingBehavior = PagerDefaults.flingBehavior(pager, snapAnimationSpec = spring(
                dampingRatio = 0.8f, stiffness = Spring.StiffnessMediumLow * config.animationSpeed)),
        ) { page ->
            Column(Modifier.fillMaxSize().graphicsLayer {
                // Read inside the layer block so scrolling redraws without recomposing.
                val o = ((pager.currentPage - page) + pager.currentPageOffsetFraction).coerceIn(-1f, 1f)
                val a = abs(o)
                cameraDistance = 12f * density
                when (config.scrollEffect) {
                    "cube" -> { transformOrigin = TransformOrigin(if (o > 0) 1f else 0f, 0.5f); rotationY = -90f * o }
                    "stack" -> if (o > 0) { translationX = size.width * o; scaleX = 1f - 0.25f * a; scaleY = scaleX; alpha = 1f - a }
                    "wheel" -> { transformOrigin = TransformOrigin(0.5f, 1.6f); translationX = size.width * o; rotationZ = -35f * o }
                    "tilt" -> { rotationY = 45f * o; scaleX = 1f - 0.15f * a; scaleY = scaleX }
                    "zoom" -> { scaleX = 1f - 0.5f * a; scaleY = scaleX; alpha = 1f - a }
                    "flip" -> { translationX = size.width * o; rotationY = -180f * o; alpha = if (a < 0.5f) 1f else 0f }
                }
            }) {
                pages.getOrNull(page).orEmpty().chunked(config.columns).forEach { row ->
                    Row(Modifier.fillMaxWidth()) {
                        row.forEach { Box(Modifier.weight(1f), contentAlignment = Alignment.Center) { AppIcon(it, onTap) } }
                        repeat(config.columns - row.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
            }
        }
        Mono("${pager.currentPage + 1}/${pager.pageCount}", Modifier.align(Alignment.BottomCenter), LocalAccent.current, 11)
    }
}

@Composable
fun Drawer(apps: List<AppEntry>, columns: Int, effect: String, onClose: () -> Unit, onExit: () -> Unit,
           onTap: (androidx.compose.ui.geometry.Offset) -> Unit) {
    var query by remember { mutableStateOf("") }
    val accent = LocalAccent.current
    val shown = apps.filter { it.label.contains(query.trim(), ignoreCase = true) }
    Column(Modifier.fillMaxSize().glass(accent).pointerInput(Unit) { detectTapGestures { } }.safeDrawingPadding().padding(12.dp)) {
        EmergencyButton(onExit, Modifier.fillMaxWidth())
        Row(Modifier.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f).border(1.dp, accent, Chamfer).padding(12.dp)) {
                if (query.isEmpty()) Mono("search apps…", color = accent.copy(alpha = 0.6f))
                BasicTextField(query, { query = it }, Modifier.fillMaxWidth(), singleLine = true, cursorBrush = SolidColor(accent),
                    textStyle = TextStyle(color = androidx.compose.ui.graphics.Color.White, fontFamily = FontFamily.Monospace, fontSize = 15.sp))
            }
            Spacer(Modifier.width(8.dp))
            NeonButton("CLOSE", onClick = onClose)
        }
        if (effect != "grid") AppList(shown, effect, onTap)
        else LazyVerticalGrid(GridCells.Fixed(columns), Modifier.fillMaxSize()) {
            items(shown, key = { it.component.flattenToString() }) { AppIcon(it, onTap) }
        }
    }
}
