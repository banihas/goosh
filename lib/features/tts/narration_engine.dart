import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';

import 'credential_store.dart';
import 'narration_audio_backend.dart';
import 'narration_plan.dart';
import 'narration_time.dart';
import 'pronunciation.dart';
import 'sentence_bounds.dart';
import 'system_speech_backend.dart';
import 'tts_cache.dart';
import 'tts_chunker.dart';
import 'tts_models.dart';
import 'tts_provider.dart';
import 'tts_settings.dart';
import 'word_timing.dart';

enum NarrationStatus { idle, buffering, playing, paused, error }

/// Sleep timer choices. Timed modes pause playback after the wall-clock
/// duration; boundary modes pause at the next sentence/chapter start and reset
/// the timer. Timer expiry is deterministic and testable via the engine's
/// injectable timer factory.
enum SleepTimerMode {
  off('Off', null),
  fiveMinutes('5 minutes', Duration(minutes: 5)),
  tenMinutes('10 minutes', Duration(minutes: 10)),
  fifteenMinutes('15 minutes', Duration(minutes: 15)),
  thirtyMinutes('30 minutes', Duration(minutes: 30)),
  endOfSentence('End of sentence', null),
  endOfChapter('End of chapter', null);

  const SleepTimerMode(this.label, this.duration);
  final String label;
  final Duration? duration;
}

enum NarrationRepeatMode {
  off('Off'),
  sentence('Sentence'),
  paragraph('Paragraph');

  const NarrationRepeatMode(this.label);
  final String label;
}

/// One sentence in the current narration session, in reading order. Used by
/// the transport timeline, sentence stepping, repeat/sleep boundaries, and
/// platform media progress.
@immutable
class NarrationSentence {
  const NarrationSentence({
    required this.index,
    required this.segmentIndex,
    required this.localStart,
    required this.localEnd,
    required this.paragraphId,
    required this.chapterId,
    required this.chapterTitle,
    required this.sourcePage,
    required this.startOffset,
    required this.endOffset,
    required this.text,
  });

  final int index;
  final int segmentIndex;

  /// Filtered offsets inside the canonical segment text.
  final int localStart;
  final int localEnd;
  final String paragraphId;
  final String chapterId;
  final String chapterTitle;
  final int sourcePage;

  /// Original paragraph-relative offsets for highlights/listening anchors.
  final int startOffset;
  final int endOffset;
  final String text;
}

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
    this.activeWordRange,
    this.speakingVoiceLabel,
    this.speed = 1.0,
    this.errorMessage,
    this.completed = false,
    this.duration,
    this.position = Duration.zero,
    this.sentenceIndex = 0,
    this.sentenceCount = 0,
    this.sentenceText,
    this.sleepTimer = SleepTimerMode.off,
    this.repeatMode = NarrationRepeatMode.off,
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

  /// Active word range within the current sentence when the engine provides
  /// reliable timing (cached alignment sidecars or platform boundary events).
  /// Null means word-level progress is unavailable and the sentence range
  /// highlight is the fallback.
  final NarrationRange? activeWordRange;

  /// Plain-language label for the voice currently speaking when a voice cast
  /// is alternating (for example "Second voice · Echo"). Null for single-voice.
  final String? speakingVoiceLabel;
  final double speed;
  final String? errorMessage;
  final bool completed;

  /// Actual duration of the loaded audio segment when the platform reports one.
  final Duration? duration;

  /// Current position inside the active segment (actual audio position for
  /// cached playback, boundary/estimate-based for device speech).
  final Duration position;

  /// Global sentence cursor within the active session timeline.
  final int sentenceIndex;
  final int sentenceCount;
  final String? sentenceText;
  final SleepTimerMode sleepTimer;
  final NarrationRepeatMode repeatMode;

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
    Object? activeWordRange = _unset,
    Object? speakingVoiceLabel = _unset,
    double? speed,
    Object? errorMessage = _unset,
    bool? completed,
    Object? duration = _unset,
    Duration? position,
    int? sentenceIndex,
    int? sentenceCount,
    Object? sentenceText = _unset,
    SleepTimerMode? sleepTimer,
    NarrationRepeatMode? repeatMode,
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
      activeWordRange: activeWordRange == _unset
          ? this.activeWordRange
          : activeWordRange as NarrationRange?,
      speakingVoiceLabel: speakingVoiceLabel == _unset
          ? this.speakingVoiceLabel
          : speakingVoiceLabel as String?,
      speed: speed ?? this.speed,
      errorMessage: errorMessage == _unset
          ? this.errorMessage
          : errorMessage as String?,
      completed: completed ?? this.completed,
      duration: duration == _unset ? this.duration : duration as Duration?,
      position: position ?? this.position,
      sentenceIndex: sentenceIndex ?? this.sentenceIndex,
      sentenceCount: sentenceCount ?? this.sentenceCount,
      sentenceText: sentenceText == _unset
          ? this.sentenceText
          : sentenceText as String?,
      sleepTimer: sleepTimer ?? this.sleepTimer,
      repeatMode: repeatMode ?? this.repeatMode,
    );
  }
}

class _SynthTask {
  _SynthTask({
    required this.generation,
    required this.segment,
    required this.cacheKey,
    required this.spokenText,
    required this.priority,
  });

