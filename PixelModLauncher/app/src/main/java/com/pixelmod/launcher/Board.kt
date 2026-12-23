package com.pixelmod.launcher

import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.delay
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.min
import kotlin.math.roundToInt

private data class Slot(val dock: Boolean, val index: Int)

/** Drag state. [preview] is the arrangement shown while dragging; it is saved only on drop. */
private class Drag {
    var id by mutableStateOf<String?>(null)
    var preview by mutableStateOf<Layout?>(null)
    var finger by mutableStateOf(Offset.Zero)
    var slot by mutableStateOf<Slot?>(null)
    var merge by mutableStateOf<String?>(null)
    var removing by mutableStateOf(false)
    var edge by mutableIntStateOf(0)
    var moved = false
    var board = Rect.Zero
    var pager = Rect.Zero
    var dock = Rect.Zero
    var columns = 4
    var rows = 5
    var page = 0
    var iconPx = 0f

    fun clear() { id = null; preview = null; slot = null; merge = null; removing = false; edge = 0 }

    /** Slot under [p] (root coordinates) and the item in it, with whether [p] is near the slot's middle. */
    fun hit(layout: Layout, p: Offset): Triple<Slot, Item?, Boolean>? {
        val cellW: Float
        val cellH: Float
        val center: Offset
        val slot: Slot
        if (dock.contains(p)) {
            cellW = dock.width / columns
            cellH = dock.height
            val start = dock.left + (dock.width - layout.dock.size * cellW) / 2
            val i = floor((p.x - start) / cellW).toInt().coerceIn(0, layout.dock.size)
            slot = Slot(true, i)
            center = Offset(start + (i + 0.5f) * cellW, dock.center.y)
        } else if (pager.contains(p)) {
            cellW = pager.width / columns
            cellH = pager.height / rows
            val col = ((p.x - pager.left) / cellW).toInt().coerceIn(0, columns - 1)
            val row = ((p.y - pager.top) / cellH).toInt().coerceIn(0, rows - 1)
            slot = Slot(false, page * rows * columns + row * columns + col)
            center = Offset(pager.left + (col + 0.5f) * cellW, pager.top + (row + 0.5f) * cellH)
        } else return null
        val item = (if (slot.dock) layout.dock else layout.home).getOrNull(slot.index)
        return Triple(slot, item, (p - center).getDistance() < min(cellW, cellH) * 0.3f)
    }
}

