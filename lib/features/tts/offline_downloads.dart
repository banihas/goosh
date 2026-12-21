import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/book_repository.dart';
import '../../data/data_providers.dart';
import '../extraction/paragraph_layout.dart';
import '../sync/sync_controller.dart' show networkStatusProvider;
import 'credential_store.dart';
import 'narration_plan.dart';
import 'pronunciation.dart';
import 'text_filter_settings.dart';
import 'tts_cache.dart';
import 'tts_chunker.dart';
import 'tts_models.dart';
import 'tts_provider.dart';
import 'tts_providers.dart';
import 'tts_settings.dart';

enum OfflineDownloadStatus { running, completed, cancelled, failed }

/// One explicit offline-download queue entry for cloud narration. Clips are
/// pre-synthesized through the user's BYO provider key and stored in the
/// existing local narration cache keyed with provider/model/voice-cast/
/// pronunciation-aware keys (no keys are stored in the cache).
@immutable
class OfflineDownloadJob {
  const OfflineDownloadJob({
    required this.bookId,
    required this.bookTitle,
    required this.scopeLabel,
    required this.providerId,
    required this.providerLabel,
    required this.status,
    required this.totalClips,
    required this.totalCharacters,
    this.processedClips = 0,
    this.synthesizedClips = 0,
    this.cachedClips = 0,
    this.errorMessage,
  });

  final String bookId;
  final String bookTitle;
  final String scopeLabel;
  final String providerId;
  final String providerLabel;
  final OfflineDownloadStatus status;
  final int totalClips;
  final int totalCharacters;
  final int processedClips;
  final int synthesizedClips;
  final int cachedClips;
  final String? errorMessage;

  bool get isRunning => status == OfflineDownloadStatus.running;

  double get progress {
    if (totalClips <= 0) return 0;
    return (processedClips / totalClips).clamp(0.0, 1.0);
  }

  OfflineDownloadJob copyWith({
    OfflineDownloadStatus? status,
    int? processedClips,
    int? synthesizedClips,
    int? cachedClips,
    Object? errorMessage = _unset,
  }) {
    return OfflineDownloadJob(
      bookId: bookId,
      bookTitle: bookTitle,
      scopeLabel: scopeLabel,
      providerId: providerId,
      providerLabel: providerLabel,
      status: status ?? this.status,
      totalClips: totalClips,
      totalCharacters: totalCharacters,
      processedClips: processedClips ?? this.processedClips,
      synthesizedClips: synthesizedClips ?? this.synthesizedClips,
      cachedClips: cachedClips ?? this.cachedClips,
      errorMessage: errorMessage == _unset
          ? this.errorMessage
          : errorMessage as String?,
    );
  }
}

const Object _unset = Object();

@immutable
class OfflineDownloadsState {
  const OfflineDownloadsState({this.job});

  final OfflineDownloadJob? job;
}

/// A frozen, already-confirmed download request. Created only after the user
/// explicitly confirms scope, estimated characters, network use, and potential
/// provider charges in the UI dialog.
@immutable
class OfflineDownloadRequest {
  const OfflineDownloadRequest({
    required this.bookId,
    required this.bookTitle,
    required this.scopeLabel,
    required this.chapterId,
    required this.settings,
    required this.model,
    required this.primaryVoice,
    required this.secondaryVoice,
    required this.segments,
    required this.totalCharacters,
  });

  final String bookId;
  final String bookTitle;
  final String scopeLabel;
  final String? chapterId;
  final TtsSettings settings;
  final TtsModel model;
  final TtsVoice? primaryVoice;
  final TtsVoice? secondaryVoice;
  final List<TtsSegment> segments;
  final int totalCharacters;
}

