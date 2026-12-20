import 'system_speech_backend.dart';
import 'system_speech_backend_stub.dart'
    if (dart.library.js_interop) 'system_speech_backend_web.dart'
    if (dart.library.io) 'system_speech_backend_io.dart'
    as platform;

SystemSpeechBackend createSystemSpeechBackend() =>
    platform.createPlatformSystemSpeechBackend();
