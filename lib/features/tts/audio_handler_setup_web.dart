import 'media_session.dart';
import 'media_session_factory.dart';
import 'narration_engine.dart';

NarrationMediaSessionController? webMediaSessionController;

/// Web plays narration while the tab is open via just_audio's web path and
/// publishes metadata/actions through the browser Media Session API (no-op
/// safely where the browser does not support it).
Future<void> initPlatformAudio(NarrationEngine engine) async {
  webMediaSessionController = NarrationMediaSessionController(
    engine: engine,
    platform: createMediaSessionPlatform(),
  );
}