  final int generation;
  final TtsSegment segment;
  final String cacheKey;
  final String spokenText;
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
    this.systemSpeech,
    this.onSpeedChanged,
    Timer Function(Duration, void Function())? timerFactory,
    bool Function()? isOnline,
  }) : _providers = Map.unmodifiable(providers),
       _timerFactory =
           timerFactory ?? ((duration, callback) => Timer(duration, callback)),
       _isOnline = isOnline ?? (() => true) {
    _positionSub = audio.position.listen(_onPosition);
    _completedSub = audio.completed.listen((_) => _onAudioCompleted());
    _systemCompletedSub = systemSpeech?.completed.listen(
      (_) => _onSystemCompleted(),
    );
    _systemBoundarySub = systemSpeech?.boundary.listen(_onSystemBoundary);
    _systemErrorSub = systemSpeech?.error.listen(_onSystemError);
  }

  final TtsCache cache;
  final Map<String, TtsProvider> _providers;
  final TtsCredentialStore credentials;
  final NarrationAudioBackend audio;
  final SystemSpeechBackend? systemSpeech;
  Future<void> Function(double speed)? onSpeedChanged;
  final Timer Function(Duration, void Function()) _timerFactory;
  final bool Function() _isOnline;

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
  StreamSubscription<void>? _systemCompletedSub;
  StreamSubscription<SystemSpeechBoundary>? _systemBoundarySub;
  StreamSubscription<String>? _systemErrorSub;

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
  PronouncedText? _currentSpoken;
  final Set<int> _prefetchScheduled = <int>{};
  double _pitch = 1.0;
  NarrationPauseMode _pauseMode = NarrationPauseMode.off;
  List<PronunciationEntry> _pronunciations = const [];
  VoiceCastPlan? _voiceCast;
  Timer? _boundaryPauseTimer;
  bool _boundaryPauseSuspended = false;
  int _boundaryPauseToken = 0;
  bool _systemSentenceMode = false;

  // Sentence timeline for the current session (canonical segments, in reading
  // order) plus the active canonical segment-local start offset.
  List<NarrationSentence> _sentences = const [];
  List<int> _sentencePrefixChars = const [];
  List<int> _segmentPrefixChars = const [];
  List<int> _segmentTotalChars = const [];
  int _totalSentenceChars = 0;
  int _currentLocalStart = 0;
  int _currentSentenceIndex = 0;
  Duration? _audioDuration;
  Duration _position = Duration.zero;
  SleepTimerMode _sleepTimer = SleepTimerMode.off;
  NarrationRepeatMode _repeatMode = NarrationRepeatMode.off;
  Timer? _sleepTimerHandle;

  // System-speech segment-local offsets: how far into the current segment's
  // text the utterance started, the sentence boundary where it last was, and
  // where a paused session should resume.
  int _systemSpeakBase = 0;
  int _systemLastSentenceLocal = 0;
  int _systemResumeOffset = 0;
  bool _systemTransitioning = false;

  /// Canonical sentence timeline for the active narration session.
  List<NarrationSentence> get sentences => _sentences;

  NarrationSentence? get currentSentence {
    if (_currentSentenceIndex < 0 ||
        _currentSentenceIndex >= _sentences.length) {
      return null;
    }
    return _sentences[_currentSentenceIndex];
  }

  Duration? get audioDuration => _audioDuration;

  void _rebuildSentenceCharIndex() {
    final prefix = <int>[];
    var total = 0;
    for (final sentence in _sentences) {
      prefix.add(total);
      total += sentence.text.length;
    }
    _sentencePrefixChars = List.unmodifiable(prefix);
    _totalSentenceChars = total;
    final segmentPrefix = List<int>.filled(_segments.length, 0);
    final segmentTotal = List<int>.filled(_segments.length, 0);
    var running = 0;
    var cursor = 0;
    for (
      var segmentIndex = 0;
      segmentIndex < _segments.length;
      segmentIndex++
    ) {
      segmentPrefix[segmentIndex] = running;
      while (cursor < _sentences.length &&
          _sentences[cursor].segmentIndex == segmentIndex) {
        final length = _sentences[cursor].text.length;
        running += length;
        segmentTotal[segmentIndex] += length;
        cursor++;
      }
    }
    _segmentPrefixChars = List.unmodifiable(segmentPrefix);
    _segmentTotalChars = List.unmodifiable(segmentTotal);
  }

  int _skippedCharsInCurrentSegment() {
    if (_currentLocalStart <= 0 || _sentences.isEmpty) return 0;
    var skipped = 0;
    for (final sentence in _sentences) {
      if (sentence.segmentIndex != _currentIndex) continue;
      if (sentence.localEnd <= _currentLocalStart) {
        skipped += sentence.text.length;
      }
    }
    return skipped;
  }

  bool get _hasActualAudioTiming =>
      !_isSystemSession &&
      _audioLoaded &&
      _audioDuration != null &&
      _audioDuration! > Duration.zero;

  /// Estimated whole-session duration. Uses the actual duration for the active
  /// audio segment when available and a deterministic text estimate otherwise.
  Duration get estimatedTotalDuration {
    if (_hasActualAudioTiming && _segments.isNotEmpty) {
      final index = _currentIndex.clamp(0, _segments.length - 1);
      final priorChars =
          (_segmentPrefixChars.isNotEmpty ? _segmentPrefixChars[index] : 0) +
          _skippedCharsInCurrentSegment();
      final afterChars =
          _totalSentenceChars -
          (_segmentPrefixChars.isNotEmpty ? _segmentPrefixChars[index] : 0) -
          (_segmentTotalChars.isNotEmpty ? _segmentTotalChars[index] : 0);
      return estimateCharsDuration(priorChars, speed: _speed) +
          _audioDuration! +
          estimateCharsDuration(math.max(0, afterChars), speed: _speed);
    }
    return estimateCharsDuration(_totalSentenceChars, speed: _speed);
  }

  /// Elapsed time across the session timeline. Uses the actual audio position
  /// and alignment when available, otherwise a deterministic text estimate.
  Duration get estimatedElapsed {
    if (_sentences.isEmpty) return Duration.zero;
    final state = _state;
    if (_hasActualAudioTiming && _segments.isNotEmpty) {
      final index = _currentIndex.clamp(0, _segments.length - 1);
      final priorChars =
          (_segmentPrefixChars.isNotEmpty ? _segmentPrefixChars[index] : 0) +
          _skippedCharsInCurrentSegment();
      final position = state.position.isNegative
          ? Duration.zero
          : (state.position > _audioDuration!
                ? _audioDuration!
                : state.position);
      return estimateCharsDuration(priorChars, speed: _speed) + position;
    }
    final index = state.sentenceIndex.clamp(0, _sentences.length - 1);
    final sentence = _sentences[index];
    final baseChars = index < _sentencePrefixChars.length
        ? _sentencePrefixChars[index]
        : 0;
    var withinChars = 0.0;
    if (_isSystemSession) {
      final estimatedStart = estimateCharsDuration(
        sentence.localStart,
        speed: _speed,
      );
      final estimatedLength = estimateCharsDuration(
        sentence.text.length,
        speed: _speed,
      );
      final relative = state.position - estimatedStart;
      if (estimatedLength.inMilliseconds > 0) {
        withinChars =
            (relative.inMilliseconds / estimatedLength.inMilliseconds).clamp(
              0.0,
              1.0,
            ) *
            sentence.text.length;
      }
    }
    return estimateCharsDuration(
      (baseChars + withinChars).round(),
      speed: _speed,
    );
  }

  final List<_SynthTask> _priorityQueue = <_SynthTask>[];
  final List<_SynthTask> _prefetchQueue = <_SynthTask>[];
  bool _workerRunning = false;

  void _setState(NarrationState next) {
    if (_disposed) return;
    _stateNotifier.value = next;
    if (!_stateController.isClosed) _stateController.add(next);
  }

  String _providerLabel(String providerId) {
    if (providerId == 'elevenlabs') return 'ElevenLabs';
    if (providerId == kSystemTtsProviderId) return 'Device';
    return 'OpenRouter';
  }

  bool get _isSystemSession => _providerId == kSystemTtsProviderId;

  String _spokenFor(TtsSegment segment) =>
      pronounceText(segment.text, _pronunciations).text;

  TtsVoice? _voiceForSegment(TtsSegment segment) =>
      _voiceCast?.voiceFor(segment) ?? _voice;

  String? _speakingLabelFor(TtsSegment segment) =>
      _voiceCast?.speakingLabelFor(segment);

  String _cacheKeyFor(TtsSegment segment, {String? spokenText}) => ttsCacheKey(
    providerId: _providerId ?? '',
    modelId: _model?.id ?? '',
    voiceId: _voiceForSegment(segment)?.id ?? '',
    text: spokenText ?? _spokenFor(segment),
  );

  List<NarrationSentence> _buildSentenceTimeline(List<TtsSegment> segments) {
    final sentences = <NarrationSentence>[];
    for (var s = 0; s < segments.length; s++) {
      final segment = segments[s];
      final spans = sentenceSpans(segment.text);
      if (spans.isEmpty) {
        final fallback = segment.text.trim();
        if (fallback.isEmpty) continue;
        sentences.add(
          NarrationSentence(
            index: sentences.length,
            segmentIndex: s,
            localStart: 0,
            localEnd: segment.text.length,
            paragraphId: segment.paragraphId,
            chapterId: segment.chapterId,
            chapterTitle: segment.chapterTitle,
            sourcePage: segment.sourcePage,
            startOffset: segment.startOffset,
            endOffset: segment.endOffset,
            text: fallback,
          ),
        );
        continue;
      }
      for (final span in spans) {
        final text = segment.text.substring(span.start, span.end).trim();
        if (text.isEmpty) continue;
        final ranges = segment.originalRangesForFiltered(span.start, span.end);
        final startOffset = ranges.isNotEmpty
            ? ranges.first.start
            : (segment.startOffset + span.start).clamp(
                segment.startOffset,
                segment.endOffset,
              );
        final endOffset = ranges.isNotEmpty
            ? ranges.last.end
            : (segment.startOffset + span.end).clamp(
                startOffset,
                segment.endOffset,
              );
        sentences.add(
          NarrationSentence(
            index: sentences.length,
            segmentIndex: s,
            localStart: span.start,
            localEnd: span.end,
            paragraphId: segment.paragraphId,
            chapterId: segment.chapterId,
            chapterTitle: segment.chapterTitle,
            sourcePage: segment.sourcePage,
            startOffset: startOffset,
            endOffset: endOffset,
            text: text,
          ),
        );
      }
    }
    return List.unmodifiable(sentences);
  }

  int _sentenceIndexForLocal(int segmentIndex, int localOffset) {
    if (_sentences.isEmpty) return 0;
    var fallback = -1;
    for (final sentence in _sentences) {
      if (sentence.segmentIndex != segmentIndex) continue;
      if (fallback < 0) fallback = sentence.index;
      if (localOffset < sentence.localStart) return sentence.index;
      if (localOffset < sentence.localEnd) return sentence.index;
      fallback = sentence.index;
    }
    if (fallback >= 0) return fallback;
    return _currentSentenceIndex.clamp(0, _sentences.length - 1);
  }

  int _firstSentenceIndexForSegment(int segmentIndex) {
    for (final sentence in _sentences) {
      if (sentence.segmentIndex == segmentIndex) return sentence.index;
    }
    return _currentSentenceIndex.clamp(0, math.max(0, _sentences.length - 1));
  }

  int _lastSentenceIndexForSegment(int segmentIndex) {
    var found = -1;
    for (final sentence in _sentences) {
      if (sentence.segmentIndex == segmentIndex) found = sentence.index;
    }
    if (found >= 0) return found;
    return _currentSentenceIndex.clamp(0, math.max(0, _sentences.length - 1));
  }

  int _firstSentenceOfParagraph(int sentenceIndex) {
    if (sentenceIndex < 0 || sentenceIndex >= _sentences.length) {
      return sentenceIndex;
    }
    final paragraphId = _sentences[sentenceIndex].paragraphId;
    var first = sentenceIndex;
    while (first > 0 && _sentences[first - 1].paragraphId == paragraphId) {
      first--;
    }
    return first;
  }

  TtsSegment _activeSegmentView() {
    if (_segments.isEmpty) {
      throw StateError('No narration segments are loaded.');
    }
    final index = _currentIndex.clamp(0, _segments.length - 1);
    final segment = _segments[index];
    if (_currentLocalStart <= 0) return segment;
    return trimTtsSegmentToFilteredOffset(segment, _currentLocalStart);
  }

  NarrationRange _initialRangeFor(TtsSegment segment, int localStart) {
    if (localStart <= 0) return _wholeSegmentRange(segment);
    final ranges = _rangesForSegment(
      segment,
      localStart.clamp(0, segment.text.length),
      segment.text.length,
    );
    if (ranges.isEmpty) return _wholeSegmentRange(segment);
    return NarrationRange(
      paragraphId: segment.paragraphId,
      startOffset: ranges.first.startOffset,
      endOffset: ranges.last.endOffset,
    );
  }

  List<NarrationRange> _initialRangesFor(TtsSegment segment, int localStart) {
    if (localStart <= 0) return _wholeSegmentRanges(segment);
    final ranges = _rangesForSegment(
      segment,
      localStart.clamp(0, segment.text.length),
      segment.text.length,
    );
    return ranges.isEmpty ? _wholeSegmentRanges(segment) : ranges;
  }

  NarrationRange _rangeForSentence(NarrationSentence sentence) {
    final segment = _segments[sentence.segmentIndex];
    final ranges = _rangesForSegment(
      segment,
      sentence.localStart,
      sentence.localEnd,
    );
    if (ranges.isEmpty) {
      return NarrationRange(
        paragraphId: sentence.paragraphId,
        startOffset: sentence.startOffset,
        endOffset: sentence.endOffset,
      );
    }
    return NarrationRange(
      paragraphId: sentence.paragraphId,
      startOffset: ranges.first.startOffset,
      endOffset: ranges.last.endOffset,
    );
  }

  List<NarrationRange> _rangesForSentence(NarrationSentence sentence) {
    final segment = _segments[sentence.segmentIndex];
    final ranges = _rangesForSegment(
      segment,
      sentence.localStart,
      sentence.localEnd,
    );
    if (ranges.isEmpty) {
      return [
        NarrationRange(
          paragraphId: sentence.paragraphId,
          startOffset: sentence.startOffset,
          endOffset: sentence.endOffset,
        ),
      ];
    }
    return ranges;
  }

  String? _sentenceTextForIndex(int index) {
    if (index < 0 || index >= _sentences.length) return null;
    return _sentences[index].text;
  }

  /// Current duration for time displays: actual audio duration when known,
  /// otherwise a deterministic text estimate for the active segment.
  Duration _effectiveSegmentDuration(TtsSegment segment) {
    final audioDuration = _audioDuration;
    if (audioDuration != null && audioDuration > Duration.zero) {
      return audioDuration;
    }
    return estimateNarrationDuration(segment.text, speed: _speed);
  }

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
    int startLocalOffset = 0,
    double pitch = 1.0,
    NarrationPauseMode pauseMode = NarrationPauseMode.off,
    List<PronunciationEntry> pronunciations = const [],
    TtsVoice? secondaryVoice,
    VoiceCastMode voiceCastMode = VoiceCastMode.off,
  }) async {
    if (segments.isEmpty || _disposed) return;
    _generation++;
    _cancelBoundaryPause();
    _cancelQueued();
    _cancelSleepTimer();
    _sleepTimer = SleepTimerMode.off;
    _repeatMode = NarrationRepeatMode.off;
    final isSystem = isSystemTtsProvider(providerId);
    try {
      if (isSystem) {
        await systemSpeech?.stop();
      } else {
        await audio.stop();
      }
    } catch (_) {}

    _segments = List<TtsSegment>.of(segments);
    _sentences = _buildSentenceTimeline(_segments);
    _rebuildSentenceCharIndex();
    _bookId = bookId;
    _providerId = providerId;
    _model = model;
    _voice = (voice != null && voice.id.isNotEmpty) ? voice : null;
    _speed = TtsSettings.snapSpeed(speed, providerId: providerId);
    _pitch = TtsSettings.snapPitch(pitch);
    _pauseMode = pauseMode;
    _pronunciations = List<PronunciationEntry>.unmodifiable(pronunciations);
    _voiceCast = VoiceCastPlan.build(
      segments: _segments,
      mode: voiceCastMode,
      primary: _voice,
      secondary: secondaryVoice,
    );
    _systemSentenceMode = _pauseMode.duration > Duration.zero;
    _currentSpoken = null;
    _currentIndex = startIndex.clamp(0, _segments.length - 1);
    final firstSegment = _segments[_currentIndex];
    _currentLocalStart = startLocalOffset.clamp(0, firstSegment.text.length);
    _currentSentenceIndex = _sentenceIndexForLocal(
      _currentIndex,
      _currentLocalStart,
    );
    _currentTiming = null;
    _audioLoaded = false;
    _audioDuration = null;
    _position = Duration.zero;
    _prefetchScheduled.clear();
    _systemSpeakBase = _currentLocalStart;
    _systemLastSentenceLocal = _currentLocalStart;
    _systemResumeOffset = _currentLocalStart;
    _systemTransitioning = false;
    final firstVoice = _voiceForSegment(firstSegment);
    final baseState = NarrationState(
      status: NarrationStatus.buffering,
      bookId: bookId,
      bookTitle: bookTitle,
      providerId: providerId,
      modelId: model.id,
      modelName: model.name,
      voiceId: firstVoice?.id,
      voiceName: firstVoice?.name,
      speakingVoiceLabel: _speakingLabelFor(firstSegment),
      currentSegment: firstSegment,
      segmentIndex: _currentIndex,
      segmentCount: _segments.length,
      activeRange: _initialRangeFor(firstSegment, _currentLocalStart),
      activeRanges: _initialRangesFor(firstSegment, _currentLocalStart),
      activeWordRange: null,
      speed: _speed,
      completed: false,
      sentenceIndex: _currentSentenceIndex,
      sentenceCount: _sentences.length,
      sentenceText: _sentenceTextForIndex(_currentSentenceIndex),
      sleepTimer: SleepTimerMode.off,
      repeatMode: NarrationRepeatMode.off,
      duration: null,
      position: Duration.zero,
    );
    if (isSystem) {
      final backend = systemSpeech;
      if (backend == null) {
        _setState(
          baseState.copyWith(
            status: NarrationStatus.error,
            errorMessage:
                'Device speech is not available on this device. Check the '
                'speech engine and voice data, or choose another voice in '
                'Settings → Speech.',
          ),
        );
        return;
      }
      bool available;
      try {
        available = await backend.isAvailable();
      } catch (_) {
        available = false;
      }
      if (_disposed) return;
      if (!available) {
        _setState(
          baseState.copyWith(
            status: NarrationStatus.error,
            errorMessage:
                'Device speech is not available on this device. Check the '
                'speech engine and voice data, or choose another voice in '
                'Settings → Speech.',
          ),
        );
        return;
      }
      _apiKey = null;
      _setState(baseState);
      unawaited(_playCurrent());
      return;
    }

    final apiKey = await credentials.readKey(providerId);
    if (_disposed) return;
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
    final index = _currentIndex.clamp(0, _segments.length - 1);
    final bookId = _bookId;
    if (bookId == null || _segments.isEmpty) return;
    _cancelBoundaryPause();
    if (_isSystemSession) {
      await _playSystemCurrent(generation: generation);
      return;
    }
    final canonical = _segments[index];
    final segment = _activeSegmentView();
    _currentTiming = null;
    _currentSpoken = pronounceText(segment.text, _pronunciations);
    _audioLoaded = false;
    _audioDuration = null;
    _position = Duration.zero;
    final spokenText = _currentSpoken!.text;
    final cacheKey = _cacheKeyFor(segment, spokenText: spokenText);
    final activeVoice = _voiceForSegment(canonical);
    final speakingLabel = _speakingLabelFor(canonical);
    _currentSentenceIndex = _sentenceIndexForLocal(index, _currentLocalStart);
    _setState(
      _state.copyWith(
        status: NarrationStatus.buffering,
        voiceId: activeVoice?.id,
        voiceName: activeVoice?.name,
        speakingVoiceLabel: speakingLabel,
        segmentIndex: index,
        currentSegment: canonical,
        sentenceIndex: _currentSentenceIndex,
        sentenceCount: _sentences.length,
        sentenceText: _sentenceTextForIndex(_currentSentenceIndex),
        activeRange: _initialRangeFor(canonical, _currentLocalStart),
        activeRanges: _initialRangesFor(canonical, _currentLocalStart),
        activeWordRange: null,
        duration: null,
        position: Duration.zero,
        errorMessage: null,
        completed: false,
      ),
    );

    CachedTtsSegment? cached;
    try {
      cached = await _enqueueTask(
        segment: segment,
        cacheKey: cacheKey,
        spokenText: spokenText,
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
        NarrationAudioSource(
          bytes: cached.audioBytes,
          filePath: cached.filePath,
        ),
      );
      await audio.setSpeed(_speed);
      _audioDuration = await audio.getDuration();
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
    _position = Duration.zero;
    final timing = cached.timing;
    final highlight = _resolveTimingHighlight(
      positionMs: 0,
      effective: segment,
      timing: timing,
      spoken: _currentSpoken!,
      fallbackRange: _state.activeRange,
      fallbackRanges: _state.activeRanges,
    );
    _currentSentenceIndex = _sentenceIndexForLocal(
      _currentIndex,
      _currentLocalStart,
    );
    _setState(
      _state.copyWith(
        status: NarrationStatus.playing,
        sentenceIndex: _currentSentenceIndex,
        sentenceCount: _sentences.length,
        sentenceText: _sentenceTextForIndex(_currentSentenceIndex),
        activeRange: highlight.range,
        activeRanges: highlight.ranges,
        activeWordRange: highlight.wordRange,
        duration: _audioDuration,
        position: Duration.zero,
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

  Future<void> _playSystemCurrent({required int generation}) async {
    final backend = systemSpeech;
    final index = _currentIndex.clamp(0, _segments.length - 1);
    final segment = _segments[index];
    _systemTransitioning = false;
    _currentTiming = null;
    _currentSpoken = null;
    _audioLoaded = false;
    _audioDuration = null;
    if (backend == null) {
      _setState(
        _state.copyWith(
          status: NarrationStatus.error,
          errorMessage:
              'Device speech is not available on this device. Check the '
              'speech engine and voice data, or choose another voice in '
              'Settings → Speech.',
        ),
      );
      return;
    }
    final text = segment.text;
    final startLocal = math
        .max(_systemResumeOffset, _currentLocalStart)
        .clamp(0, text.length);
    if (text.substring(startLocal).trim().isEmpty) {
      _systemResumeOffset = 0;
      _onSystemCompleted();
      return;
    }
    _currentLocalStart = startLocal;
    _currentSentenceIndex = _sentenceIndexForLocal(index, startLocal);
    var speakStart = startLocal;
    var speakEnd = text.length;
    NarrationRange initialRange;
    List<NarrationRange> effectiveInitial;
    if (_systemSentenceMode && _sentences.isNotEmpty) {
      final sentenceIndex = _currentSentenceIndex.clamp(
        0,
        _sentences.length - 1,
      );
      final sentence = _sentences[sentenceIndex];
      if (sentence.segmentIndex == index) {
        speakStart = math.max(startLocal, sentence.localStart).clamp(
          sentence.localStart,
          sentence.localEnd,
        );
        speakEnd = sentence.localEnd;
        _currentSentenceIndex = sentence.index;
        _systemLastSentenceLocal = sentence.localStart;
        initialRange = _rangeForSentence(sentence);
        effectiveInitial = _rangesForSentence(sentence);
      } else {
        final bounds = sentenceBoundsAt(text, startLocal);
        _systemLastSentenceLocal = bounds.start;
        final initialRanges = _rangesForSegment(
          segment,
          startLocal,
          text.length,
        );
        effectiveInitial = initialRanges.isEmpty
            ? _wholeSegmentRanges(segment)
            : initialRanges;
        initialRange = NarrationRange(
          paragraphId: segment.paragraphId,
          startOffset: effectiveInitial.first.startOffset,
          endOffset: effectiveInitial.last.endOffset,
        );
      }
    } else {
      final initialBounds = sentenceBoundsAt(text, startLocal);
      _systemLastSentenceLocal = initialBounds.start;
      // Until a word/sentence boundary event arrives, the active range covers
      // the remaining spoken segment (from bookmark/resume sentence onward).
      final initialRanges = _rangesForSegment(segment, startLocal, text.length);
      effectiveInitial = initialRanges.isEmpty
          ? _wholeSegmentRanges(segment)
          : initialRanges;
      initialRange = NarrationRange(
        paragraphId: segment.paragraphId,
        startOffset: effectiveInitial.first.startOffset,
        endOffset: effectiveInitial.last.endOffset,
      );
    }
    _systemSpeakBase = speakStart;
    final raw = text.substring(speakStart, speakEnd);
    final pronounced = pronounceText(raw, _pronunciations);
    _currentSpoken = pronounced;
    _position = Duration.zero;
    final activeVoice = _voiceForSegment(segment);
    final speakingLabel = _speakingLabelFor(segment);
    _setState(
      _state.copyWith(
        status: NarrationStatus.buffering,
        voiceId: activeVoice?.id,
        voiceName: activeVoice?.name,
        speakingVoiceLabel: speakingLabel,
        segmentIndex: index,
        currentSegment: segment,
        sentenceIndex: _currentSentenceIndex,
        sentenceCount: _sentences.length,
        sentenceText: _sentenceTextForIndex(_currentSentenceIndex),
        activeRange: initialRange,
        activeRanges: effectiveInitial,
        activeWordRange: null,
        duration: null,
        position: Duration.zero,
        errorMessage: null,
        completed: false,
      ),
    );
    if (_disposed || generation != _generation) return;
    try {
      await backend.setSpeed(_speed);
    } catch (_) {}
    if (_disposed || generation != _generation) return;
    final utteranceId = 'sys:$generation:$index:$speakStart';
    try {
      await backend.speak(
        text: pronounced.text,
        voiceId: activeVoice?.id ?? '',
        speed: _speed,
        pitch: _pitch,
        utteranceId: utteranceId,
      );
    } catch (error) {
      if (_disposed || generation != _generation) return;
      _setState(
        _state.copyWith(
          status: NarrationStatus.error,
          errorMessage: _systemErrorText(error),
        ),
      );
      return;
    }
    if (_disposed ||
        generation != _generation ||
        _currentIndex != index ||
        _state.status != NarrationStatus.buffering) {
      return;
    }
    _audioLoaded = true;
    _position = Duration.zero;
    _setState(
      _state.copyWith(
        status: NarrationStatus.playing,
        sentenceIndex: _currentSentenceIndex,
        sentenceCount: _sentences.length,
        sentenceText: _sentenceTextForIndex(_currentSentenceIndex),
        activeRange: initialRange,
        activeRanges: effectiveInitial,
        activeWordRange: null,
        duration: null,
        position: Duration.zero,
        errorMessage: null,
        completed: false,
      ),
    );
  }

  void _onSystemCompleted() {
    if (_disposed || !_isSystemSession || _systemTransitioning) return;
    if (_state.status != NarrationStatus.playing &&
        _state.status != NarrationStatus.buffering) {
      return;
    }
    if (_sentences.isEmpty) {
      _systemResumeOffset = 0;
      final nextIndex = _currentIndex + 1;
      if (nextIndex < _segments.length) {
        _currentIndex = nextIndex;
        _currentLocalStart = 0;
        unawaited(_playCurrent());
      } else {
        unawaited(_finishBook());
      }
      return;
    }
    final lastIndex = _systemSentenceMode
        ? _currentSentenceIndex.clamp(0, _sentences.length - 1)
        : _lastSentenceIndexForSegment(_currentIndex);
    _currentSentenceIndex = lastIndex;
    final last = _sentences[lastIndex];
    final nextIndex = lastIndex + 1 < _sentences.length ? lastIndex + 1 : null;
    if (_sleepTimer == SleepTimerMode.endOfSentence) {
      _disarmSleepTimer();
      if (nextIndex != null) {
        unawaited(_parkAtSentence(nextIndex));
      } else {
        unawaited(_finishBook());
      }
      return;
    }
    if (_repeatMode == NarrationRepeatMode.sentence) {
      _restartSystemAtSentence(lastIndex);
      return;
    }
    if (_repeatMode == NarrationRepeatMode.paragraph) {
      final continues =
          nextIndex != null &&
          _sentences[nextIndex].paragraphId == last.paragraphId;
      if (!continues) {
        _restartSystemAtSentence(_firstSentenceOfParagraph(lastIndex));
        return;
      }
    }
    if (_sleepTimer == SleepTimerMode.endOfChapter &&
        nextIndex != null &&
        _sentences[nextIndex].chapterId != last.chapterId) {
      _disarmSleepTimer();
      unawaited(_parkAtSentence(nextIndex));
      return;
    }
    _systemResumeOffset = 0;
    if (nextIndex != null) {
      final next = _sentences[nextIndex];
      void advance() {
        if (_disposed || _bookId == null) return;
        _currentIndex = next.segmentIndex;
        _currentLocalStart = next.localStart;
        _currentSentenceIndex = next.index;
        _systemSpeakBase = next.localStart;
        _systemLastSentenceLocal = next.localStart;
        _systemResumeOffset = next.localStart;
        _position = Duration.zero;
        unawaited(_playCurrent());
      }

      if (_pauseMode.duration > Duration.zero) {
        _scheduleAdvanceAfterPause(_generation, advance);
      } else {
        advance();
      }
    } else {
      unawaited(_finishBook());
    }
  }

  void _restartSystemAtSentence(int sentenceIndex) {
    if (_disposed || _sentences.isEmpty || _bookId == null) return;
    final target = _sentences[sentenceIndex.clamp(0, _sentences.length - 1)];
    _systemTransitioning = true;
    _generation++;
    _cancelBoundaryPause();
    _cancelQueued();
    _prefetchScheduled.clear();
    _currentIndex = target.segmentIndex;
    _currentLocalStart = target.localStart;
    _currentSentenceIndex = target.index;
    _currentTiming = null;
    _audioLoaded = false;
    _audioDuration = null;
    _position = Duration.zero;
    _systemSpeakBase = target.localStart;
    _systemLastSentenceLocal = target.localStart;
    _systemResumeOffset = target.localStart;
    unawaited(() async {
      try {
        await systemSpeech?.stop();
      } catch (_) {}
      if (_disposed ||
          _bookId == null ||
          _state.status == NarrationStatus.idle) {
        _systemTransitioning = false;
        return;
      }
      await _playCurrent();
    }());
  }

  void _onSystemBoundary(SystemSpeechBoundary boundary) {
    if (_disposed || !_isSystemSession || _systemTransitioning) return;
    if (_state.status != NarrationStatus.playing) return;
    final segment = _state.currentSegment;
    if (segment == null || segment.text.isEmpty) return;
    final text = segment.text;
    final spoken = _currentSpoken ?? PronouncedText.identity(text);
    final mapped = spoken.originalSpanForSpoken(boundary.start, boundary.end);
    final absLocal = (_systemSpeakBase + mapped.start).clamp(
      0,
      text.length - 1,
    );
    final mappedEnd = (_systemSpeakBase + mapped.end).clamp(
      absLocal + 1,
      text.length,
    );
    final sentenceIndex = _sentenceIndexForLocal(_currentIndex, absLocal);
    final oldIndex = _currentSentenceIndex;
    if (sentenceIndex > oldIndex && oldIndex < _sentences.length) {
      final oldSentence = _sentences[oldIndex];
      final newSentence = _sentences[sentenceIndex];
      if (_sleepTimer == SleepTimerMode.endOfSentence) {
        _disarmSleepTimer();
        unawaited(_parkAtSentence(sentenceIndex));
        return;
      }
      if (_repeatMode == NarrationRepeatMode.sentence) {
        _restartSystemAtSentence(oldIndex);
        return;
      }
      if (_repeatMode == NarrationRepeatMode.paragraph &&
          oldSentence.paragraphId != newSentence.paragraphId) {
        _restartSystemAtSentence(_firstSentenceOfParagraph(oldIndex));
        return;
      }
      _currentSentenceIndex = sentenceIndex;
      _systemLastSentenceLocal = newSentence.localStart;
    } else if (sentenceIndex < oldIndex) {
      _currentSentenceIndex = sentenceIndex;
    } else if (sentenceIndex < _sentences.length) {
      _systemLastSentenceLocal = _sentences[sentenceIndex].localStart;
    }
    final bounds = sentenceBoundsAt(text, absLocal);
    var wordStart = absLocal
        .clamp(bounds.start, math.max(bounds.start, bounds.end - 1))
        .toInt();
    if (text[wordStart].trim().isEmpty) {
      var forward = wordStart;
      while (forward < bounds.end && text[forward].trim().isEmpty) {
        forward++;
      }
      if (forward < bounds.end) wordStart = forward;
    }
    var wordEnd = mappedEnd.clamp(wordStart + 1, bounds.end).toInt();
    while (wordEnd > wordStart + 1 && text[wordEnd - 1].trim().isEmpty) {
      wordEnd--;
    }
    final wordRanges = _rangesForSegment(segment, wordStart, wordEnd);
    final NarrationRange? wordRange;
    if (wordRanges.isEmpty) {
      wordRange = _wordRangeAt(segment, absLocal);
    } else {
      wordRange = NarrationRange(
        paragraphId: segment.paragraphId,
        startOffset: wordRanges.first.startOffset,
        endOffset: wordRanges.last.endOffset,
      );
    }
    _updateSystemRange(
      segment,
      bounds.start,
      bounds.end,
      absLocal,
      wordRange,
    );
  }

  void _updateSystemRange(
    TtsSegment segment,
    int start,
    int end,
    int? localPosition,
    NarrationRange? wordRange,
  ) {
    final ranges = _rangesForSegment(segment, start, end);
    final effective = ranges.isEmpty ? _wholeSegmentRanges(segment) : ranges;
    final range = NarrationRange(
      paragraphId: segment.paragraphId,
      startOffset: effective.first.startOffset,
      endOffset: effective.last.endOffset,
    );
    final rangesChanged =
        effective.length != _state.activeRanges.length ||
        (effective.isNotEmpty &&
            (effective.first != _state.activeRanges.first ||
                effective.last != _state.activeRanges.last));
    final sentenceIndex = _sentenceIndexForLocal(_currentIndex, start);
    final sentenceText = _sentenceTextForIndex(sentenceIndex);
    final position = localPosition == null
        ? _state.position
        : estimateCharsDuration(localPosition, speed: _speed);
    if (range != _state.activeRange ||
        rangesChanged ||
        sentenceIndex != _state.sentenceIndex ||
        sentenceText != _state.sentenceText ||
        position != _state.position ||
        wordRange != _state.activeWordRange) {
      _currentSentenceIndex = sentenceIndex;
      _setState(
        _state.copyWith(
          activeRange: range,
          activeRanges: effective,
          activeWordRange: wordRange,
          sentenceIndex: sentenceIndex,
          sentenceCount: _sentences.length,
          sentenceText: sentenceText,
          position: position,
          duration: null,
        ),
      );
    }
  }

  void _onSystemError(String message) {
    if (_disposed || !_isSystemSession || _systemTransitioning) return;
    if (_state.status != NarrationStatus.playing &&
        _state.status != NarrationStatus.buffering) {
      return;
    }
    _generation++;
    _audioLoaded = false;
    _systemTransitioning = false;
    _systemResumeOffset = _systemLastSentenceLocal;
    _setState(
      _state.copyWith(status: NarrationStatus.error, errorMessage: message),
    );
  }

  static String _systemErrorText(Object error) {
    if (error is TtsException) return error.message;
    if (error is StateError) {
      final message = error.message.toString();
      if (message.startsWith('Bad state: ')) {
        return message.substring('Bad state: '.length);
      }
      if (message.isNotEmpty) return message;
    }
    return 'Device speech could not start.';
  }

  void _schedulePrefetch(int currentIndex) {
    if (_disposed) return;
    final generation = _generation;
    for (final offset in const [1, 2]) {
      final index = currentIndex + offset;
      if (index < 0 || index >= _segments.length) continue;
      if (!_prefetchScheduled.add(index)) continue;
      final segment = _segments[index];
      final spokenText = _spokenFor(segment);
      final cacheKey = _cacheKeyFor(segment, spokenText: spokenText);
      final future = _enqueueTask(
        segment: segment,
        cacheKey: cacheKey,
        spokenText: spokenText,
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
    required String spokenText,
    required bool priority,
    required int generation,
  }) {
    final task = _SynthTask(
      generation: generation,
      segment: segment,
      cacheKey: cacheKey,
      spokenText: spokenText,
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
      while (!_disposed &&
          (_priorityQueue.isNotEmpty || _prefetchQueue.isNotEmpty)) {
        final task = _priorityQueue.isNotEmpty
            ? _priorityQueue.removeAt(0)
            : _prefetchQueue.removeAt(0);
        if (task.canceled || task.generation != _generation) {
          if (!task.completer.isCompleted) task.completer.complete(null);
          continue;
        }
        try {
          final cached = await _resolveSegment(
            task.segment,
            task.cacheKey,
            task.spokenText,
          );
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
      if (!_disposed &&
          (_priorityQueue.isNotEmpty || _prefetchQueue.isNotEmpty)) {
        _scheduleWorker();
      }
    }
  }

  Future<CachedTtsSegment> _resolveSegment(
    TtsSegment segment,
    String cacheKey,
    String spokenText,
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
    if (!_isOnline()) {
      throw TtsProviderException(
        'You are offline and this passage is not downloaded. Connect to '
        'download it, or use device speech.',
      );
    }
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
    final voice = _voiceForSegment(segment);
    return cache.synthesizeAndStore(
      bookId: _bookId ?? '',
      provider: provider,
      apiKey: apiKey,
      model: model,
      voice: voice != null && voice.id.isNotEmpty ? voice : null,
      segment: segment,
      cacheKey: cacheKey,
      spokenText: spokenText,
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
    if (_isSystemSession) return;
    if (_state.status != NarrationStatus.playing) return;
    if (_sentences.isEmpty) {
      final nextIndex = _currentIndex + 1;
      if (nextIndex < _segments.length) {
        _currentIndex = nextIndex;
        _currentLocalStart = 0;
        unawaited(_playCurrent());
      } else {
        unawaited(_finishBook());
      }
      return;
    }
    final lastIndex = _lastSentenceIndexForSegment(_currentIndex);
    _currentSentenceIndex = lastIndex;
    final last = _sentences[lastIndex];
    final nextIndex = lastIndex + 1 < _sentences.length ? lastIndex + 1 : null;
    if (_sleepTimer == SleepTimerMode.endOfSentence) {
      _disarmSleepTimer();
      if (nextIndex != null) {
        unawaited(_parkAtSentence(nextIndex));
      } else {
        unawaited(_finishBook());
      }
      return;
    }
    if (_repeatMode == NarrationRepeatMode.sentence) {
      unawaited(_restartAudioSentence(lastIndex));
      return;
    }
    if (_repeatMode == NarrationRepeatMode.paragraph) {
      final continues =
          nextIndex != null &&
          _sentences[nextIndex].paragraphId == last.paragraphId;
      if (!continues) {
        unawaited(_restartAudioSentence(_firstSentenceOfParagraph(lastIndex)));
        return;
      }
    }
    if (_sleepTimer == SleepTimerMode.endOfChapter &&
        nextIndex != null &&
        _sentences[nextIndex].chapterId != last.chapterId) {
      _disarmSleepTimer();
      unawaited(_parkAtSentence(nextIndex));
      return;
    }
    if (nextIndex != null) {
      final next = _sentences[nextIndex];
      void advance() {
        if (_disposed || _bookId == null) return;
        _currentIndex = next.segmentIndex;
        _currentLocalStart = next.localStart;
        _currentSentenceIndex = next.index;
        _position = Duration.zero;
        unawaited(_playCurrent());
      }

      if (_pauseMode.duration > Duration.zero) {
        _scheduleAdvanceAfterPause(_generation, advance);
      } else {
        advance();
      }
    } else {
      unawaited(_finishBook());
    }
  }

  Future<void> _finishBook() async {
    final finishedBookId = _bookId;
    final speed = _speed;
    _generation++;
    _cancelBoundaryPause();
    _cancelQueued();
    _cancelSleepTimer();
    _sleepTimer = SleepTimerMode.off;
    _repeatMode = NarrationRepeatMode.off;
    try {
      if (_isSystemSession) {
        await systemSpeech?.stop();
      } else {
        await audio.stop();
      }
    } catch (_) {}
    _apiKey = null;
    _segments = [];
    _sentences = const [];
    _sentencePrefixChars = const [];
    _segmentPrefixChars = const [];
    _segmentTotalChars = const [];
    _totalSentenceChars = 0;
    _bookId = null;
    _currentIndex = -1;
    _currentLocalStart = 0;
    _currentSentenceIndex = 0;
    _currentTiming = null;
    _currentSpoken = null;
    _voiceCast = null;
    _audioLoaded = false;
    _audioDuration = null;
    _position = Duration.zero;
    _prefetchScheduled.clear();
    _systemSpeakBase = 0;
    _systemLastSentenceLocal = 0;
    _systemResumeOffset = 0;
    _systemTransitioning = false;
    _systemSentenceMode = false;
    _setState(
      NarrationState(
        status: NarrationStatus.idle,
        bookId: finishedBookId,
        completed: true,
        speed: speed,
      ),
    );
  }

  Future<void> _parkAtSentence(int sentenceIndex) async {
    if (_disposed) return;
    if (_sentences.isEmpty) {
      await _finishBook();
      return;
    }
    final target = _sentences[sentenceIndex.clamp(0, _sentences.length - 1)];
    _generation++;
    _cancelBoundaryPause();
    _cancelQueued();
    _prefetchScheduled.clear();
    if (_isSystemSession) _systemTransitioning = true;
    _currentTiming = null;
    _currentSpoken = null;
    _audioLoaded = false;
    _audioDuration = null;
    _position = Duration.zero;
    _currentIndex = target.segmentIndex;
    _currentLocalStart = target.localStart;
    _currentSentenceIndex = target.index;
    if (_isSystemSession) {
      _systemSpeakBase = target.localStart;
      _systemLastSentenceLocal = target.localStart;
      _systemResumeOffset = target.localStart;
    } else {
      _systemSpeakBase = 0;
      _systemLastSentenceLocal = 0;
      _systemResumeOffset = 0;
    }
    try {
      if (_isSystemSession) {
        await systemSpeech?.stop();
      } else {
        await audio.stop();
      }
    } catch (_) {}
    if (_disposed) return;
    if (_state.status == NarrationStatus.idle) {
      _systemTransitioning = false;
      return;
    }
    final segment = _segments[_currentIndex.clamp(0, _segments.length - 1)];
    _setState(
      _state.copyWith(
        status: NarrationStatus.paused,
        currentSegment: segment,
        segmentIndex: _currentIndex,
        sentenceIndex: target.index,
        sentenceCount: _sentences.length,
        sentenceText: target.text,
        activeRange: _rangeForSentence(target),
        activeRanges: _rangesForSentence(target),
        duration: null,
        position: Duration.zero,
        errorMessage: null,
        completed: false,
        sleepTimer: _sleepTimer,
        repeatMode: _repeatMode,
      ),
    );
  }

  Future<void> _restartAudioSentence(int sentenceIndex) async {
    if (_disposed || _sentences.isEmpty || _bookId == null) return;
    final target = _sentences[sentenceIndex.clamp(0, _sentences.length - 1)];
    if (!_isSystemSession &&
        target.segmentIndex == _currentIndex &&
        _audioLoaded) {
      final position = _positionForLocalOffset(target.localStart);
      if (position != null) {
        await _seekAudioTo(
          position,
          keepPlaying: true,
          sentenceIndex: target.index,
        );
        return;
      }
    }
    _generation++;
    _cancelBoundaryPause();
    _cancelQueued();
    _prefetchScheduled.clear();
    _currentIndex = target.segmentIndex;
    _currentLocalStart = target.localStart;
    _currentSentenceIndex = target.index;
    _currentTiming = null;
    _currentSpoken = null;
    _audioLoaded = false;
    _audioDuration = null;
    _position = Duration.zero;
    if (_isSystemSession) {
      _systemSpeakBase = target.localStart;
      _systemLastSentenceLocal = target.localStart;
      _systemResumeOffset = target.localStart;
      _systemTransitioning = true;
    }
    try {
      if (_isSystemSession) {
        await systemSpeech?.stop();
      } else {
        await audio.stop();
      }
    } catch (_) {}
    if (_disposed) return;
    if (_state.status == NarrationStatus.idle) {
      _systemTransitioning = false;
      return;
    }
    await _playCurrent();
  }

  Duration? _positionForLocalOffset(int localOffset) {
    if (!_audioLoaded) {
      final timing = _currentTiming;
      if (timing == null || !timing.isValid) return null;
    }
    final effective = _activeSegmentView();
    final localInEffective = localOffset - _currentLocalStart;
    if (localInEffective <= 0) return Duration.zero;
    final timing = _currentTiming;
    if (timing != null && timing.isValid) {
      final spoken = _currentSpoken ?? PronouncedText.identity(effective.text);
      final index = spoken
          .spokenIndexForOriginalLocal(localInEffective)
          .clamp(0, timing.characters.length - 1);
      return Duration(milliseconds: timing.startMs[index]);
    }
    final duration = _audioDuration;
    if (duration != null &&
        duration > Duration.zero &&
        effective.text.isNotEmpty) {
      final fraction = (localInEffective / effective.text.length).clamp(
        0.0,
        1.0,
      );
      return Duration(
        milliseconds: (duration.inMilliseconds * fraction).round(),
      );
    }
    return null;
  }

  Future<void> _seekAudioTo(
    Duration position, {
    required bool keepPlaying,
    int? sentenceIndex,
  }) async {
    if (_disposed) return;
    _cancelBoundaryPause();
    var target = position.isNegative ? Duration.zero : position;
    final duration = _audioDuration;
    if (duration != null && target > duration) target = duration;
    try {
      await audio.seek(target);
    } catch (_) {}
    if (_disposed) return;
    _position = target;
    final effective = _activeSegmentView();
    final timing = _currentTiming;
    final hasTiming = timing != null && timing.isValid;
    final spoken = _currentSpoken ?? PronouncedText.identity(effective.text);
    var range = _state.activeRange;
    var ranges = _state.activeRanges;
    var wordRange = _state.activeWordRange;
    if (hasTiming) {
      final resolved = _resolveTimingHighlight(
        positionMs: target.inMilliseconds,
        effective: effective,
        timing: timing,
        spoken: spoken,
        fallbackRange: _state.activeRange,
        fallbackRanges: _state.activeRanges,
      );
      range = resolved.range;
      ranges = resolved.ranges;
      wordRange = resolved.wordRange;
    } else if (_audioDuration != null && effective.text.isNotEmpty) {
      wordRange = null;
    }
    if (sentenceIndex != null) {
      _currentSentenceIndex = sentenceIndex.clamp(
        0,
        math.max(0, _sentences.length - 1),
      );
    } else if (hasTiming) {
      final charIndex =
          spoken.originalStartForSpoken(
            timing.activeCharacterIndex(target.inMilliseconds) ?? 0,
          ) +
          _currentLocalStart;
      _currentSentenceIndex = _sentenceIndexForLocal(_currentIndex, charIndex);
    } else if (_audioDuration != null && effective.text.isNotEmpty) {
      final fraction = _audioDuration!.inMilliseconds <= 0
          ? 0.0
          : (target.inMilliseconds / _audioDuration!.inMilliseconds).clamp(
              0.0,
              1.0,
            );
      final local =
          _currentLocalStart + (fraction * effective.text.length).floor();
      _currentSentenceIndex = _sentenceIndexForLocal(_currentIndex, local);
    }
    if (keepPlaying) {
      try {
        await audio.play();
      } catch (_) {}
    }
    if (_disposed) return;
    _setState(
      _state.copyWith(
        status: keepPlaying ? NarrationStatus.playing : NarrationStatus.paused,
        activeRange: range,
        activeRanges: ranges,
        activeWordRange: wordRange,
        duration: _audioDuration,
        position: target,
        sentenceIndex: _currentSentenceIndex,
        sentenceCount: _sentences.length,
        sentenceText: _sentenceTextForIndex(_currentSentenceIndex),
        errorMessage: null,
      ),
    );
  }

  /// Pauses playback. While buffering, cancels the pending synthesis so the
  /// work resumes when [play] is called again.
  Future<void> pause() async {
    if (_disposed || _bookId == null) return;
    _cancelBoundaryPause();
    if (_state.status == NarrationStatus.playing) {
      if (_isSystemSession) {
        _generation++;
        _systemTransitioning = true;
        final length = _state.currentSegment?.text.length ?? 0;
        _systemResumeOffset = _systemLastSentenceLocal.clamp(0, length);
        try {
          await systemSpeech?.stop();
        } catch (_) {}
        _audioLoaded = false;
        _setState(_state.copyWith(status: NarrationStatus.paused));
        return;
      }
      try {
        await audio.pause();
      } catch (_) {}
      _setState(_state.copyWith(status: NarrationStatus.paused));
    } else if (_state.status == NarrationStatus.buffering) {
      _generation++;
      _cancelQueued();
      if (_isSystemSession) {
        _systemTransitioning = true;
        try {
          await systemSpeech?.stop();
        } catch (_) {}
        final length = _state.currentSegment?.text.length ?? 0;
        _systemResumeOffset = _systemLastSentenceLocal.clamp(0, length);
      }
      _audioLoaded = false;
      _setState(_state.copyWith(status: NarrationStatus.paused));
    }
  }

  /// Resumes paused playback or retries a failed current segment.
  Future<void> play() async {
    if (_disposed || _bookId == null) return;
    final status = _state.status;
    if (status == NarrationStatus.playing ||
        status == NarrationStatus.buffering) {
      return;
    }
    if (status == NarrationStatus.paused && _audioLoaded && !_isSystemSession) {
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
      _setState(
        _state.copyWith(status: NarrationStatus.playing, errorMessage: null),
      );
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

  Future<void> nextSentence() async {
    if (_bookId == null || _sentences.isEmpty) return;
    if (_currentSentenceIndex + 1 >= _sentences.length) return;
    await jumpToSentence(_currentSentenceIndex + 1);
  }

  Future<void> previousSentence() async {
    if (_bookId == null || _sentences.isEmpty) return;
    if (_currentSentenceIndex <= 0) return;
    await jumpToSentence(_currentSentenceIndex - 1);
  }

  Future<void> jumpToSentence(int targetIndex) async {
    if (_disposed || _bookId == null || _sentences.isEmpty) return;
    if (_state.status == NarrationStatus.idle) return;
    _cancelBoundaryPause();
    final clamped = targetIndex.clamp(0, _sentences.length - 1);
    final target = _sentences[clamped];
    if (!_state.isPlaying) {
      await _parkAtSentence(clamped);
      return;
    }
    if (!_isSystemSession &&
        target.segmentIndex == _currentIndex &&
        _audioLoaded) {
      final position = _positionForLocalOffset(target.localStart);
      if (position != null) {
        await _seekAudioTo(
          position,
          keepPlaying: true,
          sentenceIndex: target.index,
        );
        return;
      }
    }
    _generation++;
    _cancelQueued();
    _prefetchScheduled.clear();
    _currentIndex = target.segmentIndex;
    _currentLocalStart = target.localStart;
    _currentSentenceIndex = target.index;
    _currentTiming = null;
    _currentSpoken = null;
    _audioLoaded = false;
    _audioDuration = null;
    _position = Duration.zero;
    if (_isSystemSession) {
      _systemSpeakBase = target.localStart;
      _systemLastSentenceLocal = target.localStart;
      _systemResumeOffset = target.localStart;
      _systemTransitioning = true;
    }
    try {
      if (_isSystemSession) {
        await systemSpeech?.stop();
      } else {
        await audio.stop();
      }
    } catch (_) {}
    if (_disposed) return;
    await _playCurrent();
  }

  /// Seeks within the active segment (cached audio) or deterministically maps
  /// the requested elapsed time to the nearest sentence for device speech.
  Future<void> seekTo(Duration position) async {
    if (_disposed || _bookId == null || _state.status == NarrationStatus.idle) {
      return;
    }
    _cancelBoundaryPause();
    if (!_isSystemSession && _audioLoaded && _audioDuration != null) {
      await _seekAudioTo(position, keepPlaying: _state.isPlaying);
      return;
    }
    final effective = _activeSegmentView();
    final estimated = _effectiveSegmentDuration(effective);
    final fraction = estimated.inMilliseconds <= 0
        ? 0.0
        : (position.inMilliseconds / estimated.inMilliseconds).clamp(0.0, 1.0);
    final local =
        _currentLocalStart +
        (fraction * effective.text.length).round().clamp(
          0,
          effective.text.length,
        );
    final sentenceIndex = _sentenceIndexForLocal(_currentIndex, local);
    if (_state.status == NarrationStatus.paused) {
      await _parkAtSentence(sentenceIndex);
      return;
    }
    if (_state.isPlaying) {
      if (sentenceIndex == _currentSentenceIndex) {
        if (_isSystemSession) {
          _restartSystemAtSentence(sentenceIndex);
        } else {
          await _restartAudioSentence(sentenceIndex);
        }
      } else {
        await jumpToSentence(sentenceIndex);
      }
    }
  }

  Future<void> setSleepTimer(SleepTimerMode mode) async {
    if (_disposed) return;
    _cancelSleepTimer();
    _sleepTimer = mode;
    if (mode != SleepTimerMode.off) {
      _setState(_state.copyWith(sleepTimer: mode));
    } else {
      _setState(_state.copyWith(sleepTimer: SleepTimerMode.off));
    }
    final duration = mode.duration;
    if (duration != null) {
      _sleepTimerHandle = _timerFactory(duration, () {
        unawaited(_onSleepTimerElapsed());
      });
    }
  }

  Future<void> _onSleepTimerElapsed() async {
    if (_disposed) return;
    _sleepTimerHandle = null;
    if (_sleepTimer == SleepTimerMode.off) return;
    _sleepTimer = SleepTimerMode.off;
    if (_state.hasActiveSession && _state.isPlaying) {
      await pause();
    }
    if (!_disposed) {
      _setState(_state.copyWith(sleepTimer: SleepTimerMode.off));
    }
  }

  void _cancelSleepTimer() {
    _sleepTimerHandle?.cancel();
    _sleepTimerHandle = null;
  }

  void _disarmSleepTimer() {
    _cancelSleepTimer();
    _sleepTimer = SleepTimerMode.off;
  }

  Future<void> setRepeatMode(NarrationRepeatMode mode) async {
    if (_disposed) return;
    _repeatMode = mode;
    _setState(_state.copyWith(repeatMode: mode));
  }

  Future<void> _jumpToIndex(int index) async {
    if (_bookId == null) return;
    _generation++;
    _cancelBoundaryPause();
    _cancelQueued();
    _prefetchScheduled.clear();
    _currentIndex = index.clamp(0, _segments.length - 1);
    _currentLocalStart = 0;
    _currentSentenceIndex = _firstSentenceIndexForSegment(_currentIndex);
    _currentTiming = null;
    _currentSpoken = null;
    _audioLoaded = false;
    _audioDuration = null;
    _position = Duration.zero;
    _systemResumeOffset = 0;
    _systemSpeakBase = 0;
    if (_isSystemSession) {
      _systemLastSentenceLocal = 0;
      _systemTransitioning = true;
    }
    try {
      if (_isSystemSession) {
        await systemSpeech?.stop();
      } else {
        await audio.pause();
      }
    } catch (_) {}
    if (_state.status == NarrationStatus.idle) {
      _systemTransitioning = false;
      return;
    }
    await _playCurrent();
  }

  Future<void> setSpeed(double speed) async {
    final snapped = TtsSettings.snapSpeed(speed, providerId: _providerId ?? '');
    _speed = snapped;
    _setState(_state.copyWith(speed: snapped));
    if (_isSystemSession) {
      if (_state.status == NarrationStatus.playing) {
        final length = _state.currentSegment?.text.length ?? 0;
        _generation++;
        _cancelBoundaryPause();
        _systemTransitioning = true;
        _systemResumeOffset = _systemLastSentenceLocal.clamp(0, length);
        try {
          await systemSpeech?.stop();
        } catch (_) {}
        _audioLoaded = false;
        if (!_disposed && _bookId != null) {
          unawaited(_playCurrent());
        }
      } else {
        try {
          await systemSpeech?.setSpeed(snapped);
        } catch (_) {}
      }
    } else if (_audioLoaded) {
      try {
        await audio.setSpeed(snapped);
      } catch (_) {}
    }
    try {
      await onSpeedChanged?.call(snapped);
    } catch (_) {}
  }

  /// Switches the active session to on-device / browser speech and resumes the
  /// current segment. Used by the inline "Use device voice" error fallback;
  /// callers persist the provider preference separately.
  Future<void> switchToSystemVoice() async {
    if (_disposed || _bookId == null || _segments.isEmpty) return;
    final backend = systemSpeech;
    if (backend == null) {
      _setState(
        _state.copyWith(
          status: NarrationStatus.error,
          errorMessage:
              'Device speech is not available on this device. Check the '
              'speech engine and voice data, or choose another voice in '
              'Settings → Speech.',
        ),
      );
      return;
    }
    bool available;
    try {
      available = await backend.isAvailable();
    } catch (_) {
      available = false;
    }
    if (_disposed) return;
    if (!available) {
      _setState(
        _state.copyWith(
          status: NarrationStatus.error,
          errorMessage:
              'Device speech is not available on this device. Check the '
              'speech engine and voice data, or choose another voice in '
              'Settings → Speech.',
        ),
      );
      return;
    }
    _generation++;
    _cancelBoundaryPause();
    _cancelQueued();
    _prefetchScheduled.clear();
    try {
      await audio.stop();
    } catch (_) {}
    try {
      await backend.stop();
    } catch (_) {}
    if (_disposed) return;
    _providerId = kSystemTtsProviderId;
    _model = const TtsModel(id: 'system', name: 'Device speech');
    _voice = null;
    _apiKey = null;
    _currentTiming = null;
    _currentSpoken = null;
    _voiceCast = VoiceCastPlan.build(
      segments: _segments,
      mode: VoiceCastMode.off,
      primary: null,
      secondary: null,
    );
    _audioLoaded = false;
    _audioDuration = null;
    _position = Duration.zero;
    _systemTransitioning = false;
    final sentence = currentSentence;
    if (sentence != null) {
      _currentIndex = sentence.segmentIndex.clamp(0, _segments.length - 1);
      _currentLocalStart = sentence.localStart;
      _currentSentenceIndex = sentence.index;
    } else {
      _currentIndex = _currentIndex.clamp(0, _segments.length - 1);
      _currentLocalStart = 0;
      _currentSentenceIndex = _firstSentenceIndexForSegment(_currentIndex);
    }
    _systemSpeakBase = _currentLocalStart;
    _systemLastSentenceLocal = _currentLocalStart;
    _systemResumeOffset = _currentLocalStart;
    final index = _currentIndex;
    final segment = _segments[index];
    _setState(
      _state.copyWith(
        status: NarrationStatus.buffering,
        providerId: kSystemTtsProviderId,
        modelId: 'system',
        modelName: 'Device speech',
        voiceId: null,
        voiceName: null,
        speakingVoiceLabel: null,
        currentSegment: segment,
        segmentIndex: index,
        segmentCount: _segments.length,
        sentenceIndex: _currentSentenceIndex,
        sentenceCount: _sentences.length,
        sentenceText: _sentenceTextForIndex(_currentSentenceIndex),
        activeRange: _initialRangeFor(segment, _currentLocalStart),
        activeRanges: _initialRangesFor(segment, _currentLocalStart),
        activeWordRange: null,
        duration: null,
        position: Duration.zero,
        errorMessage: null,
        completed: false,
      ),
    );
    await _playCurrent();
  }

  /// Stops playback and clears the active session (including the in-memory
  /// API key). Used by Stop controls and Android media-service stop.
  Future<void> stop() async {
    _generation++;
    _cancelBoundaryPause();
    _cancelQueued();
    _cancelSleepTimer();
    _sleepTimer = SleepTimerMode.off;
    _repeatMode = NarrationRepeatMode.off;
    try {
      if (_isSystemSession) {
        await systemSpeech?.stop();
      } else {
        await audio.stop();
      }
    } catch (_) {}
    _apiKey = null;
    _segments = [];
    _sentences = const [];
    _sentencePrefixChars = const [];
    _segmentPrefixChars = const [];
    _segmentTotalChars = const [];
    _totalSentenceChars = 0;
    _bookId = null;
    _providerId = null;
    _model = null;
    _voice = null;
    _voiceCast = null;
    _currentIndex = -1;
    _currentLocalStart = 0;
    _currentSentenceIndex = 0;
    _currentTiming = null;
    _currentSpoken = null;
    _audioLoaded = false;
    _audioDuration = null;
    _position = Duration.zero;
    _prefetchScheduled.clear();
    _systemSpeakBase = 0;
    _systemLastSentenceLocal = 0;
    _systemResumeOffset = 0;
    _systemTransitioning = false;
    _systemSentenceMode = false;
    _setState(const NarrationState());
  }

  void _onPosition(Duration position) {
    if (_disposed ||
        _isSystemSession ||
        _state.status != NarrationStatus.playing) {
      return;
    }
    if (_segments.isEmpty) return;
    final timing = _currentTiming;
    final effective = _activeSegmentView();
    final hasTiming = timing != null && timing.isValid;
    final spoken = _currentSpoken ?? PronouncedText.identity(effective.text);
    final ms = position.inMilliseconds;
    if (position != _position) _position = position;
    var nextSentenceIndex = _currentSentenceIndex;
    if (hasTiming) {
      final charIndex =
          spoken.originalStartForSpoken(
            timing.activeCharacterIndex(ms) ?? 0,
          ) +
          _currentLocalStart;
      nextSentenceIndex = _sentenceIndexForLocal(_currentIndex, charIndex);
    } else if (_audioDuration != null &&
        _audioDuration!.inMilliseconds > 0 &&
        effective.text.isNotEmpty) {
      final fraction = (ms / _audioDuration!.inMilliseconds).clamp(0.0, 1.0);
      final local =
          _currentLocalStart +
          (fraction * effective.text.length).floor().clamp(
            0,
            effective.text.length - 1,
          );
      nextSentenceIndex = _sentenceIndexForLocal(_currentIndex, local);
    }
    var crossedSentence = false;
    if (nextSentenceIndex > _currentSentenceIndex &&
        _currentSentenceIndex < _sentences.length) {
      final oldIndex = _currentSentenceIndex;
      final oldSentence = _sentences[oldIndex];
      final newSentence = _sentences[nextSentenceIndex];
      if (_sleepTimer == SleepTimerMode.endOfSentence) {
        _disarmSleepTimer();
        unawaited(_parkAtSentence(nextSentenceIndex));
        return;
      }
      if (_repeatMode == NarrationRepeatMode.sentence) {
        unawaited(_restartAudioSentence(oldIndex));
        return;
      }
      if (_repeatMode == NarrationRepeatMode.paragraph &&
          oldSentence.paragraphId != newSentence.paragraphId) {
        unawaited(_restartAudioSentence(_firstSentenceOfParagraph(oldIndex)));
        return;
      }
      _currentSentenceIndex = nextSentenceIndex;
      crossedSentence = true;
    } else if (nextSentenceIndex < _currentSentenceIndex) {
      _currentSentenceIndex = nextSentenceIndex;
    }
    var range = _state.activeRange;
    var ranges = _state.activeRanges;
    NarrationRange? wordRange;
    if (hasTiming) {
      final resolved = _resolveTimingHighlight(
        positionMs: ms,
        effective: effective,
        timing: timing,
        spoken: spoken,
        fallbackRange: _state.activeRange,
        fallbackRanges: _state.activeRanges,
      );
      range = resolved.range;
      ranges = resolved.ranges;
      wordRange = resolved.wordRange;
    }
    if (crossedSentence &&
        _pauseMode.duration > Duration.zero &&
        !_boundaryPauseSuspended &&
        _boundaryPauseTimer == null) {
      _triggerAudioBoundaryPause();
    }
    final rangesChanged =
        ranges.length != _state.activeRanges.length ||
        (ranges.isNotEmpty &&
            (ranges.first != _state.activeRanges.first ||
                ranges.last != _state.activeRanges.last));
    final sentenceText = _sentenceTextForIndex(_currentSentenceIndex);
    if (position != _state.position ||
        (range != null && (range != _state.activeRange || rangesChanged)) ||
        wordRange != _state.activeWordRange ||
        _currentSentenceIndex != _state.sentenceIndex ||
        sentenceText != _state.sentenceText ||
        _audioDuration != _state.duration) {
      _setState(
        _state.copyWith(
          activeRange: range,
          activeRanges: ranges,
          activeWordRange: wordRange,
          duration: _audioDuration,
          position: position,
          sentenceIndex: _currentSentenceIndex,
          sentenceCount: _sentences.length,
          sentenceText: sentenceText,
        ),
      );
    }
  }

  void _cancelBoundaryPause() {
    _boundaryPauseTimer?.cancel();
    _boundaryPauseTimer = null;
    _boundaryPauseToken++;
    _boundaryPauseSuspended = false;
  }

  /// Pauses cloud audio briefly when playback crosses a sentence boundary.
  /// Playback-time silence keeps the baked audio and its cache key unchanged;
  /// manual pause/seek/stop cancels the timer so transport stays authoritative.
  void _triggerAudioBoundaryPause() {
    if (_pauseMode.duration <= Duration.zero || _isSystemSession) return;
    if (_boundaryPauseTimer != null || _boundaryPauseSuspended) return;
    final generation = _generation;
    final token = ++_boundaryPauseToken;
    _boundaryPauseSuspended = true;
    unawaited(audio.pause().catchError((Object _) {}));
    _boundaryPauseTimer = _timerFactory(_pauseMode.duration, () {
      _boundaryPauseTimer = null;
      if (_disposed ||
          generation != _generation ||
          token != _boundaryPauseToken) {
        return;
      }
      _boundaryPauseSuspended = false;
      if (_state.status != NarrationStatus.playing || !_audioLoaded) return;
      unawaited(audio.play().catchError((Object _) {}));
    });
  }

  /// Schedules the next segment/sentence utterance after the configured pause
  /// at a paragraph/segment boundary. Off (0 ms) calls [advance] immediately.
  void _scheduleAdvanceAfterPause(int generation, VoidCallback advance) {
    if (_disposed) return;
    if (_pauseMode.duration <= Duration.zero) {
      advance();
      return;
    }
    final token = ++_boundaryPauseToken;
    _boundaryPauseTimer = _timerFactory(_pauseMode.duration, () {
      _boundaryPauseTimer = null;
      if (_disposed ||
          generation != _generation ||
          token != _boundaryPauseToken) {
        return;
      }
      if (_state.status != NarrationStatus.playing) return;
      advance();
    });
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

  NarrationRange? _wordRangeAt(TtsSegment effective, int originalLocal) {
    final bounds = wordBoundsAt(effective.text, originalLocal);
    if (bounds == null) return null;
    final ranges = _rangesForSegment(effective, bounds.start, bounds.end);
    if (ranges.isEmpty) return null;
    return NarrationRange(
      paragraphId: effective.paragraphId,
      startOffset: ranges.first.startOffset,
      endOffset: ranges.last.endOffset,
    );
  }

  ({NarrationRange range, List<NarrationRange> ranges, NarrationRange? wordRange})
  _resolveTimingHighlight({
    required int positionMs,
    required TtsSegment effective,
    required CharacterTiming? timing,
    required PronouncedText spoken,
    NarrationRange? fallbackRange,
    List<NarrationRange>? fallbackRanges,
  }) {
    List<NarrationRange> fallback() {
      if (fallbackRanges != null && fallbackRanges.isNotEmpty) {
        return fallbackRanges;
      }
      return _wholeSegmentRanges(effective);
    }

    ({NarrationRange range, List<NarrationRange> ranges, NarrationRange? wordRange})
    degraded() {
      final ranges = fallback();
      final range =
          fallbackRange ??
          NarrationRange(
            paragraphId: effective.paragraphId,
            startOffset: ranges.first.startOffset,
            endOffset: ranges.last.endOffset,
          );
      return (range: range, ranges: ranges, wordRange: null);
    }

    if (timing == null || !timing.isValid || effective.text.isEmpty) {
      return degraded();
    }
    final index = timing.activeCharacterIndex(positionMs);
    if (index == null) return degraded();
    var local = spoken
        .originalStartForSpoken(index)
        .clamp(0, effective.text.length - 1);
    final text = effective.text;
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
    final segRanges = _rangesForSegment(effective, bounds.start, bounds.end);
    if (segRanges.isEmpty) return degraded();
    final range = NarrationRange(
      paragraphId: effective.paragraphId,
      startOffset: segRanges.first.startOffset,
      endOffset: segRanges.last.endOffset,
    );
    return (
      range: range,
      ranges: segRanges,
      wordRange: _wordRangeAt(effective, local),
    );
  }

  static ({int start, int end}) _sentenceBoundsAt(String text, int charIndex) =>
      sentenceBoundsAt(text, charIndex);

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
    _cancelBoundaryPause();
    _cancelQueued();
    _cancelSleepTimer();
    _apiKey = null;
    await _positionSub?.cancel();
    await _completedSub?.cancel();
    await _systemCompletedSub?.cancel();
    await _systemBoundarySub?.cancel();
    await _systemErrorSub?.cancel();
    try {
      await systemSpeech?.stop();
    } catch (_) {}
    try {
      await audio.dispose();
    } catch (_) {}
    try {
      await systemSpeech?.dispose();
    } catch (_) {}
    await _stateController.close();
    _stateNotifier.dispose();
  }
}
