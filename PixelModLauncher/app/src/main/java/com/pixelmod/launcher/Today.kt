package com.pixelmod.launcher

import android.content.Context
import android.os.BatteryManager
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.geometry.Size
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.snapping.rememberSnapFlingBehavior
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

val WIDGETS = listOf("weather", "clock", "calendar", "battery", "timer", "note")
val TINTS = listOf(0xFF17171B, 0xFF10243F, 0xFF2A1640, 0xFF0F3027, 0xFF3A1D14)

data class Widget(val type: String, val wide: Boolean, val tint: Int = 0)

/** What is on the Today page. Kept private to the app, so your city is never put in shared storage. */
data class TodayState(
    val widgets: List<Widget> = listOf(Widget("weather", true, 1), Widget("clock", false), Widget("battery", false),
        Widget("calendar", true), Widget("timer", false, 2), Widget("note", false)),
    val city: String = "", val lat: Double = 0.0, val lon: Double = 0.0,
    val fahrenheit: Boolean = true, val note: String = "",
)

class TodayStore(context: Context) {
    private val file = File(context.filesDir, "today.json")
    fun load(): TodayState = runCatching {
        val j = JSONObject(file.readText())
        val a = j.getJSONArray("widgets")
        val widgets = List(a.length()) { a.getJSONObject(it) }
            .map { Widget(it.getString("type"), it.getBoolean("wide"), it.optInt("tint").coerceIn(0, TINTS.lastIndex)) }
            .filter { it.type in WIDGETS }
        TodayState(widgets, j.optString("city"), j.optDouble("lat", 0.0), j.optDouble("lon", 0.0),
            j.optBoolean("fahrenheit", true), j.optString("note"))
    }.getOrDefault(TodayState())

    fun save(s: TodayState) {
        runCatching {
            file.writeText(JSONObject()
                .put("widgets", JSONArray(s.widgets.map { JSONObject().put("type", it.type).put("wide", it.wide).put("tint", it.tint) }))
                .put("city", s.city).put("lat", s.lat).put("lon", s.lon).put("fahrenheit", s.fahrenheit).put("note", s.note).toString())
        }
    }
}

data class Hour(val time: String, val temp: Int, val code: Int)
data class Day(val date: String, val low: Int, val high: Int, val code: Int)
data class Weather(val temp: Int, val feels: Int, val code: Int, val day: Boolean, val humidity: Int,
                   val wind: Int, val hours: List<Hour>, val days: List<Day>)

fun parseWeather(text: String): Weather {
    val j = JSONObject(text)
    val c = j.getJSONObject("current")
    val h = j.getJSONObject("hourly")
    val d = j.getJSONObject("daily")
    val now = c.getString("time").take(13)
    val times = h.getJSONArray("time")
    val start = (0 until times.length()).firstOrNull { times.getString(it).take(13) >= now } ?: 0
    fun temp(a: JSONArray, i: Int) = a.getDouble(i).roundToInt()
    return Weather(
        c.getDouble("temperature_2m").roundToInt(), c.getDouble("apparent_temperature").roundToInt(),
        c.getInt("weather_code"), c.getInt("is_day") == 1, c.getInt("relative_humidity_2m"),
        c.getDouble("wind_speed_10m").roundToInt(),
        (start until minOf(start + 12, times.length())).map {
            Hour(times.getString(it), temp(h.getJSONArray("temperature_2m"), it), h.getJSONArray("weather_code").getInt(it))
        },
        (0 until d.getJSONArray("time").length()).map {
            Day(d.getJSONArray("time").getString(it), temp(d.getJSONArray("temperature_2m_min"), it),
                temp(d.getJSONArray("temperature_2m_max"), it), d.getJSONArray("weather_code").getInt(it))
        },
    )
}

fun describe(code: Int) = when (code) {
    0 -> "Clear"; 1, 2 -> "Partly cloudy"; 3 -> "Cloudy"; 45, 48 -> "Fog"; in 51..57 -> "Drizzle"
    in 61..67, in 80..82 -> "Rain"; in 71..77, 85, 86 -> "Snow"; in 95..99 -> "Storm"; else -> "Weather"
}

