import 'dart:async';

import 'package:flutter/foundation.dart';

import 'credential_store.dart';
import 'narration_audio_backend.dart';
import 'tts_cache.dart';
import 'tts_chunker.dart';
import 'tts_models.dart';
import 'tts_provider.dart';
import 'tts_settings.dart';

enum NarrationStatus { idle, buffering, playing, paused, error }

@immutable
class NarrationRange {
  const NarrationRange({
    required this.paragraphId,
    required this.startOffset,
    required this.endOffset,
  });

  final String paragraphId;
  final int startOffset;
  final int endOffset;

  @override
  bool operator ==(Object other) =>
      other is NarrationRange &&
      other.paragraphId == paragraphId &&
      other.startOffset == startOffset &&
      other.endOffset == endOffset;

  @override
  int get hashCode => Object.hash(paragraphId, startOffset, endOffset);
}

const Object _unset = Object();

@immutable
class NarrationState {
  const NarrationState({
    this.status = NarrationStatus.idle,
    this.bookId,
    this.bookTitle,
    this.providerId,
    this.modelId,
    this.modelName,
    this.voiceId,
    this.voiceName,
    this.currentSegment,
    this.segmentIndex,
    this.segmentCount = 0,
    this.activeRange,
    this.activeRanges = const [],
    this.speed = 1.0,
    this.errorMessage,
    this.completed = false,
  });

  final NarrationStatus status;
  final String? bookId;
  final String? bookTitle;
  final String? providerId;
  final String? modelId;
  final String? modelName;
  final String? voiceId;
  final String? voiceName;
  final TtsSegment? currentSegment;
  final int? segmentIndex;
  final int segmentCount;
  final NarrationRange? activeRange;

  /// All active original-paragraph ranges for the current sentence/segment.
  /// Multiple ranges appear when filters removed spans inside the spoken text;
  /// skipped spans are never included.
  final List<NarrationRange> activeRanges;
  final double speed;
  final String? errorMessage;
  final bool completed;

  /// True while a session has a non-idle state (playing, buffering, paused, or
  /// paused with an error). Idle/completed sessions are hidden from controls.
  bool get hasActiveSession => bookId != null && status != NarrationStatus.idle;

  bool get isPlaying =>
      status == NarrationStatus.playing || status == NarrationStatus.buffering;

  String get voiceModelLabel {
    final parts = <String>[
      if (modelName != null && modelName!.isNotEmpty) modelName!,
      if (voiceName != null && voiceName!.isNotEmpty) voiceName!,
    ];
    return parts.isEmpty ? (providerId ?? 'Narration') : parts.join(' · ');
  }

  NarrationState copyWith({
    NarrationStatus? status,
    Object? bookId = _unset,
    Object? bookTitle = _unset,
    Object? providerId = _unset,
    Object? modelId = _unset,
    Object? modelName = _unset,
    Object? voiceId = _unset,
    Object? voiceName = _unset,
    Object? currentSegment = _unset,
    Object? segmentIndex = _unset,
    int? segmentCount,
    Object? activeRange = _unset,
    List<NarrationRange>? activeRanges,
    double? speed,
    Object? errorMessage = _unset,
    bool? completed,
  }) {
    return NarrationState(
      status: status ?? this.status,
      bookId: bookId == _unset ? this.bookId : bookId as String?,
      bookTitle: bookTitle == _unset ? this.bookTitle : bookTitle as String?,
      providerId: providerId == _unset
          ? this.providerId
          : providerId as String?,
      modelId: modelId == _unset ? this.modelId : modelId as String?,
      modelName: modelName == _unset ? this.modelName : modelName as String?,
      voiceId: voiceId == _unset ? this.voiceId : voiceId as String?,
      voiceName: voiceName == _unset ? this.voiceName : voiceName as String?,
      currentSegment: currentSegment == _unset
          ? this.currentSegment
          : currentSegment as TtsSegment?,
      segmentIndex: segmentIndex == _unset
          ? this.segmentIndex
          : segmentIndex as int?,
      segmentCount: segmentCount ?? this.segmentCount,
      activeRange: activeRange == _unset
          ? this.activeRange
          : activeRange as NarrationRange?,
      activeRanges: activeRanges ?? this.activeRanges,
      speed: speed ?? this.speed,
      errorMessage: errorMessage == _unset
          ? this.errorMessage
          : errorMessage as String?,
      completed: completed ?? this.completed,
    );
  }
}

