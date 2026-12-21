import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../features/tts/narration_engine.dart';
import '../features/tts/tts_providers.dart';

/// Single app-wide polite live region that announces narration state changes
/// (playing, paused, buffering, stopped, error) without repeating every
/// sentence update. Mounted once in [MaterialApp.builder] so reader, library
/// shell, and Clear desk all share one announcement source.
class NarrationStatusAnnouncer extends ConsumerStatefulWidget {
  const NarrationStatusAnnouncer({super.key});

  @override
  ConsumerState<NarrationStatusAnnouncer> createState() =>
      _NarrationStatusAnnouncerState();
}

class _NarrationStatusAnnouncerState
    extends ConsumerState<NarrationStatusAnnouncer> {
  NarrationEngine? _engine;
  NarrationStatus _lastStatus = NarrationStatus.idle;
  String? _lastBookId;
  String _announcement = '';

  @override
  void initState() {
    super.initState();
    final engine = ref.read(narrationEngineProvider);
    _engine = engine;
    _lastStatus = engine.state.status;
    _lastBookId = engine.state.bookId;
    engine.stateListenable.addListener(_onStateChanged);
  }

  @override
  void dispose() {
    _engine?.stateListenable.removeListener(_onStateChanged);
    super.dispose();
  }

  void _onStateChanged() {
    final engine = _engine;
    if (engine == null || !mounted) return;
    final state = engine.state;
    final previousStatus = _lastStatus;
    final previousBookId = _lastBookId;
    _lastStatus = state.status;
    _lastBookId = state.bookId;

    String? next;
    if (!state.hasActiveSession) {
      if (previousBookId != null || previousStatus != NarrationStatus.idle) {
        next = 'Narration stopped';
      }
    } else if (state.status == NarrationStatus.error) {
      final message = state.errorMessage?.trim();
      next = message == null || message.isEmpty
          ? 'Narration error'
          : 'Narration error: $message';
    } else if (state.status == NarrationStatus.buffering) {
      if (previousStatus != NarrationStatus.buffering) {
        next = 'Preparing narration';
      }
    } else if (state.status == NarrationStatus.playing) {
      if (previousStatus != NarrationStatus.playing) {
        final count = state.sentenceCount;
        final index = count > 0
            ? state.sentenceIndex.clamp(0, count - 1) + 1
            : null;
        next = index == null
            ? 'Narration playing'
            : 'Narration playing, sentence $index of $count';
      }
    } else if (state.status == NarrationStatus.paused) {
      if (previousStatus != NarrationStatus.paused) {
        next = 'Narration paused';
      }
    }
    if (next != null && next != _announcement) {
      setState(() => _announcement = next!);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Semantics(
      container: true,
      liveRegion: true,
      label: _announcement,
      child: const SizedBox(width: 1, height: 1),
    );
  }
}
