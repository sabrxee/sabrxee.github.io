package com.pixelmod.launcher

import android.view.HapticFeedbackConstants
import android.view.View

/** Short system clicks at boundaries. Uses view haptics, so no vibration permission is needed. */
object Haptic {
    var enabled = true
    private fun play(view: View, type: Int) { if (enabled) view.performHapticFeedback(type) }
    fun tick(view: View) = play(view, HapticFeedbackConstants.CLOCK_TICK)
    fun edge(view: View) = play(view, HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE)
    fun confirm(view: View) = play(view, HapticFeedbackConstants.CONFIRM)
}
