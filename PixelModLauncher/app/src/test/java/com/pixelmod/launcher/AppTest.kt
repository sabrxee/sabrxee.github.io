package com.pixelmod.launcher

import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.view.KeyEvent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.GraphicsMode
import java.io.File
import org.robolectric.annotation.Config as Device

/** Runs the real activity and clicks through every screen. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Device(sdk = [34], qualifiers = "w411dp-h914dp-xxhdpi")
class AppTest {
    private val names = listOf("Camera", "Chrome", "Clock", "Gmail", "Maps", "Photos", "Spotify", "YouTube")

    private val install = object : ExternalResource() {
        override fun before() {
            val pm = shadowOf(RuntimeEnvironment.getApplication().packageManager)
            names.forEach {
                val name = ComponentName("test.$it", "test.$it.Main")
                pm.addActivityIfNotPresent(name).nonLocalizedLabel = it
                pm.addIntentFilterForActivity(name, IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) })
            }
        }
    }
    private val compose = createAndroidComposeRule<MainActivity>()
    @get:Rule val rules: RuleChain = RuleChain.outerRule(install).around(compose)

    private fun shot(name: String) {
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        compose.runOnUiThread { view.draw(android.graphics.Canvas(bitmap)) }
        File("build/shots").mkdirs()
        File("build/shots/$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun await(text: String) =
        compose.waitUntil(10_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }

    @Test fun everyScreenOpens() {
        await("Camera")
        compose.mainClock.advanceTimeBy(2000)
        shot("1-home")
        compose.onAllNodesWithText("Camera")[0].performTouchInput { down(center); advanceEventTime(900); up() }
        await("Remove from home")
        shot("2-menu")
        compose.onNodeWithText("Remove from home").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Apps").performClick()
        await("Search apps")
        compose.mainClock.advanceTimeBy(2000)
        shot("3-drawer")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.mainClock.advanceTimeBy(2000)
        compose.onAllNodesWithTag("Chrome")[0].performTouchInput { down(center) }
        compose.mainClock.advanceTimeBy(900)
        val target = compose.onAllNodesWithTag("Clock")[0].fetchSemanticsNode().boundsInRoot.center
        val origin = compose.onAllNodesWithTag("Chrome")[0].fetchSemanticsNode().boundsInRoot
        compose.onRoot().performTouchInput {
            for (i in 1..10) moveTo(origin.center + (target - origin.center) * (i / 10f))
        }
        shot("4-dragging")
        compose.mainClock.advanceTimeBy(400)
        compose.onRoot().performTouchInput { up() }
        compose.waitForIdle()
        compose.onNodeWithTag("folder").performClick()
        await("Hold an app to move it out")
        compose.mainClock.advanceTimeBy(2000)
        shot("5-folder")
        compose.onNodeWithTag("folderCard").performTouchInput { swipeDown(top, top + 900f, 150) }
        compose.mainClock.advanceTimeBy(2000)
        compose.onNodeWithText("Hold an app to move it out").assertDoesNotExist()
        compose.mainClock.advanceTimeBy(2000)
        compose.onNodeWithText("Mods").performClick()
        await("Add mod")
        compose.mainClock.advanceTimeBy(2000)
        shot("6-mods")
        compose.onNodeWithText("Look").performClick()
        await("Animation speed: 1.00")
        compose.onNodeWithText("Claude").performClick()
        await("Open Claude Code")
    }

    private fun settle() { compose.mainClock.advanceTimeBy(2000); compose.waitForIdle() }
    private fun root() = compose.onRoot()
    private fun shown(text: String) = compose.onAllNodesWithText(text).fetchSemanticsNodes().any {
        val b = it.boundsInRoot
        b.width > 0 && b.height > 0
    }

    @Test fun swipesAndBack() {
        await("Camera"); settle()
        root().performTouchInput { swipeUp(centerY * 1.3f, centerY * 0.3f, 200) }; settle()
        compose.onNodeWithText("Search apps").assertIsDisplayed()
        compose.onNodeWithTag("rail").performTouchInput { down(topCenter); moveTo(bottomCenter); up() }; settle()
        root().performTouchInput { swipeDown(height * 0.3f, height * 0.9f, 200) }; settle()
        compose.onNodeWithText("Apps").assertIsDisplayed()
        root().performTouchInput { swipeRight() }; settle()
        compose.onNodeWithText("Customize").assertIsDisplayed()
        settle(); shot("7-today")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }; settle()
        compose.onNodeWithText("Apps").assertIsDisplayed()
    }

    @Test fun customizeWidgetsAndTimerPill() {
        await("Camera"); settle()
        root().performTouchInput { swipeRight() }; settle()
        compose.onNodeWithText("Customize").performClick(); settle()
        compose.onAllNodesWithText("✕")[0].performScrollTo().performClick(); settle()
        compose.onNodeWithText("+ weather").performScrollTo().assertExists()
        assert(TodayStore(compose.activity).load().widgets.none { it.type == "weather" })
        compose.onNodeWithText("Done").performScrollTo().performClick(); settle()
        compose.onNodeWithText("Start timer").performScrollTo().performClick(); settle()
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }; settle()
        compose.onNodeWithTag("pill").assertIsDisplayed().performClick(); settle()
        compose.onNodeWithText("Dismiss").performClick(); settle()
        compose.onNodeWithTag("pill").assertDoesNotExist()
    }

    @Test fun claudeAppIsPreloaded() {
        await("Claude Code"); settle()
        val layout = LayoutStore(compose.activity).load()!!
        assert(layout.dock.single().id.endsWith(".ClaudeActivity"))
    }

    @Test fun holdingEmptySpaceOpensHomeMenu() {
        await("Camera"); settle()
        root().performTouchInput { down(Offset(width / 2f, height * 0.65f)); advanceEventTime(900); up() }; settle()
        compose.onNodeWithText("Wallpaper & look").performClick(); settle()
        compose.onNodeWithText("Animation speed: 1.00").assertExists()
    }

    @Test fun swipeDownOpensOurPanel() {
        await("Camera"); settle()
        root().performTouchInput { swipeDown(height * 0.45f, height * 0.85f, 200) }; settle()
        compose.onNodeWithText("Notifications").assertIsDisplayed()
        shot("8-panel")
        compose.onNodeWithTag("panel").performTouchInput { swipeUp(height * 0.9f, height * 0.2f, 200) }; settle()
        compose.onNodeWithText("Notifications").assertDoesNotExist()
    }

    private fun safe() = Safety.isSafeMode(compose.activity)

    @Test fun volumeThreeTimesExits() {
        await("Camera")
        compose.runOnUiThread {
            repeat(3) { compose.activity.onKeyDown(KeyEvent.KEYCODE_VOLUME_DOWN, KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_VOLUME_DOWN)) }
        }
        settle()
        assert(safe())
        compose.onNodeWithText("SAFE MODE").assertExists()
    }

    @Test fun cornerTripleTapExits() {
        await("Camera"); settle()
        repeat(3) { root().performTouchInput { click(Offset(width - 30f, 40f)) } }
        settle()
        assert(safe())
    }
}
