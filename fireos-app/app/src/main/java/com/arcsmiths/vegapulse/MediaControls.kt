package com.arcsmiths.vegapulse

import android.content.Context
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import com.google.gson.JsonObject
import java.io.Closeable

internal class MediaControls(context: Context, key: (String) -> Unit) : Closeable {
    private val session = MediaSession(context, "VegaPulse").apply {
        setCallback(object : MediaSession.Callback() {
            override fun onPlay() = key("play")
            override fun onPause() = key("pause")
            override fun onSkipToNext() = key("skip_forward")
            override fun onSkipToPrevious() = key("skip_backward")
            override fun onFastForward() = key("fast_forward")
            override fun onRewind() = key("rewind")
        })
        isActive = true
    }

    init { update(JsonObject()) }

    fun update(snapshot: JsonObject) {
        val playing = snapshot.flag("isPlaying") ?: snapshot.flag("playing") ?: false
        session.setMetadata(MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, snapshot.text("title") ?: "VegaPulse")
            .putString(MediaMetadata.METADATA_KEY_ARTIST, snapshot.text("artist") ?: "")
            .putLong(MediaMetadata.METADATA_KEY_DURATION, snapshot.number("durationMs")?.toLong() ?: -1)
            .build())
        session.setPlaybackState(PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
                PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS or
                PlaybackState.ACTION_FAST_FORWARD or PlaybackState.ACTION_REWIND)
            .setState(if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
                snapshot.number("positionMs")?.toLong() ?: 0, if (playing) 1f else 0f)
            .build())
    }

    override fun close() {
        session.isActive = false
        session.release()
    }
}
