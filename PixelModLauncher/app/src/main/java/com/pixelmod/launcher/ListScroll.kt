package com.pixelmod.launcher

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlin.math.sin

/** Where a row sits in the visible list: 0 = top, 1 = bottom. */
private fun LazyListState.place(index: Int): Float {
    val info = layoutInfo
    val item = info.visibleItemsInfo.firstOrNull { it.index == index } ?: return 0.5f
    val height = (info.viewportEndOffset - info.viewportStartOffset).coerceAtLeast(1)
    return ((item.offset + item.size / 2 - info.viewportStartOffset).toFloat() / height).coerceIn(0f, 1f)
}

/** Scrolling app list with per-row effects, modelled on the Cask style menu. */
@Composable
fun AppList(apps: List<AppEntry>, effect: String, state: LazyListState, onOpen: (AppEntry, Offset) -> Unit,
            onHold: (AppEntry, Offset) -> Unit, reveal: () -> Float) {
    val accent = LocalAccent.current
    LazyColumn(Modifier.fillMaxSize(), state) {
        itemsIndexed(apps, key = { _, a -> a.component.flattenToString() }) { index, app ->
            var center by remember { mutableStateOf(Offset.Zero) }
            val color by remember(effect, index, accent) {
                derivedStateOf {
                    when (effect) {
                        "color" -> if (state.isScrollInProgress) Color.hsv(state.place(index) * 359f, 0.8f, 1f) else Color.White
                        "permanent color" -> Color.hsv((index * 29 % 360).toFloat(), 0.8f, 1f)
                        else -> Color.White
                    }
                }
            }
            Row(
                Modifier.fillMaxWidth()
                    .onGloballyPositioned { center = it.positionInRoot() + Offset(it.size.width / 2f, it.size.height / 2f) }
                    .graphicsLayer {
                        val p = state.place(index)
                        val side = p * 2f - 1f
                        // 0 across the middle of the list, rising to 1 at either edge.
                        val edge = ((abs(side) - 0.5f) * 2f).coerceIn(0f, 1f)
                        cameraDistance = 16f * density
                        // Rows trail behind one another while the drawer rises.
                        val lag = (1f - reveal()) * index.coerceAtMost(10) * 26.dp.toPx()
                        when (effect) {
                            "smooth" -> { scaleX = 1f - 0.06f * edge * edge; scaleY = scaleX; alpha = 1f - 0.55f * edge * edge }
                            "fade" -> alpha = 1f - edge
                            "flip" -> rotationX = -90f * side * edge
                            "bounce" -> translationX = abs(sin(p * 9.42f)) * 48.dp.toPx()
                            "rotate" -> rotationZ = 25f * side * edge
                            "zoom" -> { scaleX = 1f - 0.5f * edge; scaleY = scaleX }
                            "drop" -> { translationY = -size.height * edge; alpha = 1f - edge * 0.7f }
                            "stretch" -> scaleX = 1f + 0.35f * edge
                            "slide" -> translationX = size.width * edge * 0.6f
                            "glitch" -> if (state.isScrollInProgress) {
                                val n = (state.firstVisibleItemScrollOffset * 31 + index * 97) % 41 - 20
                                translationX = n * density
                                alpha = if (n % 7 == 0) 0.4f else 1f
                            }
                        }
                        translationY += lag
                    }
                    .pressable(onLongClick = { onHold(app, center) }) { onOpen(app, center) }
                    .padding(horizontal = 8.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                app.icon?.let { Image(it, null, Modifier.size(44.dp)) }
                Spacer(Modifier.width(18.dp))
                Mono(app.label, color = color, size = 16, lines = 1)
            }
        }
    }
}
