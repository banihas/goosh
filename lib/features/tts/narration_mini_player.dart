import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../config/platform_info.dart';
import '../../data/data_providers.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'narration_crossfade.dart';
import 'narration_engine.dart';
import 'narration_time.dart';
import 'narration_timeline.dart';
import 'tts_providers.dart';
import 'tts_settings.dart';
import 'voice_source.dart';

/// Narrator transport shared by the reader and the library shell. Absorbs the
/// former mini-player: primary play/pause and sentence steps, stop, sentence
/// timeline/scrubber with ticks and keyboard/slider semantics, elapsed and
/// remaining time, current sentence excerpt, human chapter/paragraph wording,
/// speed (cloud up to 2x, device voice up to 3x), voice-source chip, sleep
/// timer, repeat, and inline error recovery.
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
      barrierLabel: 'Close voice source information',
      animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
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
    final success = palette?.success ?? tokens.success;
    final focusColor = palette?.accent ?? tokens.accentText;
    final target = PageVoiceTargets.min(context);
    final dense = compact || MediaQuery.textScalerOf(context).scale(1.0) > 1.4;
    final rtl = Directionality.of(context) == TextDirection.rtl;

    return ValueListenableBuilder<NarrationState>(
      valueListenable: engine.stateListenable,
      builder: (context, state, _) {
        if (!state.hasActiveSession) return const SizedBox.shrink();
        final playing = state.isPlaying;
        final buffering = state.status == NarrationStatus.buffering;
        final error = state.status == NarrationStatus.error
            ? state.errorMessage
            : null;
        final providerId = state.providerId;
        final sourceLabel = voiceSourceLabel(providerId);
        final sourceExplanation = voiceSourceExplanation(providerId);
        final offline = providerId == kSystemTtsProviderId && !isWebTarget;
        final chipFill = offline
            ? success.withValues(alpha: 0.14)
            : (palette?.background ?? theme.colorScheme.surfaceContainerHigh);
        final canUseDeviceVoice =
            providerId != null && !isSystemTtsProvider(providerId);
        final subtitle = _subtitleFor(state);
        final excerptSource = state.sentenceText?.trim();
        final excerpt = (excerptSource != null && excerptSource.isNotEmpty)
            ? excerptSource
            : (state.currentSegment?.text.trim() ?? 'Narration');
        final crossfade = PageVoiceMotion.resolve(
          context,
          PageVoiceMotion.ribbonCrossfade,
        );
        final total = engine.estimatedTotalDuration;
        var elapsed = engine.estimatedElapsed;
        if (elapsed > total && total > Duration.zero) elapsed = total;
        final remaining = total - elapsed;
        final sentenceCount = state.sentenceCount > 0
            ? state.sentenceCount
            : engine.sentences.length;
        final sentenceIndex = sentenceCount > 0
            ? state.sentenceIndex.clamp(0, sentenceCount - 1)
            : 0;
        final speedOptions = TtsSettings.speedOptionsFor(providerId);
        final buttonStyle = IconButton.styleFrom(
          minimumSize: Size(target, target),
          padding: EdgeInsets.zero,
          tapTargetSize: MaterialTapTargetSize.padded,
        );
        final activeSleep = state.sleepTimer != SleepTimerMode.off;
        final activeRepeat = state.repeatMode != NarrationRepeatMode.off;
        final sleepShort = _sleepShortLabel(state.sleepTimer);
        final timeTextStyle = PageVoiceType.ui(
          size: PageVoiceType.labelSmall,
          weight: FontWeight.w600,
          color: muted,
        );
        final menuTextStyle = PageVoiceType.ui(
          size: PageVoiceType.body,
          color: ink,
        );

        Widget labelledIconButton({
          required Key key,
          required String label,
          required VoidCallback onPressed,
          required IconData icon,
          required Color color,
          bool mirrorInRtl = false,
        }) {
          final iconWidget = Icon(icon, color: color);
          return PageVoiceIconButton(
            buttonKey: key,
            label: label,
            style: buttonStyle,
            focusRingColor: focusColor,
            onPressed: onPressed,
            icon: mirrorInRtl && rtl
                ? Transform.flip(flipX: true, child: iconWidget)
                : iconWidget,
          );
        }

        final chip = MergeSemantics(
          child: Semantics(
            button: true,
            label: 'Voice source: $sourceLabel. More info',
            onTap: () =>
                _openSourceInfo(context, sourceLabel, sourceExplanation),
            child: PageVoiceFocusRing(
              color: focusColor,
              borderRadius: PageVoiceRadii.pill,
              child: Material(
                color: Colors.transparent,
                borderRadius: BorderRadius.circular(PageVoiceRadii.pill),
                child: InkWell(
                  key: const Key('voice-source-chip'),
                  excludeFromSemantics: true,
                  borderRadius: BorderRadius.circular(PageVoiceRadii.pill),
                  onTap: () =>
                      _openSourceInfo(context, sourceLabel, sourceExplanation),
                  child: ExcludeSemantics(
                    child: ConstrainedBox(
                      constraints: BoxConstraints(
                        minHeight: target,
                        minWidth: target,
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 8,
                              vertical: 3,
                            ),
                            decoration: BoxDecoration(
                              color: chipFill,
                              border: palette != null && !offline
                                  ? Border.all(color: divider)
                                  : null,
                              borderRadius: BorderRadius.circular(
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
                                  color: offline ? success : muted,
                                ),
                                const SizedBox(width: 4),
                                Flexible(
                                  child: Text(
                                    sourceLabel,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: PageVoiceType.ui(
                                      size: PageVoiceType.labelSmall,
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
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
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
                if (buffering) Container(height: 2, color: accent),
                Padding(
                  padding: EdgeInsets.symmetric(
                    horizontal: compact ? 8 : 12,
                    vertical: dense ? 2 : 4,
                  ),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (sentenceCount > 0)
                        NarrationTimeline(
                          key: const Key('narration-timeline'),
                          sentenceCount: sentenceCount,
                          sentenceIndex: sentenceIndex,
                          palette: palette,
                          sentenceLabelBuilder: (index) =>
                              'Sentence ${index + 1} of $sentenceCount',
                          sentenceExcerptBuilder: (index) {
                            final sentences = engine.sentences;
                            if (index < 0 || index >= sentences.length) {
                              return null;
                            }
                            return sentences[index].text;
                          },
                          valueSuffix:
                              '${formatNarrationTime(elapsed)} elapsed, '
                              '${formatNarrationRemaining(remaining)}',
                          onJumpToSentence: (index) {
                            engine.jumpToSentence(index);
                          },
                        ),
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 10),
                        child: Row(
                          children: [
                            Text(
                              formatNarrationTime(elapsed),
                              key: const Key('transport-elapsed'),
                              style: timeTextStyle,
                            ),
                            const Spacer(),
                            Text(
                              formatNarrationRemaining(remaining),
                              key: const Key('transport-remaining'),
                              style: timeTextStyle,
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 2),
                      NarrationCrossfadeText(
                        key: const Key('transport-excerpt'),
                        text: excerpt,
                        duration: crossfade,
                        maxLines: dense ? 1 : 2,
                        style: PageVoiceType.displayStyle(
                          size: PageVoiceType.bodyLarge,
                          weight: FontWeight.w500,
                          color: ink,
                          height: 1.35,
                        ),
                      ),
                      const SizedBox(height: 2),
                      NarrationCrossfadeText(
                        key: const Key('transport-subtitle'),
                        text: subtitle,
                        duration: crossfade,
                        maxLines: dense ? 1 : 2,
                        style: PageVoiceType.ui(
                          size: PageVoiceType.labelSmall,
                          color: muted,
                          height: 1.3,
                        ),
                      ),
                      if (state.speakingVoiceLabel != null) ...[
                        const SizedBox(height: 2),
                        Text(
                          state.speakingVoiceLabel!,
                          key: const Key('transport-voice-cast'),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: PageVoiceType.ui(
                            size: PageVoiceType.labelSmall,
                            weight: FontWeight.w600,
                            color: accent,
                          ),
                        ),
                      ],
                      if (!dense)
                        Text(
                          state.voiceModelLabel,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: PageVoiceType.ui(
                            size: PageVoiceType.labelSmall,
                            weight: FontWeight.w600,
                            color: ink,
                          ),
                        ),
                      const SizedBox(height: 2),
                      Wrap(
                        crossAxisAlignment: WrapCrossAlignment.center,
                        spacing: 0,
                        runSpacing: 0,
                        children: [
                          labelledIconButton(
                            key: const Key('mini-previous'),
                            label: 'Previous sentence',
                            onPressed: engine.previousSentence,
                            icon: Icons.skip_previous_rounded,
                            color: ink,
                            mirrorInRtl: true,
                          ),
                          labelledIconButton(
                            key: const Key('mini-play-pause'),
                            label: playing
                                ? 'Pause narration'
                                : 'Play narration',
                            onPressed: () {
                              if (!playing &&
                                  isSystemTtsProvider(providerId ?? '')) {
                                ref.read(systemSpeechBackendProvider).unlock();
                              }
                              engine.togglePlayPause();
                            },
                            icon: playing
                                ? Icons.pause_rounded
                                : Icons.play_arrow_rounded,
                            color: accent,
                          ),
                          labelledIconButton(
                            key: const Key('mini-next'),
                            label: 'Next sentence',
                            onPressed: engine.nextSentence,
                            icon: Icons.skip_next_rounded,
                            color: ink,
                            mirrorInRtl: true,
                          ),
                          labelledIconButton(
                            key: const Key('mini-stop'),
                            label: 'Stop narration',
                            onPressed: engine.stop,
                            icon: Icons.stop_rounded,
                            color: ink,
                          ),
                          PageVoiceFocusRing(
                            color: focusColor,
                            child: PopupMenuButton<SleepTimerMode>(
                              key: const Key('mini-sleep-menu'),
                              color: background,
                              tooltip: 'Sleep timer: ${state.sleepTimer.label}',
                              initialValue: state.sleepTimer,
                              onSelected: engine.setSleepTimer,
                              itemBuilder: (context) => [
                                for (final mode in SleepTimerMode.values)
                                  PopupMenuItem<SleepTimerMode>(
                                    value: mode,
                                    key: Key('sleep-option-${mode.name}'),
                                    child: Row(
                                      children: [
                                        SizedBox(
                                          width: 22,
                                          child: mode == state.sleepTimer
                                              ? Icon(
                                                  Icons.check_rounded,
                                                  size: 16,
                                                  color: accent,
                                                )
                                              : null,
                                        ),
                                        Flexible(
                                          child: Text(
                                            mode.label,
                                            style: menuTextStyle,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                              ],
                              child: ConstrainedBox(
                                constraints: BoxConstraints(
                                  minWidth: target,
                                  minHeight: target,
                                ),
                                child: Padding(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 6,
                                  ),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    mainAxisAlignment: MainAxisAlignment.center,
                                    children: [
                                      Icon(
                                        Icons.bedtime_outlined,
                                        size: 20,
                                        color: activeSleep ? accent : ink,
                                      ),
                                      if (activeSleep) ...[
                                        const SizedBox(width: 4),
                                        ExcludeSemantics(
                                          child: Text(
                                            sleepShort,
                                            style: PageVoiceType.ui(
                                              size: PageVoiceType.labelSmall,
                                              weight: FontWeight.w600,
                                              color: accent,
                                            ),
                                          ),
                                        ),
                                      ],
                                    ],
                                  ),
                                ),
                              ),
                            ),
                          ),
                          PageVoiceFocusRing(
                            color: focusColor,
                            child: PopupMenuButton<NarrationRepeatMode>(
                              key: const Key('mini-repeat-menu'),
                              color: background,
                              tooltip: 'Repeat: ${state.repeatMode.label}',
                              initialValue: state.repeatMode,
                              onSelected: engine.setRepeatMode,
                              itemBuilder: (context) => [
                                for (final mode in NarrationRepeatMode.values)
                                  PopupMenuItem<NarrationRepeatMode>(
                                    value: mode,
                                    key: Key('repeat-option-${mode.name}'),
                                    child: Row(
                                      children: [
                                        SizedBox(
                                          width: 22,
                                          child: mode == state.repeatMode
                                              ? Icon(
                                                  Icons.check_rounded,
                                                  size: 16,
                                                  color: accent,
                                                )
                                              : null,
                                        ),
                                        Flexible(
                                          child: Text(
                                            mode.label,
                                            style: menuTextStyle,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                              ],
                              child: ConstrainedBox(
                                constraints: BoxConstraints(
                                  minWidth: target,
                                  minHeight: target,
                                ),
                                child: Padding(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 6,
                                  ),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    mainAxisAlignment: MainAxisAlignment.center,
                                    children: [
                                      Icon(
                                        Icons.repeat_rounded,
                                        size: 20,
                                        color: activeRepeat ? accent : ink,
                                      ),
                                      if (activeRepeat) ...[
                                        const SizedBox(width: 4),
                                        ExcludeSemantics(
                                          child: Text(
                                            state.repeatMode.label,
                                            style: PageVoiceType.ui(
                                              size: PageVoiceType.labelSmall,
                                              weight: FontWeight.w600,
                                              color: accent,
                                            ),
                                          ),
                                        ),
                                      ],
                                    ],
                                  ),
                                ),
                              ),
                            ),
                          ),
                          PageVoiceFocusRing(
                            color: focusColor,
                            child: PopupMenuButton<double>(
                              key: const Key('mini-speed-menu'),
                              color: background,
                              tooltip:
                                  'Playback speed: ${_speedLabel(state.speed)}',
                              initialValue: state.speed,
                              onSelected: engine.setSpeed,
                              itemBuilder: (context) => [
                                for (final option in speedOptions)
                                  PopupMenuItem<double>(
                                    value: option,
                                    key: Key('speed-option-$option'),
                                    child: Row(
                                      children: [
                                        SizedBox(
                                          width: 22,
                                          child: option == state.speed
                                              ? Icon(
                                                  Icons.check_rounded,
                                                  size: 16,
                                                  color: accent,
                                                )
                                              : null,
                                        ),
                                        Flexible(
                                          child: Text(
                                            '${_speedLabel(option)} speed',
                                            style: menuTextStyle,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                              ],
                              child: ConstrainedBox(
                                constraints: BoxConstraints(
                                  minWidth: target,
                                  minHeight: target,
                                ),
                                child: Padding(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 8,
                                  ),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      ExcludeSemantics(
                                        child: Text(
                                          _speedLabel(state.speed),
                                          style: PageVoiceType.ui(
                                            size: PageVoiceType.label,
                                            weight: FontWeight.w600,
                                            color: ink,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            ),
                          ),
                          chip,
                        ],
                      ),
                      if (error != null) ...[
                        const SizedBox(height: PageVoiceSpace.xs),
                        Text(
                          error,
                          key: const Key('transport-error'),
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
                                if (isSystemTtsProvider(providerId ?? '')) {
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
                                onPressed: () => _useDeviceVoice(ref, state),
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
                      ],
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
    if (state.status == NarrationStatus.buffering) {
      return 'Preparing sentence…';
    }
    final segment = state.currentSegment;
    if (segment == null) return 'Narration';
    final chapter = segment.chapterTitle.trim();
    final index = (state.segmentIndex ?? 0) + 1;
    final count = state.segmentCount;
    final location = count > 1
        ? 'Paragraph $index of $count'
        : 'Paragraph $index';
    return chapter.isEmpty ? location : '$chapter · $location';
  }

  static String _sleepShortLabel(SleepTimerMode mode) {
    switch (mode) {
      case SleepTimerMode.off:
        return '';
      case SleepTimerMode.fiveMinutes:
        return '5 min';
      case SleepTimerMode.tenMinutes:
        return '10 min';
      case SleepTimerMode.fifteenMinutes:
        return '15 min';
      case SleepTimerMode.thirtyMinutes:
        return '30 min';
      case SleepTimerMode.endOfSentence:
        return 'Sentence end';
      case SleepTimerMode.endOfChapter:
        return 'Chapter end';
    }
  }

  static String _speedLabel(double speed) {
    final text = speed == speed.roundToDouble()
        ? speed.toStringAsFixed(1)
        : speed.toStringAsFixed(2).replaceFirst(RegExp(r'0$'), '');
    return '${text}x';
  }
}
