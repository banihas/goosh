import 'dart:async';
import 'dart:js_interop';
import 'dart:js_interop_unsafe';

import 'package:web/web.dart' as web;

import 'speech_chunking.dart';
import 'system_speech_backend.dart';
import 'tts_models.dart';

SystemSpeechBackend createPlatformSystemSpeechBackend() =>
    WebSystemSpeechBackend();

class WebSystemSpeechBackend implements SystemSpeechBackend {
  final StreamController<void> _completed = StreamController<void>.broadcast();
  final StreamController<SystemSpeechBoundary> _boundary =
      StreamController<SystemSpeechBoundary>.broadcast();
  final StreamController<String> _error = StreamController<String>.broadcast();

  final Map<String, web.SpeechSynthesisVoice> _voicesById = {};
  web.SpeechSynthesisUtterance? _active;
  bool _unlocked = false;
  bool _disposed = false;
  bool _hasRealUtterance = false;
  String _fullText = '';
  String _speakVoiceId = '';
  double _speakSpeed = 1.0;
  double _speakPitch = 1.0;
  List<({int start, int end})> _chunks = const [];

  bool get _apiAvailable {
    try {
      return globalContext.has('speechSynthesis') &&
          globalContext.has('SpeechSynthesisUtterance');
    } catch (_) {
      return false;
    }
  }

  @override
  Future<bool> isAvailable() async => _apiAvailable;

  List<web.SpeechSynthesisVoice> _currentVoices(web.SpeechSynthesis synth) {
    return synth
        .getVoices()
        .toDart
        .whereType<web.SpeechSynthesisVoice>()
        .toList();
  }

  @override
  Future<List<TtsVoice>> voices() async {
    if (!_apiAvailable) return const [];
    final synth = web.window.speechSynthesis;
    try {
      var raw = _currentVoices(synth);
      if (raw.isEmpty) {
        raw = await _waitForVoices(synth);
      }
      final sorted = [...raw]
        ..sort((a, b) {
          if (a.localService != b.localService) {
            return a.localService ? -1 : 1;
          }
          return a.name.compareTo(b.name);
        });
      final result = <TtsVoice>[];
      for (final voice in sorted) {
        final id = _voiceId(voice);
        if (id.isEmpty) continue;
        _voicesById[id] = voice;
        final lang = voice.lang.trim();
        result.add(
          TtsVoice(
            id: id,
            name: _displayVoiceName(voice.name, lang),
          ),
        );
      }
      return result;
    } catch (_) {
      return const [];
    }
  }

  Future<List<web.SpeechSynthesisVoice>> _waitForVoices(
    web.SpeechSynthesis synth,
  ) async {
    final completer = Completer<List<web.SpeechSynthesisVoice>>();
    void finish() {
      if (completer.isCompleted) return;
      completer.complete(_currentVoices(synth));
    }

    late final web.EventListener listener;
    listener = ((web.Event _) {
      if (completer.isCompleted) return;
      if (_currentVoices(synth).isNotEmpty) {
        synth.removeEventListener('voiceschanged', listener);
        finish();
      }
    }).toJS;
    final timer = Timer(const Duration(milliseconds: 1500), () {
      synth.removeEventListener('voiceschanged', listener);
      finish();
    });
    try {
      synth.addEventListener('voiceschanged', listener);
    } catch (_) {}
    // Chromium on some desktop platforms populates its voice list lazily
    // only after a speak() request, and emits voiceschanged at that point.
    // Nudge with an empty, muted utterance only while idle and voice-less.
    try {
      if (_active == null &&
          !synth.speaking &&
          !synth.pending &&
          _currentVoices(synth).isEmpty) {
        final nudge = web.SpeechSynthesisUtterance('');
        nudge.volume = 0;
        nudge.rate = 1;
        synth.speak(nudge);
      }
    } catch (_) {}
    final values = await completer.future;
    timer.cancel();
    return values;
  }

  String _voiceId(web.SpeechSynthesisVoice voice) {
    final uri = voice.voiceURI.trim();
    if (uri.isNotEmpty) return uri;
    return '${voice.name}@${voice.lang}';
  }

  /// Bundled app fonts cover Latin and Latin-1 only. Keep voice names readable
  /// without asking the engine for remote Noto fallback fonts: non-Latin
  /// voice names fall back to their Latin prefix plus the BCP-47 language tag
  /// (for example "Google (ko-KR)"), while the voice id stays unchanged.
  String _displayVoiceName(String rawName, String lang) {
    final latin = StringBuffer();
    for (final rune in rawName.runes) {
      if (rune <= 0xFF) latin.writeCharCode(rune);
    }
    var display = latin.toString().replaceAll(RegExp(r'\s+'), ' ').trim();
    display = display.replaceAll(RegExp(r'[\s|·/–—-]+$'), '').trim();
    if (display.isEmpty) display = 'Voice';
    return lang.isEmpty ? display : '$display ($lang)';
  }

  @override
  Future<void> setSpeed(double speed) async {}

  /// Must be called synchronously from the user's click handler before awaits.
  /// Chrome blocks speechSynthesis.speak outside a user gesture; speaking a
  /// silent utterance on the gesture unlocks later queued utterances.
  @override
  void unlock() {
    if (_disposed || _unlocked || !_apiAvailable) return;
    try {
      final synth = web.window.speechSynthesis;
      if (synth.paused) synth.resume();
      final utterance = web.SpeechSynthesisUtterance('');
      utterance.volume = 0;
      utterance.rate = 1;
      synth.speak(utterance);
      _unlocked = true;
    } catch (_) {
      // If the API rejects the unlock, normal availability/error handling
      // still reports an understandable failure when Play is pressed.
    }
  }

