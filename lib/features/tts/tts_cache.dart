import 'dart:convert';
import 'dart:typed_data';

import '../../data/book_repository.dart';
import '../../data/book_store.dart';
import '../../data/tts_cache_usage.dart';
import 'tts_models.dart';
import 'tts_provider.dart';

class CachedTtsSegment {
  const CachedTtsSegment({
    required this.audioBytes,
    required this.timing,
    required this.filePath,
    required this.cacheKey,
  });

  final Uint8List audioBytes;
  final CharacterTiming? timing;

  /// Absolute file path on Android; null on web (play via bytes/data URI).
  final String? filePath;
  final String cacheKey;
}

/// Segment cache keyed by provider/model/voice/text hash. Checks the cache
/// before every request and writes the MP3 and optional alignment sidecar
/// atomically through [BookStore].
class TtsCache {
  TtsCache({required this.repository, required this.store});

  final BookRepository repository;
  final BookStore store;

  Future<CachedTtsSegment?> lookup({
    required String providerId,
    required String cacheKey,
  }) async {
    final relativeAudio = store.relativeTtsAudioPath(providerId, cacheKey);
    final audioBytes = await store.readTtsAudioBytes(relativeAudio);
    if (audioBytes == null || audioBytes.isEmpty) {
      final entry = await repository.getTtsCacheEntry(cacheKey);
      if (entry != null) {
        await repository.deleteTtsCacheEntry(cacheKey);
      }
      return null;
    }
    final relativeAlignment = store.relativeTtsAlignmentPath(
      providerId,
      cacheKey,
    );
    CharacterTiming? timing;
    try {
      timing = CharacterTiming.decode(
        await store.readTtsAlignmentJson(relativeAlignment),
      );
    } catch (_) {
      timing = null;
    }
    final filePath = await store.localFilePathFor(relativeAudio);
    return CachedTtsSegment(
      audioBytes: audioBytes,
      timing: timing,
      filePath: filePath,
      cacheKey: cacheKey,
    );
  }

  Future<CachedTtsSegment> synthesizeAndStore({
    required String bookId,
    required TtsProvider provider,
    required String apiKey,
    required TtsModel model,
    required TtsVoice? voice,
    required TtsSegment segment,
    required String cacheKey,
    String? spokenText,
  }) async {
    final existing = await lookup(providerId: provider.id, cacheKey: cacheKey);
    if (existing != null) return existing;
    // Pronunciation substitutions change what the provider receives (and what
    // the cache key hashes) while the segment keeps original display text.
    final synthesis = await provider.synthesize(
      apiKey: apiKey,
      model: model,
      voice: voice,
      text: spokenText ?? segment.text,
    );
    String? relativeAudio;
    String? relativeAlignment;
    try {
      relativeAudio = await store.storeTtsAudioBytes(
        provider.id,
        cacheKey,
        synthesis.audioBytes,
      );
      final timing = synthesis.timing;
      if (timing != null && timing.isValid) {
        relativeAlignment = await store.storeTtsAlignmentBytes(
          provider.id,
          cacheKey,
          Uint8List.fromList(utf8.encode(timing.encode())),
        );
      }
      await repository.putTtsCacheEntry(
        cacheKey: cacheKey,
        bookId: bookId,
        providerId: provider.id,
        modelId: model.id,
        voiceId: voice?.id ?? '',
        relativeAudioPath: relativeAudio,
        relativeAlignmentPath: relativeAlignment,
        bytes: synthesis.audioBytes.length,
      );
    } catch (_) {
      // Failure cleanup: never leave an audio/alignment blob or row behind if
      // storage or the cache index fails partway through.
      if (relativeAudio != null) {
        try {
          await store.deleteTtsFile(relativeAudio);
        } catch (_) {}
      }
      if (relativeAlignment != null) {
        try {
          await store.deleteTtsFile(relativeAlignment);
        } catch (_) {}
      }
      try {
        await repository.deleteTtsCacheEntry(cacheKey);
      } catch (_) {}
      rethrow;
    }
    final filePath = await store.localFilePathFor(relativeAudio);
    return CachedTtsSegment(
      audioBytes: synthesis.audioBytes,
      timing: synthesis.timing,
      filePath: filePath,
      cacheKey: cacheKey,
    );
  }

  Future<int> totalBytes() => repository.totalTtsCacheBytes();

  Future<void> clearAll() => repository.clearAllTtsCache();

  Future<void> deleteForBook(String bookId) =>
      repository.deleteTtsCacheForBook(bookId);

  Future<List<TtsCacheBookUsage>> usageByBook() =>
      repository.ttsCacheUsageByBook();

  Future<int> pruneOrphans() => repository.pruneTtsCache();
}
