import 'dart:convert';

import 'tts_models.dart';

abstract interface class TtsProvider {
  String get id;
  Future<List<TtsModel>> models(String apiKey);
  Future<List<TtsVoice>> voices(String apiKey, TtsModel model);
  Future<TtsSynthesis> synthesize({
    required String apiKey,
    required TtsModel model,
    TtsVoice? voice,
    required String text,
  });
}

sealed class TtsException implements Exception {
  const TtsException(this.message);

  /// Actionable, key-free message shown to the reader.
  final String message;

  @override
  String toString() => '$runtimeType: $message';
}

class TtsInvalidKeyException extends TtsException {
  const TtsInvalidKeyException([
    super.message = 'Your API key is invalid or unauthorized.',
  ]);
}

class TtsRateLimitException extends TtsException {
  const TtsRateLimitException(super.message, {this.retryAfter});

  final Duration? retryAfter;
}

class TtsInsufficientCreditsException extends TtsException {
  const TtsInsufficientCreditsException([
    super.message = 'Insufficient provider credits for this request.',
  ]);
}

class TtsProviderException extends TtsException {
  const TtsProviderException(super.message);
}

/// Removes any accidental occurrence of the API key from provider text.
String sanitizeTtsMessage(String message, String apiKey) {
  if (apiKey.isEmpty) return message;
  return message.replaceAll(apiKey, '[redacted]');
}

String _extractProviderMessage(String body, String apiKey) {
  try {
    final decoded = jsonDecode(body);
    String? message;
    if (decoded is Map) {
      final error = decoded['error'];
      if (error is Map && error['message'] is String) {
        message = error['message'] as String;
      } else if (error is String) {
        message = error;
      } else if (decoded['detail'] is String) {
        message = decoded['detail'] as String;
      } else if (decoded['message'] is String) {
        message = decoded['message'] as String;
      }
      if (message == null && decoded['detail'] is Map) {
        final detail = decoded['detail'] as Map;
        if (detail['message'] is String) message = detail['message'] as String;
      }
    }
    if (message == null) return '';
    return sanitizeTtsMessage(message.trim(), apiKey);
  } catch (_) {
    return '';
  }
}

Duration? parseRetryAfter(String? header) {
  if (header == null) return null;
  final seconds = int.tryParse(header.trim());
  if (seconds != null) {
    return Duration(seconds: seconds < 0 ? 0 : seconds);
  }
  try {
    final date = DateTime.parse(header);
    final diff = date.difference(DateTime.now().toUtc());
    return diff.isNegative ? Duration.zero : diff;
  } catch (_) {
    return null;
  }
}

/// Maps HTTP failures from provider endpoints to actionable exceptions. The
/// API key is never included in the returned message.
Never throwTtsHttpError({
  required String providerLabel,
  required int statusCode,
  required Map<String, String> headers,
  required String body,
  required String apiKey,
}) {
  if (statusCode == 401 || statusCode == 403) {
    throw TtsInvalidKeyException(
      'Your $providerLabel API key is invalid or unauthorized. '
      'Update it in Settings → Speech.',
    );
  }
  if (statusCode == 402) {
    throw TtsInsufficientCreditsException(
      '$providerLabel reports insufficient credits for this request. '
      'Check your $providerLabel billing settings.',
    );
  }
  if (statusCode == 429) {
    final retryAfter = parseRetryAfter(
      headers['retry-after'] ?? headers['Retry-After'],
    );
    final suffix = retryAfter == null
        ? ' Try again shortly.'
        : ' Try again in ${retryAfter.inSeconds} seconds.';
    throw TtsRateLimitException(
      '$providerLabel rate limit reached.$suffix',
      retryAfter: retryAfter,
    );
  }
  final detail = _extractProviderMessage(body, apiKey);
  throw TtsProviderException(
    sanitizeTtsMessage(
      '$providerLabel request failed ($statusCode).'
      '${detail.isEmpty ? '' : ' $detail'}',
      apiKey,
    ),
  );
}

/// Extracts a safe provider error message for a 2xx response that unexpectedly
/// contained JSON/text instead of audio.
String ttsErrorDetailFromBody(String body, String apiKey) =>
    _extractProviderMessage(body, apiKey);
