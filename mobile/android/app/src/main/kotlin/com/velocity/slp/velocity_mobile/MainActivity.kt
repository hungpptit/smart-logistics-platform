package com.velocity.slp.velocity_mobile

import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.ToneGenerator
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import vn.zalopay.sdk.Environment
import vn.zalopay.sdk.ZaloPayError
import vn.zalopay.sdk.ZaloPaySDK
import vn.zalopay.sdk.listeners.PayOrderListener

class MainActivity : FlutterActivity() {
    private val alertChannel = "com.velocity.slp/alert_sound"
    private val zalopayChannel = "com.velocity.slp/zalopay"
    private val zalopayAppId = 2554
    private val zalopayEnvironment = Environment.SANDBOX
    private val zalopayRedirectScheme = "velocityzpdk://app"
    private val mainHandler = Handler(Looper.getMainLooper())
    private var activePlayer: MediaPlayer? = null
    private var isLoopingActive: Boolean = false
    private var isZaloPayInitialized: Boolean = false
    private var pendingZaloPayResult: MethodChannel.Result? = null
    private var isAwaitingZaloPayReturn: Boolean = false
    private var activeZaloPayToken: String = ""
    private var resumeCancelRunnable: Runnable? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        if (!isZaloPayInitialized) {
            ZaloPaySDK.init(zalopayAppId, zalopayEnvironment)
            isZaloPayInitialized = true
        }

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

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, zalopayChannel)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "payOrder" -> {
                        val zpTransToken = call.argument<String>("zpTransToken")?.trim() ?: ""
                        if (zpTransToken.isEmpty()) {
                            result.error("INVALID_ARGS", "Thiếu zpTransToken để thanh toán ZaloPay.", null)
                            return@setMethodCallHandler
                        }
                        if (pendingZaloPayResult != null) {
                            result.error("PAYMENT_IN_PROGRESS", "Đang có phiên thanh toán ZaloPay khác chờ xử lý.", null)
                            return@setMethodCallHandler
                        }
                        cancelResumeFallbackCheck()
                        pendingZaloPayResult = result
                        isAwaitingZaloPayReturn = true
                        activeZaloPayToken = zpTransToken
                        mainHandler.post {
                            try {
                                ZaloPaySDK.getInstance().payOrder(
                                    this@MainActivity,
                                    zpTransToken,
                                    zalopayRedirectScheme,
                                    object : PayOrderListener {
                                        override fun onPaymentSucceeded(
                                            transactionId: String?,
                                            transToken: String?,
                                            appTransID: String?
                                        ) {
                                            deliverZaloPayOutcome(
                                                mapOf(
                                                    "status" to "SUCCESS",
                                                    "transactionId" to (transactionId ?: ""),
                                                    "zpTransToken" to (transToken ?: zpTransToken),
                                                    "appTransId" to (appTransID ?: "")
                                                )
                                            )
                                        }

                                        override fun onPaymentCanceled(
                                            zpTransTokenCancelled: String?,
                                            appTransID: String?
                                        ) {
                                            deliverZaloPayOutcome(
                                                mapOf(
                                                    "status" to "CANCELLED",
                                                    "zpTransToken" to (zpTransTokenCancelled ?: zpTransToken),
                                                    "appTransId" to (appTransID ?: "")
                                                )
                                            )
                                        }

                                        override fun onPaymentError(
                                            zaloPayError: ZaloPayError?,
                                            zpTransTokenError: String?,
                                            appTransID: String?
                                        ) {
                                            // Trên Xiaomi MIUI/HyperOS, PackageManager.getInstalledApplications(0) bên trong SDK
                                            // có thể bị chặn bởi MIUIOP GET_INSTALLED_APPS -> rơi vào PAYMENT_APP_NOT_FOUND dù đã cài app.
                                            // Khi đó kiểm tra bằng getPackageInfo/resolveActivity (tôn trọng <queries>) để mở thẳng app ZaloPay.
                                            if (zaloPayError == ZaloPayError.PAYMENT_APP_NOT_FOUND &&
                                                launchZaloPayFallbackIfInstalled(zpTransToken)
                                            ) {
                                                return
                                            }
                                            deliverZaloPayOutcome(
                                                mapOf(
                                                    "status" to "ERROR",
                                                    "errorCode" to (zaloPayError?.name ?: "UNKNOWN"),
                                                    "zpTransToken" to (zpTransTokenError ?: zpTransToken),
                                                    "appTransId" to (appTransID ?: "")
                                                )
                                            )
                                        }
                                    }
                                )
                            } catch (e: Exception) {
                                deliverZaloPayOutcome(
                                    mapOf(
                                        "status" to "ERROR",
                                        "errorCode" to "SDK_EXCEPTION",
                                        "message" to (e.message ?: "Không thể khởi chạy app ZaloPay")
                                    )
                                )
                            }
                        }
                    }
                    else -> result.notImplemented()
                }
            }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.data?.scheme == "velocityzpdk") {
            cancelResumeFallbackCheck()
            isAwaitingZaloPayReturn = false
        }
        ZaloPaySDK.getInstance().onResult(intent)
    }

    override fun onResume() {
        super.onResume()
        if (isAwaitingZaloPayReturn && pendingZaloPayResult != null) {
            cancelResumeFallbackCheck()
            val checkRunnable = Runnable {
                if (isAwaitingZaloPayReturn && pendingZaloPayResult != null) {
                    deliverZaloPayOutcome(
                        mapOf(
                            "status" to "CANCELLED",
                            "zpTransToken" to activeZaloPayToken,
                            "appTransId" to ""
                        )
                    )
                }
            }
            resumeCancelRunnable = checkRunnable
            mainHandler.postDelayed(checkRunnable, 600L)
        }
    }

    private fun cancelResumeFallbackCheck() {
        resumeCancelRunnable?.let { mainHandler.removeCallbacks(it) }
        resumeCancelRunnable = null
    }

    private fun isPackageInstalled(packageName: String): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                packageManager.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                packageManager.getPackageInfo(packageName, 0)
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun launchZaloPayFallbackIfInstalled(zpTransToken: String): Boolean {
        val targetPackage = if (zalopayEnvironment == Environment.PRODUCTION) {
            "vn.com.vng.zalopay"
        } else {
            "vn.com.vng.zalopay.sb1"
        }
        if (!isPackageInstalled(targetPackage)) {
            return false
        }

        val encodedRedirect = Base64.encodeToString(
            zalopayRedirectScheme.toByteArray(Charsets.UTF_8),
            Base64.NO_WRAP
        )

        val candidateUris = listOf(
            Uri.parse("https://go.zalopay.vn/f/pay").buildUpon()
                .appendQueryParameter("appid", zalopayAppId.toString())
                .appendQueryParameter("zptranstoken", zpTransToken)
                .appendQueryParameter("redirecturl", encodedRedirect)
                .appendQueryParameter("source", "app")
                .build(),
            Uri.parse("zalopay.api.v2://pay").buildUpon()
                .appendQueryParameter("appid", zalopayAppId.toString())
                .appendQueryParameter("zptranstoken", zpTransToken)
                .appendQueryParameter("redirecturl", encodedRedirect)
                .appendQueryParameter("source", "app")
                .build()
        )

        for (uri in candidateUris) {
            val launchIntent = Intent(Intent.ACTION_VIEW, uri).apply {
                setPackage(targetPackage)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            if (launchIntent.resolveActivity(packageManager) != null) {
                try {
                    startActivity(launchIntent)
                    return true
                } catch (_: Exception) {
                }
            }
        }
        return false
    }

    private fun deliverZaloPayOutcome(payload: Map<String, Any>) {
        mainHandler.post {
            cancelResumeFallbackCheck()
            isAwaitingZaloPayReturn = false
            activeZaloPayToken = ""
            val pending = pendingZaloPayResult ?: return@post
            pendingZaloPayResult = null
            pending.success(payload)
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
        pendingZaloPayResult = null
        releaseActivePlayer()
        super.onDestroy()
    }
}
