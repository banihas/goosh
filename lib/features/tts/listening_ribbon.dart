import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'narration_crossfade.dart';

/// Page-edge Listening Ribbon: a thin bookmark ribbon with a notched marker
/// for the current sentence. Filled height equals book listening progress.
/// Mirrors to the reading direction's end edge via [Directionality].
///
/// Tap/Enter/Space opens the compact ribbon transport; drag along the edge,
/// keyboard arrows, and Home/End jump by sentence (with slider semantics and
/// text value). A single-pointer tap-to-position alternative lives in the
/// transport's timeline.
class ListeningRibbon extends StatefulWidget {
  const ListeningRibbon({
    super.key,
    required this.percent,
    required this.sentenceIndex,
    required this.sentenceCount,
    required this.palette,
    required this.valueText,
    required this.onOpenTransport,
    required this.onMoveSentence,
    required this.onSeekFraction,
    required this.onSeekStart,
    required this.onSeekEnd,
  });

  final double percent;
  final int sentenceIndex;
  final int sentenceCount;
  final ReaderPalette palette;
  final String valueText;
  final Future<void> Function() onOpenTransport;
  final ValueChanged<int> onMoveSentence;
  final ValueChanged<double> onSeekFraction;
  final VoidCallback onSeekStart;
  final VoidCallback onSeekEnd;

  @override
  State<ListeningRibbon> createState() => _ListeningRibbonState();
}

class _ListeningRibbonState extends State<ListeningRibbon> {
  final FocusNode _focusNode = FocusNode(debugLabel: 'ListeningRibbon');
  final GlobalKey<TooltipState> _tooltipKey = GlobalKey<TooltipState>();
  double? _dragPercent;
  bool _focused = false;

  double get _effectivePercent =>
      (_dragPercent ?? widget.percent).clamp(0.0, 1.0);

  @override
  void dispose() {
    _focusNode.dispose();
    super.dispose();
  }

  void _showTooltip() {
    final state = _tooltipKey.currentState;
    if (state == null || !state.mounted) return;
    state.ensureTooltipVisible();
  }

  void _hideTooltip() {
    if (_dragPercent != null) return;
    Tooltip.dismissAllToolTips();
  }

