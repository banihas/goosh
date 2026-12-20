import 'package:material_ui/material_ui.dart';

import '../../data/database.dart';
import '../../ui/theme.dart';
import 'pagination/paginator.dart';

/// Renders one [PageSlice] as selectable text with highlight spans split at
/// paragraph-relative highlight offsets. The selection context menu offers
/// `Highlight` and `Remove highlight` (when overlapping an existing one), plus
/// `Listen from here` when [onListenFromHere] is supplied.
class ReaderSliceText extends StatelessWidget {
  const ReaderSliceText({
    super.key,
    required this.slice,
    required this.style,
    required this.palette,
    required this.highlights,
    required this.onHighlight,
    required this.onRemoveHighlights,
    this.onListenFromHere,
    this.narrationStart,
    this.narrationEnd,
    this.narrationRanges,
  });

  final PageSlice slice;
  final TextStyle style;
  final ReaderPalette palette;
  final List<Highlight> highlights;
  final void Function(int startOffset, int endOffset) onHighlight;
  final void Function(int startOffset, int endOffset) onRemoveHighlights;
  final void Function(int charOffset)? onListenFromHere;

  /// Active narration range (paragraph-relative) when this slice contains it.
  final int? narrationStart;
  final int? narrationEnd;

  /// Multiple disjoint paragraph-relative narration ranges when filters removed
  /// spans inside the active sentence/segment.
  final List<({int start, int end})>? narrationRanges;

  bool _overlapsSlice(Highlight h) =>
      h.paragraphId == slice.paragraphId &&
      h.startOffset < slice.endOffset &&
      h.endOffset > slice.startOffset;

  @override
  Widget build(BuildContext context) {
    final topPadding = slice.spacingBefore;
    if (slice.text.isEmpty) {
      return SizedBox(height: topPadding);
    }

    final relevant = highlights.where(_overlapsSlice).toList(growable: false);
    final length = slice.text.length;
    final intervals = <({int start, int end})>[];
    for (final highlight in relevant) {
      final start = (highlight.startOffset - slice.startOffset).clamp(0, length);
      final end = (highlight.endOffset - slice.startOffset).clamp(0, length);
      if (end > start) intervals.add((start: start, end: end));
    }

    final narrationIntervals = <({int start, int end})>[];
    final suppliedRanges = narrationRanges;
    if (suppliedRanges != null && suppliedRanges.isNotEmpty) {
      for (final range in suppliedRanges) {
        final start = (range.start - slice.startOffset).clamp(0, length);
        final end = (range.end - slice.startOffset).clamp(0, length);
        if (end > start) narrationIntervals.add((start: start, end: end));
      }
    } else {
      final nStart = narrationStart;
      final nEnd = narrationEnd;
      if (nStart != null && nEnd != null && nEnd > nStart) {
        final start = (nStart - slice.startOffset).clamp(0, length);
        final end = (nEnd - slice.startOffset).clamp(0, length);
        if (end > start) narrationIntervals.add((start: start, end: end));
      }
    }
    final boundaries = <int>{0, length};
    for (final interval in intervals) {
      boundaries
        ..add(interval.start)
        ..add(interval.end);
    }
    for (final interval in narrationIntervals) {
      boundaries
        ..add(interval.start)
        ..add(interval.end);
    }
    final sorted = boundaries.toList()..sort();
    final spans = <InlineSpan>[];
    for (var i = 0; i + 1 < sorted.length; i++) {
      final a = sorted[i];
      final b = sorted[i + 1];
      if (b <= a) continue;
      final highlighted = intervals.any(
        (interval) => interval.start <= a && interval.end >= b,
      );
      final narrating = narrationIntervals.any(
        (interval) => interval.start <= a && interval.end >= b,
      );
      TextStyle? spanStyle;
      if (narrating) {
        spanStyle = TextStyle(
          backgroundColor: palette.accent.withValues(alpha: 0.26),
        );
      } else if (highlighted) {
        spanStyle = TextStyle(backgroundColor: palette.highlight);
      }
      spans.add(
        TextSpan(text: slice.text.substring(a, b), style: spanStyle),
      );
    }

    return Padding(
      padding: EdgeInsets.only(top: topPadding),
      child: SelectableText.rich(
        TextSpan(style: style, children: spans),
        textAlign: TextAlign.left,
        cursorColor: palette.accent,
        selectionColor: palette.accent.withValues(alpha: 0.22),
        contextMenuBuilder: (context, editableTextState) {
          final items = <ContextMenuButtonItem>[
            ...editableTextState.contextMenuButtonItems,
          ];
          final selection = editableTextState.textEditingValue.selection;
          if (selection.isValid && !selection.isCollapsed) {
            final selStart = selection.start.clamp(0, length);
            final selEnd = selection.end.clamp(0, length);
            final paraStart = slice.startOffset + selStart;
            final paraEnd = slice.startOffset + selEnd;
            final overlapping = relevant
                .where(
                  (h) => h.startOffset < paraEnd && h.endOffset > paraStart,
                )
                .toList();
            if (paraEnd > paraStart) {
              final custom = <ContextMenuButtonItem>[
                ContextMenuButtonItem(
                  label: 'Highlight',
                  onPressed: () {
                    editableTextState.hideToolbar();
                    onHighlight(paraStart, paraEnd);
                  },
                ),
                if (overlapping.isNotEmpty)
                  ContextMenuButtonItem(
                    label: 'Remove highlight',
                    onPressed: () {
                      editableTextState.hideToolbar();
                      onRemoveHighlights(paraStart, paraEnd);
                    },
                  ),
                if (onListenFromHere != null)
                  ContextMenuButtonItem(
                    label: 'Listen from here',
                    onPressed: () {
                      editableTextState.hideToolbar();
                      onListenFromHere!(paraStart);
                    },
                  ),
              ];
              items.insertAll(0, custom);
            }
          }
          return AdaptiveTextSelectionToolbar.buttonItems(
            anchors: editableTextState.contextMenuAnchors,
            buttonItems: items,
          );
        },
      ),
    );
  }
}
