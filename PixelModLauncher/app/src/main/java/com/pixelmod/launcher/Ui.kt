package com.pixelmod.launcher

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import kotlin.random.Random

val Panel = Color(0xF20B0B0D)
val Soft = Color(0x1AFFFFFF)
val Rounded = RoundedCornerShape(22.dp)
val Danger = Color(0xFFFF7A85)

val LocalAccent = staticCompositionLocalOf { Color(0xFFEDEDED) }

fun parseColor(hex: String): Color =
    runCatching { Color(android.graphics.Color.parseColor(hex)) }.getOrDefault(Color(0xFFEDEDED))

/** Tap target that gently shrinks while held and springs back. */
@Composable
@OptIn(ExperimentalFoundationApi::class)
fun Modifier.pressable(onLongClick: (() -> Unit)? = null, onClick: () -> Unit): Modifier {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val scale by animateFloatAsState(if (pressed) 0.91f else 1f, spring(0.6f, 700f), label = "press")
    return graphicsLayer { scaleX = scale; scaleY = scale }
        .combinedClickable(interactionSource = source, indication = null, onLongClick = onLongClick, onClick = onClick)
}

@Composable
fun Mono(text: String, modifier: Modifier = Modifier, color: Color = Color.White, size: Int = 14, lines: Int = Int.MAX_VALUE,
         weight: FontWeight = FontWeight.Normal, font: FontFamily = FontFamily.SansSerif) =
    Text(text, modifier, color = color, fontSize = size.sp, fontFamily = font, fontWeight = weight, maxLines = lines,
        style = TextStyle(shadow = Shadow(Color(0x66000000), Offset(0f, 2f), 6f)))

@Composable
fun NeonButton(label: String, modifier: Modifier = Modifier, color: Color = LocalAccent.current, onClick: () -> Unit) {
    Box(modifier.pressable(onClick = onClick).background(Soft, Rounded).padding(horizontal = 18.dp, vertical = 11.dp)) {
        Mono(label, color = color, weight = FontWeight.Medium)
    }
}

@Composable
fun EmergencyButton(onClick: () -> Unit, modifier: Modifier = Modifier) =
    NeonButton("Emergency exit", modifier, Danger, onClick)

/** Position of the app drawer: 0 closed, 1 open. Follows the finger, then springs to rest. */
class Sheet(private val scope: CoroutineScope) {
    var progress by mutableFloatStateOf(0f)
        private set
    var height = 1f
    var speed = 1f
    private var job: Job? = null
    /** True while springing: a touch then grabs it at once. */
    var moving by mutableStateOf(false)
        private set

    fun drag(dy: Float) {
        job?.cancel()
        moving = false
        progress = (progress - dy / height).coerceIn(0f, 1f)
    }

    fun settle(open: Boolean, velocity: Float = 0f) {
        job?.cancel()
        moving = true
        job = scope.launch {
            animate(progress, if (open) 1f else 0f, -velocity / height, spring(0.92f, 380f * speed, 0.0005f)) { v, _ ->
                progress = v.coerceIn(0f, 1f)
            }
            moving = false
        }
    }

    /** A flick decides the direction; a slow release goes to the nearer side. */
    fun release(velocity: Float) =
        settle(if (abs(velocity) > 600f) velocity < 0 else progress > 0.4f, velocity)
}

private class Particle(var pos: Offset, val vel: Offset, var life: Float)

/** Particles drawn inside our own window only. Frames are requested only while particles exist. */
class Particles {
    private val items = ArrayList<Particle>()
    var active by mutableStateOf(false)
        private set
    private var tick by mutableIntStateOf(0)

    fun burst(at: Offset, count: Int, power: Float = 1f) {
        repeat(count) {
            val a = Random.nextFloat() * 6.283f
            val v = (150f + Random.nextFloat() * 650f) * power
            items += Particle(at, Offset(cos(a) * v, sin(a) * v), 1f)
        }
        if (items.size > 400) items.subList(0, items.size - 400).clear()
        active = items.isNotEmpty()
    }

    @Composable
    fun Layer(color: Color, speed: Float) {
        LaunchedEffect(active, speed) {
            var previous = withFrameNanos { it }
            while (active) {
                withFrameNanos { now ->
                    val dt = ((now - previous) / 1e9f).coerceAtMost(0.05f)
                    previous = now
                    items.forEach { it.pos += it.vel * dt; it.life -= dt * 1.8f * speed }
                    items.removeAll { it.life <= 0f }
                    active = items.isNotEmpty()
                    tick++
                }
            }
        }
        Canvas(Modifier.fillMaxSize()) {
            tick // redraw each frame
            items.forEach { drawCircle(color.copy(alpha = it.life.coerceIn(0f, 1f)), 2f + 5f * it.life, it.pos) }
        }
    }
}
