package com.pixelmod.launcher

import android.content.Context
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.platform.LocalView
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.Orientation
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.animation.*
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt

/** [id] is a layout item, or an app when opened from the drawer or a folder. */
data class MenuTarget(val id: String, val at: Offset, val folder: String? = null, val drawer: Boolean = false)

fun appInfo(context: Context, app: AppEntry) {
    runCatching {
        context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.parse("package:${app.component.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}

fun uninstall(context: Context, app: AppEntry) {
    runCatching {
        context.startActivity(Intent(Intent.ACTION_DELETE, Uri.parse("package:${app.component.packageName}"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}

/** A small menu that springs out of the pressed spot. */
@Composable
fun PopupMenu(at: Offset, title: String, actions: List<Pair<String, () -> Unit>>, onClose: () -> Unit) {
    val grow = remember(at, title) { Animatable(0f) }
    LaunchedEffect(at, title) { grow.animateTo(1f, spring(0.65f, 500f)) }
    Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures { onClose() } }) {
        Column(
            Modifier
                .layout { measurable, constraints ->
                    val placed = measurable.measure(Constraints(maxWidth = constraints.maxWidth))
                    layout(constraints.maxWidth, constraints.maxHeight) {
                        val x = (at.x.roundToInt() - placed.width / 2).coerceIn(0, (constraints.maxWidth - placed.width).coerceAtLeast(0))
                        val above = at.y.roundToInt() - placed.height - 40.dp.roundToPx()
                        val y = if (above > 40.dp.roundToPx()) above else at.y.roundToInt() + 40.dp.roundToPx()
                        placed.place(x, y)
                    }
                }
                .graphicsLayer { scaleX = 0.6f + 0.4f * grow.value; scaleY = scaleX; alpha = grow.value.coerceIn(0f, 1f) }
                .width(220.dp).background(Panel, Rounded).padding(8.dp)
        ) {
            Mono(title, Modifier.padding(horizontal = 14.dp, vertical = 8.dp), Color.White.copy(alpha = 0.5f), 12, 1)
            actions.forEach { (label, run) ->
                Box(Modifier.fillMaxWidth().pressable { onClose(); run() }.padding(horizontal = 14.dp, vertical = 12.dp)) {
                    Mono(label, color = if (label == "Uninstall") Danger else Color.White, size = 15)
                }
            }
        }
    }
}

/** An opened folder grows out of its icon. */
@Composable
fun Folder(item: Item?, origin: TransformOrigin, apps: Map<String, AppEntry>, onClose: () -> Unit,
           onRename: (String) -> Unit, onOpen: (AppEntry, Offset) -> Unit, onMenu: (String, Offset) -> Unit) {
    var last by remember { mutableStateOf<Item?>(null) }
    if (item != null) last = item
    AnimatedVisibility(item != null,
        enter = fadeIn() + scaleIn(spring(0.72f, 420f), 0.2f, origin),
        exit = fadeOut(spring(1f, 600f)) + scaleOut(spring(1f, 500f), 0.2f, origin)) {
        val folder = last ?: return@AnimatedVisibility
        // The card follows a downward swipe and can be caught while it springs back.
        val pull = remember { Animatable(0f) }
        val scope = rememberCoroutineScope()
        val view = LocalView.current
        Box(Modifier.fillMaxSize().background(Color(0x99000000)).pointerInput(Unit) { detectTapGestures { onClose() } },
            contentAlignment = Alignment.Center) {
            Column(Modifier.padding(24.dp).fillMaxWidth()
                .graphicsLayer { translationY = pull.value }
                .draggable(rememberDraggableState { d -> scope.launch { pull.snapTo((pull.value + d).coerceAtLeast(0f)) } },
                    Orientation.Vertical, startDragImmediately = pull.isRunning,
                    onDragStopped = { v ->
                        if (pull.value > 180f || v > 1000f) { Haptic.edge(view); onClose() }
                        else scope.launch { pull.animateTo(0f, spring(0.6f, 400f), v) }
                    })
                .testTag("folderCard")
                .background(Panel, Rounded)
                .pointerInput(Unit) { detectTapGestures { } }.padding(16.dp),
                horizontalAlignment = Alignment.CenterHorizontally) {
                Box(Modifier.padding(bottom = 10.dp).size(36.dp, 4.dp).background(Soft, Rounded))
                var name by remember(folder.id) { mutableStateOf(folder.name.orEmpty()) }
                BasicTextField(name, { name = it.take(24); onRename(name) }, Modifier.fillMaxWidth().padding(bottom = 12.dp),
                    singleLine = true, cursorBrush = SolidColor(LocalAccent.current),
                    textStyle = TextStyle(Color.White, 20.sp, textAlign = TextAlign.Center))
                Column(Modifier.heightIn(max = 340.dp).verticalScroll(rememberScrollState(), enabled = folder.apps.size > 9)) {
                    folder.apps.mapNotNull { apps[it] }.chunked(3).forEachIndexed { r, row ->
                        Row(Modifier.fillMaxWidth()) {
                            row.forEachIndexed { c, app ->
                                val pop = remember(app.component) { Animatable(0f) }
                                LaunchedEffect(app.component) { delay((r * 3 + c) * 30L); pop.animateTo(1f, spring(0.55f, 420f)) }
                                Box(Modifier.weight(1f).graphicsLayer { scaleX = 0.5f + 0.5f * pop.value; scaleY = scaleX; alpha = pop.value.coerceIn(0f, 1f) }) {
                                    AppIcon(app, { onOpen(app, it) }, { onMenu(app.component.flattenToString(), it) })
                                }
                            }
                            repeat(3 - row.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
                Mono("Hold an app to move it out", color = Color.White.copy(alpha = 0.4f), size = 11)
            }
        }
    }
}
