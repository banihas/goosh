package com.pagevoice.pagevoice

import android.content.Intent
import com.ryanheise.audioservice.AudioServiceActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel

class MainActivity : AudioServiceActivity() {
    private var systemSpeech: SystemSpeechBridge? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val bridge = SystemSpeechBridge(applicationContext)
        systemSpeech = bridge
        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            "com.pagevoice.pagevoice/system_speech",
        ).setMethodCallHandler(bridge)
        EventChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            "com.pagevoice.pagevoice/system_speech/events",
        ).setStreamHandler(bridge)
        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            "com.pagevoice.pagevoice/share",
        ).setMethodCallHandler { call, result ->
            if (call.method != "shareText") {
                result.notImplemented()
                return@setMethodCallHandler
            }
            val text = call.argument<String>("text") ?: ""
            val subject = call.argument<String>("subject") ?: "Goosh"
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_SUBJECT, subject)
                putExtra(Intent.EXTRA_TEXT, text)
            }
            try {
                startActivity(Intent.createChooser(send, subject))
                result.success(null)
            } catch (error: Exception) {
                result.error("share_failed", error.message, null)
            }
        }
    }

    override fun onDestroy() {
        systemSpeech?.shutdown()
        systemSpeech = null
        super.onDestroy()
    }
}
