package io.folio.reader

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager

/** The plugin and this service share one native queue on the main looper. */
class NarrationService : Service() {
    companion object {
        private const val CHANNEL = "folio.narration"
        private const val NOTIFICATION = 118
        private var active: Playback? = null
        private var service: NarrationService? = null
    }

    class Playback(
        val title: String, val voice: String,
        val pause: () -> Unit, val resume: () -> Unit, val stop: () -> Unit
    ) {
        var paused = false
            private set

        fun start(context: Context): Boolean {
            active = this
            return try {
                val intent = Intent(context, NarrationService::class.java)
                if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent)
                else context.startService(intent)
                true
            } catch (error: RuntimeException) {
                android.util.Log.e("FolioSpeech", "Playback service unavailable", error)
                active = null
                false
            }
        }

        fun setPaused(value: Boolean): Boolean {
            if (active !== this) return false
            if (!value && service?.requestFocus() == false) return false
            paused = value
            service?.publish(this)
            return true
        }

        fun close(context: Context) {
            if (active !== this) return
            active = null
            service?.releaseAudio()
            context.stopService(Intent(context, NarrationService::class.java))
        }
    }

    private lateinit var media: MediaSession
    private lateinit var audio: AudioManager
    private lateinit var wake: PowerManager.WakeLock
    private val handler = Handler(Looper.getMainLooper())
    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        if (change < 0) active?.pause?.invoke()
    }
    private var focus: AudioFocusRequest? = null
    private var focused = false
    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) active?.pause?.invoke()
        }
    }
    private val renew = object : Runnable {
        override fun run() {
            if (active?.paused != false) return
            // AudioTrack playback is interrupted by CPU work between clips.
            wake.acquire(10 * 60_000L)
            handler.postDelayed(this, 8 * 60_000L)
        }
    }

    override fun onCreate() {
        super.onCreate()
        service = this
        audio = getSystemService(AudioManager::class.java)
        wake = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Folio:Narration")
        wake.setReferenceCounted(false)
        if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL, "Folio", NotificationManager.IMPORTANCE_LOW)
            )
            focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setWillPauseWhenDucked(true)
                .setOnAudioFocusChangeListener(focusListener, handler).build()
        }
        val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(noisy, filter, RECEIVER_NOT_EXPORTED)
        else registerReceiver(noisy, filter)
        media = MediaSession(this, "Folio")
        media.setCallback(object : MediaSession.Callback() {
            override fun onPlay() { active?.resume?.invoke() }
            override fun onPause() { active?.pause?.invoke() }
            override fun onStop() { active?.stop?.invoke() }
        }, handler)
        media.setSessionActivity(PendingIntent.getActivity(this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
    }

    @Suppress("DEPRECATION")
    private fun requestFocus(): Boolean {
        if (focused) return true
        val result = if (Build.VERSION.SDK_INT >= 26) audio.requestAudioFocus(focus!!)
            else audio.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN)
        focused = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        return focused
    }

    @Suppress("DEPRECATION")
    private fun releaseAudio() {
        handler.removeCallbacks(renew)
        if (wake.isHeld) wake.release()
        if (!focused) return
        focused = false
        if (Build.VERSION.SDK_INT >= 26) audio.abandonAudioFocusRequest(focus!!)
        else audio.abandonAudioFocus(focusListener)
    }

    private fun action(name: String, label: String, icon: Int): Notification.Action {
        val intent = Intent(this, NarrationService::class.java).setAction(name)
        return Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(this, icon),
            label, PendingIntent.getService(this, 0, intent, PendingIntent.FLAG_IMMUTABLE)).build()
    }

    @Suppress("DEPRECATION")
    private fun publish(player: Playback) {
        val paused = player.paused
        val vi = resources.configuration.locales[0].language == "vi"
        media.setMetadata(MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, player.title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, player.voice).build())
        media.setPlaybackState(PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
                PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_STOP)
            .setState(if (paused) PlaybackState.STATE_PAUSED else PlaybackState.STATE_PLAYING,
                PlaybackState.PLAYBACK_POSITION_UNKNOWN, if (paused) 0f else 1f).build())
        media.isActive = true
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL)
            else Notification.Builder(this)
        val notification = builder
            .setContentTitle(player.title).setContentText(player.voice)
            .setContentIntent(media.controller.sessionActivity)
            .setSmallIcon(R.drawable.ic_folio)
            .setShowWhen(false).setOnlyAlertOnce(true).setOngoing(!paused)
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .setStyle(Notification.MediaStyle().setMediaSession(media.sessionToken)
                .setShowActionsInCompactView(0, 1))
            .addAction(if (paused) action("play", if (vi) "Nghe tiếp" else "Play", R.drawable.ic_folio_play)
                else action("pause", if (vi) "Tạm dừng" else "Pause", R.drawable.ic_folio_pause))
            .addAction(action("stop", if (vi) "Dừng" else "Stop", R.drawable.ic_folio_stop))
            .build()
        startForeground(NOTIFICATION, notification)
        handler.removeCallbacks(renew)
        if (paused) releaseAudio() else renew.run()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val player = active
        if (player == null) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        when (intent?.action) {
            "play" -> player.resume()
            "pause" -> player.pause()
            "stop" -> player.stop()
            else -> {
                publish(player)
                if (!player.paused && !requestFocus()) player.pause()
            }
        }
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?) = null

    override fun onDestroy() {
        service = null
        releaseAudio()
        unregisterReceiver(noisy)
        media.release()
        super.onDestroy()
    }
}
