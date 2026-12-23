package com.pixelmod.launcher

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.Base64
import kotlin.concurrent.thread

private const val ROOTFS_URL = "https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/ubuntu-base-24.04.5-base-arm64.tar.gz"
private const val ROOTFS_SHA256 = "a91d5a93010193712d346d761372b7c9db6dfcf093893161c64ca107f05914f2"
private const val CLAUDE_META = "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64/latest"

/** A small Ubuntu system in the app's private storage, run with proot. No root and no Termux needed. */
object Linux {
    var status by mutableStateOf("")
    var busy by mutableStateOf(false)

    private fun base(c: Context) = File(c.filesDir, "linux")
    private fun rootfs(c: Context) = File(base(c), "rootfs")
    fun installed(c: Context) = File(base(c), "installed").exists()

    private fun proot(c: Context, args: List<String>): ProcessBuilder {
        val lib = c.applicationInfo.nativeLibraryDir
        return ProcessBuilder(listOf("$lib/libproot.so", "--link2symlink") + args).redirectErrorStream(true).apply {
            environment()["PROOT_LOADER"] = "$lib/libproot_loader.so"
            environment()["PROOT_TMP_DIR"] = File(c.cacheDir, "proot").apply { mkdirs() }.path
        }
    }

    /** Runs [command] inside Ubuntu. */
    fun inside(c: Context, vararg command: String): ProcessBuilder = proot(c, listOf(
        "-0", "--kill-on-exit", "-r", rootfs(c).path, "-b", "/dev", "-b", "/proc", "-b", "/sys",
        "-b", "/dev/urandom:/dev/random", "-b", "/proc/self/fd:/dev/fd", "-w", "/root",
        "/usr/bin/env", "-i", "HOME=/root", "USER=root", "TERM=xterm-256color", "LANG=C.UTF-8", "TMPDIR=/tmp",
        "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        "BROWSER=/usr/local/bin/open-url", "DISABLE_AUTOUPDATER=1") + command)

    private fun download(url: String, to: File, label: String, algorithm: String, expected: ByteArray) {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.connectTimeout = 20_000
        connection.readTimeout = 60_000
        val digest = MessageDigest.getInstance(algorithm)
        check(connection.responseCode == 200) { "$label: server said ${connection.responseCode}" }
        val total = connection.contentLengthLong
        connection.inputStream.use { input ->
            to.outputStream().use { output ->
                val buffer = ByteArray(1 shl 16)
                var done = 0L
                var shown = -1L
                while (true) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    output.write(buffer, 0, n)
                    digest.update(buffer, 0, n)
                    done += n
                    if (done / 1_000_000 != shown) {
                        shown = done / 1_000_000
                        status = "$label  $shown${if (total > 0) " / ${total / 1_000_000}" else ""} MB"
                    }
                }
            }
        }
        check(digest.digest().contentEquals(expected)) { "$label: download did not match its checksum" }
    }

    private fun run(builder: ProcessBuilder, what: String) {
        val process = builder.start()
        var last = ""
        process.inputStream.bufferedReader().forEachLine { if (it.isNotBlank()) { last = it; status = "$what\n${it.take(90)}" } }
        check(process.waitFor() == 0) { "$what failed: ${last.take(200)}" }
    }

    /** Downloads and prepares everything. Blocking; safe to run again after a failure. */
    fun install(c: Context) {
        val dir = base(c)
        val root = rootfs(c)
        File(dir, "installed").delete()
        root.mkdirs()
        check(dir.usableSpace > 1_500_000_000L) { "Free up at least 1.5 GB first" }

        val archive = File(dir, "ubuntu.tar.gz")
        download(ROOTFS_URL, archive, "Downloading Linux", "SHA-256",
            ROOTFS_SHA256.chunked(2).map { it.toInt(16).toByte() }.toByteArray())
        // Extracted through proot, which turns the hard links Android forbids into symlinks.
        run(proot(c, listOf("/system/bin/tar", "-xzf", archive.path, "-C", root.path, "--exclude=dev/*")), "Unpacking Linux")
        archive.delete()

        status = "Finding Claude Code"
        val meta = JSONObject(URL(CLAUDE_META).readText()).getJSONObject("dist")
        val tarball = File(dir, "claude.tgz")
        download(meta.getString("tarball"), tarball, "Downloading Claude Code", "SHA-512",
            Base64.getDecoder().decode(meta.getString("integrity").removePrefix("sha512-")))
        val opt = File(root, "opt/claude").apply { mkdirs() }
        run(proot(c, listOf("/system/bin/tar", "-xzf", tarball.path, "-C", opt.path)), "Unpacking Claude Code")
        tarball.delete()

        c.assets.open("linux/setup.sh").use { input -> File(root, "root/setup.sh").outputStream().use { input.copyTo(it) } }
        run(inside(c, "/bin/sh", "/root/setup.sh", controlToken(c)), "Setting up")
        File(dir, "installed").writeText("1")
        status = ""
    }
}

/** The running Claude Code terminal. Lives outside the screen so it survives switching apps. */
object Session {
    private var process: Process? = null
    private val history = ByteArrayOutputStream()
    private val main = Handler(Looper.getMainLooper())
    var output: ((ByteArray) -> Unit)? = null
    val running get() = process?.isAlive == true

