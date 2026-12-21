import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../../ui/theme.dart';
import '../extraction/extraction_types.dart';
import '../tts/sentence_bounds.dart';
import 'pagination/paginator.dart';

/// Gutter ticks that mark sentence starts in the current paragraph slice.
/// Each tick is a focusable/keyboard-activatable button with a
/// "Listen from sentence N" label/tooltip, starts narration at that sentence,
/// and uses a filled taller shape + semantic selected state for the active
/// sentence (never color alone). Ticks live in a reserved gutter beside the
/// text so they never alter text wrapping or selection.
class SentenceGutterTicks extends StatefulWidget {
  const SentenceGutterTicks({
    super.key,
    required this.slice,
    required this.paragraphContent,
    required this.style,
    required this.textWidth,
    required this.palette,
    required this.onListenFromSentence,
    this.activeOffset,
    this.topOffset = 0,
  });

  final PageSlice slice;
  final String paragraphContent;
  final TextStyle style;
  final double textWidth;
  final ReaderPalette palette;
  final ValueChanged<int> onListenFromSentence;

  /// Paragraph-relative start offset of the active/bookmarked sentence, if any.
  final int? activeOffset;

  /// Top padding applied above the text slice by [ReaderSliceText].
  final double topOffset;

  @override
  State<SentenceGutterTicks> createState() => _SentenceGutterTicksState();
}

@immutable
class _TickEntry {
  const _TickEntry({
    required this.sentenceNumber,
    required this.startOffset,
    required this.endOffset,
    required this.idealY,
    required this.active,
  });

  final int sentenceNumber;
  final int startOffset;
  final int endOffset;
  final double idealY;
  final bool active;
}

class _SentenceGutterTicksState extends State<SentenceGutterTicks> {
  String? _layoutKey;
  List<_TickEntry> _entries = const [];
  double _textHeight = 0;

  void _ensureLayout(BuildContext context) {
    final slice = widget.slice;
    if (slice.isFigure ||
        slice.blockKind == ParagraphKind.code ||
        slice.text.trim().isEmpty ||
        widget.textWidth <= 0 ||
        widget.paragraphContent.isEmpty) {
      _entries = const [];
      _textHeight = 0;
      return;
    }
    final direction = Directionality.of(context);
    final scaler = MediaQuery.textScalerOf(context);
    final key =
        '${slice.paragraphId}:${slice.startOffset}:${slice.endOffset}:'
        '${slice.text.length}:${widget.style.hashCode}:'
        '${widget.textWidth.toStringAsFixed(2)}:${direction.name}:'
        '${scaler.scale(1.0).toStringAsFixed(3)}';
    if (_layoutKey == key) return;
    _layoutKey = key;
    final spans = sentenceSpans(widget.paragraphContent);
    if (spans.isEmpty) {
      _entries = const [];
      _textHeight = 0;
      return;
    }
    final painter = TextPainter(
      text: TextSpan(text: slice.text, style: widget.style),
      textDirection: direction,
      textScaler: scaler,
      maxLines: null,
    )..layout(maxWidth: widget.textWidth);
    final entries = <_TickEntry>[];
    try {
      _textHeight = painter.height;
      final activeOffset = widget.activeOffset;
      for (var i = 0; i < spans.length; i++) {
        final span = spans[i];
        if (span.start < slice.startOffset || span.start >= slice.endOffset) {
          continue;
        }
        final local = (span.start - slice.startOffset)
            .clamp(0, math.max(0, slice.text.length))
            .toInt();
        final caret = painter.getOffsetForCaret(
          TextPosition(offset: local),
          Rect.zero,
        );
        final lineHeight = _lineHeightAt(painter, caret.dy);
        entries.add(
          _TickEntry(
            sentenceNumber: i + 1,
            startOffset: span.start,
            endOffset: span.end,
            idealY: widget.topOffset + caret.dy + lineHeight / 2,
            active:
                activeOffset != null &&
                activeOffset >= span.start &&
                activeOffset < span.end,
          ),
        );
      }
    } finally {
      painter.dispose();
    }
    _entries = entries;
  }

  double _lineHeightAt(TextPainter painter, double y) {
    final metrics = painter.computeLineMetrics();
    for (final line in metrics) {
      if (y >= line.baseline - line.ascent &&
          y <= line.baseline + line.descent) {
        return math.max(1.0, line.height);
      }
    }
    if (metrics.isNotEmpty) return math.max(1.0, metrics.first.height);
    return widget.style.fontSize ?? 18;
  }