  Future<void> _openTransport() async {
    _focusNode.requestFocus();
    _hideTooltip();
    await widget.onOpenTransport();
    if (mounted) _focusNode.requestFocus();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _hideTooltip();
    });
  }

  KeyEventResult _handleKey(FocusNode node, KeyEvent event) {
    if (event is KeyUpEvent) return KeyEventResult.ignored;
    final key = event.logicalKey;
    if (key == LogicalKeyboardKey.enter ||
        key == LogicalKeyboardKey.space ||
        key == LogicalKeyboardKey.numpadEnter) {
      unawaited(_openTransport());
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowDown ||
        key == LogicalKeyboardKey.arrowRight) {
      widget.onMoveSentence(1);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowUp ||
        key == LogicalKeyboardKey.arrowLeft) {
      widget.onMoveSentence(-1);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.home) {
      widget.onSeekStart();
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.end) {
      widget.onSeekEnd();
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    final accent = widget.palette.accent;
    final muted = widget.palette.mutedInk;
    final track = widget.palette.mutedInk;
    final percentLabel = '${(_effectivePercent * 100).round()}%';
    final valueText = widget.valueText.trim();
    final tooltipMessage = valueText.isEmpty
        ? 'Listening position · $percentLabel'
        : 'Listening position · $valueText';
    final increased = widget.sentenceIndex + 1 < widget.sentenceCount
        ? 'Next sentence'
        : null;
    final decreased = widget.sentenceIndex > 0 ? 'Previous sentence' : null;

    return Semantics(
      container: true,
      slider: true,
      focusable: true,
      focused: _focused,
      onFocus: _focusNode.requestFocus,
      label: 'Listening position',
      value: widget.valueText,
      increasedValue: increased,
      decreasedValue: decreased,
      hint: 'Tap to open narration controls; arrow keys move by sentence',
      onTap: () => unawaited(widget.onOpenTransport()),
      onIncrease: widget.sentenceIndex + 1 < widget.sentenceCount
          ? () => widget.onMoveSentence(1)
          : null,
      onDecrease: widget.sentenceIndex > 0
          ? () => widget.onMoveSentence(-1)
          : null,
      child: ExcludeSemantics(
        child: Tooltip(
          key: _tooltipKey,
          message: tooltipMessage,
          triggerMode: TooltipTriggerMode.manual,
          preferBelow: false,
          waitDuration: Duration.zero,
          child: Focus(
            focusNode: _focusNode,
            onKeyEvent: _handleKey,
            onFocusChange: (focused) {
              if (!mounted) return;
              setState(() => _focused = focused);
              if (focused) {
                _showTooltip();
              } else {
                _hideTooltip();
              }
            },
            child: LayoutBuilder(
              builder: (context, constraints) {
                final height = math.max(1.0, constraints.maxHeight);
                void updateDrag(Offset localPosition) {
                  final next = (localPosition.dy / height).clamp(0.0, 1.0);
                  if (_dragPercent != next) {
                    setState(() => _dragPercent = next);
                  }
                  _showTooltip();
                }

                final isRtl = Directionality.of(context) == TextDirection.rtl;
                return MouseRegion(
                  onEnter: (_) => _showTooltip(),
                  onExit: (_) => _hideTooltip(),
                  child: GestureDetector(
                    key: const Key('listening-ribbon-track'),
                    behavior: HitTestBehavior.opaque,
                    onTap: () {
                      unawaited(_openTransport());
                    },
                    onVerticalDragStart: (details) {
                      _focusNode.requestFocus();
                      updateDrag(details.localPosition);
                    },
                    onVerticalDragUpdate: (details) {
                      updateDrag(details.localPosition);
                    },
                    onVerticalDragEnd: (_) {
                      final target = _dragPercent;
                      setState(() => _dragPercent = null);
                      if (target != null) widget.onSeekFraction(target);
                      if (_focused) {
                        _showTooltip();
                      } else {
                        _hideTooltip();
                      }
                    },
                    onVerticalDragCancel: () {
                      setState(() => _dragPercent = null);
                      _hideTooltip();
                    },
                    child: SizedBox.expand(
                      child: TweenAnimationBuilder<double>(
                        tween: Tween<double>(end: _effectivePercent),
                        duration: PageVoiceMotion.resolve(
                          context,
                          PageVoiceMotion.ribbonCrossfade,
                        ),
                        builder: (context, percent, _) {
                          return CustomPaint(
                            painter: _RibbonPainter(
                              percent: percent,
                              accent: accent,
                              muted: muted,
                              track: track,
                              background: widget.palette.background,
                              focused: _focused,
                              isRtl: isRtl,
                            ),
                          );
                        },
                      ),
                    ),
                  ),
                );
              },
            ),
          ),
        ),
      ),
    );
  }
}

class _RibbonPainter extends CustomPainter {
  const _RibbonPainter({
    required this.percent,
    required this.accent,
    required this.muted,
    required this.track,
    required this.background,
    required this.focused,
    required this.isRtl,
  });

  final double percent;
  final Color accent;
  final Color muted;
  final Color track;
  final Color background;
  final bool focused;
  final bool isRtl;

  @override
  void paint(Canvas canvas, Size size) {
    final edgeX = isRtl ? 6.0 : size.width - 6.0;
    const top = 8.0;
    final bottom = math.max(top + 1, size.height - 8);
    final trackHeight = bottom - top;
    final ribbonWidth = 4.0;

    final trackRect = RRect.fromRectAndRadius(
      Rect.fromLTWH(edgeX - ribbonWidth / 2, top, ribbonWidth, trackHeight),
      const Radius.circular(2),
    );
    canvas.drawRRect(trackRect, Paint()..color = track);

    final clamped = percent.clamp(0.0, 1.0);
    final filledHeight = trackHeight * clamped;
    if (filledHeight > 0.5) {
      final fillRect = RRect.fromRectAndRadius(
        Rect.fromLTWH(edgeX - ribbonWidth / 2, top, ribbonWidth, filledHeight),
        const Radius.circular(2),
      );
      canvas.drawRRect(fillRect, Paint()..color = accent);
    }

    // Notch marks the current sentence/segment with a distinct shape (not
    // color alone): a filled triangular bookmark end pointing toward the page.
    final notchY = top + filledHeight;
    final direction = isRtl ? 1.0 : -1.0;
    final notch = Path()
      ..moveTo(edgeX, notchY - 7)
      ..lineTo(edgeX + direction * 13, notchY)
      ..lineTo(edgeX, notchY + 7)
      ..close();
    canvas.drawPath(notch, Paint()..color = accent);
    canvas.drawPath(
      notch,
      Paint()
        ..color = background
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.2,
    );
    canvas.drawCircle(Offset(edgeX, notchY), 1.8, Paint()..color = background);

    // Hover/focus/active affordance: tiny muted grip dots near the ribbon.
    final gripX = edgeX + (isRtl ? 10 : -10);
    final gripPaint = Paint()
      ..color = focused ? muted : muted.withValues(alpha: 0.45);
    for (var i = -1; i <= 1; i++) {
      canvas.drawCircle(Offset(gripX, size.height / 2 + i * 5), 1.2, gripPaint);
    }

    if (focused) {
      final ring = RRect.fromRectAndRadius(
        Rect.fromLTWH(2, 2, size.width - 4, size.height - 4),
        const Radius.circular(PageVoiceRadii.md),
      );
      canvas.drawRRect(
        ring,
        Paint()
          ..color = accent
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2,
      );
    }
  }