  @override
  Future<void> speak({
    required String text,
    required String voiceId,
    required double speed,
    required String utteranceId,
    double pitch = 1.0,
  }) async {
    if (_disposed || !_apiAvailable) {
      throw StateError('Browser speech synthesis is not available.');
    }
    final synth = web.window.speechSynthesis;
    _fullText = text;
    _speakVoiceId = voiceId;
    _speakSpeed = speed.clamp(0.75, 3.0).toDouble();
    _speakPitch = pitch.clamp(0.5, 2.0).toDouble();
    _chunks = splitSpeechUtterances(text);
    if (_active != null) {
      synth.cancel();
    }
    if (_chunks.isEmpty) {
      _active = null;
      if (!_completed.isClosed) _completed.add(null);
      return;
    }
    _speakChunk(0);
  }

  /// Speaks one short chunk at a time and chains the next chunk on completion.
  /// Chrome silently stalls on long utterances (~15 s), so chunking at
  /// sentence/word boundaries keeps long paragraphs reliable while boundary
  /// and completion events stay relative to the full segment text.
  void _speakChunk(int index) {
    if (_disposed || !_apiAvailable) return;
    final synth = web.window.speechSynthesis;
    final chunk = _chunks[index];
    final text = _fullText.substring(chunk.start, chunk.end);
    final utterance = web.SpeechSynthesisUtterance(text);
    utterance.rate = _speakSpeed;
    utterance.pitch = _speakPitch;
    utterance.volume = 1;
    final selected = _resolveVoice(synth, _speakVoiceId);
    if (selected != null) {
      utterance.voice = selected;
      final lang = selected.lang.trim();
      if (lang.isNotEmpty) utterance.lang = lang;
    }
    _active = utterance;
    _hasRealUtterance = true;
    utterance.onboundary = ((web.Event event) {
      if (!identical(_active, utterance) || _disposed) return;
      final boundary = event as web.SpeechSynthesisEvent;
      final start = (chunk.start + boundary.charIndex).clamp(
        0,
        _fullText.length,
      );
      final length = boundary.charLength > 0 ? boundary.charLength : 1;
      final end = (start + length).clamp(start, _fullText.length);
      if (!_boundary.isClosed) {
        _boundary.add(SystemSpeechBoundary(start: start, end: end));
      }
    }).toJS;
    utterance.onend = ((web.Event _) {
      if (!identical(_active, utterance) || _disposed) return;
      if (index + 1 < _chunks.length) {
        _active = null;
        _speakChunk(index + 1);
        return;
      }
      _active = null;
      if (!_completed.isClosed) _completed.add(null);
    }).toJS;
    utterance.onerror = ((web.Event event) {
      if (!identical(_active, utterance) || _disposed) return;
      _active = null;
      String code = 'unknown';
      try {
        code = (event as web.SpeechSynthesisErrorEvent).error;
      } catch (_) {}
      if (code == 'interrupted' || code == 'canceled') return;
      if (!_error.isClosed) {
        _error.add(_describeError(code));
      }
    }).toJS;
    try {
      synth.speak(utterance);
    } catch (error) {
      if (identical(_active, utterance)) _active = null;
      throw StateError('Could not start browser speech: $error');
    }
  }

  web.SpeechSynthesisVoice? _resolveVoice(
    web.SpeechSynthesis synth,
    String voiceId,
  ) {
    if (voiceId.isEmpty) return null;
    final cached = _voicesById[voiceId];
    if (cached != null) return cached;
    for (final voice in _currentVoices(synth)) {
      if (_voiceId(voice) == voiceId) {
        _voicesById[voiceId] = voice;
        return voice;
      }
    }
    return null;
  }

  String _describeError(String code) {
    switch (code) {
      case 'not-allowed':
      case 'not-allowed-error':
        return 'Browser speech was blocked. Press Play again to allow audio.';
      case 'synthesis-unavailable':
        return 'Browser speech synthesis is not available.';
      case 'language-unavailable':
        return 'The selected voice language is not available.';
      case 'voice-unavailable':
        return 'The selected voice is not available.';
      case 'text-too-long':
        return 'This passage is too long for browser speech.';
      case 'synthesis-failed':
        return 'Browser speech synthesis failed.';
      default:
        return 'Browser speech could not read this passage.';
    }
  }

  @override
  Future<void> stop() async {
    _active = null;
    _chunks = const [];
    if (_disposed) return;
    if (!_apiAvailable) return;
    try {
      final synth = web.window.speechSynthesis;
      // Do not cancel a pending silent unlock utterance before the first real
      // utterance is queued on the same user gesture.
      if (_hasRealUtterance || synth.speaking) {
        synth.cancel();
      }
      if (synth.paused) synth.resume();
      _hasRealUtterance = false;
    } catch (_) {}
  }

  @override
  Future<void> pause() => stop();

  @override
  Future<void> dispose() async {
    if (_disposed) return;
    await stop();
    _disposed = true;
    await _completed.close();
    await _boundary.close();
    await _error.close();
  }

  @override
  Stream<void> get completed => _completed.stream;

  @override
  Stream<SystemSpeechBoundary> get boundary => _boundary.stream;

  @override
  Stream<String> get error => _error.stream;
}
