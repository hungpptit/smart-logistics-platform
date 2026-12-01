package com.velocity.slp.velocity_mobile

import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.ToneGenerator
import android.os.Handler
import android.os.Looper
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private val alertChannel = "com.velocity.slp/alert_sound"
    private val mainHandler = Handler(Looper.getMainLooper())
    private var activePlayer: MediaPlayer? = null
    private var isLoopingActive: Boolean = false

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, alertChannel)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "playAlert" -> {
                        val type = call.argument<String>("type") ?: "speed_alert"
                        val loop = call.argument<Boolean>("loop") ?: false
                        when (type) {
                            "turn_cue" -> playTurnCue()
                            "new_order_alert" -> playRawResSound(R.raw.new_order_alert, loop)
                            "new_message_alert" -> playRawResSound(R.raw.new_message_alert, loop)
                            else -> playRawResSound(R.raw.warning_alert, loop)
                        }
                        result.success(true)
                    }
                    "stopAlert" -> {
                        releaseActivePlayer()
                        result.success(true)
                    }
                    else -> result.notImplemented()
                }
            }
    }

    private fun playRawResSound(rawResId: Int, loop: Boolean) {
        mainHandler.post {
            if (isLoopingActive && !loop && activePlayer?.isPlaying == true) {
                return@post
            }
            releaseActivePlayer()
            try {
                val player = MediaPlayer.create(this, rawResId)
                if (player == null) {
                    playTurnCue()
                    return@post
                }
                player.setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                )
                player.isLooping = loop
                isLoopingActive = loop
                player.setVolume(1.0f, 1.0f)
                if (!loop) {
                    player.setOnCompletionListener { mp ->
                        try {
                            mp.release()
                        } catch (_: Exception) {
                        }
                        if (activePlayer === mp) {
                            activePlayer = null
                        }
                    }
                }
                player.setOnErrorListener { mp, _, _ ->
                    try {
                        mp.release()
                    } catch (_: Exception) {
                    }
                    if (activePlayer === mp) {
                        activePlayer = null
                    }
                    true
                }
                activePlayer = player
                player.start()
            } catch (_: Exception) {
                releaseActivePlayer()
            }
        }
    }

    private fun playTurnCue() {
        try {
            val toneGen = ToneGenerator(AudioManager.STREAM_MUSIC, 80)
            toneGen.startTone(ToneGenerator.TONE_PROP_BEEP, 120)
            mainHandler.postDelayed({
                try {
                    toneGen.release()
                } catch (_: Exception) {
                }
            }, 250L)
        } catch (_: Exception) {
        }
    }

    private fun releaseActivePlayer() {
        isLoopingActive = false
        val current = activePlayer ?: return
        activePlayer = null
        try {
            if (current.isPlaying) {
                current.stop()
            }
        } catch (_: Exception) {
        }
        try {
            current.release()
        } catch (_: Exception) {
        }
    }

    override fun onDestroy() {
        releaseActivePlayer()
        super.onDestroy()
    }
}
