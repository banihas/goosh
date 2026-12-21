package com.pagevoice.pagevoice

import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.util.Locale

/**
 * Lazily-initialised Android TextToSpeech bridge for PageVoice's device-speech
 * narration provider. One utterance is spoken per narration segment; the
 * Dart engine advances on "done" events and handles pause by stopping and
 * resuming from a sentence boundary (Android has no native pause).
 */
class SystemSpeechBridge(private val context: Context) :
    MethodChannel.MethodCallHandler, EventChannel.StreamHandler {

    private var tts: TextToSpeech? = null
    private var ready = false
    private var initializing = false
    private val initCallbacks = mutableListOf<(Boolean) -> Unit>()
    private var eventSink: EventChannel.EventSink? = null
    private var voicesById = mutableMapOf<String, Voice>()
    private var currentUtteranceId: String? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    private val listener = object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}

        override fun onDone(utteranceId: String?) {
            if (utteranceId == null || utteranceId != currentUtteranceId) return
            currentUtteranceId = null
            mainHandler.post {
                eventSink?.success(
                    mapOf(
                        "type" to "done",
                        "utteranceId" to utteranceId,
                    )
                )
            }
        }

        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) {
            onError(utteranceId, TextToSpeech.ERROR)
        }

        override fun onError(utteranceId: String?, errorCode: Int) {
            if (utteranceId == null || utteranceId != currentUtteranceId) return
            currentUtteranceId = null
            mainHandler.post {
                eventSink?.success(
                    mapOf(
                        "type" to "error",
                        "utteranceId" to utteranceId,
                        "message" to "Device speech could not read this passage.",
                    )
                )
            }
        }

        override fun onRangeStart(
            utteranceId: String?,
            start: Int,
            end: Int,
            frame: Int,
        ) {
            if (utteranceId == null || utteranceId != currentUtteranceId) return
            mainHandler.post {
                eventSink?.success(
                    mapOf(
                        "type" to "boundary",
                        "utteranceId" to utteranceId,
                        "start" to start,
                        "end" to end,
                    )
                )
            }
        }
    }

    private fun ensureReady(callback: (Boolean) -> Unit) {
        if (ready) {
            callback(true)
            return
        }
        initCallbacks.add(callback)
        if (initializing) return
        initializing = true
        val engine = try {
            TextToSpeech(context) { status ->
                initializing = false
                val ok = status == TextToSpeech.SUCCESS
                ready = ok
                if (ok) {
                    tts?.setOnUtteranceProgressListener(listener)
                } else {
                    try {
                        tts?.shutdown()
                    } catch (_: Throwable) {
                    }
                    tts = null
                }
                val pending = initCallbacks.toList()
                initCallbacks.clear()
                pending.forEach { it(ok) }
            }
        } catch (_: Throwable) {
            initializing = false
            ready = false
            tts = null
            val pending = initCallbacks.toList()
            initCallbacks.clear()
            pending.forEach { it(false) }
            return
        }
        tts = engine
    }

    private fun voiceKey(voice: Voice): String {
        val tag = localeTag(voice.locale)
        return "${voice.name}@$tag"
    }

    private fun localeTag(locale: Locale?): String {
        return try {
            if (locale == null) "" else locale.toLanguageTag()
        } catch (_: Throwable) {
            locale?.toString() ?: ""
        }
    }

    override fun onListen(arguments: Any?, events: EventChannel.EventSink?) {
        eventSink = events
    }

    override fun onCancel(arguments: Any?) {
        eventSink = null
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "isAvailable" -> {
                ensureReady { ok -> result.success(ok) }
            }
            "getVoices" -> {
                ensureReady { ok ->
                    if (!ok) {
                        result.success(emptyList<Map<String, String>>())
                        return@ensureReady
                    }
                    val engine = tts
                    val voices = try {
                        engine?.voices?.toList() ?: emptyList()
                    } catch (_: Throwable) {
                        emptyList()
                    }
                    val mapped = mutableListOf<Map<String, String>>()
                    val idMap = mutableMapOf<String, Voice>()
                    for (voice in voices) {
                        if (voice == null) continue
                        val id = voiceKey(voice)
                        idMap[id] = voice
                        val lang = localeTag(voice.locale)
                        val label = if (lang.isEmpty()) voice.name else "${voice.name} ($lang)"
                        mapped.add(mapOf("id" to id, "name" to label))
                    }
                    voicesById = idMap
                    result.success(mapped)
                }
            }
            "speak" -> {
                val text = call.argument<String>("text") ?: ""
                val voiceId = call.argument<String>("voiceId") ?: ""
                val speed = (call.argument<Number>("speed")?.toFloat() ?: 1f)
                    .coerceIn(0.75f, 3.0f)
                val pitch = (call.argument<Number>("pitch")?.toFloat() ?: 1f)
                    .coerceIn(0.5f, 2.0f)
                val utteranceId = call.argument<String>("utteranceId") ?: ""
                ensureReady { ok ->
                    val engine = tts
                    if (!ok || engine == null) {
                        result.error(
                            "unavailable",
                            "Device speech is not available on this device.",
                            null,
                        )
                        return@ensureReady
                    }
                    try {
                        val voice = voicesById[voiceId]
                            ?: engine.voices?.firstOrNull { voiceKey(it) == voiceId }
                        if (voice != null) {
                            engine.setVoice(voice)
                        } else {
                            engine.setLanguage(Locale.getDefault())
                        }
                        try {
                            engine.setSpeechRate(speed)
                        } catch (_: Throwable) {
                        }
                        try {
                            engine.setPitch(pitch)
                        } catch (_: Throwable) {
                        }
                        currentUtteranceId = utteranceId
                        val params = Bundle()
                        val code = engine.speak(
                            text,
                            TextToSpeech.QUEUE_FLUSH,
                            params,
                            utteranceId,
                        )
                        if (code == TextToSpeech.SUCCESS) {
                            result.success(null)
                        } else {
                            currentUtteranceId = null
                            result.error(
                                "speak_failed",
                                "Device speech could not start.",
                                null,
                            )
                        }
                    } catch (error: Throwable) {
                        currentUtteranceId = null
                        result.error(
                            "speak_failed",
                            "Device speech could not start.",
                            error.message,
                        )
                    }
                }
            }
            "stop" -> {
                currentUtteranceId = null
                try {
                    tts?.stop()
                } catch (_: Throwable) {
                }
                result.success(null)
            }
            "setSpeed" -> {
                val speed = (call.argument<Number>("speed")?.toFloat() ?: 1f)
                    .coerceIn(0.75f, 3.0f)
                try {
                    tts?.setSpeechRate(speed)
                } catch (_: Throwable) {
                }
                result.success(null)
            }
            "shutdown" -> {
                currentUtteranceId = null
                ready = false
                initializing = false
                initCallbacks.clear()
                val engine = tts
                tts = null
                try {
                    engine?.stop()
                    engine?.shutdown()
                } catch (_: Throwable) {
                }
                result.success(null)
            }
            else -> result.notImplemented()
        }
    }

    fun shutdown() {
        currentUtteranceId = null
        ready = false
        initializing = false
        initCallbacks.clear()
        eventSink = null
        val engine = tts
        tts = null
        try {
            engine?.stop()
            engine?.shutdown()
        } catch (_: Throwable) {
        }
    }
}
