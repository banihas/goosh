import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:pagevoice/features/tts/elevenlabs_tts_provider.dart';
import 'package:pagevoice/features/tts/openrouter_tts_provider.dart';
import 'package:pagevoice/features/tts/tts_chunker.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_provider.dart';

import 'support/test_harness.dart';

class _ServerResponse {
  _ServerResponse(
    this.statusCode, {
    Map<String, String> headers = const {},
    this.body = const [],
  }) : headers = {'content-type': 'application/json', ...headers};

  factory _ServerResponse.json(int statusCode, Object value) {
    return _ServerResponse(
      statusCode,
      body: utf8.encode(jsonEncode(value)),
    );
  }

  factory _ServerResponse.audio(List<int> bytes) {
    return _ServerResponse(
      200,
      headers: {'content-type': 'audio/mpeg'},
      body: bytes,
    );
  }

  final int statusCode;
  final Map<String, String> headers;
  final List<int> body;
}

class _RecordedRequest {
  _RecordedRequest({
    required this.method,
    required this.uri,
    required this.headers,
    required this.body,
  });

  final String method;
  final Uri uri;
  final Map<String, String> headers;
  final String body;

  String header(String name) => headers[name.toLowerCase()] ?? '';
}

class _MockServer {
  _MockServer._(this._server) {
    _server.listen(_handle);
  }

  final HttpServer _server;
  final List<_RecordedRequest> requests = [];
  final List<_ServerResponse> _queued = [];
  final List<_ServerResponse> _defaults = [];

  static Future<_MockServer> start() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    return _MockServer._(server);
  }

  String get baseUrl => 'http://127.0.0.1:${_server.port}';

  void respond(_ServerResponse response) => _queued.add(response);

  void respondAll(List<_ServerResponse> responses) =>
      _queued.addAll(responses);

  Future<void> _handle(HttpRequest request) async {
    final body = await utf8.decoder.bind(request).join();
    final headers = <String, String>{};
    request.headers.forEach((name, values) {
      headers[name.toLowerCase()] = values.join(',');
    });
    requests.add(
      _RecordedRequest(
        method: request.method,
        uri: request.uri,
        headers: headers,
        body: body,
      ),
    );
    final response = _queued.isNotEmpty
        ? _queued.removeAt(0)
        : (_defaults.isNotEmpty
              ? _defaults.removeAt(0)
              : _ServerResponse.json(404, {'error': 'unexpected request'}));
    request.response.statusCode = response.statusCode;
    response.headers.forEach((name, value) {
      request.response.headers.set(name, value);
    });
    request.response.add(response.body);
    await request.response.close();
  }

  Future<void> close() => _server.close(force: true);
}

Future<Object> _captureError(Future<Object?> Function() action) async {
  try {
    await action();
  } catch (error) {
    return error;
  }
  fail('Expected the action to throw.');
}