@Composable
private fun Glyph(code: Int, size: Int) {
    Canvas(Modifier.size(size.dp)) {
        val u = this.size.minDimension / 24f
        fun at(x: Float, y: Float) = Offset(x * u, y * u)
        val sunny = code <= 2
        if (sunny) {
            val c = if (code == 0) at(12f, 12f) else at(9f, 9f)
            drawCircle(Color(0xFFFFD45C), (if (code == 0) 5.5f else 4.5f) * u, c)
            repeat(8) {
                val a = it * 0.785f
                val d = Offset(cos(a), sin(a)) * ((if (code == 0) 7.5f else 6f) * u)
                drawLine(Color(0xFFFFD45C), c + d, c + d * 1.4f, 1.5f * u, StrokeCap.Round)
            }
        }
        if (code != 0) {
            val cloud = if (code <= 2) Color.White else Color(0xFFD5DEEA)
            drawCircle(cloud, 4f * u, at(9f, 14f))
            drawCircle(cloud, 5.5f * u, at(14f, 12f))
            drawCircle(cloud, 3.5f * u, at(18f, 14.5f))
            drawRect(cloud, at(9f, 14f), Size(9f * u, 4f * u))
        }
        val snow = code in 71..77 || code == 85 || code == 86
        if (snow) repeat(3) { drawCircle(Color.White, 1.2f * u, at(9f + it * 4.5f, 21f)) }
        else if (code in 51..67 || code in 80..82 || code >= 95) repeat(3) {
            drawLine(Color(0xFF7FC4FF), at(10f + it * 4f, 19.5f), at(8.8f + it * 4f, 22.5f), 1.5f * u, StrokeCap.Round)
        }
        if (code == 45 || code == 48) repeat(2) { drawLine(Color.White, at(5f, 20f + it * 2.5f), at(20f, 20f + it * 2.5f), 1.2f * u, StrokeCap.Round) }
    }
}

private fun get(url: String): String {
    val c = URL(url).openConnection() as HttpURLConnection
    c.connectTimeout = 8000
    c.readTimeout = 8000
    try {
        return c.inputStream.use { String(it.readNBytes(512_000)) }
    } finally {
        c.disconnect()
    }
}

