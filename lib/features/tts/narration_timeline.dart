import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../../ui/theme.dart';

/// Sentence timeline/scrubber with ticks, tap-to-position, drag, keyboard
/// arrows + Home/End, slider semantics, and a sentence preview tooltip on
/// hover/focus/drag. It never relies on drag alone: tapping anywhere on the
/// track jumps to that sentence.
class NarrationTimeline extends StatefulWidget {
  const NarrationTimeline({
    super.key,
    required this.sentenceCount,
    required this.sentenceIndex,
    required this.onJumpToSentence,
    this.palette,
    this.sentenceLabelBuilder,
    this.sentenceExcerptBuilder,
    this.valueSuffix,
  });

  final int sentenceCount;
  final int sentenceIndex;
  final ValueChanged<int> onJumpToSentence;
  final ReaderPalette? palette;
  final String Function(int index)? sentenceLabelBuilder;
  final String? Function(int index)? sentenceExcerptBuilder;
  final String? valueSuffix;

  @override
  State<NarrationTimeline> createState() => _NarrationTimelineState();
}

class _NarrationTimelineState extends State<NarrationTimeline> {
  final FocusNode _focusNode = FocusNode(debugLabel: 'NarrationTimeline');
  final GlobalKey<TooltipState> _tooltipKey = GlobalKey<TooltipState>();
  int? _dragIndex;
  int? _hoverIndex;
  bool _focused = false;

  int get _maxIndex => math.max(0, widget.sentenceCount - 1);

  int _clampIndex(int index) => index.clamp(0, _maxIndex);

  int get _currentIndex => _clampIndex(widget.sentenceIndex);

  int get _effectiveIndex => _clampIndex(_dragIndex ?? _currentIndex);

  @override
  void dispose() {
    _focusNode.dispose();
    super.dispose();
  }

  String _labelFor(int index) {
    final custom = widget.sentenceLabelBuilder?.call(index);
    if (custom != null && custom.isNotEmpty) return custom;
    return 'Sentence ${index + 1} of ${math.max(widget.sentenceCount, 1)}';
  }

  String get _previewMessage {
    final index = _effectiveIndex;
    final label = _labelFor(index);
    final excerpt = widget.sentenceExcerptBuilder?.call(index)?.trim();
    if (excerpt == null || excerpt.isEmpty) return label;
    return '$label · $excerpt';
  }

  String _valueText(int index) {
    final base = _labelFor(index);
    final suffix = widget.valueSuffix;
    if (suffix == null || suffix.isEmpty) return base;
    return '$base · $suffix';
  }

  void _showTooltip() {
    final state = _tooltipKey.currentState;
    if (state == null || !state.mounted) return;
    state.ensureTooltipVisible();
  }

  void _hideTooltip() {
    if (_dragIndex != null) return;
    Tooltip.dismissAllToolTips();
  }

  int _indexForDx(double dx, double width) {
    if (widget.sentenceCount <= 1 || width <= 0) return 0;
    final fraction = (dx / width).clamp(0.0, 1.0);
    return _clampIndex((fraction * _maxIndex).round());
  }

  void _commitIndex(int index) {
    final clamped = _clampIndex(index);
    if (clamped == _currentIndex) {
      return;
    }
    widget.onJumpToSentence(clamped);
  }