/// Builds the exact narration segments the reader would speak for a book or a
/// single chapter, honoring the stored Text Filter settings.
Future<List<TtsSegment>> loadNarrationSegmentsForBook(
  BookRepository repository,
  String bookId, {
  String? chapterId,
}) async {
  final chapters = await repository.getChapters(bookId);
  final paragraphs = await repository.getParagraphs(bookId);
  final layoutRows = await repository.getParagraphLayouts(bookId);
  final settingsRow = await repository.getSettings();
  final textFilter = TextFilterSettings.decode(settingsRow.textFilterJson);
  final layouts = <String, ParagraphLayout>{
    for (final row in layoutRows)
      row.paragraphId: ParagraphLayout.decode(row.layoutJson),
  };
  final chapterTitles = <String, String>{
    for (final chapter in chapters) chapter.id: chapter.title,
  };
  final segments = buildTtsSegments(
    paragraphs: paragraphs,
    chapterTitlesById: chapterTitles,
    layouts: layouts,
    textFilter: textFilter,
  );
  if (chapterId == null) return segments;
  return [
    for (final segment in segments)
      if (segment.chapterId == chapterId) segment,
  ];
}

int estimateOfflineDownloadCharacters(
  List<TtsSegment> segments,
  List<PronunciationEntry> pronunciations,
) {
  var total = 0;
  for (final segment in segments) {
    total += pronounceText(segment.text, pronunciations).text.length;
  }
  return total;
}

OfflineDownloadRequest buildOfflineDownloadRequest({
  required String bookId,
  required String bookTitle,
  required String scopeLabel,
  required String? chapterId,
  required TtsSettings settings,
  required TtsModel model,
  required TtsVoice? primaryVoice,
  required TtsVoice? secondaryVoice,
  required List<TtsSegment> segments,
}) {
  return OfflineDownloadRequest(
    bookId: bookId,
    bookTitle: bookTitle,
    scopeLabel: scopeLabel,
    chapterId: chapterId,
    settings: settings,
    model: model,
    primaryVoice: primaryVoice,
    secondaryVoice: secondaryVoice,
    segments: List<TtsSegment>.unmodifiable(segments),
    totalCharacters: estimateOfflineDownloadCharacters(
      segments,
      settings.enabledPronunciations,
    ),
  );
}

final offlineDownloadControllerProvider =
    NotifierProvider<OfflineDownloadController, OfflineDownloadsState>(
      OfflineDownloadController.new,
    );

class OfflineDownloadController extends Notifier<OfflineDownloadsState> {
  OfflineDownloadRequest? _request;
  bool _cancelRequested = false;
  int _runToken = 0;

  @override
  OfflineDownloadsState build() => const OfflineDownloadsState();

  BookRepository get _repository => ref.read(bookRepositoryProvider);
  TtsCache get _cache => ref.read(ttsCacheProvider);
  TtsCredentialStore get _credentials => ref.read(ttsCredentialStoreProvider);

  OfflineDownloadJob? get _job => state.job;

  void _setJob(OfflineDownloadJob job) {
    state = OfflineDownloadsState(job: job);
  }

  OfflineDownloadJob _baseJob(
    OfflineDownloadRequest request,
    TtsSettings settings, {
    required int totalCharacters,
    required OfflineDownloadStatus status,
    String? errorMessage,
  }) {
    final providerId = settings.providerId;
    return OfflineDownloadJob(
      bookId: request.bookId,
      bookTitle: request.bookTitle,
      scopeLabel: request.scopeLabel,
      providerId: providerId,
      providerLabel: ttsProviderLabel(providerId),
      status: status,
      totalClips: request.segments.length,
      totalCharacters: totalCharacters,
      errorMessage: errorMessage,
    );
  }

  String _failureText(Object error) {
    if (error is TtsException) return error.message;
    return 'Download failed. Check your connection and try again.';
  }