/** Forecasts come from open-meteo.com; only the chosen city's coordinates are sent. */
private fun fetchForecast(s: TodayState) = get("https://api.open-meteo.com/v1/forecast?latitude=${s.lat}&longitude=${s.lon}" +
    "&current=temperature_2m,apparent_temperature,weather_code,is_day,relative_humidity_2m,wind_speed_10m" +
    "&hourly=temperature_2m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=6" +
    if (s.fahrenheit) "&temperature_unit=fahrenheit&wind_speed_unit=mph" else "")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TodayPage(state: TodayState, active: Boolean, onChange: (TodayState) -> Unit, onExit: () -> Unit) {
    val context = LocalContext.current
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    var edit by remember { mutableStateOf(false) }
    var weather by remember { mutableStateOf<Weather?>(null) }
    var status by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(false) }
    var stamp by remember { mutableLongStateOf(0L) }
    val cache = remember { File(context.cacheDir, "weather.json") }
    val current by rememberUpdatedState(state)

    suspend fun refresh(force: Boolean) {
        val s = current
        if (s.city.isEmpty() || (!force && weather != null && System.currentTimeMillis() - stamp < 30 * 60_000)) return
        loading = true
        withContext(Dispatchers.IO) { runCatching { fetchForecast(s).let { parseWeather(it) to it } } }
            .onSuccess { (w, text) -> weather = w; status = ""; stamp = System.currentTimeMillis(); runCatching { cache.writeText(text) } }
            .onFailure { status = "Couldn't update. Pull down to retry." }
        loading = false
    }
    LaunchedEffect(Unit) { weather = withContext(Dispatchers.IO) { runCatching { parseWeather(cache.readText()) }.getOrNull() } }
    LaunchedEffect(active, state.lat, state.lon, state.fahrenheit) { if (active) refresh(stamp == 0L) }

    fun search(name: String) = scope.launch {
        status = "Searching…"
        val found = withContext(Dispatchers.IO) {
            runCatching {
                val r = JSONObject(get("https://geocoding-api.open-meteo.com/v1/search?count=1&name=" +
                    URLEncoder.encode(name.trim(), "UTF-8"))).getJSONArray("results").getJSONObject(0)
                Triple(r.getString("name"), r.getDouble("latitude"), r.getDouble("longitude"))
            }.getOrNull()
        }
        if (found == null) status = "City not found, or no connection."
        else {
            status = ""
            stamp = 0
            weather = null
            onChange(current.copy(city = found.first, lat = found.second, lon = found.third))
        }
    }

    val pull = rememberPullToRefreshState()
    val armed by remember { derivedStateOf { pull.distanceFraction >= 1f } }
    LaunchedEffect(armed) { if (armed) Haptic.edge(view) }

    PullToRefreshBox(loading, { scope.launch { stamp = 0; refresh(true) } }, Modifier.fillMaxSize(), pull) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).safeDrawingPadding().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    val hour = LocalTime.now().hour
                    Mono(if (hour in 5..11) "Good morning" else if (hour in 12..17) "Good afternoon" else "Good evening",
                        size = 30, weight = FontWeight.Light)
                    Mono(LocalDate.now().format(DateTimeFormatter.ofPattern("EEEE, d MMMM")), color = Color.White.copy(alpha = 0.6f), size = 13)
                }
                NeonButton(if (edit) "Done" else "Customize") { edit = !edit }
            }
            // Half-width widgets pair up; wide ones take their own row.
            val rows = mutableListOf<MutableList<Int>>()
            state.widgets.forEachIndexed { i, w ->
                val last = rows.lastOrNull()
                if (!w.wide && !edit && last != null && last.size == 1 && !state.widgets[last[0]].wide) last += i
                else rows += mutableListOf(i)
            }
            rows.forEach { row ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    row.forEach { i ->
                        val widget = state.widgets[i]
                        val rise = remember(widget.type) { Animatable(0f) }
                        LaunchedEffect(active) {
                            if (active) { delay(i * 55L); rise.animateTo(1f, spring(0.68f, 260f)) } else rise.snapTo(0f)
                        }
                        val tint = Color(TINTS[widget.tint])
                        Column(Modifier.weight(1f).graphicsLayer {
                                alpha = rise.value.coerceIn(0f, 1f)
                                translationY = (1f - rise.value) * 90.dp.toPx()
                                scaleX = 0.92f + 0.08f * rise.value
                                scaleY = scaleX
                            }.clip(Rounded)
                            .background(Brush.verticalGradient(listOf(lerp(tint, Color.White, 0.07f), tint)))
                            .border(1.dp, Brush.verticalGradient(listOf(Color(0x33FFFFFF), Color(0x05FFFFFF))), Rounded)
                            .animateContentSize(spring(0.75f, 400f))) {
                            when (widget.type) {
                                "weather" -> WeatherCard(state, weather, status, active, widget.wide, ::search) {
                                    stamp = 0; weather = null; onChange(state.copy(fahrenheit = !state.fahrenheit))
                                }
                                "clock" -> ClockCard(active)
                                "calendar" -> CalendarCard()
                                "battery" -> BatteryCard(active)
                                "timer" -> TimerCard()
                                "note" -> NoteCard(state.note) { onChange(state.copy(note = it)) }
                            }
                            if (edit) WidgetTools(state, i, onChange)
                        }
                    }
                    if (row.size == 1 && !state.widgets[row[0]].wide && !edit) Spacer(Modifier.weight(1f))
                }
            }
            if (edit) {
                Mono("Add a widget", color = Color.White.copy(alpha = 0.6f))
                WIDGETS.filter { type -> state.widgets.none { it.type == type } }.forEach { type ->
                    NeonButton("+ $type") { Haptic.confirm(view); onChange(state.copy(widgets = state.widgets + Widget(type, true))) }
                }
            }
            EmergencyButton(onExit, Modifier.align(Alignment.CenterHorizontally))
        }
    }
}