  KeyEventResult _handleKey(FocusNode node, KeyEvent event) {
    if (event is KeyUpEvent) return KeyEventResult.ignored;
    final key = event.logicalKey;
    if (key == LogicalKeyboardKey.arrowRight ||
        key == LogicalKeyboardKey.arrowDown) {
      final next = _clampIndex(_effectiveIndex + 1);
      if (next != _currentIndex) _commitIndex(next);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowLeft ||
        key == LogicalKeyboardKey.arrowUp) {
      final previous = _clampIndex(_effectiveIndex - 1);
      if (previous != _currentIndex) _commitIndex(previous);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.home) {
      if (_currentIndex != 0) _commitIndex(0);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.end) {
      if (_currentIndex != _maxIndex) _commitIndex(_maxIndex);
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    if (widget.sentenceCount <= 0) return const SizedBox.shrink();
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final palette = widget.palette;
    final accent = palette?.accent ?? tokens.accentText;
    final muted = palette?.mutedInk ?? tokens.mutedText;
    final target = PageVoiceTargets.min(context);
    final active = _effectiveIndex;
    final value = _valueText(active);
    final increased = active < _maxIndex ? _valueText(active + 1) : null;
    final decreased = active > 0 ? _valueText(active - 1) : null;

    return Semantics(
      container: true,
      slider: true,
      label: 'Narration timeline',
      value: value,
      increasedValue: increased,
      decreasedValue: decreased,
      onIncrease: active < _maxIndex
          ? () => _commitIndex(_clampIndex(active + 1))
          : null,
      onDecrease: active > 0
          ? () => _commitIndex(_clampIndex(active - 1))
          : null,
      onTap: () => _focusNode.requestFocus(),
      child: ExcludeSemantics(
        child: Tooltip(
          key: _tooltipKey,
          message: _previewMessage,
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
                final width = constraints.maxWidth;
                void updateHover(Offset localPosition) {
                  final index = _indexForDx(localPosition.dx, width);
                  if (_dragIndex != null) return;
                  if (_hoverIndex != index) {
                    setState(() => _hoverIndex = index);
                  }
                  _showTooltip();
                }

                return MouseRegion(
                  onHover: (event) => updateHover(event.localPosition),
                  onExit: (_) {
                    if (_hoverIndex != null) {
                      setState(() => _hoverIndex = null);
                    }
                    _hideTooltip();
                  },
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTapDown: (details) {
                      _focusNode.requestFocus();
                      updateHover(details.localPosition);
                    },
                    onTapUp: (details) {
                      final index = _indexForDx(
                        details.localPosition.dx,
                        width,
                      );
                      _commitIndex(index);
                      _showTooltip();
                    },
                    onHorizontalDragStart: (details) {
                      _focusNode.requestFocus();
                      setState(() {
                        _dragIndex = _indexForDx(
                          details.localPosition.dx,
                          width,
                        );
                      });
                      _showTooltip();
                    },
                    onHorizontalDragUpdate: (details) {
                      final index = _indexForDx(
                        details.localPosition.dx,
                        width,
                      );
                      if (index != _dragIndex) {
                        setState(() => _dragIndex = index);
                      }
                      _showTooltip();
                    },
                    onHorizontalDragEnd: (_) {
                      final targetIndex = _dragIndex ?? _currentIndex;
                      setState(() => _dragIndex = null);
                      _commitIndex(targetIndex);
                      if (_focused) {
                        _showTooltip();
                      } else {
                        _hideTooltip();
                      }
                    },
                    onHorizontalDragCancel: () {
                      setState(() => _dragIndex = null);
                      _hideTooltip();
                    },
                    child: SizedBox(
                      height: target,
                      width: double.infinity,
                      child: CustomPaint(
                        painter: _TimelinePainter(
                          sentenceCount: widget.sentenceCount,
                          activeIndex: active,
                          hoverIndex: _focused ? null : _hoverIndex,
                          accent: accent,
                          muted: muted,
                          track: (palette?.divider ?? tokens.hairline),
                          focusColor: theme.focusColor,
                          focused: _focused,
                        ),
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

class _TimelinePainter extends CustomPainter {
  const _TimelinePainter({
    required this.sentenceCount,
    required this.activeIndex,
    required this.hoverIndex,
    required this.accent,
    required this.muted,
    required this.track,
    required this.focusColor,
    required this.focused,
  });

  final int sentenceCount;
  final int activeIndex;
  final int? hoverIndex;
  final Color accent;
  final Color muted;
  final Color track;
  final Color focusColor;
  final bool focused;

  @override
  void paint(Canvas canvas, Size size) {
    final inset = 10.0;
    final usable = math.max(1.0, size.width - inset * 2);
    final centerY = size.height / 2;
    final maxIndex = math.max(0, sentenceCount - 1);
    double xFor(int index) {
      if (sentenceCount <= 1) return size.width / 2;
      return inset + (index / maxIndex) * usable;
    }

    final trackRect = RRect.fromRectAndRadius(
      Rect.fromLTWH(inset, centerY - 2, usable, 4),
      const Radius.circular(2),
    );
    canvas.drawRRect(trackRect, Paint()..color = track.withValues(alpha: 0.8));

    final activeX = xFor(activeIndex.clamp(0, maxIndex));
    final fillRect = RRect.fromRectAndRadius(
      Rect.fromLTWH(inset, centerY - 2, (activeX - inset).clamp(0, usable), 4),
      const Radius.circular(2),
    );
    canvas.drawRRect(fillRect, Paint()..color = accent);

    // Sentence ticks. Dense books sample ticks so CanvasKit stays smooth;
    // the active tick is always drawn taller and filled.
    final tickStep = math.max(1, (sentenceCount / 90).ceil());
    final tickPaint = Paint()
      ..color = muted.withValues(alpha: 0.7)
      ..strokeWidth = 1.5
      ..strokeCap = StrokeCap.round;
    final activeTickPaint = Paint()
      ..color = accent
      ..strokeWidth = 2.5
      ..strokeCap = StrokeCap.round;
    for (var i = 0; i < sentenceCount; i += tickStep) {
      if (i == activeIndex) continue;
      final x = xFor(i);
      final height = i == hoverIndex ? 12.0 : 8.0;
      canvas.drawLine(
        Offset(x, centerY - height / 2),
        Offset(x, centerY + height / 2),
        tickPaint,
      );
    }
    const activeTickHeight = 14.0;
    canvas.drawLine(
      Offset(activeX, centerY - activeTickHeight / 2),
      Offset(activeX, centerY + activeTickHeight / 2),
      activeTickPaint,
    );

    // Thumb / notch.
    final thumbRect = RRect.fromRectAndRadius(
      Rect.fromCenter(center: Offset(activeX, centerY), width: 6, height: 24),
      const Radius.circular(3),
    );
    canvas.drawRRect(thumbRect, Paint()..color = accent);
    canvas.drawCircle(
      Offset(activeX, centerY),
      2.2,
      Paint()..color = const Color(0xFFFFFFFF),
    );

    if (hoverIndex != null && hoverIndex != activeIndex) {
      final hoverX = xFor(hoverIndex!.clamp(0, maxIndex));
      canvas.drawRRect(
        RRect.fromRectAndRadius(
          Rect.fromCenter(
            center: Offset(hoverX, centerY),
            width: 4,
            height: 20,
          ),
          const Radius.circular(2),
        ),
        Paint()..color = accent.withValues(alpha: 0.55),
      );
    }

    if (focused) {
      final ring = RRect.fromRectAndRadius(
        Rect.fromLTWH(1, 1, size.width - 2, size.height - 2),
        const Radius.circular(PageVoiceRadii.sm),
      );
      canvas.drawRRect(
        ring,
        Paint()
          ..color = accent.withValues(alpha: 0.75)
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2,
      );
    }
  }

  @override
  bool shouldRepaint(covariant _TimelinePainter oldDelegate) {
    return oldDelegate.sentenceCount != sentenceCount ||
        oldDelegate.activeIndex != activeIndex ||
        oldDelegate.hoverIndex != hoverIndex ||
        oldDelegate.accent != accent ||
        oldDelegate.muted != muted ||
        oldDelegate.track != track ||
        oldDelegate.focusColor != focusColor ||
        oldDelegate.focused != focused;
  }
}
