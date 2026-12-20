import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'tts_models.dart';
import 'tts_provider.dart';

/// Direct ElevenLabs provider: models, paginated voices, and synthesis with
/// per-character timestamps converted into a millisecond alignment sidecar.
class ElevenLabsTtsProvider implements TtsProvider {
  factory ElevenLabsTtsProvider({
    required http.Client client,
    required String baseUrl,
  }) {
    return ElevenLabsTtsProvider._(
      client,
      baseUrl.replaceAll(RegExp(r'/+$'), ''),
    );
  }

  ElevenLabsTtsProvider._(this._client, this._baseUrl);

  static const String providerId = 'elevenlabs';

  final http.Client _client;
  final String _baseUrl;

  @override
  String get id => providerId;

  Uri _uri(String path, [Map<String, String>? query]) {
    final uri = Uri.parse('$_baseUrl$path');
    return query == null || query.isEmpty
        ? uri
        : uri.replace(queryParameters: query);
  }

  Map<String, String> _headers(String apiKey) => {'xi-api-key': apiKey};

  @override
  Future<List<TtsModel>> models(String apiKey) async {
    final http.Response response;
    try {
      response = await _client.get(_uri('/v1/models'), headers: _headers(apiKey));
    } catch (_) {
      throw const TtsProviderException(
        'Could not reach ElevenLabs. Check your connection and try again.',
      );
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throwTtsHttpError(
        providerLabel: 'ElevenLabs',
        statusCode: response.statusCode,
        headers: response.headers,
        body: response.body,
        apiKey: apiKey,
      );
    }
    final Object? decoded;
    try {
      decoded = jsonDecode(response.body);
    } catch (_) {
      throw const TtsProviderException(
        'ElevenLabs returned an unexpected models response.',
      );
    }
    if (decoded is! List) {
      throw const TtsProviderException(
        'ElevenLabs returned an unexpected models response.',
      );
    }
    final models = <TtsModel>[];
    for (final item in decoded) {
      if (item is! Map) continue;
      if (item['can_do_text_to_speech'] != true) continue;
      final idValue = item['model_id'] ?? item['id'];
      if (idValue is! String || idValue.isEmpty) continue;
      final nameValue = item['name'];
      models.add(
        TtsModel(
          id: idValue,
          name: nameValue is String && nameValue.isNotEmpty
              ? nameValue
              : idValue,
          supportedVoices: const [],
          supportedFormats: const ['mp3'],
        ),
      );
    }
    return models;
  }

  @override
  Future<List<TtsVoice>> voices(String apiKey, TtsModel model) async {
    final result = <TtsVoice>[];
    final seen = <String>{};
    String? pageToken;
    for (var page = 0; page < 100; page++) {
      final query = <String, String>{'page_size': '100'};
      if (pageToken != null && pageToken.isNotEmpty) {
        query['next_page_token'] = pageToken;
      }
      final http.Response response;
      try {
        response = await _client.get(
          _uri('/v2/voices', query),
          headers: _headers(apiKey),
        );
      } catch (_) {
        throw const TtsProviderException(
          'Could not reach ElevenLabs. Check your connection and try again.',
        );
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throwTtsHttpError(
          providerLabel: 'ElevenLabs',
          statusCode: response.statusCode,
          headers: response.headers,
          body: response.body,
          apiKey: apiKey,
        );
      }
      final Object? decoded;
      try {
        decoded = jsonDecode(response.body);
      } catch (_) {
        throw const TtsProviderException(
          'ElevenLabs returned an unexpected voices response.',
        );
      }
      if (decoded is! Map) {
        throw const TtsProviderException(
          'ElevenLabs returned an unexpected voices response.',
        );
      }
      final list = decoded['voices'];
      if (list is List) {
        for (final item in list) {
          if (item is! Map) continue;
          final voiceId = item['voice_id'] ?? item['id'];
          if (voiceId is! String || voiceId.isEmpty) continue;
          if (!seen.add(voiceId)) continue;
          final nameValue = item['name'];
          result.add(
            TtsVoice(
              id: voiceId,
              name: nameValue is String && nameValue.isNotEmpty
                  ? nameValue
                  : voiceId,
            ),
          );
        }
      }
      final hasMore = decoded['has_more'] == true;
      final next = decoded['next_page_token'];
      if (!hasMore || next is! String || next.isEmpty) break;
      pageToken = next;
    }
    return result;
  }

  @override
  Future<TtsSynthesis> synthesize({
    required String apiKey,
    required TtsModel model,
    TtsVoice? voice,
    required String text,
  }) async {
    final voiceId = voice?.id;
    if (voiceId == null || voiceId.isEmpty) {
      throw const TtsProviderException(
        'Select an ElevenLabs voice in Settings → Speech before playing.',
      );
    }
    final uri = _uri(
      '/v1/text-to-speech/${Uri.encodeComponent(voiceId)}/with-timestamps',
      const {'output_format': 'mp3_44100_128'},
    );
    final http.Response response;
    try {
      response = await _client.post(
        uri,
        headers: {
          ..._headers(apiKey),
          'Content-Type': 'application/json',
        },
        body: jsonEncode({'text': text, 'model_id': model.id}),
      );
    } catch (_) {
      throw const TtsProviderException(
        'Could not reach ElevenLabs. Check your connection and try again.',
      );
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throwTtsHttpError(
        providerLabel: 'ElevenLabs',
        statusCode: response.statusCode,
        headers: response.headers,
        body: response.body,
        apiKey: apiKey,
      );
    }
    try {
      final decoded = jsonDecode(response.body);
      if (decoded is! Map) {
        throw const TtsProviderException(
          'ElevenLabs returned an unexpected synthesis response.',
        );
      }
      final audioBase64 = decoded['audio_base64'];
      if (audioBase64 is! String || audioBase64.isEmpty) {
        throw const TtsProviderException(
          'ElevenLabs returned no audio data.',
        );
      }
      final Uint8List audioBytes;
      try {
        audioBytes = base64Decode(audioBase64);
      } catch (_) {
        throw const TtsProviderException(
          'ElevenLabs returned invalid audio data.',
        );
      }
      if (audioBytes.isEmpty) {
        throw const TtsProviderException(
          'ElevenLabs returned no audio data.',
        );
      }
      final timing =
          CharacterTiming.tryFromAlignment(decoded['alignment']) ??
          CharacterTiming.tryFromAlignment(decoded['normalized_alignment']);
      return TtsSynthesis(audioBytes: audioBytes, timing: timing);
    } on TtsException {
      rethrow;
    } on FormatException {
      throw const TtsProviderException(
        'ElevenLabs returned an unexpected synthesis response.',
      );
    } catch (_) {
      throw const TtsProviderException(
        'ElevenLabs returned an unexpected synthesis response.',
      );
    }
  }
}