@Composable
private fun WidgetTools(state: TodayState, i: Int, onChange: (TodayState) -> Unit) {
    val view = LocalView.current
    fun change(list: List<Widget>) { Haptic.tick(view); onChange(state.copy(widgets = list)) }
    fun moved(by: Int) = state.widgets.toMutableList().also { it.add((i + by).coerceIn(0, it.size - 1), it.removeAt(i)) }
    fun edited(w: Widget) = state.widgets.toMutableList().also { it[i] = w }
    val w = state.widgets[i]
    Row(Modifier.padding(8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        NeonButton("↑") { change(moved(-1)) }
        NeonButton("↓") { change(moved(1)) }
        NeonButton(if (w.wide) "Half" else "Wide") { change(edited(w.copy(wide = !w.wide))) }
        NeonButton("Color") { change(edited(w.copy(tint = (w.tint + 1) % TINTS.size))) }
        NeonButton("✕", color = Danger) { change(state.widgets.filterIndexed { n, _ -> n != i }) }
    }
}

@Composable
private fun WeatherCard(state: TodayState, weather: Weather?, status: String, active: Boolean, wide: Boolean,
                        search: (String) -> Unit, unit: () -> Unit) {
    var typing by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    Box {
        if (weather != null) Sky(weather.code, weather.day, active, Modifier.matchParentSize())
        Column(Modifier.fillMaxWidth().padding(16.dp)) {
            if (state.city.isEmpty() && !typing) {
                Mono("Weather", size = 16, weight = FontWeight.Medium)
                NeonButton("Choose city", Modifier.padding(top = 8.dp)) { typing = true }
            } else if (typing) {
                Mono("Weather for which city?")
                BasicTextField(name, { name = it.take(60) }, Modifier.fillMaxWidth().padding(vertical = 8.dp)
                    .background(Soft, Rounded).padding(14.dp), singleLine = true,
                    textStyle = TextStyle(Color.White, 16.sp), cursorBrush = SolidColor(Color.White))
                NeonButton("Set city") { if (name.isNotBlank()) { search(name); typing = false } }
            } else {
                Mono(state.city, Modifier.pressable { typing = true }, size = 16, weight = FontWeight.Medium)
                if (weather == null) Mono("Loading…", color = Color.White.copy(alpha = 0.6f))
                else {
                    Mono("${weather.temp}°", Modifier.pressable(onClick = unit), size = 60, weight = FontWeight.Thin)
                    Mono("${describe(weather.code)} · feels ${weather.feels}°")
                    Mono("Humidity ${weather.humidity}% · wind ${weather.wind} ${if (state.fahrenheit) "mph" else "km/h"}",
                        color = Color.White.copy(alpha = 0.7f), size = 12)
                    if (wide) {
                        Row(Modifier.fillMaxWidth().padding(top = 14.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                            weather.hours.filterIndexed { i, _ -> i % 2 == 0 }.forEach {
                                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                    Mono(it.time.substring(11, 13), size = 11); Glyph(it.code, 24); Mono("${it.temp}°", size = 13)
                                }
                            }
                        }
                        weather.days.forEach {
                            Row(Modifier.fillMaxWidth().padding(top = 8.dp)) {
                                Mono(LocalDate.parse(it.date).format(DateTimeFormatter.ofPattern("EEE")), Modifier.weight(1f))
                                Box(Modifier.weight(1f)) { Glyph(it.code, 22) }
                                Mono("${it.low}° — ${it.high}°")
                            }
                        }
                    }
                    Mono("Open-Meteo.com", Modifier.padding(top = 8.dp), Color.White.copy(alpha = 0.4f), 9)
                }
            }
            if (status.isNotEmpty()) Mono(status, color = Danger, size = 12)
        }
    }
}

/** Animated sky behind the forecast: sun, stars, cloud, rain or snow. Only runs while on screen. */
@Composable
private fun Sky(code: Int, day: Boolean, active: Boolean, modifier: Modifier) {
    var time by remember { mutableFloatStateOf(0f) }
    LaunchedEffect(active) {
        if (active) { val start = withFrameNanos { it } - (time * 1e9f).toLong(); while (true) withFrameNanos { time = (it - start) / 1e9f } }
    }
    Canvas(modifier.background(Brush.verticalGradient(
        if (!day) listOf(Color(0xFF0B1030), Color(0xFF1B1F4A))
        else if (code <= 2) listOf(Color(0xFF1E5AA8), Color(0xFF3C86C9))
        else listOf(Color(0xFF2E3A4A), Color(0xFF4A586A))))) {
        val sun = Offset(size.width * 0.82f, 60.dp.toPx())
        if (code <= 2 && day) {
            drawCircle(Color(0x33FFE08A), (44 + 5 * sin(time * 1.5f)).dp.toPx(), sun)
            drawCircle(Color(0xFFFFD45C), 24.dp.toPx(), sun)
            repeat(10) {
                val a = time * 0.25f + it * 0.628f
                drawLine(Color(0x88FFD45C), sun + Offset(cos(a), sin(a)) * 34.dp.toPx(), sun + Offset(cos(a), sin(a)) * 46.dp.toPx(), 3.dp.toPx())
            }
        }
        if (code <= 2 && !day) repeat(30) {
            drawCircle(Color.White.copy(alpha = 0.3f + 0.3f * sin(time * 2 + it)), 1.5.dp.toPx(),
                Offset(size.width * (it * 0.618f % 1f), size.height * 0.5f * (it * 0.383f % 1f)))
        }
        if (code > 0) repeat(3) { cloud(Offset((time * (8 + it * 5) + it * 170) % (size.width + 200f) - 100f, (30 + it * 34).dp.toPx())) }
        val snow = code in 71..77 || code == 85 || code == 86
        if (snow || code in 51..67 || code in 80..82 || code >= 95) repeat(40) {
            val x = size.width * (it * 0.618f % 1f)
            val y = (time * (if (snow) 60f else 520f) + it * 97f) % size.height
            if (snow) drawCircle(Color(0xCCFFFFFF), 2.5.dp.toPx(), Offset(x + 12f * sin(time + it), y))
            else drawLine(Color(0x779CD0FF), Offset(x, y), Offset(x - 4f, y + 22f), 2f)
        }
    }
}

private fun DrawScope.cloud(at: Offset) {
    val c = Color(0x26FFFFFF)
    drawCircle(c, 22.dp.toPx(), at)
    drawCircle(c, 30.dp.toPx(), at + Offset(28.dp.toPx(), -8.dp.toPx()))
    drawCircle(c, 20.dp.toPx(), at + Offset(58.dp.toPx(), 2.dp.toPx()))
}

@Composable
private fun ClockCard(active: Boolean) {
    var now by remember { mutableStateOf(LocalTime.now()) }
    LaunchedEffect(active) { while (active) { now = LocalTime.now(); delay(33) } }
    val accent = LocalAccent.current
    Canvas(Modifier.fillMaxWidth().height(150.dp).padding(14.dp)) {
        val r = size.minDimension / 2
        fun hand(turn: Float, length: Float, width: Float, color: Color) {
            val a = turn * 6.2832f - 1.5708f
            drawLine(color, center, center + Offset(cos(a), sin(a)) * (r * length), width.dp.toPx())
        }
        repeat(12) {
            val a = it * 0.5236f
            drawCircle(Color(0x66FFFFFF), 2.dp.toPx(), center + Offset(cos(a), sin(a)) * r)
        }
        hand((now.hour % 12 + now.minute / 60f) / 12f, 0.5f, 4f, Color.White)
        hand(now.minute / 60f, 0.78f, 3f, Color.White)
        hand((now.second + now.nano / 1e9f) / 60f, 0.85f, 1.2f, accent)
        drawCircle(accent, 4.dp.toPx())
    }
}

@Composable
private fun CalendarCard() {
    val today = LocalDate.now()
    val first = today.withDayOfMonth(1)
    val cells = List(first.dayOfWeek.value % 7) { 0 } + (1..today.lengthOfMonth()).toList()
    Column(Modifier.padding(12.dp)) {
        Mono(today.format(DateTimeFormatter.ofPattern("MMMM")), color = LocalAccent.current, weight = FontWeight.Medium)
        cells.chunked(7).forEach { week ->
            Row(Modifier.fillMaxWidth().padding(top = 3.dp)) {
                repeat(7) { i ->
                    val d = week.getOrElse(i) { 0 }
                    Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                        Box(if (d == today.dayOfMonth) Modifier.background(LocalAccent.current, Rounded).padding(horizontal = 3.dp) else Modifier) {
                            Mono(if (d == 0) "" else "$d", color = if (d == today.dayOfMonth) Color.Black else Color.White, size = 10)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun BatteryCard(active: Boolean) {
    val battery = LocalContext.current.getSystemService(BatteryManager::class.java)
    var level by remember { mutableIntStateOf(0) }
    var charging by remember { mutableStateOf(false) }
    LaunchedEffect(active) {
        while (active) {
            level = battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY).coerceIn(0, 100)
            charging = battery.isCharging
            delay(3000)
        }
    }
    val sweep by animateFloatAsState(level * 3.6f, spring(0.8f, 60f), label = "battery")
    val accent = LocalAccent.current
    Box(Modifier.fillMaxWidth().height(150.dp), contentAlignment = Alignment.Center) {
        Canvas(Modifier.size(112.dp)) {
            val stroke = androidx.compose.ui.graphics.drawscope.Stroke(10.dp.toPx(), cap = androidx.compose.ui.graphics.StrokeCap.Round)
            drawArc(Soft, -90f, 360f, false, style = stroke)
            drawArc(if (level <= 20) Danger else accent, -90f, sweep, false, style = stroke)
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Mono("$level%", size = 22)
            if (charging) Mono("charging", size = 10)
        }
    }
}

/** A minutes wheel that clicks as it turns. */
@Composable
private fun TimerCard() {
    val context = LocalContext.current
    val view = LocalView.current
    val list = rememberLazyListState(4)
    val minutes by remember { derivedStateOf { list.firstVisibleItemIndex + 1 } }
    LaunchedEffect(list) { snapshotFlow { list.firstVisibleItemIndex }.drop(1).collect { Haptic.tick(view) } }
    Column(Modifier.fillMaxWidth().padding(10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        LazyColumn(Modifier.height(96.dp).fillMaxWidth(), list, flingBehavior = rememberSnapFlingBehavior(list),
            contentPadding = PaddingValues(vertical = 32.dp)) {
            items(120) {
                val selected = it + 1 == minutes
                Box(Modifier.height(32.dp).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    Mono("${it + 1} min", color = if (selected) Color.White else Color(0x55FFFFFF), size = if (selected) 22 else 15)
                }
            }
        }
        NeonButton("Start timer") { Haptic.confirm(view); Live.startTimer(context, minutes) }
    }
}

@Composable
private fun NoteCard(note: String, save: (String) -> Unit) {
    var text by remember { mutableStateOf(note) }
    Column(Modifier.fillMaxWidth().heightIn(min = 150.dp).padding(14.dp)) {
        Mono("Note", color = LocalAccent.current, weight = FontWeight.Medium)
        var writing by remember { mutableStateOf(false) }
        val focus = remember { androidx.compose.ui.focus.FocusRequester() }
        Box(Modifier.padding(top = 8.dp)) {
            if (!writing) Mono(text.ifEmpty { "Tap to write…" }, Modifier.fillMaxWidth().pressable { writing = true },
                if (text.isEmpty()) Color(0x66FFFFFF) else Color.White)
            else BasicTextField(text, { text = it.take(500); save(text) }, Modifier.fillMaxWidth().focusRequester(focus),
                textStyle = TextStyle(Color.White, 14.sp, textAlign = TextAlign.Start), cursorBrush = SolidColor(Color.White))
            LaunchedEffect(writing) { if (writing) focus.requestFocus() }
        }
    }
}
