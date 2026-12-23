package com.pixelmod.launcher

import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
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
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.mainClock.advanceTimeBy(2000)
        compose.onNodeWithText("Mods").performClick()
        await("Add mod")
        compose.mainClock.advanceTimeBy(2000)
        shot("6-mods")
        compose.onNodeWithText("Look").performClick()
        await("Animation speed: 1.00")
        compose.onNodeWithText("Claude").performClick()
        await("Connect")
    }
}