  /// Starts a confirmed download request. Callers must only invoke this after
  /// explicit scope/cost confirmation; nothing here starts automatically.
  Future<void> start(OfflineDownloadRequest request) async {
    if (_job?.isRunning == true) return;
    final settings = request.settings;
    final providerId = settings.providerId;
    final requestCharacters =
        request.totalCharacters > 0
        ? request.totalCharacters
        : estimateOfflineDownloadCharacters(
            request.segments,
            settings.enabledPronunciations,
          );
    OfflineDownloadJob fail(String message) {
      final job = _baseJob(
        request,
        settings,
        totalCharacters: requestCharacters,
        status: OfflineDownloadStatus.failed,
        errorMessage: message,
      );
      _setJob(job);
      return job;
    }

    if (isSystemTtsProvider(providerId)) {
      fail(
        'Device and Chrome voices already work offline; offline downloads '
        'are for cloud voices.',
      );
      return;
    }
    if (request.segments.isEmpty) {
      fail('No narratable text was found for this selection.');
      return;
    }
    if (request.model.id.trim().isEmpty) {
      fail(
        'Choose a cloud model and voice in Speech settings before '
        'downloading audio.',
      );
      return;
    }
    bool online;
    try {
      online = ref.read(networkStatusProvider).isOnline;
    } catch (_) {
      online = true;
    }
    if (!online) {
      fail(
        'Connect to the internet to download cloud audio for offline '
        'listening.',
      );
      return;
    }
    final provider = ref.read(ttsProvidersProvider)[providerId];
    if (provider == null) {
      fail('${ttsProviderLabel(providerId)} narration is not available.');
      return;
    }
    String? apiKey;
    try {
      apiKey = (await _credentials.readKey(providerId))?.trim();
    } catch (_) {
      apiKey = null;
    }
    if (apiKey == null || apiKey.isEmpty) {
      fail(
        'Add your ${ttsProviderLabel(providerId)} API key in '
        'Settings → Speech before downloading audio.',
      );
      return;
    }
    if (state.job?.isRunning == true) return;

    final token = ++_runToken;
    _cancelRequested = false;
    _request = request;
    final entries = settings.enabledPronunciations;
    final cast = VoiceCastPlan.build(
      segments: request.segments,
      mode: settings.voiceCastMode,
      primary: request.primaryVoice,
      secondary: request.secondaryVoice,
    );
    var job = _baseJob(
      request,
      settings,
      totalCharacters: requestCharacters,
      status: OfflineDownloadStatus.running,
    );
    _setJob(job);

    for (var i = 0; i < request.segments.length; i++) {
      if (_cancelRequested || token != _runToken) return;
      final segment = request.segments[i];
      final spoken = pronounceText(segment.text, entries).text;
      final voice = cast.voiceFor(segment);
      final voiceId = voice?.id.trim() ?? '';
      final cacheKey = ttsCacheKey(
        providerId: providerId,
        modelId: request.model.id,
        voiceId: voiceId,
        text: spoken,
      );
      try {
        final existing = await _cache.lookup(
          providerId: providerId,
          cacheKey: cacheKey,
        );
        if (_cancelRequested || token != _runToken) return;
        var cachedHit = existing != null;
        if (!cachedHit) {
          await _cache.synthesizeAndStore(
            bookId: request.bookId,
            provider: provider,
            apiKey: apiKey,
            model: request.model,
            voice: voiceId.isEmpty ? null : voice,
            segment: segment,
            cacheKey: cacheKey,
            spokenText: spoken,
          );
          if (_cancelRequested || token != _runToken) return;
        }
        job = job.copyWith(
          processedClips: i + 1,
          synthesizedClips:
              job.synthesizedClips + (cachedHit ? 0 : 1),
          cachedClips: job.cachedClips + (cachedHit ? 1 : 0),
        );
        _setJob(job);
      } catch (error) {
        if (_cancelRequested || token != _runToken) return;
        _setJob(
          job.copyWith(
            status: OfflineDownloadStatus.failed,
            errorMessage: _failureText(error),
          ),
        );
        return;
      }
    }
    if (_cancelRequested || token != _runToken) return;
    _setJob(job.copyWith(status: OfflineDownloadStatus.completed));
  }

  /// Cancels an in-flight download. Already synthesized clips stay in the
  /// local cache and are reused by Retry or offline playback.
  void cancel() {
    final job = _job;
    if (job == null || job.status != OfflineDownloadStatus.running) return;
    _cancelRequested = true;
    _runToken++;
    _setJob(job.copyWith(status: OfflineDownloadStatus.cancelled));
  }

  /// Retries a failed/cancelled download, reusing cached clips.
  Future<void> retry() async {
    final request = _request;
    if (request == null) return;
    if (_job?.isRunning == true) return;
    await start(request);
  }

  /// Clears the finished job summary. Ignored while running.
  void dismiss() {
    if (_job?.isRunning == true) return;
    _request = null;
    state = const OfflineDownloadsState();
  }

  /// Deletes per-book cached narration clips (and refreshes callers via their
  /// own repository/storage summaries).
  Future<void> deleteBookCache(String bookId) async {
    await _repository.deleteTtsCacheForBook(bookId);
  }
}
