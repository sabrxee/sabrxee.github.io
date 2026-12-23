package com.pixelmod.launcher

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.dp
import android.content.ComponentName
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config as Device

@RunWith(RobolectricTestRunner::class)
@Device(sdk = [34], qualifiers = "w411dp-h914dp-xxhdpi", application = android.app.Application::class)
class BoardTest {
    @get:Rule val rule = createComposeRule()

    private val apps = listOf("a", "b", "c", "d").associate {
        "p/$it" to AppEntry(it, ComponentName("p", it), null)
    }
    private var layout by mutableStateOf(Layout().reconcile(apps.keys.toList()))
    private var menu: String? = null
    private var folder: String? = null

    private fun show() = rule.setContent {
        Board(apps, layout, Config(), true, { layout = it }, { id, _ -> menu = id }, { id, _ -> folder = id }, {},
            Modifier.size(400.dp, 800.dp).testTag("board")) { Box(Modifier.height(120.dp)) }
    }

    private fun center(tag: String) = rule.onNodeWithTag(tag).fetchSemanticsNode().boundsInRoot.center

    /** Holds at [from], then slides to [to] and lets go. */
    private fun drag(from: Offset, to: Offset) {
        rule.onNodeWithTag("board").performTouchInput {
            down(from)
            advanceEventTime(800)
            for (i in 1..10) moveTo(from + (to - from) * (i / 10f))
            advanceEventTime(400)
            up()
        }
        rule.waitForIdle()
    }

    private fun ids() = layout.home.map { it.id }

    @Test fun dropOnIconMakesAFolderThatOpens() {
        show()
        drag(center("a"), center("b"))
        assertEquals(3, layout.home.size)
        assertEquals(listOf("p/b", "p/a"), layout.home[0].apps)
        rule.onNodeWithTag("folder").performClick()
        assertEquals(layout.home[0].id, folder)
    }

    @Test fun dragReorders() {
        show()
        val c = center("c")
        drag(center("a"), Offset(c.x + rule.density.run { 40.dp.toPx() }, c.y))
        assertEquals(listOf("p/b", "p/c", "p/a", "p/d"), ids())
    }

    @Test fun dragIntoDockAndRemove() {
        show()
        drag(center("a"), center("dock"))
        assertEquals(listOf("p/a"), layout.dock.map { it.id })
        drag(center("b"), Offset(center("b").x, 10f))
        assertEquals(listOf("p/c", "p/d"), ids())
        assertTrue("p/b" in layout.hidden)
    }

    @Test fun holdingStillOpensTheMenu() {
        show()
        rule.onNodeWithTag("a").performTouchInput { down(center); advanceEventTime(800); up() }
        rule.waitForIdle()
        assertEquals("p/a", menu)
        assertEquals(4, layout.home.size)
    }

    @Test fun weatherParses() {
        val w = parseWeather("""{"current":{"time":"2026-12-23T10:15","temperature_2m":41.6,"apparent_temperature":37.0,
            "weather_code":61,"is_day":1,"relative_humidity_2m":80,"wind_speed_10m":7.4},
            "hourly":{"time":["2026-12-23T09:00","2026-12-23T10:00","2026-12-23T11:00"],"temperature_2m":[40,41,42],"weather_code":[3,61,61]},
            "daily":{"time":["2026-12-23"],"temperature_2m_min":[33.2],"temperature_2m_max":[45.8],"weather_code":[61]}}""")
        assertEquals(42, w.temp)
        assertEquals("Rain", describe(w.code))
        assertEquals(2, w.hours.size)
        assertEquals(46, w.days[0].high)
    }

    @Test fun folderOperations() {
        val made = Layout().reconcile(apps.keys.toList()).combine("p/a", "p/b", "f")
        assertEquals("Games", made.rename("f", "Games").find("f")?.name)
        assertEquals(listOf("p/b", "p/a", "p/c", "p/d"), made.takeOut("f", "p/a").home.map { it.id })
        assertEquals(4, made.dissolve("f").home.size)
        assertEquals("p/b", made.reconcile(listOf("p/b", "p/c")).home[0].id)
        assertEquals(made, made.reconcile(apps.keys.toList()))
    }
}
