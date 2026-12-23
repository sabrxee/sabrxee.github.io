package com.pixelmod.launcher

import android.app.Notification
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.provider.AlarmClock
import android.provider.Settings
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import androidx.compose.animation.*
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

data class LiveItem(val key: String, val title: String, val text: String, val open: PendingIntent?)

/** Things currently in progress: our timer plus, if the user allows it, ongoing notifications. */
object Live {
    var items by mutableStateOf<List<LiveItem>>(emptyList())
    var timerEnd by mutableLongStateOf(0L)
    /** Every notification, for the pull-down panel. */
    var all by mutableStateOf<List<LiveItem>>(emptyList())

    private val categories = setOf(Notification.CATEGORY_NAVIGATION, Notification.CATEGORY_TRANSPORT,
        Notification.CATEGORY_PROGRESS, Notification.CATEGORY_CALL, Notification.CATEGORY_STOPWATCH, Notification.CATEGORY_ALARM)

    fun allowed(context: Context) = Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners")
        .orEmpty().contains(ComponentName(context, LiveService::class.java).flattenToString())

    private fun item(s: StatusBarNotification): LiveItem? {
        val extras = s.notification.extras
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: return null
        return LiveItem(s.key, title, extras.getCharSequence(Notification.EXTRA_TEXT)?.toString().orEmpty(), s.notification.contentIntent)
    }

    fun update(posted: Array<StatusBarNotification>, own: String) {
        all = posted.filter { it.packageName != own && it.notification.flags and Notification.FLAG_GROUP_SUMMARY == 0 }
            .sortedByDescending { it.postTime }.mapNotNull(::item).take(30)
        items = posted.filter { s ->
            val n = s.notification
            s.packageName != own && n.flags and Notification.FLAG_GROUP_SUMMARY == 0 &&
                (n.category in categories || (s.isOngoing && n.category != Notification.CATEGORY_SERVICE))
        }.mapNotNull(::item).take(4)
    }

    /** Sets a real timer in the Clock app (so it rings even when we are closed) and counts it down here. */
    fun startTimer(context: Context, minutes: Int) {
        timerEnd = System.currentTimeMillis() + minutes * 60_000L
        runCatching {
            context.startActivity(Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH, minutes * 60)
                .putExtra(AlarmClock.EXTRA_SKIP_UI, true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }
}

class LiveService : NotificationListenerService() {
    companion object {
        private var instance: LiveService? = null
        fun dismiss(key: String) { runCatching { instance?.cancelNotification(key) } }
    }
    private fun refresh() { runCatching { Live.update(activeNotifications, packageName) } }
    override fun onListenerConnected() { instance = this; refresh() }
    override fun onNotificationPosted(sbn: StatusBarNotification?) = refresh()
    override fun onNotificationRemoved(sbn: StatusBarNotification?) = refresh()
    override fun onListenerDisconnected() { instance = null; Live.items = emptyList(); Live.all = emptyList() }
}

fun countdown(ms: Long): String {
    val s = (ms.coerceAtLeast(0) + 999) / 1000
    return if (s >= 3600) "%d:%02d:%02d".format(s / 3600, s / 60 % 60, s % 60) else "%d:%02d".format(s / 60, s % 60)
}

/** A pill at the top of home that grows into a card when tapped. Hidden when nothing is happening. */
@Composable
fun StatusPill(active: Boolean) {
    val context = LocalContext.current
    val view = LocalView.current
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var expanded by remember { mutableStateOf(false) }
    val timing = Live.timerEnd > 0
    LaunchedEffect(active, Live.timerEnd) {
        while (active && Live.timerEnd > 0) {
            now = System.currentTimeMillis()
            if (now >= Live.timerEnd) {
                Haptic.confirm(view)
                delay(4000)
                Live.timerEnd = 0
            } else delay(250)
        }
    }
    val first = Live.items.firstOrNull()
    val label = when {
        timing -> if (now >= Live.timerEnd) "Timer done" else "Timer  ${countdown(Live.timerEnd - now)}"
        first != null -> first.title + if (first.text.isEmpty()) "" else "  ·  ${first.text}"
        else -> null
    }
    AnimatedVisibility(label != null, enter = expandVertically() + scaleIn(spring(0.6f, 500f)) + fadeIn(),
        exit = shrinkVertically() + scaleOut() + fadeOut()) {
        Box(Modifier.fillMaxWidth().padding(bottom = 8.dp), contentAlignment = Alignment.Center) {
            Column(
                Modifier.testTag("pill").pressable { expanded = !expanded; Haptic.tick(view) }
                    .background(Color.Black, Rounded)
                    .animateContentSize(spring(0.65f, 420f))
                    .then(if (expanded) Modifier.fillMaxWidth() else Modifier.widthIn(max = 260.dp))
                    .padding(horizontal = 18.dp, vertical = 10.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Mono(label.orEmpty(), color = LocalAccent.current, lines = 1)
                if (expanded) {
                    if (timing) NeonButton("Dismiss", Modifier.padding(top = 8.dp)) { Live.timerEnd = 0; expanded = false }
                    Live.items.forEach { item ->
                        Column(Modifier.fillMaxWidth().pressable { runCatching { item.open?.send() } }.padding(top = 10.dp)) {
                            Mono(item.title, size = 15, lines = 1)
                            if (item.text.isNotEmpty()) Mono(item.text, color = Color.White.copy(alpha = 0.6f), size = 12, lines = 2)
                        }
                    }
                }
            }
        }
    }
}
