package com.pixelmod.launcher

import android.app.ActivityManager
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.geometry.Offset
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.background
import androidx.compose.foundation.Canvas
import android.view.View
import android.app.ActivityOptions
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

private val iconCache = java.util.concurrent.ConcurrentHashMap<String, ImageBitmap>()

fun loadApps(context: Context): List<AppEntry> {
    val pm = context.packageManager
    val query = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
    return pm.queryIntentActivities(query, PackageManager.ResolveInfoFlags.of(0))
        .filter { it.activityInfo.packageName != context.packageName }
        .map { info ->
            AppEntry(
                info.loadLabel(pm).toString(),
                ComponentName(info.activityInfo.packageName, info.activityInfo.name),
                runCatching {
                    // sourceDir changes when an app is updated, so stale icons are not reused.
                    iconCache.getOrPut(info.activityInfo.name + info.activityInfo.applicationInfo.sourceDir) {
                        info.loadIcon(pm).toBitmap(168, 168).asImageBitmap().also { it.prepareToDraw() }
                    }
                }.getOrNull(),
            )
        }.sortedBy { it.label.lowercase() }
}

fun launchApp(context: Context, app: AppEntry, options: android.os.Bundle? = null) {
    runCatching {
        context.startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .setComponent(app.component)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED), options)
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

    val clock = SimpleDateFormat("h:mm", Locale.getDefault()).format(Date(now))
    val date = SimpleDateFormat("EEEE, d MMMM", Locale.getDefault()).format(Date(now))
    val info = "$level%  ·  ${power.lowercase()}  ·  ${ram.lowercase().replace("gb", " GB")}"
    Column(Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
        if (style == "compact") Mono("$clock  ·  $info", color = accent, size = 12)
        else {
            Mono(clock, color = accent, size = 72, weight = FontWeight.Thin)
            Mono(date, size = 16)
            Mono(info, color = Color.White.copy(alpha = 0.6f), size = 12)
        }
    }
}

/** Opens the app with a reveal that grows out of the tapped spot. */
fun openFrom(context: Context, view: View, app: AppEntry, center: Offset) {
    val options = ActivityOptions.makeClipRevealAnimation(view, center.x.toInt() - 60, center.y.toInt() - 60, 120, 120)
    launchApp(context, app, options.toBundle())
}

