package com.pixelmod.launcher

import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Output height needed to bring the short side down to the screen's, or null if already small enough. */
private fun targetHeight(context: Context, video: File): Int? {
    val meta = MediaMetadataRetriever()
    try {
        meta.setDataSource(video.path)
        fun value(key: Int) = meta.extractMetadata(key)?.toIntOrNull() ?: 0
        var width = value(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
        var height = value(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
        if (value(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION) % 180 != 0) width = height.also { height = width }
        val screen = context.resources.displayMetrics.let { minOf(it.widthPixels, it.heightPixels) }
        val short = minOf(width, height)
        // Encoders want even dimensions.
        return if (short <= screen || short == 0) null else (height * screen / short) / 2 * 2
    } finally {
        meta.release()
    }
}

/** Returns [source] unchanged if it fits the screen, otherwise a smaller silent H.264 copy in [output]. */
@OptIn(UnstableApi::class)
suspend fun downscaleForScreen(context: Context, source: File, output: File): File {
    val height = withContext(Dispatchers.IO) { targetHeight(context, source) } ?: return source
    withContext(Dispatchers.Main) {
        suspendCancellableCoroutine { done ->
            val transformer = Transformer.Builder(context)
                .setVideoMimeType(MimeTypes.VIDEO_H264)
                .addListener(object : Transformer.Listener {
                    override fun onCompleted(composition: Composition, result: ExportResult) = done.resume(Unit)
                    override fun onError(composition: Composition, result: ExportResult, error: ExportException) =
                        done.resumeWithException(error)
                })
                .build()
            val item = EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(source)))
                .setRemoveAudio(true)
                .setEffects(Effects(emptyList(), listOf(Presentation.createForHeight(height))))
                .build()
            output.delete()
            transformer.start(item, output.path)
            done.invokeOnCancellation { context.mainExecutor.execute { transformer.cancel() } }
        }
    }
    return output
}
