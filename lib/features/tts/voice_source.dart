import '../../config/platform_info.dart';
import 'tts_settings.dart';

/// Human label for the active narration source, including offline/online state.
String voiceSourceLabel(String? providerId) {
  if (providerId == kSystemTtsProviderId) {
    return isWebTarget ? 'Chrome · online' : 'Device voice · offline';
  }
  if (providerId == 'elevenlabs') return 'ElevenLabs · online';
  if (providerId == 'openrouter') return 'OpenRouter · online';
  return 'Narration';
}

/// One concise line explaining what leaves the device and who bills usage.
String voiceSourceExplanation(String? providerId) {
  if (providerId == kSystemTtsProviderId) {
    if (isWebTarget) {
      return 'Uses your browser’s speech voices. Depending on the voice, text '
          'may be sent to the browser’s speech service; there is no '
          'PageVoice fee.';
    }
    return 'Reads aloud on this device. Your book text never leaves it, and '
        'there is no cost.';
  }
  if (providerId == 'elevenlabs') {
    return 'Sends the current passage to ElevenLabs using your API key. '
        'ElevenLabs bills your account directly for usage.';
  }
  if (providerId == 'openrouter') {
    return 'Sends the current passage to OpenRouter using your API key. '
        'OpenRouter bills your account directly for usage.';
  }
  return 'Narration source information is unavailable.';
}