@Composable
private fun AppIcon(app: AppEntry, onTap: (Offset) -> Unit) {
    var center by remember { mutableStateOf(Offset.Zero) }
    val context = LocalContext.current
    val view = LocalView.current
    Column(
        Modifier.fillMaxWidth()
            .onGloballyPositioned { center = it.positionInRoot() + Offset(it.size.width / 2f, it.size.height / 2f) }
            .pressable { onTap(center); openFrom(context, view, app, center) }
            .padding(vertical = 8.dp, horizontal = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        app.icon?.let { Image(it, app.label, Modifier.size(56.dp)) } ?: Spacer(Modifier.size(56.dp))
        Spacer(Modifier.height(7.dp))
        Text(app.label, color = Color.White, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
fun HomePages(apps: List<AppEntry>, config: Config, onTap: (Offset) -> Unit, modifier: Modifier) {
    BoxWithConstraints(modifier) {
        val rows = ((maxHeight - 20.dp) / 104.dp).toInt().coerceAtLeast(1)
        val rowHeight = (maxHeight - 20.dp) / rows
        val pages = remember(apps, rows, config.columns) { apps.chunked(rows * config.columns) }
        val pager = rememberPagerState { pages.size.coerceAtLeast(1) }
        HorizontalPager(
            pager,
            Modifier.fillMaxSize(),
            beyondViewportPageCount = 1,
            flingBehavior = PagerDefaults.flingBehavior(pager, snapAnimationSpec = spring(
                dampingRatio = 0.9f, stiffness = 350f * config.animationSpeed)),
        ) { page ->
            Column(Modifier.fillMaxSize().graphicsLayer {
                // Read inside the layer block so scrolling redraws without recomposing.
                val o = ((pager.currentPage - page) + pager.currentPageOffsetFraction).coerceIn(-1f, 1f)
                val a = abs(o)
                cameraDistance = 12f * density
                when (config.scrollEffect) {
                    "smooth" -> { scaleX = 1f - 0.07f * a; scaleY = scaleX; alpha = 1f - 0.6f * a }
                    "cube" -> { transformOrigin = TransformOrigin(if (o > 0) 1f else 0f, 0.5f); rotationY = -90f * o }
                    "stack" -> if (o > 0) { translationX = size.width * o; scaleX = 1f - 0.25f * a; scaleY = scaleX; alpha = 1f - a }
                    "wheel" -> { transformOrigin = TransformOrigin(0.5f, 1.6f); translationX = size.width * o; rotationZ = -35f * o }
                    "tilt" -> { rotationY = 45f * o; scaleX = 1f - 0.15f * a; scaleY = scaleX }
                    "zoom" -> { scaleX = 1f - 0.5f * a; scaleY = scaleX; alpha = 1f - a }
                    "flip" -> { translationX = size.width * o; rotationY = -180f * o; alpha = if (a < 0.5f) 1f else 0f }
                }
            }) {
                pages.getOrNull(page).orEmpty().chunked(config.columns).forEach { row ->
                    Row(Modifier.fillMaxWidth().height(rowHeight), verticalAlignment = Alignment.CenterVertically) {
                        row.forEach { Box(Modifier.weight(1f)) { AppIcon(it, onTap) } }
                        repeat(config.columns - row.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
            }
        }
        val accent = LocalAccent.current
        // Page dots, drawn without recomposing while swiping.
        Canvas(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(12.dp)) {
            val gap = 14.dp.toPx()
            val start = size.width / 2f - gap * (pager.pageCount - 1) / 2f
            val position = pager.currentPage + pager.currentPageOffsetFraction
            repeat(pager.pageCount) {
                val near = (1f - abs(position - it)).coerceIn(0f, 1f)
                drawCircle(accent.copy(alpha = 0.3f + 0.7f * near), (2.5f + near).dp.toPx(),
                    Offset(start + gap * it, size.height / 2f))
            }
        }
    }
}

@Composable
fun Drawer(apps: List<AppEntry>, columns: Int, effect: String, sheet: Sheet, onExit: () -> Unit, onTap: (Offset) -> Unit) {
    var query by remember { mutableStateOf("") }
    val focus = LocalFocusManager.current
    val grid = rememberLazyGridState()
    val list = rememberLazyListState()
    val shown = remember(apps, query) { apps.filter { it.label.contains(query.trim(), ignoreCase = true) } }
    val closed by remember { derivedStateOf { sheet.progress == 0f } }
    LaunchedEffect(closed) {
        if (closed) { query = ""; focus.clearFocus(); list.scrollToItem(0); grid.scrollToItem(0) }
    }
    // Pulling down from the top of the list drags the drawer closed.
    val connection = remember(sheet) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (source != NestedScrollSource.UserInput || sheet.progress >= 1f || sheet.progress <= 0f) return Offset.Zero
                sheet.drag(available.y)
                return Offset(0f, available.y)
            }
            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                if (source != NestedScrollSource.UserInput || available.y <= 0f) return Offset.Zero
                sheet.drag(available.y)
                return Offset(0f, available.y)
            }
            override suspend fun onPreFling(available: Velocity): Velocity {
                if (sheet.progress >= 1f) return Velocity.Zero
                sheet.release(available.y)
                return available
            }
        }
    }
    Column(
        Modifier.fillMaxSize()
            .graphicsLayer {
                sheet.height = size.height.coerceAtLeast(1f)
                translationY = (1f - sheet.progress) * size.height
                alpha = if (sheet.progress == 0f) 0f else 1f
            }
            .background(Panel, Rounded)
            .draggable(rememberDraggableState { sheet.drag(it) }, Orientation.Vertical, onDragStopped = { sheet.release(it) })
            .pointerInput(Unit) { detectTapGestures { } }
            .nestedScroll(connection)
            .safeDrawingPadding()
            .padding(horizontal = 16.dp, vertical = 8.dp)
    ) {
        Box(Modifier.align(Alignment.CenterHorizontally).size(36.dp, 4.dp).background(Soft, Rounded))
        Spacer(Modifier.height(12.dp))
        Box(Modifier.fillMaxWidth().background(Soft, Rounded).padding(horizontal = 18.dp, vertical = 13.dp)) {
            if (query.isEmpty()) Mono("Search apps", color = Color.White.copy(alpha = 0.5f), size = 15)
            BasicTextField(query, { query = it }, Modifier.fillMaxWidth(), singleLine = true,
                cursorBrush = SolidColor(LocalAccent.current), textStyle = TextStyle(color = Color.White, fontSize = 15.sp))
        }
        Spacer(Modifier.height(8.dp))
        Box(Modifier.weight(1f)) {
            if (effect != "grid") AppList(shown, effect, list, onTap)
            else LazyVerticalGrid(GridCells.Fixed(columns), Modifier.fillMaxSize(), grid) {
                items(shown, key = { it.component.flattenToString() }) { AppIcon(it, onTap) }
            }
        }
        EmergencyButton(onExit, Modifier.align(Alignment.CenterHorizontally))
    }
}