@Composable
fun Board(
    apps: Map<String, AppEntry>,
    layout: Layout,
    config: Config,
    active: Boolean,
    onLayout: (Layout) -> Unit,
    onMenu: (String, Offset) -> Unit,
    onFolder: (String, Offset) -> Unit,
    onTap: (Offset) -> Unit,
    modifier: Modifier = Modifier,
    header: @Composable () -> Unit,
) {
    val drag = remember { Drag() }
    val haptic = LocalHapticFeedback.current
    val current by rememberUpdatedState(layout)
    val save by rememberUpdatedState(onLayout)
    val menu by rememberUpdatedState(onMenu)
    val shown = drag.preview ?: layout
    drag.columns = config.columns
    val rootView = LocalView.current
    // A click each time the drag finds a new slot or folder target.
    LaunchedEffect(drag.slot, drag.merge, drag.removing) {
        if (drag.id != null && drag.moved) { if (drag.merge != null || drag.removing) Haptic.edge(rootView) else Haptic.tick(rootView) }
    }

    fun update(p: Offset) {
        drag.finger = p
        val id = drag.id ?: return
        val view = drag.preview ?: return
        drag.removing = p.y < drag.pager.top
        val side = drag.pager.width * 0.08f
        drag.edge = if (drag.removing || drag.dock.contains(p)) 0
            else if (p.x < drag.pager.left + side) -1 else if (p.x > drag.pager.right - side) 1 else 0
        val hit = if (drag.removing) null else drag.hit(view, p)
        val item = hit?.second
        val merge = if (hit != null && item != null && item.id != id && hit.third && view.find(id)?.isFolder == false) item.id else null
        drag.merge = merge
        drag.slot = if (merge != null || item?.id == id) null else hit?.first
    }

    Box(modifier) {
    Column(
        Modifier.fillMaxSize()
            .onGloballyPositioned { drag.board = it.boundsInRoot() }
            // Long press lifts an icon. Watched before the children so it can take over from tap and swipe.
            .pointerInput(Unit) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                    val start = drag.board.topLeft + down.position
                    val hit = drag.hit(current, start) ?: return@awaitEachGesture
                    val pressed = hit.second
                    val interrupted = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                        while (true) {
                            val event = awaitPointerEvent(PointerEventPass.Initial)
                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                            if (!change.pressed || event.changes.size > 1 ||
                                (change.position - down.position).getDistance() > viewConfiguration.touchSlop
                            ) break
                        }
                        true
                    }
                    if (interrupted != null) return@awaitEachGesture
                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                    if (pressed == null) {
                        // Empty space: offer the home screen menu.
                        menu("", start)
                        do { val event = awaitPointerEvent(PointerEventPass.Initial); event.changes.forEach { it.consume() } }
                        while (event.changes.any { it.pressed })
                        return@awaitEachGesture
                    }
                    drag.id = pressed.id
                    drag.preview = current
                    drag.finger = start
                    drag.moved = false
                    try {
                        while (true) {
                            val event = awaitPointerEvent(PointerEventPass.Initial)
                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                            event.changes.forEach { it.consume() }
                            if (!change.pressed) {
                                val view = drag.preview ?: break
                                val merge = drag.merge
                                val slot = drag.slot
                                if (drag.moved) Haptic.confirm(rootView)
                                if (!drag.moved) menu(pressed.id, start)
                                else save(when {
                                    drag.removing -> view.remove(pressed.id)
                                    merge != null -> view.combine(pressed.id, merge, "folder:${System.currentTimeMillis()}")
                                    slot != null -> view.move(pressed.id, slot.dock, slot.index, drag.columns)
                                    else -> view
                                })
                                break
                            }
                            val p = drag.board.topLeft + change.position
                            if ((p - start).getDistance() > viewConfiguration.touchSlop) drag.moved = true
                            if (drag.moved) update(p)
                        }
                    } finally {
                        drag.clear()
                    }
                }
            }
    ) {
        Box {
            header()
            if (drag.id != null) {
                val lift by animateFloatAsState(if (drag.removing) 1.12f else 1f, spring(0.5f, 500f), label = "remove")
                Box(Modifier.align(Alignment.TopCenter).graphicsLayer { scaleX = lift; scaleY = lift }
                    .background(if (drag.removing) Danger else Panel, Rounded).padding(horizontal = 28.dp, vertical = 12.dp)) {
                    Mono("Remove", color = if (drag.removing) Color.Black else Danger)
                }
            }
        }
        Spacer(Modifier.height(12.dp))

        BoxWithConstraints(Modifier.fillMaxWidth().weight(1f)) {
            val rows = ((maxHeight - 20.dp) / 100.dp).toInt().coerceAtLeast(1)
            drag.rows = rows
            val per = rows * config.columns
            val pageCount = ((shown.home.size + per - 1) / per).coerceAtLeast(1) + if (drag.id != null) 1 else 0
            val count by rememberUpdatedState(pageCount)
            val pager = rememberPagerState { count }
            drag.page = pager.currentPage
            LaunchedEffect(pager) { snapshotFlow { pager.currentPage }.drop(1).collect { Haptic.tick(rootView) } }
            val cellW = constraints.maxWidth / config.columns
            val cellH = with(LocalDensity.current) { (maxHeight - 20.dp).roundToPx() } / rows

            // Holding over a slot makes room there; holding at a side edge turns the page.
            LaunchedEffect(drag.slot) {
                val slot = drag.slot ?: return@LaunchedEffect
                delay(280)
                val id = drag.id ?: return@LaunchedEffect
                drag.preview = drag.preview?.move(id, slot.dock, slot.index, drag.columns)
            }
            LaunchedEffect(drag.edge) {
                while (drag.edge != 0) {
                    delay(550)
                    val next = (pager.currentPage + drag.edge).coerceIn(0, count - 1)
                    pager.animateScrollToPage(next)
                }
            }

            HorizontalPager(
                pager,
                Modifier.fillMaxWidth().padding(bottom = 20.dp).fillMaxHeight().onGloballyPositioned { drag.pager = it.boundsInRoot() },
                userScrollEnabled = drag.id == null,
                beyondViewportPageCount = 1,
                flingBehavior = PagerDefaults.flingBehavior(pager, snapAnimationSpec = spring(0.82f, 320f * config.animationSpeed)),
            ) { page ->
                Box(Modifier.fillMaxSize().pageEffect(pager, page, config.scrollEffect)) {
                    shown.home.drop(page * per).take(per).forEachIndexed { index, item ->
                        key(item.id) {
                            val target = IntOffset(index % config.columns * cellW, index / config.columns * cellH)
                            val offset by animateIntOffsetAsState(target, spring(0.75f, 380f * config.animationSpeed), label = "slot")
                            Cell(item, apps, drag, active, index, config, onTap, onFolder,
                                Modifier.offset { offset }.size(with(LocalDensity.current) { cellW.toDp() }, with(LocalDensity.current) { cellH.toDp() }), label = config.labels)
                        }
                    }
                }
            }
            val accent = LocalAccent.current
            Canvas(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(12.dp)) {
                val gap = 14.dp.toPx()
                val begin = size.width / 2f - gap * (pager.pageCount - 1) / 2f
                val position = pager.currentPage + pager.currentPageOffsetFraction
                repeat(pager.pageCount) {
                    val near = (1f - abs(position - it)).coerceIn(0f, 1f)
                    drawCircle(accent.copy(alpha = 0.3f + 0.7f * near), (2.5f + near).dp.toPx(), Offset(begin + gap * it, size.height / 2f))
                }
            }
        }

        Spacer(Modifier.height(8.dp))
        BoxWithConstraints(Modifier.fillMaxWidth().height(84.dp).background(Soft, RoundedCornerShape(30.dp))
            .onGloballyPositioned { drag.dock = it.boundsInRoot() }.testTag("dock")) {
            val cell = constraints.maxWidth / config.columns
            val start = (constraints.maxWidth - cell * shown.dock.size) / 2
            if (shown.dock.isEmpty()) Mono("Drag favourites here", Modifier.align(Alignment.Center), Color.White.copy(alpha = 0.4f), 12)
            shown.dock.forEachIndexed { index, item ->
                key(item.id) {
                    val x by animateIntAsState(start + index * cell, spring(0.75f, 380f * config.animationSpeed), label = "dock")
                    Cell(item, apps, drag, active, index, config, onTap, onFolder,
                        Modifier.offset { IntOffset(x, 0) }.width(with(LocalDensity.current) { cell.toDp() }).fillMaxHeight(), label = false)
                }
            }
        }
    }

    // The lifted icon follows the finger.
    val lifted = drag.id?.let { shown.find(it) }
    if (lifted != null) {
        val grow = remember(lifted.id) { Animatable(1f) }
        LaunchedEffect(lifted.id) { grow.animateTo(1.25f, spring(0.55f, 500f)) }
        ItemImage(lifted, apps, size = config.iconSize, modifier = Modifier.graphicsLayer {
            val half = (config.iconSize / 2).dp.toPx()
            // Positions are in screen coordinates; draw relative to the board.
            translationX = drag.finger.x - drag.board.left - half
            translationY = drag.finger.y - drag.board.top - half * 2
            scaleX = grow.value
            scaleY = grow.value
            alpha = 0.95f
        })
    }
    }
}

