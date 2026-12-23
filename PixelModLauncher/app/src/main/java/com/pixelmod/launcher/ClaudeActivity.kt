package com.pixelmod.launcher

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Intent
import android.os.Bundle
import android.os.PersistableBundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

/** The "Claude Code" app: the terminal, plus the switch that lets it operate the phone. */
class ClaudeActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme(darkColorScheme()) {
                var on by remember { mutableStateOf(ControlService.running != null) }
                var copied by remember { mutableStateOf(false) }
                LaunchedEffect(Unit) { while (true) { on = ControlService.running != null; delay(1000) } }
                Column(Modifier.fillMaxSize().background(Color(0xFF0B0B0D)).safeDrawingPadding().padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Mono("Claude Code", size = 26)
                    Mono(if (on) "Phone control is ON: programs holding your token can read and operate the screen."
                        else "Phone control is off.", color = if (on) Danger else Color.Gray, size = 12)
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (on) NeonButton("Stop control", color = Danger) { ControlService.stop(); on = false }
                        else NeonButton("Turn on control") { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
                        NeonButton(if (copied) "Copied" else "Copy phone setup") {
                            val clip = ClipData.newPlainText("phone setup", setupScript(controlToken(this@ClaudeActivity)))
                            // Keep the token out of the clipboard preview.
                            clip.description.extras = PersistableBundle().apply { putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true) }
                            getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
                            copied = true
                        }
                    }
                    Mono("1. Follow the setup guide. 2. Copy phone setup and paste it inside Ubuntu. 3. Turn on control " +
                        "(if greyed out: App info > ⋮ > Allow restricted settings).", size = 11)
                    Box(Modifier.weight(1f)) { TerminalTab() }
                }
            }
        }
    }
}
