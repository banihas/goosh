import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../ui/theme.dart';
import 'narration_engine.dart';
import 'tts_providers.dart';
import 'tts_settings.dart';

/// Compact narration controls shown at the bottom of the reader and in the
/// library shell while playback continues. Controls: play/pause, previous/next
/// segment, speed menu, model/voice label, and a thin buffering indicator.
class NarrationMiniPlayer extends ConsumerWidget {
  const NarrationMiniPlayer({super.key, this.compact = false, this.palette});

  final bool compact;
  final ReaderPalette? palette;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final engine = ref.watch(narrationEngineProvider);
    final theme = Theme.of(context);
    final background = palette?.surface ?? theme.colorScheme.surface;
    final ink = palette?.ink ?? theme.colorScheme.onSurface;
    final muted = palette?.mutedInk ?? theme.colorScheme.onSurface.withValues(alpha: 0.62);
    final accent = palette?.accent ?? theme.colorScheme.primary;
    final divider = palette?.divider ?? theme.dividerColor;

    return ValueListenableBuilder<NarrationState>(
      valueListenable: engine.stateListenable,
      builder: (context, state, _) {
        if (!state.hasActiveSession) return const SizedBox.shrink();
        final playing = state.isPlaying;
        final error = state.status == NarrationStatus.error
            ? state.errorMessage
            : null;
        final bufferBar = state.status == NarrationStatus.buffering
            ? LinearProgressIndicator(
                minHeight: 2,
                color: accent,
                backgroundColor: accent.withValues(alpha: 0.12),
              )
            : const SizedBox(height: 2);
        return Material(
          key: const Key('narration-mini-player'),
          color: background,
          child: DecoratedBox(
            decoration: BoxDecoration(
              border: Border(
                top: BorderSide(color: divider.withValues(alpha: 0.8)),
              ),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                bufferBar,
                Padding(
                  padding: EdgeInsets.symmetric(
                    horizontal: compact ? 8 : 12,
                    vertical: compact ? 4 : 6,
                  ),
                  child: Row(
                    children: [
                      IconButton(
                        key: const Key('mini-previous'),
                        tooltip: 'Previous segment',
                        visualDensity: VisualDensity.compact,
                        onPressed: engine.previous,
                        icon: Icon(Icons.skip_previous_rounded, color: ink),
                      ),
                      IconButton(
                        key: const Key('mini-play-pause'),
                        tooltip: playing ? 'Pause narration' : 'Play narration',
                        visualDensity: VisualDensity.compact,
                        onPressed: () {
                          if (!playing &&
                              isSystemTtsProvider(state.providerId ?? '')) {
                            ref.read(systemSpeechBackendProvider).unlock();
                          }
                          engine.togglePlayPause();
                        },
                        icon: Icon(
                          playing
                              ? Icons.pause_rounded
                              : Icons.play_arrow_rounded,
                          color: accent,
                        ),
                      ),
                      IconButton(
                        key: const Key('mini-next'),
                        tooltip: 'Next segment',
                        visualDensity: VisualDensity.compact,
                        onPressed: engine.next,
                        icon: Icon(Icons.skip_next_rounded, color: ink),
                      ),
                      const SizedBox(width: 4),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              state.voiceModelLabel,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontFamily: 'Inter',
                                fontSize: 12.5,
                                fontWeight: FontWeight.w600,
                                color: ink,
                              ),
                            ),
                            if (error != null)
                              Row(
                                children: [
                                  Expanded(
                                    child: Text(
                                      error,
                                      maxLines: compact ? 1 : 2,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(
                                        fontFamily: 'Inter',
                                        fontSize: 11.5,
                                        color: theme.colorScheme.error,
                                      ),
                                    ),
                                  ),
                                  TextButton(
                                    key: const Key('mini-retry'),
                                    onPressed: () {
                                      if (isSystemTtsProvider(
                                        state.providerId ?? '',
                                      )) {
                                        ref
                                            .read(systemSpeechBackendProvider)
                                            .unlock();
                                      }
                                      engine.retry();
                                    },
                                    style: TextButton.styleFrom(
                                      visualDensity: VisualDensity.compact,
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 8,
                                      ),
                                    ),
                                    child: const Text('Retry'),
                                  ),
                                ],
                              )
                            else
                              Text(
                                _subtitleFor(state),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontFamily: 'Inter',
                                  fontSize: 11.5,
                                  color: muted,
                                ),
                              ),
                          ],
                        ),
                      ),
                      PopupMenuButton<double>(
                        key: const Key('mini-speed-menu'),
                        tooltip: 'Playback speed',
                        initialValue: state.speed,
                        onSelected: engine.setSpeed,
                        itemBuilder: (context) => [
                          for (final option in TtsSettings.speedOptions)
                            PopupMenuItem<double>(
                              value: option,
                              child: Text('${_speedLabel(option)} speed'),
                            ),
                        ],
                        child: Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 8,
                            vertical: 6,
                          ),
                          child: Text(
                            _speedLabel(state.speed),
                            style: TextStyle(
                              fontFamily: 'Inter',
                              fontSize: 12.5,
                              fontWeight: FontWeight.w600,
                              color: ink,
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  static String _subtitleFor(NarrationState state) {
    final segment = state.currentSegment;
    if (segment == null) {
      return state.status == NarrationStatus.buffering
          ? 'Preparing narration…'
          : 'Narration';
    }
    final index = (state.segmentIndex ?? 0) + 1;
    final chapter = segment.chapterTitle.isEmpty
        ? ''
        : '${segment.chapterTitle} · ';
    return '${chapter}Segment $index of ${state.segmentCount}';
  }

  static String _speedLabel(double speed) {
    final text = speed == speed.roundToDouble()
        ? speed.toStringAsFixed(1)
        : speed.toStringAsFixed(2).replaceFirst(RegExp(r'0$'), '');
    return '${text}x';
  }
}
