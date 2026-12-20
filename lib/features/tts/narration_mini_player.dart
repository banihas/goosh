import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../config/platform_info.dart';
import '../../data/data_providers.dart';
import '../../ui/theme.dart';
import 'narration_engine.dart';
import 'tts_providers.dart';
import 'tts_settings.dart';
import 'voice_source.dart';

/// Compact narration surface shown at the bottom of the reader and in the
/// library shell while a session is active. Controls: previous/play/next,
/// source chip ("Device voice · offline", "Chrome · online", etc.), human
/// chapter/paragraph subtitle, speed menu, buffering bar, and inline Retry +
/// "Use device voice" recovery.
class NarrationMiniPlayer extends ConsumerWidget {
  const NarrationMiniPlayer({super.key, this.compact = false, this.palette});

  final bool compact;
  final ReaderPalette? palette;

  Future<void> _openSourceInfo(
    BuildContext context,
    String label,
    String explanation,
  ) {
    return showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(label),
        content: Text(explanation),
        actions: [
          FilledButton(
            key: const Key('voice-source-info-close'),
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('Close'),
          ),
        ],
      ),
    );
  }

  Future<void> _useDeviceVoice(WidgetRef ref, NarrationState state) async {
    final repository = ref.read(bookRepositoryProvider);
    try {
      final row = await repository.getSettings();
      final prefs = TtsSettings.decode(row.ttsJson);
      await repository.saveTtsSettingsJson(
        prefs
            .copyWith(
              providerId: kSystemTtsProviderId,
              modelId: '',
              voiceId: '',
            )
            .encode(),
      );
    } catch (_) {
      // The in-place session switch below still works if persistence fails.
    }
    final engine = ref.read(narrationEngineProvider);
    if (state.bookId == engine.state.bookId && engine.state.hasActiveSession) {
      await engine.switchToSystemVoice();
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final engine = ref.watch(narrationEngineProvider);
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final background = palette?.surface ?? theme.colorScheme.surface;
    final ink = palette?.ink ?? theme.colorScheme.onSurface;
    final muted = palette?.mutedInk ?? tokens.mutedText;
    final accent = palette?.accent ?? tokens.accentText;
    final divider = palette?.divider ?? tokens.hairline;
    final target = PageVoiceTargets.min(context);

    return ValueListenableBuilder<NarrationState>(
      valueListenable: engine.stateListenable,
      builder: (context, state, _) {
        if (!state.hasActiveSession) return const SizedBox.shrink();
        final playing = state.isPlaying;
        final error = state.status == NarrationStatus.error
            ? state.errorMessage
            : null;
        final providerId = state.providerId;
        final sourceLabel = voiceSourceLabel(providerId);
        final sourceExplanation = voiceSourceExplanation(providerId);
        final offline = providerId == kSystemTtsProviderId && !isWebTarget;
        final canUseDeviceVoice =
            providerId != null && !isSystemTtsProvider(providerId);
        final bufferBar = state.status == NarrationStatus.buffering
            ? LinearProgressIndicator(
                minHeight: 2,
                color: accent,
                backgroundColor: accent.withValues(alpha: 0.14),
              )
            : const SizedBox(height: 2);
        final subtitle = _subtitleFor(state);
        final crossfade = PageVoiceMotion.resolve(
          context,
          PageVoiceMotion.ribbonCrossfade,
        );
        final buttonStyle = IconButton.styleFrom(
          minimumSize: Size(target, target),
          padding: EdgeInsets.zero,
          tapTargetSize: MaterialTapTargetSize.padded,
        );
        return Material(
          key: const Key('narration-mini-player'),
          color: background,
          child: DecoratedBox(
            decoration: BoxDecoration(
              border: Border(top: BorderSide(color: divider)),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                bufferBar,
                Padding(
                  padding: EdgeInsets.symmetric(
                    horizontal: compact ? 8 : 12,
                    vertical: 6,
                  ),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.center,
                    children: [
                      IconButton(
                        key: const Key('mini-previous'),
                        tooltip: 'Previous paragraph',
                        style: buttonStyle,
                        onPressed: engine.previous,
                        icon: Icon(Icons.skip_previous_rounded, color: ink),
                      ),
                      IconButton(
                        key: const Key('mini-play-pause'),
                        tooltip: playing ? 'Pause narration' : 'Play narration',
                        style: buttonStyle,
                        onPressed: () {
                          if (!playing &&
                              isSystemTtsProvider(providerId ?? '')) {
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
                        tooltip: 'Next paragraph',
                        style: buttonStyle,
                        onPressed: engine.next,
                        icon: Icon(Icons.skip_next_rounded, color: ink),
                      ),
                      const SizedBox(width: PageVoiceSpace.xs),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Row(
                              children: [
                                Flexible(
                                  flex: 3,
                                  child: Semantics(
                                    button: true,
                                    label:
                                        'Voice source: $sourceLabel. More info',
                                    onTap: () => _openSourceInfo(
                                      context,
                                      sourceLabel,
                                      sourceExplanation,
                                    ),
                                    excludeSemantics: true,
                                    child: Material(
                                      color: Colors.transparent,
                                      borderRadius: BorderRadius.circular(
                                        PageVoiceRadii.pill,
                                      ),
                                      child: InkWell(
                                        key: const Key('voice-source-chip'),
                                        borderRadius: BorderRadius.circular(
                                          PageVoiceRadii.pill,
                                        ),
                                        onTap: () => _openSourceInfo(
                                          context,
                                          sourceLabel,
                                          sourceExplanation,
                                        ),
                                        child: ConstrainedBox(
                                          constraints: BoxConstraints(
                                            minHeight: target,
                                            minWidth: target,
                                          ),
                                          child: Align(
                                            alignment: AlignmentDirectional
                                                .centerStart,
                                            child: Container(
                                              padding:
                                                  const EdgeInsets.symmetric(
                                                    horizontal: 8,
                                                    vertical: 3,
                                                  ),
                                              decoration: BoxDecoration(
                                                color: offline
                                                    ? (palette?.success ??
                                                              tokens.success)
                                                          .withValues(
                                                            alpha: 0.14,
                                                          )
                                                    : theme
                                                          .colorScheme
                                                          .surfaceContainerHigh,
                                                borderRadius:
                                                    BorderRadius.circular(
                                                      PageVoiceRadii.pill,
                                                    ),
                                              ),
                                              child: Row(
                                                mainAxisSize: MainAxisSize.min,
                                                children: [
                                                  Icon(
                                                    offline
                                                        ? Icons.speaker_rounded
                                                        : Icons.cloud_outlined,
                                                    size: 14,
                                                    color: offline
                                                        ? (palette?.success ??
                                                              tokens.success)
                                                        : muted,
                                                  ),
                                                  const SizedBox(width: 4),
                                                  Flexible(
                                                    child: Text(
                                                      sourceLabel,
                                                      maxLines: 1,
                                                      overflow:
                                                          TextOverflow.ellipsis,
                                                      style: PageVoiceType.ui(
                                                        size: PageVoiceType
                                                            .labelSmall,
                                                        weight: FontWeight.w600,
                                                        color: ink,
                                                      ),
                                                    ),
                                                  ),
                                                  const SizedBox(width: 2),
                                                  Icon(
                                                    Icons.info_outline_rounded,
                                                    size: 14,
                                                    color: muted,
                                                  ),
                                                ],
                                              ),
                                            ),
                                          ),
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                                const SizedBox(width: PageVoiceSpace.sm),
                                Flexible(
                                  flex: 2,
                                  child: Text(
                                    state.voiceModelLabel,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: PageVoiceType.ui(
                                      size: PageVoiceType.labelSmall,
                                      weight: FontWeight.w600,
                                      color: ink,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                            if (error != null) ...[
                              Text(
                                error,
                                maxLines: compact ? 2 : 3,
                                overflow: TextOverflow.ellipsis,
                                style: PageVoiceType.ui(
                                  size: PageVoiceType.labelSmall,
                                  color: theme.colorScheme.error,
                                  height: 1.35,
                                ),
                              ),
                              Wrap(
                                spacing: 2,
                                runSpacing: 2,
                                crossAxisAlignment: WrapCrossAlignment.center,
                                children: [
                                  TextButton(
                                    key: const Key('mini-retry'),
                                    onPressed: () {
                                      if (isSystemTtsProvider(
                                        providerId ?? '',
                                      )) {
                                        ref
                                            .read(systemSpeechBackendProvider)
                                            .unlock();
                                      }
                                      engine.retry();
                                    },
                                    style: TextButton.styleFrom(
                                      minimumSize: Size(48, target),
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 8,
                                      ),
                                    ),
                                    child: const Text('Retry'),
                                  ),
                                  if (canUseDeviceVoice)
                                    TextButton(
                                      key: const Key('mini-use-device-voice'),
                                      onPressed: () =>
                                          _useDeviceVoice(ref, state),
                                      style: TextButton.styleFrom(
                                        minimumSize: Size(48, target),
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 8,
                                        ),
                                      ),
                                      child: const Text('Use device voice'),
                                    ),
                                ],
                              ),
                            ] else
                              _SubtitleCrossfade(
                                text: subtitle,
                                duration: crossfade,
                                maxLines: compact ? 1 : 2,
                                style: PageVoiceType.ui(
                                  size: PageVoiceType.labelSmall,
                                  color: muted,
                                  height: 1.3,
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
                        child: ConstrainedBox(
                          constraints: BoxConstraints(
                            minWidth: target,
                            minHeight: target,
                          ),
                          child: Center(
                            child: Padding(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 8,
                              ),
                              child: Text(
                                _speedLabel(state.speed),
                                style: PageVoiceType.ui(
                                  size: PageVoiceType.label,
                                  weight: FontWeight.w600,
                                  color: ink,
                                ),
                              ),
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
    final chapter = segment.chapterTitle.trim();
    final location = state.segmentCount > 1
        ? 'Paragraph $index of ${state.segmentCount}'
        : '';
    final parts = [
      if (chapter.isNotEmpty) chapter,
      if (location.isNotEmpty) location,
    ];
    return parts.isEmpty ? 'Narration' : parts.join(' · ');
  }

  static String _speedLabel(double speed) {
    final text = speed == speed.roundToDouble()
        ? speed.toStringAsFixed(1)
        : speed.toStringAsFixed(2).replaceFirst(RegExp(r'0$'), '');
    return '${text}x';
  }
}

/// Crossfades sentence/paragraph subtitle changes with a fresh key per change
/// so reducing motion yields an instant cut and rapid changes never create
/// duplicate AnimatedSwitcher keys.
class _SubtitleCrossfade extends StatefulWidget {
  const _SubtitleCrossfade({
    required this.text,
    required this.duration,
    required this.maxLines,
    required this.style,
  });

  final String text;
  final Duration duration;
  final int maxLines;
  final TextStyle style;

  @override
  State<_SubtitleCrossfade> createState() => _SubtitleCrossfadeState();
}

class _SubtitleCrossfadeState extends State<_SubtitleCrossfade> {
  int _generation = 0;
  late String _text = widget.text;

  @override
  void didUpdateWidget(covariant _SubtitleCrossfade oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.text != widget.text) {
      _text = widget.text;
      _generation++;
    }
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedSwitcher(
      duration: widget.duration,
      switchInCurve: Curves.easeOut,
      switchOutCurve: Curves.easeIn,
      child: Text(
        _text,
        key: ValueKey(_generation),
        maxLines: widget.maxLines,
        overflow: TextOverflow.ellipsis,
        style: widget.style,
      ),
    );
  }
}