void main() {
  late _MockServer server;
  setUp(() async {
    server = await _MockServer.start();
  });
  tearDown(() async {
    await server.close();
  });

  const secret = 'sk-test-secret-token-9f8e7d6c5b';
  const openRouterLabel = 'OpenRouter';
  const elevenLabel = 'ElevenLabs';

  group('OpenRouter HTTP contract', () {
    test('parses catalog output_modalities and sends auth headers', () async {
      server.respond(
        _ServerResponse.json(200, {
          'data': [
            {
              'id': 'openai/gpt-audio',
              'name': 'GPT Audio',
              'output_modalities': [
                {'type': 'text'},
                {
                  'type': 'speech',
                  'supported_parameters': {
                    'voice': {
                      'values': ['alloy', 'echo'],
                    },
                    'response_format': {
                      'values': ['mp3', 'pcm'],
                    },
                    'speed': {'min': 0.5, 'max': 2.0},
                  },
                },
              ],
            },
            {
              'id': 'vendor/no-voice-mp3',
              'name': 'No Voice MP3',
              'output_modalities': [
                {
                  'type': 'speech',
                  'supported_parameters': {
                    'response_format': {
                      'values': ['mp3'],
                    },
                  },
                },
              ],
            },
            {
              'id': 'vendor/wav-only',
              'name': 'WAV Only',
              'output_modalities': [
                {
                  'type': 'speech',
                  'supported_parameters': {
                    'response_format': {
                      'values': ['wav'],
                    },
                    'voice': {
                      'values': ['alloy'],
                    },
                  },
                },
              ],
            },
          ],
        }),
      );
      final client = http.Client();
      addTearDown(client.close);
      final provider = OpenRouterTtsProvider(
        client: client,
        baseUrl: server.baseUrl,
      );

      final models = await provider.models(secret);
      expect(models, hasLength(2));
      final first = models.first;
      expect(first.id, 'openai/gpt-audio');
      expect(first.name, 'GPT Audio');
      expect(first.supportedFormats, ['mp3', 'pcm']);
      expect(first.supportedVoices.map((v) => v.id).toList(), [
        'alloy',
        'echo',
      ]);
      expect(first.minSpeed, 0.5);
      expect(first.maxSpeed, 2.0);
      expect(first.supportsMp3, isTrue);
      expect(first.supportsSpeed, isTrue);
      final second = models.last;
      expect(second.id, 'vendor/no-voice-mp3');
      expect(second.supportedVoices, hasLength(1));
      expect(second.supportedVoices.single.id, '');
      expect(second.supportedVoices.single.name, 'Default voice');
      expect(second.supportsSpeed, isFalse);

      final request = server.requests.single;
      expect(request.method, 'GET');
      expect(request.uri.path, '/audio/speech/models');
      expect(request.header('authorization'), 'Bearer $secret');
      expect(request.header('x-title'), 'PageVoice');
    });

    test('parses object output_modalities and speech key list entries', () async {
      server.respondAll([
        _ServerResponse.json(200, {
          'data': [
            {
              'id': 'vendor/object-shape',
              'name': 'Object Shape',
              'output_modalities': {
                'speech': {
                  'voice': {
                    'values': ['nova', 'shimmer'],
                  },
                  'response_format': {
                    'values': ['mp3'],
                  },
                },
              },
            },
            {
              'id': 'vendor/list-speech-key',
              'name': 'List Speech Key',
              'output_modalities': [
                {
                  'speech': {
                    'supported_parameters': {
                      'voice': {
                        'values': ['onyx'],
                      },
                      'response_format': {
                        'values': ['mp3'],
                      },
                      'speed': {'min': 1.0, 'max': 3.0},
                    },
                  },
                },
              ],
            },
          ],
        }),
        _ServerResponse.json(200, {
          'data': [
            {
              'id': 'vendor/nested-parameters',
              'name': 'Nested Parameters',
              'output_modalities': [
                {
                  'modality': 'speech',
                  'parameters': {
                    'response_format': {
                      'values': ['mp3'],
                    },
                  },
                },
              ],
            },
          ],
        }),
      ]);
      final client = http.Client();
      addTearDown(client.close);
      final provider = OpenRouterTtsProvider(
        client: client,
        baseUrl: server.baseUrl,
      );

      final firstModels = await provider.models(secret);
      expect(firstModels, hasLength(2));
      expect(
        firstModels.first.supportedVoices.map((v) => v.id).toList(),
        ['nova', 'shimmer'],
      );
      expect(firstModels.last.supportedVoices.map((v) => v.id).toList(), [
        'onyx',
      ]);
      expect(firstModels.last.minSpeed, 1.0);
      expect(firstModels.last.maxSpeed, 3.0);
      final secondModels = await provider.models(secret);
      expect(secondModels, hasLength(1));
      expect(secondModels.single.id, 'vendor/nested-parameters');
      expect(secondModels.single.supportedVoices.single.id, '');
    });

    test('synthesize posts documented body and returns raw MP3 bytes', () async {
      final audioBytes = <int>[0xFF, 0xFB, 0x90, 0x64, 0x00, 0x01, 0x02];
      server.respondAll([
        _ServerResponse.audio(audioBytes),
        _ServerResponse.audio(audioBytes),
      ]);
      final client = http.Client();
      addTearDown(client.close);
      final provider = OpenRouterTtsProvider(
        client: client,
        baseUrl: server.baseUrl,
      );
      const model = TtsModel(
        id: 'openai/gpt-audio',
        name: 'GPT Audio',
        supportedVoices: [TtsVoice(id: 'alloy', name: 'alloy')],
        supportedFormats: ['mp3', 'pcm'],
        minSpeed: 0.5,
        maxSpeed: 2.0,
      );

      final first = await provider.synthesize(
        apiKey: secret,
        model: model,
        voice: const TtsVoice(id: 'alloy', name: 'alloy'),
        text: 'Hello from the book.',
      );
      expect(first.audioBytes, audioBytes);
      expect(first.timing, isNull);

      final second = await provider.synthesize(
        apiKey: secret,
        model: const TtsModel(
          id: 'vendor/no-voice-mp3',
          name: 'No Voice MP3',
        ),
        voice: const TtsVoice(id: '', name: 'Default voice'),
        text: 'Second segment.',
      );
      expect(second.audioBytes, audioBytes);

      expect(server.requests, hasLength(2));
      final request = server.requests.first;
      expect(request.method, 'POST');
      expect(request.uri.path, '/audio/speech');
      expect(request.header('authorization'), 'Bearer $secret');
      expect(request.header('x-title'), 'PageVoice');
      expect(request.header('content-type'), contains('application/json'));
      final body = jsonDecode(request.body) as Map<String, dynamic>;
      expect(body, {
        'model': 'openai/gpt-audio',
        'input': 'Hello from the book.',
        'response_format': 'mp3',
        'voice': 'alloy',
        'speed': 1,
      });

      final secondBody =
          jsonDecode(server.requests.last.body) as Map<String, dynamic>;
      expect(secondBody, {
        'model': 'vendor/no-voice-mp3',
        'input': 'Second segment.',
        'response_format': 'mp3',
      });
      expect(secondBody.containsKey('voice'), isFalse);
      expect(secondBody.containsKey('speed'), isFalse);
    });

    test('MP3 response is written to cache and reused before HTTP', () async {
      final harness = await TestHarness.create();
      addTearDown(harness.dispose);
      final audioBytes = <int>[0x49, 0x44, 0x33, 0x04, 0x00, 0x7F, 0x7E];
      server.respond(_ServerResponse.audio(audioBytes));
      final client = http.Client();
      addTearDown(client.close);
      final provider = OpenRouterTtsProvider(
        client: client,
        baseUrl: server.baseUrl,
      );
      const segment = TtsSegment(
        id: 'p1:0-15',
        paragraphId: 'p1',
        chapterId: 'c0001',
        chapterTitle: 'Chapter One',
        sourcePage: 1,
        startOffset: 0,
        endOffset: 15,
        text: 'Cached segment.',
      );
      final cacheKey = ttsCacheKey(
        providerId: 'openrouter',
        modelId: 'model-a',
        voiceId: 'alloy',
        text: segment.text,
      );
      final stored = await harness.ttsCache.synthesizeAndStore(
        bookId: 'book1',
        provider: provider,
        apiKey: secret,
        model: const TtsModel(id: 'model-a', name: 'Model A'),
        voice: const TtsVoice(id: 'alloy', name: 'alloy'),
        segment: segment,
        cacheKey: cacheKey,
      );
      expect(stored.audioBytes, audioBytes);
      expect(stored.timing, isNull);
      expect(server.requests, hasLength(1));

      final entry = await harness.repository.getTtsCacheEntry(cacheKey);
      expect(entry, isNotNull);
      expect(entry!.providerId, 'openrouter');
      expect(entry.modelId, 'model-a');
      expect(entry.voiceId, 'alloy');
      expect(entry.bytes, audioBytes.length);
      expect(entry.bookId, 'book1');
      final storedText = harness.store.blobs.entries
          .map(
            (e) => '${e.key}\n${utf8.decode(e.value, allowMalformed: true)}',
          )
          .join('\n');
      expect(storedText.contains(secret), isFalse);
      expect(harness.store.blobs.keys.any((k) => k.contains(cacheKey)), isTrue);

      final again = await harness.ttsCache.synthesizeAndStore(
        bookId: 'book1',
        provider: provider,
        apiKey: secret,
        model: const TtsModel(id: 'model-a', name: 'Model A'),
        voice: const TtsVoice(id: 'alloy', name: 'alloy'),
        segment: segment,
        cacheKey: cacheKey,
      );
      expect(again.audioBytes, audioBytes);
      expect(server.requests, hasLength(1));
      final lookup = await harness.ttsCache.lookup(
        providerId: 'openrouter',
        cacheKey: cacheKey,
      );
      expect(lookup, isNotNull);
      expect(lookup!.audioBytes, audioBytes);
      expect(await harness.repository.totalTtsCacheBytes(), audioBytes.length);
    });

    test('maps 401, 429 and generic errors without leaking the key', () async {
      final client = http.Client();
      addTearDown(client.close);
      final provider = OpenRouterTtsProvider(
        client: client,
        baseUrl: server.baseUrl,
      );
      const model = TtsModel(id: 'model-a', name: 'Model A');
      server.respondAll([
        _ServerResponse.json(401, {
          'error': 'Invalid key $secret',
        }),
        _ServerResponse(
          429,
          headers: {'retry-after': '7'},
          body: utf8.encode('{"error":"slow down $secret"}'),
        ),
        _ServerResponse.json(400, {
          'error': {'message': 'Rejected key $secret upstream'},
        }),
      ]);

      final invalid = await _captureError(
        () => provider.synthesize(
          apiKey: secret,
          model: model,
          text: 'One.',
        ),
      );
      expect(invalid, isA<TtsInvalidKeyException>());
      expect((invalid as TtsInvalidKeyException).message, contains(openRouterLabel));
      expect(invalid.message, contains('invalid or unauthorized'));
      expect(invalid.toString().contains(secret), isFalse);

      final limited = await _captureError(
        () => provider.synthesize(
          apiKey: secret,
          model: model,
          text: 'Two.',
        ),
      );
      expect(limited, isA<TtsRateLimitException>());
      final rateLimit = limited as TtsRateLimitException;
      expect(rateLimit.retryAfter, const Duration(seconds: 7));
      expect(rateLimit.message, contains('7 seconds'));
      expect(rateLimit.toString().contains(secret), isFalse);

      final rejected = await _captureError(
        () => provider.synthesize(
          apiKey: secret,
          model: model,
          text: 'Three.',
        ),
      );
      expect(rejected, isA<TtsProviderException>());
      expect((rejected as TtsProviderException).message, contains('[redacted]'));
      expect(rejected.message, isNot(contains(secret)));
      expect(rejected.toString(), isNot(contains(secret)));
    });

    test('JSON and URL 2xx bodies are rejected as non-audio', () async {
      final client = http.Client();
      addTearDown(client.close);
      final provider = OpenRouterTtsProvider(
        client: client,
        baseUrl: server.baseUrl,
      );
      const model = TtsModel(id: 'model-a', name: 'Model A');
      server.respondAll([
        _ServerResponse.json(200, {'error': 'no audio here $secret'}),
        _ServerResponse(
          200,
          headers: {'content-type': 'audio/mpeg'},
          body: utf8.encode('https://cdn.example.com/audio.mp3'),
        ),
      ]);
      final jsonError = await _captureError(
        () => provider.synthesize(apiKey: secret, model: model, text: 'A.'),
      );
      expect(jsonError, isA<TtsProviderException>());
      expect(jsonError.toString(), isNot(contains(secret)));
      final urlError = await _captureError(
        () => provider.synthesize(apiKey: secret, model: model, text: 'B.'),
      );
      expect(urlError, isA<TtsProviderException>());
      expect(urlError.toString(), contains('JSON or URL'));
    });

    test('no token is printed while failing', () async {
      final client = http.Client();
      addTearDown(client.close);
      final provider = OpenRouterTtsProvider(
        client: client,
        baseUrl: server.baseUrl,
      );
      server.respond(_ServerResponse.json(401, {'error': secret}));
      final prints = <String>[];
      await runZonedGuarded<Future<void>>(
        () async {
          await _captureError(
            () => provider.models(secret),
          );
        },
        (_, _) {},
        zoneSpecification: ZoneSpecification(
          print: (_, _, _, line) => prints.add(line),
        ),
      );
      expect(prints.join('\n'), isNot(contains(secret)));
      final error = await _captureError(() => provider.models(secret));
      expect(error.toString(), isNot(contains(secret)));
    });
  });

  group('ElevenLabs HTTP contract', () {
    test('models keeps can_do_text_to_speech entries and uses xi-api-key', () async {
      server.respond(
        _ServerResponse.json(200, [
          {
            'model_id': 'eleven_multilingual_v2',
            'name': 'Eleven Multilingual v2',
            'can_do_text_to_speech': true,
          },
          {
            'model_id': 'eleven_stt',
            'name': 'Speech to Text',
            'can_do_text_to_speech': false,
          },
          {
            'model_id': 'eleven_turbo_v2_5',
            'name': 'Eleven Turbo v2.5',
            'can_do_text_to_speech': true,
          },
          {
            'model_id': 'eleven_missing_flag',
            'name': 'Missing Flag',
          },
        ]),
      );
      final client = http.Client();
      addTearDown(client.close);
      final provider = ElevenLabsTtsProvider(
        client: client,
        baseUrl: server.baseUrl,
      );
      final models = await provider.models(secret);
      expect(models.map((m) => m.id).toList(), [
        'eleven_multilingual_v2',
        'eleven_turbo_v2_5',
      ]);
      expect(models.first.name, 'Eleven Multilingual v2');
      expect(models.first.supportsMp3, isTrue);
      expect(models.any((m) => m.id == 'eleven_missing_flag'), isFalse);
      final request = server.requests.single;
      expect(request.method, 'GET');
      expect(request.uri.path, '/v1/models');
      expect(request.header('xi-api-key'), secret);
      expect(request.headers.containsKey('authorization'), isFalse);
    });

    test('voices follows pagination until exhausted and deduplicates', () async {
      server.respondAll([
        _ServerResponse.json(200, {
          'voices': [
            {'voice_id': 'v1', 'name': 'Voice One'},
            {'voice_id': 'v2', 'name': 'Voice Two'},
          ],
          'has_more': true,
          'next_page_token': 'token-2',
        }),
        _ServerResponse.json(200, {
          'voices': [
            {'voice_id': 'v1', 'name': 'Voice One'},
            {'voice_id': 'v3', 'name': 'Voice Three'},
          ],
          'has_more': false,
        }),
      ]);
      final client = http.Client();
      addTearDown(client.close);
      final provider = ElevenLabsTtsProvider(
        client: client,
        baseUrl: server.baseUrl,
      );
      final voices = await provider.voices(
        secret,
        const TtsModel(id: 'm', name: 'M'),
      );
      expect(voices.map((v) => v.id).toList(), ['v1', 'v2', 'v3']);
      expect(voices.map((v) => v.name).toList(), [
        'Voice One',
        'Voice Two',
        'Voice Three',
      ]);
      expect(server.requests, hasLength(2));
      final first = server.requests[0];
      expect(first.uri.path, '/v2/voices');
      expect(first.uri.queryParameters['page_size'], '100');
      expect(first.uri.queryParameters.containsKey('next_page_token'), isFalse);
      expect(first.header('xi-api-key'), secret);
      final second = server.requests[1];
      expect(second.uri.queryParameters['page_size'], '100');
      expect(second.uri.queryParameters['next_page_token'], 'token-2');
    });

    test('with-timestamps decodes audio and converts alignment to sidecar', () async {
      const text = 'Hi !';
      final audioBytes = <int>[0x49, 0x44, 0x33, 0x11, 0x22];
      server.respond(
        _ServerResponse.json(200, {
          'audio_base64': base64Encode(audioBytes),
          'alignment': {
            'characters': ['H', 'i', ' ', '!'],
            'character_start_times_seconds': [0.0, 0.1, 0.25, 0.5],
            'character_end_times_seconds': [0.1, 0.25, 0.4, 0.6],
          },
        }),
      );
      final client = http.Client();
      addTearDown(client.close);
      final provider = ElevenLabsTtsProvider(
        client: client,
        baseUrl: server.baseUrl,
      );
      final synthesis = await provider.synthesize(
        apiKey: secret,
        model: const TtsModel(id: 'eleven_multilingual_v2', name: 'Model'),
        voice: const TtsVoice(id: 'voice 1', name: 'Voice 1'),
        text: text,
      );
      expect(synthesis.audioBytes, audioBytes);
      final timing = synthesis.timing;
      expect(timing, isNotNull);
      expect(timing!.isValid, isTrue);
      expect(timing.characters, ['H', 'i', ' ', '!']);
      expect(timing.startMs, [0, 100, 250, 500]);
      expect(timing.endMs, [100, 250, 400, 600]);
      expect(timing.activeCharacterIndex(300), 2);

      final request = server.requests.single;
      expect(request.method, 'POST');
      expect(
        request.uri.path,
        '/v1/text-to-speech/voice%201/with-timestamps',
      );
      expect(request.uri.toString(), contains('voice%201'));
      expect(request.uri.queryParameters['output_format'], 'mp3_44100_128');
      expect(request.header('xi-api-key'), secret);
      expect(request.header('content-type'), contains('application/json'));
      expect(jsonDecode(request.body), {
        'text': text,
        'model_id': 'eleven_multilingual_v2',
      });
    });

    test('normalized_alignment fallback and missing alignment', () async {
      final audioBytes = base64Encode([1, 2, 3, 4]);
      server.respondAll([
        _ServerResponse.json(200, {
          'audio_base64': audioBytes,
          'normalized_alignment': {
            'characters': ['A', 'b'],
            'character_start_times_seconds': [0.0, 0.2],
            'character_end_times_seconds': [0.2, 0.4],
          },
        }),
        _ServerResponse.json(200, {'audio_base64': audioBytes}),
      ]);
      final client = http.Client();
      addTearDown(client.close);
      final provider = ElevenLabsTtsProvider(
        client: client,
        baseUrl: server.baseUrl,
      );
      const model = TtsModel(id: 'm', name: 'M');
      const voice = TtsVoice(id: 'v', name: 'V');
      final withNormalized = await provider.synthesize(
        apiKey: secret,
        model: model,
        voice: voice,
        text: 'Ab',
      );
      expect(withNormalized.timing, isNotNull);
      expect(withNormalized.timing!.startMs, [0, 200]);
      final withoutAlignment = await provider.synthesize(
        apiKey: secret,
        model: model,
        voice: voice,
        text: 'Ab',
      );
      expect(withoutAlignment.timing, isNull);
      expect(withoutAlignment.audioBytes, [1, 2, 3, 4]);
    });

    test('alignment sidecar is written next to cached MP3 atomically', () async {
      final harness = await TestHarness.create();
      addTearDown(harness.dispose);
      final audioBytes = [9, 8, 7, 6, 5];
      server.respond(
        _ServerResponse.json(200, {
          'audio_base64': base64Encode(audioBytes),
          'alignment': {
            'characters': ['A', 'b', '.'],
            'character_start_times_seconds': [0.0, 0.1, 0.2],
            'character_end_times_seconds': [0.1, 0.2, 0.3],
          },
        }),
      );
      final client = http.Client();
      addTearDown(client.close);
      final provider = ElevenLabsTtsProvider(
        client: client,
        baseUrl: server.baseUrl,
      );
      const segment = TtsSegment(
        id: 'p1:0-3',
        paragraphId: 'p1',
        chapterId: 'c1',
        chapterTitle: 'Chapter',
        sourcePage: 1,
        startOffset: 0,
        endOffset: 3,
        text: 'Ab.',
      );
      final key = ttsCacheKey(
        providerId: 'elevenlabs',
        modelId: 'm',
        voiceId: 'v',
        text: segment.text,
      );
      final cached = await harness.ttsCache.synthesizeAndStore(
        bookId: 'book1',
        provider: provider,
        apiKey: secret,
        model: const TtsModel(id: 'm', name: 'M'),
        voice: const TtsVoice(id: 'v', name: 'V'),
        segment: segment,
        cacheKey: key,
      );
      expect(cached.timing, isNotNull);
      expect(cached.timing!.startMs, [0, 100, 200]);
      final entry = await harness.repository.getTtsCacheEntry(key);
      expect(entry, isNotNull);
      expect(entry!.relativeAlignmentPath, isNotNull);
      expect(entry.relativeAlignmentPath, endsWith('$key.json'));
      expect(entry.relativeAudioPath, endsWith('$key.mp3'));
      final alignmentJson = await harness.store.readTtsAlignmentJson(
        entry.relativeAlignmentPath!,
      );
      expect(alignmentJson, isNotNull);
      final decoded = CharacterTiming.decode(alignmentJson);
      expect(decoded, isNotNull);
      expect(decoded!.startMs, [0, 100, 200]);
      final lookup = await harness.ttsCache.lookup(
        providerId: 'elevenlabs',
        cacheKey: key,
      );
      expect(lookup!.timing, isNotNull);
      expect(lookup.timing!.endMs, [100, 200, 300]);
      expect(lookup.audioBytes, audioBytes);
    });

    test('maps 401, 403, 402, 429 and 500 without exposing the key', () async {
      final client = http.Client();
      addTearDown(client.close);
      final provider = ElevenLabsTtsProvider(
        client: client,
        baseUrl: server.baseUrl,
      );
      server.respondAll([
        _ServerResponse.json(401, {'detail': 'bad key $secret'}),
        _ServerResponse.json(403, {'detail': 'forbidden $secret'}),
        _ServerResponse.json(402, {'detail': 'no credits $secret'}),
        _ServerResponse(
          429,
          headers: {'retry-after': '5'},
          body: utf8.encode('{"detail":"too many $secret"}'),
        ),
        _ServerResponse.json(500, {
          'detail': {
            'message': 'Upstream exploded for $secret',
          },
        }),
      ]);
      Future<Object> run() => _captureError(
        () => provider.synthesize(
          apiKey: secret,
          model: const TtsModel(id: 'm', name: 'M'),
          voice: const TtsVoice(id: 'v', name: 'V'),
          text: 'Hello.',
        ),
      );

      final invalid = await run();
      expect(invalid, isA<TtsInvalidKeyException>());
      expect((invalid as TtsInvalidKeyException).message, contains(elevenLabel));

      final forbidden = await run();
      expect(forbidden, isA<TtsInvalidKeyException>());

      final credits = await run();
      expect(credits, isA<TtsInsufficientCreditsException>());
      expect((credits as TtsInsufficientCreditsException).message, contains(elevenLabel));

      final limited = await run();
      expect(limited, isA<TtsRateLimitException>());
      final rateLimit = limited as TtsRateLimitException;
      expect(rateLimit.retryAfter, const Duration(seconds: 5));
      expect(rateLimit.message, contains('5 seconds'));

      final failure = await run();
      expect(failure, isA<TtsProviderException>());
      expect((failure as TtsProviderException).message, contains('Upstream exploded'));
      expect(failure.message, isNot(contains(secret)));
      expect(failure.message, contains('[redacted]'));

      for (final error in [invalid, forbidden, credits, limited, failure]) {
        expect(error.toString(), isNot(contains(secret)));
      }
    });
  });
}