class _SynthTask {
  _SynthTask({
    required this.generation,
    required this.segment,
    required this.cacheKey,
    required this.priority,
  });

  final int generation;
  final TtsSegment segment;
  final String cacheKey;
  final bool priority;
  final Completer<CachedTtsSegment?> completer = Completer<CachedTtsSegment?>();
  bool canceled = false;

  void cancel() {
    canceled = true;
    if (!completer.isCompleted) completer.complete(null);
  }
}

/// Owns the narration segment queue, synthesis/cache prefetching, and a single
/// audio backend. Provider-agnostic: OpenRouter/no-timing highlights the whole
/// segment; ElevenLabs timing sidecars refine highlighting to the active
/// sentence.
class NarrationEngine {
  NarrationEngine({
    required this.cache,
    required Map<String, TtsProvider> providers,
    required this.credentials,
    required this.audio,
    this.onSpeedChanged,
  }) : _providers = Map.unmodifiable(providers) {
    _positionSub = audio.position.listen(_onPosition);
    _completedSub = audio.completed.listen((_) => _onAudioCompleted());
  }

  final TtsCache cache;
  final Map<String, TtsProvider> _providers;
  final TtsCredentialStore credentials;
  final NarrationAudioBackend audio;
  Future<void> Function(double speed)? onSpeedChanged;

  final ValueNotifier<NarrationState> _stateNotifier =
      ValueNotifier<NarrationState>(const NarrationState());
  final StreamController<NarrationState> _stateController =
      StreamController<NarrationState>.broadcast();

  NarrationState get _state => _stateNotifier.value;
  ValueListenable<NarrationState> get stateListenable => _stateNotifier;
  Stream<NarrationState> get stateStream => _stateController.stream;
  NarrationState get state => _stateNotifier.value;

  StreamSubscription<Duration>? _positionSub;
  StreamSubscription<void>? _completedSub;

  List<TtsSegment> _segments = [];
  int _currentIndex = -1;
  String? _bookId;
  String? _providerId;
  TtsModel? _model;
  TtsVoice? _voice;
  String? _apiKey;
  double _speed = 1.0;
  int _generation = 0;
  bool _disposed = false;
  bool _audioLoaded = false;
  CharacterTiming? _currentTiming;
  final Set<int> _prefetchScheduled = <int>{};

  final List<_SynthTask> _priorityQueue = <_SynthTask>[];
  final List<_SynthTask> _prefetchQueue = <_SynthTask>[];
  bool _workerRunning = false;

  void _setState(NarrationState next) {
    if (_disposed) return;
    _stateNotifier.value = next;
    if (!_stateController.isClosed) _stateController.add(next);
  }

  String _providerLabel(String providerId) =>
      providerId == 'elevenlabs' ? 'ElevenLabs' : 'OpenRouter';

  String _cacheKeyFor(TtsSegment segment) => ttsCacheKey(
    providerId: _providerId ?? '',
    modelId: _model?.id ?? '',
    voiceId: _voice?.id ?? '',
    text: segment.text,
  );