    @Synchronized
    fun start(c: Context, cols: Int, rows: Int) {
        if (running || !Linux.installed(c)) return
        history.reset()
        val started = Linux.inside(c, "/usr/bin/script", "-qfc",
            "tty > /root/.tty; stty cols ${cols.coerceIn(20, 400)} rows ${rows.coerceIn(5, 200)}; cd /root/phone; claude; exec bash -l",
            "/dev/null").start()
        process = started
        thread(name = "claude-out") {
            val buffer = ByteArray(8192)
            runCatching {
                while (true) {
                    val n = started.inputStream.read(buffer)
                    if (n < 0) break
                    val chunk = buffer.copyOf(n)
                    main.post { remember(chunk); output?.invoke(chunk) }
                }
            }
        }
    }

    private fun remember(chunk: ByteArray) {
        if (history.size() > 200_000) {
            val keep = history.toByteArray().takeLast(100_000).toByteArray()
            history.reset()
            history.write(keep)
        }
        history.write(chunk)
    }

    fun replay(): ByteArray = history.toByteArray()

    private val writer = java.util.concurrent.Executors.newSingleThreadExecutor()
    fun send(text: String) {
        val target = process ?: return
        writer.execute { runCatching { target.outputStream.write(text.toByteArray()); target.outputStream.flush() } }
    }

    fun resize(c: Context, cols: Int, rows: Int) {
        if (!running || cols < 20 || rows < 5) return
        thread { runCatching { Linux.inside(c, "/bin/sh", "-c", "stty -F \"$(cat /root/.tty)\" cols $cols rows $rows").start().waitFor() } }
    }

    fun stop() {
        process?.destroy()
        process = null
    }

    /** The address Claude asked to open (its sign-in page), if any. */
    fun takeUrl(c: Context): String? {
        val file = File(c.filesDir, "linux/rootfs/root/.open-url")
        if (!file.exists()) return null
        val url = runCatching { file.readText().trim() }.getOrNull()
        file.delete()
        return url?.takeIf { it.startsWith("https://") }
    }
}

/** Keeps Android from killing setup or the terminal while you are in another app. */
class ClaudeService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == "stop") {
            Session.stop()
            stopSelf()
            return START_NOT_STICKY
        }
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel("claude", "Claude Code", NotificationManager.IMPORTANCE_LOW))
        fun action(i: Intent) = PendingIntent.getService(this, 1, i, PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(this, "claude")
            .setSmallIcon(R.drawable.ic_claude)
            .setContentTitle("Claude Code is running")
            .setContentIntent(PendingIntent.getActivity(this, 0, Intent(this, ClaudeActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
            .addAction(Notification.Action.Builder(null, "Stop", action(Intent(this, ClaudeService::class.java).setAction("stop"))).build())
            .build()
        startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        if (intent?.action == "install" && !Linux.busy) {
            Linux.busy = true
            thread(name = "setup") {
                runCatching { Linux.install(applicationContext) }
                    .onFailure { Linux.status = "Setup stopped: ${it.message}\nPress the button to try again." }
                Linux.busy = false
                if (!Session.running) stopSelf()
            }
        }
        return START_NOT_STICKY
    }
}
