import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/data/database.dart';
import 'package:pagevoice/features/reader/reader_settings.dart';
import 'package:pagevoice/features/tts/tts_chunker.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';

Paragraph _para({
  required String id,
  required String chapterId,
  required int orderIndex,
  required String kind,
  required String content,
  int sourcePage = 1,
}) {
  return Paragraph(
    bookId: 'book1',
    id: id,
    chapterId: chapterId,
    orderIndex: orderIndex,
    kind: kind,
    content: content,
    sourcePage: sourcePage,
  );
}

void main() {
  group('splitTextOffsets', () {
    test('short text stays whole', () {
      const text = 'A short paragraph.';
      expect(splitTextOffsets(text), [(start: 0, end: text.length)]);
      expect(splitTextOffsets('   '), isEmpty);
    });

    test('splits over-length text at sentence boundaries in order', () {
      const sentence = 'This is a sentence that ends cleanly. ';
      final text = List.filled(8, sentence).join();
      final offsets = splitTextOffsets(text, maxChars: 120);
      expect(offsets.length, greaterThan(1));
      for (final offset in offsets) {
        final part = text.substring(offset.start, offset.end);
        expect(part.length, lessThanOrEqualTo(120));
        expect(part, part.trim());
        expect(part.trimRight().endsWith('.'), isTrue);
      }
      for (var i = 1; i < offsets.length; i++) {
        expect(offsets[i].start, greaterThanOrEqualTo(offsets[i - 1].end));
        // Only whitespace may be skipped between segments.
        final gap = text.substring(offsets[i - 1].end, offsets[i].start);
        expect(gap.trim(), isEmpty);
      }
      expect(offsets.first.start, 0);
      expect(text.substring(offsets.last.end).trim(), isEmpty);
    });

    test('falls back to word boundaries for long sentences', () {
      final words = List.filled(60, 'word').join(' ');
      final offsets = splitTextOffsets(words, maxChars: 50);
      expect(offsets.length, greaterThan(1));
      for (final offset in offsets) {
        final part = words.substring(offset.start, offset.end);
        expect(part.length, lessThanOrEqualTo(50));
        expect(part, part.trim());
        expect(part.startsWith('word'), isTrue);
        expect(part.endsWith('word'), isTrue);
      }
      final rebuilt = offsets
          .map((o) => words.substring(o.start, o.end))
          .join(' ');
      expect(rebuilt, words);
    });
  });

  group('buildTtsSegments', () {
    test('uses paragraph reading order, offsets and chapter titles', () {
      final long = List.filled(80, 'Long sentence here.').join(' ');
      expect(long.length, greaterThan(kTtsMaxSegmentChars));
      final paragraphs = [
        _para(
          id: 'p2',
          chapterId: 'c2',
          orderIndex: 2,
          kind: 'body',
          content: 'Second paragraph.',
        ),
        _para(
          id: 'p1',
          chapterId: 'c1',
          orderIndex: 1,
          kind: 'body',
          content: long,
        ),
        _para(
          id: 'p0',
          chapterId: 'c1',
          orderIndex: 0,
          kind: 'heading',
          content: 'Chapter One',
        ),
        _para(
          id: 'p3',
          chapterId: 'c1',
          orderIndex: 3,
          kind: 'pagePlaceholder',
          content: 'Page 4',
        ),
      ];
      final segments = buildTtsSegments(
        paragraphs: paragraphs,
        chapterTitlesById: const {'c1': 'Chapter One', 'c2': 'Chapter Two'},
      );
      expect(segments.map((s) => s.paragraphId).toList(), [
        'p0',
        'p1',
        'p1',
        'p2',
      ]);
      expect(segments.first.text, 'Chapter One');
      expect(segments.first.chapterTitle, 'Chapter One');
      expect(segments.last.chapterTitle, 'Chapter Two');
      expect(segments.last.text, 'Second paragraph.');
      final longParts = segments.where((s) => s.paragraphId == 'p1').toList();
      expect(longParts.length, greaterThan(1));
      expect(longParts.first.startOffset, 0);
      for (final part in longParts) {
        expect(part.text, long.substring(part.startOffset, part.endOffset));
        expect(part.text.length, lessThanOrEqualTo(kTtsMaxSegmentChars));
        expect(part.id, 'p1:${part.startOffset}-${part.endOffset}');
      }
      expect(longParts.last.endOffset, long.length);
      expect(segments.any((s) => s.paragraphId == 'p3'), isFalse);
    });

    test('short paragraph stays one segment', () {
      final segments = buildTtsSegments(
        paragraphs: [
          _para(
            id: 'p1',
            chapterId: 'c1',
            orderIndex: 0,
            kind: 'body',
            content: 'Short.',
          ),
        ],
        chapterTitlesById: const {'c1': 'Title'},
      );
      expect(segments, hasLength(1));
      expect(segments.single.startOffset, 0);
      expect(segments.single.endOffset, 6);
    });
  });

  group('ttsCacheKey', () {
    String reference(String provider, String model, String voice, String text) {
      return sha256
          .convert(
            utf8.encode('v1\n$provider\n$model\n$voice\nmp3\n$text'),
          )
          .toString();
    }

    test('hashes v1 provider model voice mp3 text', () {
      const text = 'Hello world.';
      final key = ttsCacheKey(
        providerId: 'openrouter',
        modelId: 'model-a',
        voiceId: 'alloy',
        text: text,
      );
      expect(key, reference('openrouter', 'model-a', 'alloy', text));
      expect(key, hasLength(64));
      expect(RegExp(r'^[0-9a-f]{64}$').hasMatch(key), isTrue);
    });

    test('null voice equals empty voice and inputs change the key', () {
      final base = ttsCacheKey(
        providerId: 'elevenlabs',
        modelId: 'm1',
        voiceId: null,
        text: 'Text',
      );
      expect(
        base,
        ttsCacheKey(
          providerId: 'elevenlabs',
          modelId: 'm1',
          voiceId: '',
          text: 'Text',
        ),
      );
      expect(
        base,
        isNot(
          ttsCacheKey(
            providerId: 'elevenlabs',
            modelId: 'm1',
            voiceId: 'v1',
            text: 'Text',
          ),
        ),
      );
      expect(
        base,
        isNot(
          ttsCacheKey(
            providerId: 'openrouter',
            modelId: 'm1',
            voiceId: null,
            text: 'Text',
          ),
        ),
      );
      expect(
        base,
        isNot(
          ttsCacheKey(
            providerId: 'elevenlabs',
            modelId: 'm2',
            voiceId: null,
            text: 'Text',
          ),
        ),
      );
      expect(
        base,
        isNot(
          ttsCacheKey(
            providerId: 'elevenlabs',
            modelId: 'm1',
            voiceId: null,
            text: 'Text!',
          ),
        ),
      );
    });
  });

  group('CharacterTiming alignment mapping', () {
    test('converts ElevenLabs seconds to milliseconds', () {
      final timing = CharacterTiming.tryFromAlignment({
        'characters': ['H', 'i', ' ', '!'],
        'character_start_times_seconds': [0.0, 0.1, 0.25, 0.5],
        'character_end_times_seconds': [0.1, 0.25, 0.4, 0.6],
      });
      expect(timing, isNotNull);
      expect(timing!.isValid, isTrue);
      expect(timing.characters, ['H', 'i', ' ', '!']);
      expect(timing.startMs, [0, 100, 250, 500]);
      expect(timing.endMs, [100, 250, 400, 600]);
      final roundTrip = CharacterTiming.decode(timing.encode());
      expect(roundTrip, isNotNull);
      expect(roundTrip!.characters, timing.characters);
      expect(roundTrip.startMs, timing.startMs);
      expect(roundTrip.endMs, timing.endMs);
    });

    test('maps position to active character and clamps gaps', () {
      final timing = CharacterTiming.tryFromAlignment({
        'characters': ['A', 'B', 'C'],
        'character_start_times_seconds': [0.0, 0.2, 0.4],
        'character_end_times_seconds': [0.2, 0.4, 0.6],
      })!;
      expect(timing.activeCharacterIndex(0), 0);
      expect(timing.activeCharacterIndex(199), 0);
      expect(timing.activeCharacterIndex(200), 1);
      expect(timing.activeCharacterIndex(450), 2);
      expect(timing.activeCharacterIndex(650), 2);
      expect(timing.activeCharacterIndex(50)?.toString(), isNotEmpty);
    });

    test('malformed or missing alignment returns null', () {
      expect(CharacterTiming.tryFromAlignment(null), isNull);
      expect(CharacterTiming.tryFromAlignment('alignment'), isNull);
      expect(
        CharacterTiming.tryFromAlignment({
          'characters': ['A', 'B'],
          'character_start_times_seconds': [0.0],
          'character_end_times_seconds': [0.1, 0.2],
        }),
        isNull,
      );
      expect(
        CharacterTiming.tryFromAlignment({
          'characters': <String>[],
          'character_start_times_seconds': <double>[],
          'character_end_times_seconds': <double>[],
        }),
        isNull,
      );
      expect(
        CharacterTiming.tryFromAlignment({
          'characters': ['A'],
          'character_start_times_seconds': ['x'],
          'character_end_times_seconds': [0.1],
        }),
        isNull,
      );
    });
  });

  group('settings JSON excludes credentials', () {
    test('TtsSettings round-trip has only preference fields and no credentials', () {
      final settings = const TtsSettings().copyWith(
        providerId: 'elevenlabs',
        modelId: 'eleven_multilingual_v2',
        voiceId: 'voice-1',
        speed: 1.75,
      );
      final decoded = jsonDecode(settings.encode()) as Map<String, dynamic>;
      expect(decoded.keys.toSet(), {
        'providerId',
        'modelId',
        'voiceId',
        'speed',
        'pitch',
        'pauseMode',
        'secondaryVoiceId',
        'voiceCastMode',
        'pronunciations',
      });
      expect(decoded['speed'], 1.75);
      expect(TtsSettings.decode(settings.encode()), settings);
      final raw = settings.encode().toLowerCase();
      for (final forbidden in const ['apikey', 'api_key', 'token', 'secret']) {
        expect(raw.contains(forbidden), isFalse);
      }
    });

    test('ReaderSettings JSON has no credential fields', () {
      const defaults = ReaderSettings.defaults;
      final decoded =
          jsonDecode(defaults.encode()) as Map<String, dynamic>;
      expect(decoded.containsKey('apiKey'), isFalse);
      expect(decoded.containsKey('token'), isFalse);
      final raw = defaults.encode().toLowerCase();
      expect(raw.contains('key'), isFalse);
      expect(raw.contains('token'), isFalse);
      expect(raw.contains('secret'), isFalse);
    });

    test('speed snapping clamps and snaps to quarter steps', () {
      expect(TtsSettings.snapSpeed(0.1), 0.75);
      expect(TtsSettings.snapSpeed(5), 2.0);
      expect(TtsSettings.snapSpeed(1.3), 1.25);
      expect(TtsSettings.snapSpeed(1.4), 1.5);
    });
  });
}