  @override
  bool shouldRepaint(covariant _RibbonPainter oldDelegate) {
    return oldDelegate.percent != percent ||
        oldDelegate.accent != accent ||
        oldDelegate.muted != muted ||
        oldDelegate.track != track ||
        oldDelegate.background != background ||
        oldDelegate.focused != focused ||
        oldDelegate.isRtl != isRtl;
  }
}

/// Small voice-ribbon / notch mark used as the listening cue in Continue rows
/// and the ribbon transport header.
class RibbonNotchIcon extends StatelessWidget {
  const RibbonNotchIcon({
    super.key,
    this.size = 18,
    this.color,
    this.background,
  });

  final double size;
  final Color? color;
  final Color? background;

  @override
  Widget build(BuildContext context) {
    final palette = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final accent = color ?? tokens.accentText;
    final bg = background ?? palette.colorScheme.surface;
    return ExcludeSemantics(
      child: SizedBox(
        width: size * 0.6,
        height: size,
        child: CustomPaint(
          painter: _NotchPainter(accent: accent, background: bg),
        ),
      ),
    );
  }
}

class _NotchPainter extends CustomPainter {
  const _NotchPainter({required this.accent, required this.background});

  final Color accent;
  final Color background;

  @override
  void paint(Canvas canvas, Size size) {
    final w = size.width;
    final h = size.height;
    final path = Path()
      ..moveTo(w * 0.15, 0)
      ..lineTo(w * 0.85, 0)
      ..lineTo(w * 0.85, h * 0.78)
      ..lineTo(w * 0.5, h * 0.64)
      ..lineTo(w * 0.15, h * 0.78)
      ..close();
    canvas.drawPath(path, Paint()..color = accent);
    canvas.drawPath(
      path,
      Paint()
        ..color = background
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1,
    );
  }

  @override
  bool shouldRepaint(covariant _NotchPainter oldDelegate) =>
      oldDelegate.accent != accent || oldDelegate.background != background;
}

/// Compact transport shown when the Listening Ribbon is tapped: "Listen from
/// here", Pause/Resume, current sentence excerpt, and progress.
class RibbonTransportPanel extends StatelessWidget {
  const RibbonTransportPanel({
    super.key,
    required this.palette,
    required this.excerpt,
    required this.percent,
    required this.progressText,
    required this.playing,
    required this.hasActiveSession,
    required this.onListenFromHere,
    required this.onTogglePlayPause,
    this.onStop,
    this.statusText,
    this.errorText,
    this.close,
  });

  final ReaderPalette palette;
  final String excerpt;
  final double percent;
  final String progressText;
  final bool playing;
  final bool hasActiveSession;
  final VoidCallback onListenFromHere;
  final VoidCallback onTogglePlayPause;
  final VoidCallback? onStop;
  final String? statusText;
  final String? errorText;
  final VoidCallback? close;