  /// Starts a new narration session, replacing any current one.
  Future<void> start({
    required String bookId,
    required String bookTitle,
    required List<TtsSegment> segments,
    required int startIndex,
    required String providerId,
    required TtsModel model,
    TtsVoice? voice,
    double speed = 1.0,
  }) async {
    if (segments.isEmpty || _disposed) return;
    _generation++;
    _cancelQueued();
    try {
      await audio.stop();
    } catch (_) {}

    _segments = segments;
    _bookId = bookId;
    _providerId = providerId;
    _model = model;
    _voice = (voice != null && voice.id.isNotEmpty) ? voice : null;
    _speed = TtsSettings.snapSpeed(speed);
    _currentIndex = startIndex.clamp(0, segments.length - 1);
    _currentTiming = null;
    _audioLoaded = false;
    _prefetchScheduled.clear();

    final apiKey = await credentials.readKey(providerId);
    if (_disposed) return;
    final firstSegment = segments[_currentIndex];
    final baseState = NarrationState(
      status: NarrationStatus.buffering,
      bookId: bookId,
      bookTitle: bookTitle,
      providerId: providerId,
      modelId: model.id,
      modelName: model.name,
      voiceId: _voice?.id,
      voiceName: _voice?.name,
      currentSegment: firstSegment,
      segmentIndex: _currentIndex,
      segmentCount: segments.length,
      activeRange: _wholeSegmentRange(firstSegment),
      activeRanges: _wholeSegmentRanges(firstSegment),
      speed: _speed,
      completed: false,
    );
    if (apiKey == null || apiKey.isEmpty) {
      _apiKey = null;
      _setState(
        baseState.copyWith(
          status: NarrationStatus.error,
          errorMessage:
              'Add your ${_providerLabel(providerId)} API key in '
              'Settings → Speech to start listening.',
        ),
      );
      return;
    }
    _apiKey = apiKey;
    _setState(baseState);
    unawaited(_playCurrent());
  }

  Future<void> _playCurrent() async {
    if (_disposed) return;
    final generation = _generation;
    final index = _currentIndex;
    final bookId = _bookId;
    if (bookId == null || index < 0 || index >= _segments.length) return;
    final segment = _segments[index];
    _currentTiming = null;
    _audioLoaded = false;
    final cacheKey = _cacheKeyFor(segment);
    _setState(
      _state.copyWith(
        status: NarrationStatus.buffering,
        segmentIndex: index,
        currentSegment: segment,
        activeRange: _wholeSegmentRange(segment),
        activeRanges: _wholeSegmentRanges(segment),
        errorMessage: null,
        completed: false,
      ),
    );

    CachedTtsSegment? cached;
    try {
      cached = await _enqueueTask(
        segment: segment,
        cacheKey: cacheKey,
        priority: true,
        generation: generation,
      );
    } catch (error) {
      if (_disposed || generation != _generation) return;
      _setState(
        _state.copyWith(
          status: NarrationStatus.error,
          errorMessage: _errorMessageFor(error),
        ),
      );
      return;
    }
    if (_disposed || generation != _generation || cached == null) return;
    _currentTiming = cached.timing;
    try {
      await audio.stop();
      await audio.setSource(
        NarrationAudioSource(bytes: cached.audioBytes, filePath: cached.filePath),
      );
      await audio.setSpeed(_speed);
    } catch (_) {
      if (_disposed || generation != _generation) return;
      _setState(
        _state.copyWith(
          status: NarrationStatus.error,
          errorMessage: 'Could not play audio on this device.',
        ),
      );
      return;
    }
    if (_disposed || generation != _generation) return;
    _audioLoaded = true;
    final playRanges = _rangesAtPosition(0, segment, cached.timing);
    _setState(
      _state.copyWith(
        status: NarrationStatus.playing,
        activeRange: _rangeAtPosition(0, segment, cached.timing),
        activeRanges: playRanges,
        errorMessage: null,
        completed: false,
      ),
    );
    try {
      await audio.play();
    } catch (_) {
      if (_disposed || generation != _generation) return;
      _setState(
        _state.copyWith(
          status: NarrationStatus.error,
          errorMessage: 'Could not start audio playback.',
        ),
      );
      return;
    }
    _schedulePrefetch(index);
  }

  void _schedulePrefetch(int currentIndex) {
    if (_disposed) return;
    final generation = _generation;
    for (final offset in const [1, 2]) {
      final index = currentIndex + offset;
      if (index < 0 || index >= _segments.length) continue;
      if (!_prefetchScheduled.add(index)) continue;
      final segment = _segments[index];
      final cacheKey = _cacheKeyFor(segment);
      final future = _enqueueTask(
        segment: segment,
        cacheKey: cacheKey,
        priority: false,
        generation: generation,
      );
      // Prefetch/cache failures must not surface as engine errors or block
      // already cached segments.
      unawaited(future.then((_) {}, onError: (Object _) {}));
    }
  }