@Composable
private fun Cell(item: Item, apps: Map<String, AppEntry>, drag: Drag, active: Boolean, index: Int, config: Config,
                 onTap: (Offset) -> Unit, onFolder: (String, Offset) -> Unit, modifier: Modifier, label: Boolean = true) {
    val context = LocalContext.current
    val view = LocalView.current
    val speed = config.animationSpeed
    var center by remember { mutableStateOf(Offset.Zero) }
    // Icons pop in one after another whenever home comes back.
    val appear = remember { Animatable(0f) }
    LaunchedEffect(active) {
        if (active) {
            delay((index * 18L / speed).toLong())
            appear.animateTo(1f, spring(0.6f, 420f * speed))
        } else appear.snapTo(0f)
    }
    val target = drag.merge == item.id
    val swell by animateFloatAsState(if (target) 1.22f else 1f, spring(0.5f, 500f), label = "merge")
    val wobble = if (drag.id != null && drag.id != item.id) {
        val loop = rememberInfiniteTransition(label = "wobble")
        loop.animateFloat(-1.6f, 1.6f, infiniteRepeatable(tween(130 + index % 3 * 15), RepeatMode.Reverse), label = "angle")
    } else null
    val name = item.name ?: apps[item.apps[0]]?.label.orEmpty()

    Column(
        modifier
            .testTag(item.name?.let { "folder" } ?: name)
            .onGloballyPositioned { center = it.boundsInRoot().center }
            .graphicsLayer {
                alpha = if (drag.id == item.id) 0f else appear.value.coerceIn(0f, 1f)
                scaleX = (0.6f + 0.4f * appear.value) * swell
                scaleY = scaleX
                rotationZ = wobble?.value ?: 0f
            }
            .pressable {
                if (item.isFolder) onFolder(item.id, center)
                else apps[item.apps[0]]?.let { onTap(center); openFrom(context, view, it, center) }
            },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        ItemImage(item, apps, Modifier, config.iconSize)
        if (label) {
            Spacer(Modifier.height(7.dp))
            Text(name, color = Color.White, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                style = TextStyle(shadow = Shadow(Color(0xAA000000), Offset(0f, 2f), 8f)))
        }
    }
}

