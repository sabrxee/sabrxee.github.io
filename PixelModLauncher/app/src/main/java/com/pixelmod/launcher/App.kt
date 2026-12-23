package com.pixelmod.launcher

import android.app.Application
import android.content.Context
import android.content.Intent
import android.provider.Settings

/** Persistent safety state. Kept in SharedPreferences so it survives crashes and reboots. */
object Safety {
    private fun prefs(c: Context) = c.getSharedPreferences("safety", Context.MODE_PRIVATE)

    fun isSafeMode(c: Context) = prefs(c).getBoolean("safe", false)
    fun reason(c: Context): String = prefs(c).getString("reason", "") ?: ""

    fun setSafeMode(c: Context, on: Boolean, reason: String = "") {
        // commit(), not apply(): the process may be about to die.
        prefs(c).edit().putBoolean("safe", on).putString("reason", reason).commit()
    }

    /** Kill switch: disable effects and video, then open the Default Home App chooser. */
    fun emergencyExit(c: Context) {
        setSafeMode(c, true, "Emergency exit pressed")
        ControlService.stop()
        Session.stop()
        val flags = Intent.FLAG_ACTIVITY_NEW_TASK
        runCatching { c.startActivity(Intent(Settings.ACTION_HOME_SETTINGS).addFlags(flags)) }
            .onFailure { runCatching { c.startActivity(Intent(Settings.ACTION_SETTINGS).addFlags(flags)) } }
    }
}

class App : Application() {
    override fun onCreate() {
        super.onCreate()
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            runCatching { Safety.setSafeMode(this, true, "Crash: ${error.javaClass.simpleName}: ${error.message}") }
            // Let Android end the broken process; the next start comes up in Safe Mode.
            previous?.uncaughtException(thread, error)
        }
    }
}