  Future<CachedTtsSegment?> _enqueueTask({
    required TtsSegment segment,
    required String cacheKey,
    required bool priority,
    required int generation,
  }) {
    final task = _SynthTask(
      generation: generation,
      segment: segment,
      cacheKey: cacheKey,
      priority: priority,
    );
    if (priority) {
      _priorityQueue.add(task);
    } else {
      _prefetchQueue.add(task);
    }
    _scheduleWorker();
    return task.completer.future;
  }

  void _scheduleWorker() {
    if (_workerRunning || _disposed) return;
    _workerRunning = true;
    unawaited(_drainWorker());
  }

  Future<void> _drainWorker() async {
    try {
      while (!_disposed && (_priorityQueue.isNotEmpty || _prefetchQueue.isNotEmpty)) {
        final task = _priorityQueue.isNotEmpty
            ? _priorityQueue.removeAt(0)
            : _prefetchQueue.removeAt(0);
        if (task.canceled || task.generation != _generation) {
          if (!task.completer.isCompleted) task.completer.complete(null);
          continue;
        }
        try {
          final cached = await _resolveSegment(task.segment, task.cacheKey);
          if (task.canceled || task.generation != _generation) {
            if (!task.completer.isCompleted) task.completer.complete(null);
            continue;
          }
          if (!task.completer.isCompleted) task.completer.complete(cached);
        } catch (error, stackTrace) {
          if (!task.completer.isCompleted) {
            task.completer.completeError(error, stackTrace);
          }
        }
      }
    } finally {
      _workerRunning = false;
      if (!_disposed && (_priorityQueue.isNotEmpty || _prefetchQueue.isNotEmpty)) {
        _scheduleWorker();
      }
    }
  }

  Future<CachedTtsSegment> _resolveSegment(
    TtsSegment segment,
    String cacheKey,
  ) async {
    final providerId = _providerId;
    if (providerId == null) {
      throw const TtsProviderException('Narration is not configured.');
    }
    final provider = _providers[providerId];
    if (provider == null) {
      throw TtsProviderException(
        '${_providerLabel(providerId)} narration is not available.',
      );
    }
    final cached = await cache.lookup(
      providerId: providerId,
      cacheKey: cacheKey,
    );
    if (cached != null) return cached;
    final apiKey = _apiKey;
    if (apiKey == null || apiKey.isEmpty) {
      throw TtsInvalidKeyException(
        'Add your ${_providerLabel(providerId)} API key in '
        'Settings → Speech to start listening.',
      );
    }
    final model = _model;
    if (model == null) {
      throw const TtsProviderException('Select a narration model first.');
    }
    final voice = _voice != null && _voice!.id.isNotEmpty ? _voice : null;
    return cache.synthesizeAndStore(
      bookId: _bookId ?? '',
      provider: provider,
      apiKey: apiKey,
      model: model,
      voice: voice,
      segment: segment,
      cacheKey: cacheKey,
    );
  }

  void _cancelQueued() {
    for (final task in _priorityQueue) {
      task.cancel();
    }
    _priorityQueue.clear();
    for (final task in _prefetchQueue) {
      task.cancel();
    }
    _prefetchQueue.clear();
  }

  void _onAudioCompleted() {
    if (_disposed) return;
    if (_state.status != NarrationStatus.playing) return;
    final nextIndex = _currentIndex + 1;
    if (nextIndex < _segments.length) {
      _currentIndex = nextIndex;
      unawaited(_playCurrent());
    } else {
      unawaited(_finishBook());
    }
  }

  Future<void> _finishBook() async {
    final finishedBookId = _bookId;
    final speed = _speed;
    _generation++;
    _cancelQueued();
    try {
      await audio.stop();
    } catch (_) {}
    _apiKey = null;
    _segments = [];
    _bookId = null;
    _currentIndex = -1;
    _currentTiming = null;
    _audioLoaded = false;
    _prefetchScheduled.clear();
    _setState(
      NarrationState(
        status: NarrationStatus.idle,
        bookId: finishedBookId,
        completed: true,
        speed: speed,
      ),
    );
  }

