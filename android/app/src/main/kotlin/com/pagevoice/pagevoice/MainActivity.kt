package com.pagevoice.pagevoice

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
    }

    override fun onDestroy() {
        systemSpeech?.shutdown()
        systemSpeech = null
        super.onDestroy()
    }
}
