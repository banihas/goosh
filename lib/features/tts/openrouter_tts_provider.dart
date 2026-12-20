import 'dart:convert';

import 'package:http/http.dart' as http;

import 'tts_models.dart';
import 'tts_provider.dart';

/// Catalog-driven OpenRouter speech provider. Models and voices come from
/// `GET /audio/speech/models`; any future speech model (including OpenAI) is
/// picked up without code changes.
class OpenRouterTtsProvider implements TtsProvider {
  OpenRouterTtsProvider({required http.Client client, required String baseUrl})
    // ignore: prefer_initializing_formals
    : _client = client,
      _baseUrl = baseUrl.replaceAll(RegExp(r'/+$'), '');

  static const String providerId = 'openrouter';
  static const String _title = 'PageVoice';

  final http.Client _client;
  final String _baseUrl;

  @override
  String get id => providerId;

  Uri _uri(String path) => Uri.parse('$_baseUrl$path');

  Map<String, String> _headers(String apiKey) => {
    'Authorization': 'Bearer $apiKey',
    'X-Title': _title,
  };

  @override
  Future<List<TtsModel>> models(String apiKey) async {
    final http.Response response;
    try {
      response = await _client.get(
        _uri('/audio/speech/models'),
        headers: _headers(apiKey),
      );
    } catch (_) {
      throw const TtsProviderException(
        'Could not reach OpenRouter. Check your connection and try again.',
      );
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throwTtsHttpError(
        providerLabel: 'OpenRouter',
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
        'OpenRouter returned an unexpected catalog response.',
      );
    }
    final dynamic items = decoded is Map ? decoded['data'] : decoded;
    if (items is! List) {
      throw const TtsProviderException(
        'OpenRouter returned an unexpected catalog response.',
      );
    }
    final models = <TtsModel>[];
    for (final item in items) {
      final model = _parseModel(item);
      if (model != null) models.add(model);
    }
    return models;
  }

  static double? _num(Object? value) {
    if (value is num) return value.toDouble();
    if (value is String) return double.tryParse(value);
    return null;
  }

  static TtsModel? _parseModel(Object? raw) {
    if (raw is! Map) return null;
    final idValue = raw['id'];
    if (idValue is! String || idValue.isEmpty) return null;
    final nameValue = raw['name'];
    final name = nameValue is String && nameValue.isNotEmpty
        ? nameValue
        : idValue;

    Map? speechParams;
    final outputModalities = raw['output_modalities'];
    if (outputModalities is List) {
      for (final modality in outputModalities) {
        if (modality is! Map) continue;
        final type =
            modality['type'] ?? modality['modality'] ?? modality['name'];
        Map? speech;
        if (type == 'speech') {
          speech = modality;
        } else if (modality['speech'] is Map) {
          speech = modality['speech'] as Map;
        }
        if (speech == null) continue;
        final params =
            speech['supported_parameters'] ?? speech['parameters'];
        speechParams = params is Map ? params : speech;
        break;
      }
    } else if (outputModalities is Map) {
      final speech = outputModalities['speech'];
      if (speech is Map) {
        final params = speech['supported_parameters'] ?? speech['parameters'];
        speechParams = params is Map ? params : speech;
      } else {
        speechParams = outputModalities;
      }
    }
    speechParams ??= raw['supported_parameters'] is Map
        ? raw['supported_parameters'] as Map
        : null;

    final formats = <String>[];
    final formatParam = speechParams?['response_format'];
    if (formatParam is Map && formatParam['values'] is List) {
      for (final value in formatParam['values'] as List) {
        formats.add(value.toString().toLowerCase());
      }
    }
    if (!formats.contains('mp3')) return null;

    final voices = <TtsVoice>[];
    final voiceParam = speechParams?['voice'];
    if (voiceParam is Map && voiceParam['values'] is List) {
      for (final value in voiceParam['values'] as List) {
        if (value is String && value.isNotEmpty) {
          voices.add(TtsVoice(id: value, name: value));
        } else if (value is Map) {
          final voiceId = value['id'] ?? value['value'] ?? value['name'];
          if (voiceId is String && voiceId.isNotEmpty) {
            final voiceName = value['name'];
            voices.add(
              TtsVoice(
                id: voiceId,
                name: voiceName is String && voiceName.isNotEmpty
                    ? voiceName
                    : voiceId,
              ),
            );
          }
        }
      }
    }
    if (voices.isEmpty) {
      voices.add(const TtsVoice(id: '', name: 'Default voice'));
    }

    double? minSpeed;
    double? maxSpeed;
    final speedParam = speechParams?['speed'];
    if (speedParam is Map) {
      minSpeed = _num(speedParam['min']);
      maxSpeed = _num(speedParam['max']);
      if (minSpeed == null && maxSpeed == null) {
        // A declared range parameter means the model advertises speed support.
        minSpeed = 0.25;
        maxSpeed = 4.0;
      }
    }

    return TtsModel(
      id: idValue,
      name: name,
      supportedVoices: voices,
      supportedFormats: formats,
      minSpeed: minSpeed,
      maxSpeed: maxSpeed,
    );
  }

  @override
  Future<List<TtsVoice>> voices(String apiKey, TtsModel model) async {
    // OpenRouter voices are published in the model catalog; no separate call.
    return model.supportedVoices;
  }

  @override
  Future<TtsSynthesis> synthesize({
    required String apiKey,
    required TtsModel model,
    TtsVoice? voice,
    required String text,
  }) async {
    final body = <String, dynamic>{
      'model': model.id,
      'input': text,
      'response_format': 'mp3',
    };
    if (voice != null && voice.id.isNotEmpty) {
      body['voice'] = voice.id;
    }
    if (model.supportsSpeed) {
      body['speed'] = 1;
    }

    final http.Response response;
    try {
      response = await _client.post(
        _uri('/audio/speech'),
        headers: {
          ..._headers(apiKey),
          'Content-Type': 'application/json',
        },
        body: jsonEncode(body),
      );
    } catch (_) {
      throw const TtsProviderException(
        'Could not reach OpenRouter. Check your connection and try again.',
      );
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throwTtsHttpError(
        providerLabel: 'OpenRouter',
        statusCode: response.statusCode,
        headers: response.headers,
        body: response.body,
        apiKey: apiKey,
      );
    }

    final contentType = (response.headers['content-type'] ?? '').toLowerCase();
    final bytes = response.bodyBytes;
    if (contentType.contains('json') || contentType.startsWith('text/')) {
      final detail = ttsErrorDetailFromBody(response.body, apiKey);
      throw TtsProviderException(
        'OpenRouter did not return audio.'
        '${detail.isEmpty ? ' Check the selected model and voice.' : ' $detail'}',
      );
    }
    if (bytes.isEmpty) {
      throw const TtsProviderException('OpenRouter returned no audio data.');
    }
    final prefix = utf8
        .decode(bytes.take(32).toList(), allowMalformed: true)
        .trimLeft();
    if (prefix.startsWith('{') ||
        prefix.startsWith('http://') ||
        prefix.startsWith('https://')) {
      throw const TtsProviderException(
        'OpenRouter returned a JSON or URL response instead of MP3 audio.',
      );
    }
    return TtsSynthesis(audioBytes: bytes);
  }
}