  List<double> _resolvedCenters(int count, double height, double target) {
    if (count <= 0) return const [];
    final ideals = _entries.map((e) => e.idealY).toList(growable: false);
    if (height <= 0) return ideals;
    final boxHeight = count * target <= height ? target : height / count;
    final minCenter = boxHeight / 2;
    final maxCenter = math.max(minCenter, height - boxHeight / 2);
    final centers = <double>[
      for (final y in ideals) y.clamp(minCenter, maxCenter).toDouble(),
    ];
    for (var i = 1; i < centers.length; i++) {
      final minAllowed = centers[i - 1] + boxHeight;
      if (centers[i] < minAllowed) centers[i] = minAllowed;
    }
    if (centers.last > maxCenter) {
      centers[centers.length - 1] = maxCenter;
      for (var i = centers.length - 2; i >= 0; i--) {
        final maxAllowed = centers[i + 1] - boxHeight;
        if (centers[i] > maxAllowed) centers[i] = maxAllowed;
      }
    }
    return centers;
  }

  @override
  Widget build(BuildContext context) {
    _ensureLayout(context);
    if (_entries.isEmpty) return const SizedBox.shrink();
    final target = PageVoiceTargets.min(context);
    final width = target;
    return LayoutBuilder(
      builder: (context, constraints) {
        final fallback = widget.topOffset + _textHeight;
        final height =
            constraints.maxHeight.isFinite && constraints.maxHeight > 0
            ? constraints.maxHeight
            : math.max(fallback, 1.0);
        final count = _entries.length;
        final boxHeight = count * target <= height ? target : height / count;
        final centers = _resolvedCenters(count, height, target);
        return SizedBox(
          width: width,
          height: height,
          child: Stack(
            clipBehavior: Clip.none,
            children: [
              for (var i = 0; i < _entries.length; i++)
                PositionedDirectional(
                  start: 0,
                  top: centers[i] - boxHeight / 2,
                  width: width,
                  height: boxHeight,
                  child: _SentenceTickButton(
                    key: Key(
                      'sentence-tick-${widget.slice.paragraphId}-'
                      '${_entries[i].sentenceNumber}',
                    ),
                    entry: _entries[i],
                    palette: widget.palette,
                    onPressed: () =>
                        widget.onListenFromSentence(_entries[i].startOffset),
                  ),
                ),
            ],
          ),
        );
      },
    );
  }
}

class _SentenceTickButton extends StatefulWidget {
  const _SentenceTickButton({
    super.key,
    required this.entry,
    required this.palette,
    required this.onPressed,
  });

  final _TickEntry entry;
  final ReaderPalette palette;
  final VoidCallback onPressed;

  @override
  State<_SentenceTickButton> createState() => _SentenceTickButtonState();
}

class _SentenceTickButtonState extends State<_SentenceTickButton> {
  late final FocusNode _focusNode = FocusNode(
    debugLabel: 'Listen from sentence ${widget.entry.sentenceNumber}',
  );
  final GlobalKey<TooltipState> _tooltipKey = GlobalKey<TooltipState>();
  bool _focused = false;

  String get _label => 'Listen from sentence ${widget.entry.sentenceNumber}';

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
    Tooltip.dismissAllToolTips();
  }

  KeyEventResult _handleKey(FocusNode node, KeyEvent event) {
    if (event is KeyUpEvent) return KeyEventResult.ignored;
    if (event.logicalKey == LogicalKeyboardKey.enter ||
        event.logicalKey == LogicalKeyboardKey.space ||
        event.logicalKey == LogicalKeyboardKey.numpadEnter) {
      widget.onPressed();
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    final palette = widget.palette;
    final entry = widget.entry;
    final active = entry.active;
    return Semantics(
      container: true,
      button: true,
      selected: active,
      focusable: true,
      focused: _focused,
      onFocus: _focusNode.requestFocus,
      label: _label,
      onTap: widget.onPressed,
      excludeSemantics: true,
      child: Tooltip(
        key: _tooltipKey,
        message: active ? 'Current sentence · $_label' : _label,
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
          child: MouseRegion(
            onEnter: (_) => _showTooltip(),
            onExit: (_) => _hideTooltip(),
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: widget.onPressed,
              child: Center(
                child: AnimatedContainer(
                  duration: PageVoiceMotion.resolve(
                    context,
                    PageVoiceMotion.pageSettle,
                  ),
                  width: active ? 20 : 18,
                  height: active ? 18 : 18,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
                    border: _focused
                        ? Border.all(color: palette.accent, width: 2)
                        : null,
                  ),
                  child: Container(
                    width: active ? 5 : 2,
                    height: active ? 14 : 9,
                    decoration: BoxDecoration(
                      color: active ? palette.accent : palette.mutedInk,
                      borderRadius: BorderRadius.circular(2),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
