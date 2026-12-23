package com.pixelmod.launcher

import android.Manifest
import android.annotation.SuppressLint
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.delay

/** The "Claude Code" app: one button to set up, then the terminal. */
class ClaudeActivity : ComponentActivity() {
    private var web: WebView? = null

    private fun browse(url: String) {
        if (url.startsWith("https://")) runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
    }

    private fun push(bytes: ByteArray) {
        web?.evaluateJavascript("write('${Base64.encodeToString(bytes, Base64.NO_WRAP)}')", null)
    }

    private fun service(action: String) {
        startForegroundService(Intent(this, ClaudeService::class.java).setAction(action))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme(darkColorScheme()) {
                var installed by remember { mutableStateOf(Linux.installed(this)) }
                var control by remember { mutableStateOf(ControlService.running != null) }
                var round by remember { mutableIntStateOf(0) }
                LaunchedEffect(Unit) {
                    while (true) {
                        installed = Linux.installed(this@ClaudeActivity)
                        control = ControlService.running != null
                        Session.takeUrl(this@ClaudeActivity)?.let(::browse)
                        delay(700)
                    }
                }
                val notify = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { service("install") }
                Column(Modifier.fillMaxSize().background(Color(0xFF0B0B0D)).safeDrawingPadding().padding(10.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (!installed) {
                        Column(Modifier.fillMaxSize().padding(16.dp), Arrangement.Center, Alignment.CenterHorizontally) {
                            Mono("Claude Code", size = 34)
                            Mono("One tap installs everything on this phone. Use Wi-Fi: it downloads a few hundred MB " +
                                "from Ubuntu and npm and needs 1.5 GB free.", Modifier.padding(vertical = 16.dp), Color.Gray)
                            if (Linux.busy) CircularProgressIndicator()
                            else NeonButton("Set up Claude Code") { notify.launch(Manifest.permission.POST_NOTIFICATIONS) }
                            Mono(Linux.status, Modifier.padding(top = 16.dp), size = 12)
                        }
                    } else {
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            if (control) NeonButton("Control ON · stop", color = Danger) { ControlService.stop(); control = false }
                            else NeonButton("Turn on phone control") { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
                            NeonButton("Restart") { Session.stop(); round++ }
                        }
                        if (control) Mono("Claude can read and operate your screen.", color = Danger, size = 11)
                        key(round) { Terminal(Modifier.fillMaxWidth().weight(1f)) }
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            NeonButton("Paste") {
                                getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)
                                    ?.coerceToText(this@ClaudeActivity)?.let { Session.send(it.toString()) }
                            }
                            listOf("Enter" to "\r", "Esc" to "\u001b", "Tab" to "\t", "↑" to "\u001b[A", "↓" to "\u001b[B",
                                "←" to "\u001b[D", "→" to "\u001b[C", "Ctrl+C" to "\u0003").forEach { (label, code) ->
                                NeonButton(label) { Session.send(code) }
                            }
                        }
                    }
                }
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Composable
    private fun Terminal(modifier: Modifier) {
        AndroidView(modifier = modifier, factory = { context ->
            WebView(context).apply {
                settings.javaScriptEnabled = true
                setBackgroundColor(android.graphics.Color.BLACK)
                // Only our bundled page runs here; links open in the real browser.
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                        browse(request.url.toString())
                        return true
                    }
                }
                addJavascriptInterface(object {
                    @JavascriptInterface fun input(text: String) = Session.send(text)
                    @JavascriptInterface fun resize(cols: Int, rows: Int) = Session.resize(applicationContext, cols, rows)
                    @JavascriptInterface fun open(url: String) { runOnUiThread { browse(url) } }
                    @JavascriptInterface fun ready(cols: Int, rows: Int) {
                        runOnUiThread {
                            if (Session.running) push(Session.replay())
                            Session.output = ::push
                            service("run")
                            Session.start(applicationContext, cols, rows)
                        }
                    }
                }, "Android")
                web = this
                loadUrl("file:///android_asset/term/index.html")
            }
        }, onRelease = { Session.output = null; web = null; it.destroy() })
    }
}