@Composable
fun ItemImage(item: Item, apps: Map<String, AppEntry>, modifier: Modifier, size: Int = 56) {
    if (!item.isFolder) {
        apps[item.apps[0]]?.icon?.let { Image(it, apps[item.apps[0]]?.label, modifier.size(size.dp)) }
            ?: Spacer(modifier.size(size.dp))
        return
    }
    val gap = (size * 0.07f).dp
    Column(modifier.size(size.dp).background(Color(0x55FFFFFF), RoundedCornerShape((size * 0.32f).dp)).padding((size * 0.125f).dp),
        verticalArrangement = Arrangement.spacedBy(gap)) {
        val small = Modifier.size((size * 0.34f).dp)
        item.apps.take(4).chunked(2).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(gap)) {
                row.forEach { key -> apps[key]?.icon?.let { Image(it, null, small) } ?: Spacer(small) }
            }
        }
    }
}

private fun Modifier.pageEffect(pager: PagerState, page: Int, effect: String) = graphicsLayer {
    // Read inside the layer block so scrolling redraws without recomposing.
    val o = ((pager.currentPage - page) + pager.currentPageOffsetFraction).coerceIn(-1f, 1f)
    val a = abs(o)
    cameraDistance = 12f * density
    when (effect) {
        "smooth" -> { scaleX = 1f - 0.14f * a; scaleY = scaleX; alpha = 1f - 0.7f * a; rotationY = 14f * o }
        "cube" -> { transformOrigin = TransformOrigin(if (o > 0) 1f else 0f, 0.5f); rotationY = -90f * o }
        "stack" -> if (o > 0) { translationX = size.width * o; scaleX = 1f - 0.25f * a; scaleY = scaleX; alpha = 1f - a }
        "wheel" -> { transformOrigin = TransformOrigin(0.5f, 1.6f); translationX = size.width * o; rotationZ = -35f * o }
        "tilt" -> { rotationY = 45f * o; scaleX = 1f - 0.15f * a; scaleY = scaleX }
        "zoom" -> { scaleX = 1f - 0.5f * a; scaleY = scaleX; alpha = 1f - a }
        "flip" -> { translationX = size.width * o; rotationY = -180f * o; alpha = if (a < 0.5f) 1f else 0f }
    }
}
