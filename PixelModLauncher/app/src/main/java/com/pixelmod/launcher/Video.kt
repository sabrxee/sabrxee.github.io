package com.pixelmod.launcher

import android.net.Uri
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import java.io.File

/**
 * Composed only while the activity is started: leaving the screen (screen off, another app)
 * removes this and releases the decoder.
 */
@OptIn(UnstableApi::class)
@Composable
fun Background(file: File?, playing: Boolean) {
    val context = LocalContext.current
    var failed by remember(file, file?.lastModified()) { mutableStateOf(false) }
    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color(0xFF101012), Color(0xFF08080A), Color.Black))))
    if (file == null || failed || !file.canRead()) return

    key(file.path, file.lastModified()) {
        val player = remember {
            ExoPlayer.Builder(context).build().apply {
                volume = 0f
                trackSelectionParameters = trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(androidx.media3.common.C.TRACK_TYPE_AUDIO, true).build()
                repeatMode = Player.REPEAT_MODE_ONE
                setMediaItem(MediaItem.fromUri(Uri.fromFile(file)))
                addListener(object : Player.Listener {
                    override fun onPlayerError(error: PlaybackException) { failed = true }
                })
                prepare()
            }
        }
        DisposableEffect(player) { onDispose { player.release() } }
        // Paused, not rebuilt, while away, so coming home is instant.
        LaunchedEffect(player, playing) { player.playWhenReady = playing }
        AndroidView(
            factory = {
                PlayerView(it).apply {
                    useController = false
                    resizeMode = AspectRatioFrameLayout.RESIZE_MODE_ZOOM
                    this.player = player
                }
            },
            modifier = Modifier.fillMaxSize(),
            onRelease = { it.player = null },
        )
    }
}