  @override
  Widget build(BuildContext context) {
    final target = PageVoiceTargets.min(context);
    final accent = palette.accent;
    final ink = palette.ink;
    final muted = palette.mutedInk;
    final crossfade = PageVoiceMotion.resolve(
      context,
      PageVoiceMotion.ribbonCrossfade,
    );
    final percentText = '${(percent.clamp(0.0, 1.0) * 100).round()}%';

    return Material(
      key: const Key('ribbon-transport-panel'),
      color: palette.surface,
      borderRadius: const BorderRadius.vertical(
        top: Radius.circular(PageVoiceRadii.lg),
      ),
      clipBehavior: Clip.antiAlias,
      child: SafeArea(
        top: false,
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  RibbonNotchIcon(
                    size: 22,
                    color: accent,
                    background: palette.surface,
                  ),
                  const SizedBox(width: PageVoiceSpace.sm),
                  Expanded(
                    child: Semantics(
                      header: true,
                      child: Text(
                        'Listening',
                        style: PageVoiceType.displayStyle(
                          size: PageVoiceType.titleLarge,
                          weight: FontWeight.w600,
                          color: ink,
                        ),
                      ),
                    ),
                  ),
                  Text(
                    percentText,
                    key: const Key('ribbon-transport-percent'),
                    style: PageVoiceType.ui(
                      size: PageVoiceType.label,
                      weight: FontWeight.w600,
                      color: muted,
                    ),
                  ),
                  if (close != null) ...[
                    const SizedBox(width: PageVoiceSpace.xs),
                    PageVoiceFocusRing(
                      color: accent,
                      child: IconButton(
                        key: const Key('ribbon-transport-close'),
                        tooltip: 'Close',
                        onPressed: close,
                        constraints: BoxConstraints(
                          minWidth: target,
                          minHeight: target,
                        ),
                        icon: Icon(Icons.close_rounded, color: ink),
                      ),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: PageVoiceSpace.sm),
              Semantics(
                label: 'Listening progress',
                value: progressText,
                child: ExcludeSemantics(
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(PageVoiceRadii.pill),
                    child: LinearProgressIndicator(
                      value: percent.clamp(0.0, 1.0),
                      minHeight: 4,
                      color: accent,
                      backgroundColor: muted,
                    ),
                  ),
                ),
              ),
              const SizedBox(height: PageVoiceSpace.sm),
              Text(
                progressText,
                key: const Key('ribbon-transport-progress'),
                style: PageVoiceType.ui(
                  size: PageVoiceType.labelSmall,
                  color: muted,
                  height: 1.4,
                ),
              ),
              const SizedBox(height: PageVoiceSpace.sm),
              NarrationCrossfadeText(
                key: const Key('ribbon-transport-excerpt'),
                text: excerpt,
                duration: crossfade,
                maxLines: 3,
                style: PageVoiceType.displayStyle(
                  size: PageVoiceType.title,
                  weight: FontWeight.w500,
                  color: ink,
                  height: 1.35,
                ),
              ),
              if (statusText != null && statusText!.isNotEmpty) ...[
                const SizedBox(height: PageVoiceSpace.sm),
                Text(
                  statusText!,
                  key: const Key('ribbon-transport-status'),
                  style: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    color: muted,
                    height: 1.35,
                  ),
                ),
              ],
              if (errorText != null && errorText!.isNotEmpty) ...[
                const SizedBox(height: PageVoiceSpace.sm),
                Text(
                  errorText!,
                  style: PageVoiceType.ui(
                    size: PageVoiceType.labelSmall,
                    color: palette.accent,
                    height: 1.35,
                  ),
                ),
              ],
              const SizedBox(height: PageVoiceSpace.lg),
              Wrap(
                spacing: PageVoiceSpace.sm,
                runSpacing: PageVoiceSpace.sm,
                children: [
                  PageVoiceFocusRing(
                    color: palette.onAccent,
                    child: FilledButton.icon(
                      key: const Key('ribbon-listen-from-here'),
                      onPressed: onListenFromHere,
                      style: FilledButton.styleFrom(
                        backgroundColor: accent,
                        foregroundColor: palette.onAccent,
                        minimumSize: Size(target, target),
                      ),
                      icon: const Icon(Icons.play_arrow_rounded, size: 20),
                      label: const Text('Listen from here'),
                    ),
                  ),
                  PageVoiceFocusRing(
                    color: accent,
                    child: OutlinedButton.icon(
                      key: const Key('ribbon-play-pause'),
                      onPressed: onTogglePlayPause,
                      style: OutlinedButton.styleFrom(
                        foregroundColor: ink,
                        side: BorderSide(color: muted),
                        minimumSize: Size(target, target),
                      ),
                      icon: Icon(
                        playing
                            ? Icons.pause_rounded
                            : Icons.play_arrow_rounded,
                        size: 20,
                      ),
                      label: Text(
                        playing
                            ? 'Pause'
                            : (hasActiveSession ? 'Resume' : 'Play'),
                      ),
                    ),
                  ),
                  if (hasActiveSession && onStop != null)
                    PageVoiceFocusRing(
                      color: accent,
                      child: OutlinedButton.icon(
                        key: const Key('ribbon-stop'),
                        onPressed: onStop,
                        style: OutlinedButton.styleFrom(
                          foregroundColor: ink,
                          side: BorderSide(color: muted),
                          minimumSize: Size(target, target),
                        ),
                        icon: const Icon(Icons.stop_rounded, size: 20),
                        label: const Text('Stop'),
                      ),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
