package com.pixelmod.launcher

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CutCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.cos
import kotlin.math.sin
import kotlin.random.Random

val Panel = Color(0xCC0A0F1A)
val Chamfer = CutCornerShape(topStart = 12.dp, bottomEnd = 12.dp)
val Danger = Color(0xFFFF4560)

val LocalAccent = staticCompositionLocalOf { Color(0xFF00E5FF) }

fun parseColor(hex: String): Color =
    runCatching { Color(android.graphics.Color.parseColor(hex)) }.getOrDefault(Color(0xFF00E5FF))

fun Modifier.glass(accent: Color) = background(Panel, Chamfer).border(1.dp, accent, Chamfer)

@Composable
fun Mono(text: String, modifier: Modifier = Modifier, color: Color = Color.White, size: Int = 13, lines: Int = Int.MAX_VALUE) =
    Text(text, modifier, color = color, fontSize = size.sp, fontFamily = FontFamily.Monospace, maxLines = lines)

@Composable
fun NeonButton(label: String, modifier: Modifier = Modifier, color: Color = LocalAccent.current, onClick: () -> Unit) {
    Box(modifier.glass(color).clickable(onClick = onClick).padding(horizontal = 14.dp, vertical = 10.dp)) {
        Mono(label, color = color)
    }
}

@Composable
fun EmergencyButton(onClick: () -> Unit, modifier: Modifier = Modifier) =
    NeonButton("⚠ EMERGENCY EXIT / STOCK LAUNCHER", modifier, Danger, onClick)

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