  /// Pauses playback. While buffering, cancels the pending synthesis so the
  /// work resumes when [play] is called again.
  Future<void> pause() async {
    if (_disposed || _bookId == null) return;
    if (_state.status == NarrationStatus.playing) {
      try {
        await audio.pause();
      } catch (_) {}
      _setState(_state.copyWith(status: NarrationStatus.paused));
    } else if (_state.status == NarrationStatus.buffering) {
      _generation++;
      _cancelQueued();
      _audioLoaded = false;
      _setState(_state.copyWith(status: NarrationStatus.paused));
    }
  }

  /// Resumes paused playback or retries a failed current segment.
  Future<void> play() async {
    if (_disposed || _bookId == null) return;
    final status = _state.status;
    if (status == NarrationStatus.playing || status == NarrationStatus.buffering) {
      return;
    }
    if (status == NarrationStatus.paused && _audioLoaded) {
      try {
        await audio.play();
      } catch (_) {
        _setState(
          _state.copyWith(
            status: NarrationStatus.error,
            errorMessage: 'Could not start audio playback.',
          ),
        );
        return;
      }
      _setState(_state.copyWith(status: NarrationStatus.playing, errorMessage: null));
      return;
    }
    await _playCurrent();
  }

  Future<void> togglePlayPause() async {
    if (_state.isPlaying) {
      await pause();
    } else {
      await play();
    }
  }

  Future<void> retry() async {
    if (_disposed || _bookId == null) return;
    await _playCurrent();
  }

  Future<void> next() async {
    if (_bookId == null || _segments.isEmpty) return;
    if (_currentIndex + 1 >= _segments.length) return;
    await _jumpToIndex(_currentIndex + 1);
  }

  Future<void> previous() async {
    if (_bookId == null || _segments.isEmpty) return;
    if (_currentIndex <= 0) return;
    await _jumpToIndex(_currentIndex - 1);
  }

  Future<void> _jumpToIndex(int index) async {
    if (_bookId == null) return;
    _generation++;
    _cancelQueued();
    _prefetchScheduled.clear();
    _currentIndex = index.clamp(0, _segments.length - 1);
    _currentTiming = null;
    _audioLoaded = false;
    try {
      await audio.pause();
    } catch (_) {}
    if (_state.status == NarrationStatus.idle) return;
    await _playCurrent();
  }

  Future<void> setSpeed(double speed) async {
    final snapped = TtsSettings.snapSpeed(speed);
    _speed = snapped;
    _setState(_state.copyWith(speed: snapped));
    if (_audioLoaded) {
      try {
        await audio.setSpeed(snapped);
      } catch (_) {}
    }
    try {
      await onSpeedChanged?.call(snapped);
    } catch (_) {}
  }

  /// Stops playback and clears the active session (including the in-memory
  /// API key). Used by Stop controls and Android media-service stop.
  Future<void> stop() async {
    _generation++;
    _cancelQueued();
    try {
      await audio.stop();
    } catch (_) {}
    _apiKey = null;
    _segments = [];
    _bookId = null;
    _providerId = null;
    _model = null;
    _voice = null;
    _currentIndex = -1;
    _currentTiming = null;
    _audioLoaded = false;
    _prefetchScheduled.clear();
    _setState(const NarrationState());
  }

  void _onPosition(Duration position) {
    if (_disposed || _state.status != NarrationStatus.playing) return;
    final segment = _state.currentSegment;
    if (segment == null) return;
    final timing = _currentTiming;
    if (timing == null || !timing.isValid) return;
    final range = _rangeAtPosition(position.inMilliseconds, segment, timing);
    final ranges = _rangesAtPosition(position.inMilliseconds, segment, timing);
    final rangesChanged =
        ranges.length != _state.activeRanges.length ||
        (ranges.isNotEmpty &&
            (ranges.first != _state.activeRanges.first ||
                ranges.last != _state.activeRanges.last));
    if (range != null &&
        (range != _state.activeRange || rangesChanged)) {
      _setState(
        _state.copyWith(activeRange: range, activeRanges: ranges),
      );
    }
  }

