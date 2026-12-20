import 'dart:async';
import 'dart:io' show Platform;

import 'package:audio_service/audio_service.dart';
import 'package:audio_session/audio_session.dart';

import 'narration_engine.dart';
import 'pagevoice_audio_handler.dart';

final List<StreamSubscription<Object?>> _sessionSubscriptions =
    <StreamSubscription<Object?>>[];

/// Initialises the Android foreground audio service and interruption handling.
/// No-op on non-Android IO platforms and never called on web.
Future<void> initPlatformAudio(NarrationEngine engine) async {
  if (!Platform.isAndroid) return;
  await AudioService.init(
    builder: () => PageVoiceAudioHandler(engine),
    config: const AudioServiceConfig(
      androidNotificationChannelId: 'com.pagevoice.pagevoice.narration',
      androidNotificationChannelName: 'PageVoice narration',
      androidNotificationOngoing: true,
      androidStopForegroundOnPause: true,
    ),
  );
  try {
    final session = await AudioSession.instance;
    await session.configure(const AudioSessionConfiguration.speech());
    _sessionSubscriptions.add(
      session.interruptionEventStream.listen((event) {
        if (event.begin &&
            (event.type == AudioInterruptionType.pause ||
                event.type == AudioInterruptionType.unknown)) {
          engine.pause();
        }
      }),
    );
    _sessionSubscriptions.add(
      session.becomingNoisyEventStream.listen((_) {
        engine.pause();
      }),
    );
  } catch (_) {
    // Audio session configuration failures should not prevent startup.
  }
}
