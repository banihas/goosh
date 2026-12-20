import 'media_session.dart';
import 'media_session_stub.dart'
    if (dart.library.js_interop) 'media_session_web.dart'
    as platform;

MediaSessionPlatform createMediaSessionPlatform() =>
    platform.createPlatformMediaSession();