  List<NarrationRange> _rangesForSegment(
    TtsSegment segment,
    int filteredStart,
    int filteredEnd,
  ) {
    final ranges = segment.originalRangesForFiltered(
      filteredStart,
      filteredEnd,
    );
    return [
      for (final range in ranges)
        NarrationRange(
          paragraphId: segment.paragraphId,
          startOffset: range.start,
          endOffset: range.end,
        ),
    ];
  }

  List<NarrationRange> _wholeSegmentRanges(TtsSegment segment) =>
      _rangesForSegment(segment, 0, segment.text.length);

  NarrationRange? _rangeAtPosition(
    int positionMs,
    TtsSegment segment,
    CharacterTiming? timing,
  ) {
    final ranges = _rangesAtPosition(positionMs, segment, timing);
    if (ranges.isEmpty) return _wholeSegmentRange(segment);
    return NarrationRange(
      paragraphId: segment.paragraphId,
      startOffset: ranges.first.startOffset,
      endOffset: ranges.last.endOffset,
    );
  }

  List<NarrationRange> _rangesAtPosition(
    int positionMs,
    TtsSegment segment,
    CharacterTiming? timing,
  ) {
    if (timing == null || !timing.isValid) {
      return _wholeSegmentRanges(segment);
    }
    final index = timing.activeCharacterIndex(positionMs);
    if (index == null) return _wholeSegmentRanges(segment);
    final text = segment.text;
    if (text.isEmpty) return _wholeSegmentRanges(segment);
    var local = index.clamp(0, text.length - 1);
    if (text[local].trim().isEmpty) {
      var forward = local;
      while (forward < text.length && text[forward].trim().isEmpty) {
        forward++;
      }
      if (forward < text.length) {
        local = forward;
      } else {
        var back = local;
        while (back > 0 && text[back].trim().isEmpty) {
          back--;
        }
        local = back;
      }
    }
    final bounds = _sentenceBoundsAt(text, local);
    final ranges = _rangesForSegment(segment, bounds.start, bounds.end);
    if (ranges.isEmpty) return _wholeSegmentRanges(segment);
    return ranges;
  }

  static ({int start, int end}) _sentenceBoundsAt(String text, int charIndex) {
    if (text.isEmpty) return (start: 0, end: 0);
    final idx = charIndex.clamp(0, text.length - 1);
    bool isTerm(int i) {
      final c = text.codeUnitAt(i);
      return c == 0x2E || c == 0x21 || c == 0x3F || c == 0x2026;
    }

    bool isQuote(int i) {
      final c = text[i];
      return c == '"' || c == "'" || c == '\u201D' || c == '\u2019' || c == ')';
    }

    bool isWs(int i) {
      final c = text[i];
      return c == ' ' || c == '\n' || c == '\r' || c == '\t';
    }

    var start = 0;
    for (var i = idx - 1; i >= 0; i--) {
      if (!isTerm(i)) continue;
      var j = i + 1;
      while (j < text.length && isQuote(j)) {
        j++;
      }
      if (j <= idx && (j >= text.length || isWs(j))) {
        start = j;
        while (start < idx && start < text.length && isWs(start)) {
          start++;
        }
        break;
      }
    }
    var end = text.length;
    for (var i = idx; i < text.length; i++) {
      if (!isTerm(i)) continue;
      var j = i + 1;
      while (j < text.length && isQuote(j)) {
        j++;
      }
      end = j;
      break;
    }
    if (start > idx) start = 0;
    if (end <= start) return (start: 0, end: text.length);
    return (start: start, end: end);
  }

  static NarrationRange _wholeSegmentRange(TtsSegment segment) =>
      NarrationRange(
        paragraphId: segment.paragraphId,
        startOffset: segment.startOffset,
        endOffset: segment.endOffset,
      );

  static String _errorMessageFor(Object error) {
    if (error is TtsException) return error.message;
    return 'Narration failed. Check your connection and API key in '
        'Settings → Speech.';
  }

  Future<void> dispose() async {
    if (_disposed) return;
    _disposed = true;
    _generation++;
    _cancelQueued();
    _apiKey = null;
    await _positionSub?.cancel();
    await _completedSub?.cancel();
    try {
      await audio.dispose();
    } catch (_) {}
    await _stateController.close();
    _stateNotifier.dispose();
  }
}
