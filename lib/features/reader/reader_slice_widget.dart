import 'package:material_ui/material_ui.dart';

import '../../data/database.dart';
import '../../ui/theme.dart';
import '../extraction/extraction_types.dart';
import 'pagination/paginator.dart';

/// Renders one [PageSlice] as selectable text with highlight spans split at
/// paragraph-relative highlight offsets. The selection context menu offers
/// `Highlight`, `Remove highlight`, `Listen from here`, `Set listening start`,
/// and `Start from paragraph` when the corresponding callbacks are supplied.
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
    this.onSetListeningStart,
    this.onStartFromParagraph,
    this.onAddBookmark,
    this.onAddNote,
    this.narrationStart,
    this.narrationEnd,
    this.narrationRanges,
    this.narrationWordStart,
    this.narrationWordEnd,
    this.bookmarkStart,
    this.bookmarkEnd,
    this.searchStart,
    this.searchEnd,
  });

  final PageSlice slice;
  final TextStyle style;
  final ReaderPalette palette;
  final List<Highlight> highlights;
  final void Function(int startOffset, int endOffset) onHighlight;
  final void Function(int startOffset, int endOffset) onRemoveHighlights;
  final void Function(int charOffset)? onListenFromHere;
  final void Function(int charOffset)? onSetListeningStart;
  final VoidCallback? onStartFromParagraph;
  final void Function(int charOffset)? onAddBookmark;
  final void Function(int startOffset, int endOffset)? onAddNote;

  /// Active narration range (paragraph-relative) when this slice contains it.
  final int? narrationStart;
  final int? narrationEnd;

  /// Multiple disjoint paragraph-relative narration ranges when filters removed
  /// spans inside the active sentence/segment.
  final List<({int start, int end})>? narrationRanges;

  /// Optional word-level narration range (paragraph-relative) inside the active
  /// sentence when the engine supplies timings or boundary events.
  final int? narrationWordStart;
  final int? narrationWordEnd;

  /// Placement/bookmark cue range (paragraph-relative) for the sentence where
  /// narration will start when idle or paused.
  final int? bookmarkStart;
  final int? bookmarkEnd;

  /// Non-persisted in-book search match range (paragraph-relative).
  final int? searchStart;
  final int? searchEnd;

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
      final start = (highlight.startOffset - slice.startOffset).clamp(
        0,
        length,
      );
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
    final narrationWordIntervals = <({int start, int end})>[];
    final nwStart = narrationWordStart;
    final nwEnd = narrationWordEnd;
    if (nwStart != null && nwEnd != null && nwEnd > nwStart) {
      final start = (nwStart - slice.startOffset).clamp(0, length);
      final end = (nwEnd - slice.startOffset).clamp(0, length);
      if (end > start) narrationWordIntervals.add((start: start, end: end));
    }
    final codeIntervals = <({int start, int end})>[];
    if (slice.blockKind != ParagraphKind.code) {
      for (final run in slice.inlineCodeRuns) {
        final start = (run.start - slice.startOffset).clamp(0, length);
        final end = (run.end - slice.startOffset).clamp(0, length);
        if (end > start) codeIntervals.add((start: start, end: end));
      }
    }
    final bookmarkIntervals = <({int start, int end})>[];
    final bStart = bookmarkStart;
    final bEnd = bookmarkEnd;
    if (bStart != null && bEnd != null && bEnd > bStart) {
      final start = (bStart - slice.startOffset).clamp(0, length);
      final end = (bEnd - slice.startOffset).clamp(0, length);
      if (end > start) bookmarkIntervals.add((start: start, end: end));
    }
    final searchIntervals = <({int start, int end})>[];
    final sStart = searchStart;
    final sEnd = searchEnd;
    if (sStart != null && sEnd != null && sEnd > sStart) {
      final start = (sStart - slice.startOffset).clamp(0, length);
      final end = (sEnd - slice.startOffset).clamp(0, length);
      if (end > start) searchIntervals.add((start: start, end: end));
    }
    final boundaries = <int>{0, length};
    for (final interval in searchIntervals) {
      boundaries
        ..add(interval.start)
        ..add(interval.end);
    }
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
    for (final interval in narrationWordIntervals) {
      boundaries
        ..add(interval.start)
        ..add(interval.end);
    }
    for (final interval in bookmarkIntervals) {
      boundaries
        ..add(interval.start)
        ..add(interval.end);
    }
    for (final interval in codeIntervals) {
      boundaries
        ..add(interval.start)
        ..add(interval.end);
    }
    final sorted = boundaries.toList()..sort();
    final codeBlockBg = Color.alphaBlend(
      palette.ink.withValues(alpha: 0.045),
      palette.background,
    );
    final inlineBaseStyle = inlineCodeTextStyle(style);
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
      final wordNarrating = narrationWordIntervals.any(
        (interval) => interval.start <= a && interval.end >= b,
      );
      final bookmarked = bookmarkIntervals.any(
        (interval) => interval.start <= a && interval.end >= b,
      );
      final searched = searchIntervals.any(
        (interval) => interval.start <= a && interval.end >= b,
      );
      final inCode = codeIntervals.any(
        (interval) => interval.start <= a && interval.end >= b,
      );
      TextStyle? spanStyle;
      if (inCode) {
        // Calm inline code: monospace only, no gray chip behind prose. Keeps
        // line metrics, wrapping and offset mapping intact.
        spanStyle = inlineBaseStyle;
      }
      if (narrating) {
        spanStyle = (spanStyle ?? const TextStyle()).copyWith(
          backgroundColor: palette.accent.withValues(alpha: 0.26),
        );
      } else if (highlighted) {
        spanStyle = (spanStyle ?? const TextStyle()).copyWith(
          backgroundColor: palette.highlight,
        );
      }
      if (narrating && wordNarrating) {
        // Word-level progress is a stronger accent tint plus a solid underline
        // so it remains distinct from the sentence tint, user highlights
        // (yellow), search (success underline), and bookmarks (dashed).
        spanStyle = (spanStyle ?? const TextStyle()).copyWith(
          backgroundColor: palette.accent.withValues(alpha: 0.46),
          decoration: TextDecoration.underline,
          decorationStyle: TextDecorationStyle.solid,
          decorationColor: palette.accent,
          decorationThickness: 1.6,
        );
      }
      if (bookmarked && !searched) {
        final base = spanStyle ?? const TextStyle();
        spanStyle = base.copyWith(
          backgroundColor:
              base.backgroundColor ?? palette.accent.withValues(alpha: 0.10),
          decoration: TextDecoration.underline,
          decorationStyle: TextDecorationStyle.dashed,
          decorationColor: palette.accent,
          decorationThickness: 1.6,
        );
      }
      if (searched) {
        // Search matches use a dedicated success tint plus solid underline so
        // they are distinct from narration (accent) and user highlights
        // (yellow) without relying on color alone.
        final base = spanStyle ?? const TextStyle();
        spanStyle = base.copyWith(
          backgroundColor: narrating
              ? palette.accent.withValues(alpha: 0.26)
              : palette.success.withValues(alpha: 0.30),
          decoration: TextDecoration.underline,
          decorationStyle: TextDecorationStyle.solid,
          decorationColor: palette.success,
          decorationThickness: 2.4,
        );
      }
      spans.add(TextSpan(text: slice.text.substring(a, b), style: spanStyle));
    }

    final selectable = SelectableText.rich(
      TextSpan(style: style, children: spans),
      textAlign: TextAlign.start,
      // SelectableText on Flutter web exposes an empty disabled text field;
      // provide the plain text as a static accessibility label instead.
      semanticsLabel: slice.text,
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
              .where((h) => h.startOffset < paraEnd && h.endOffset > paraStart)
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
              if (onSetListeningStart != null)
                ContextMenuButtonItem(
                  label: 'Set listening start',
                  onPressed: () {
                    editableTextState.hideToolbar();
                    onSetListeningStart!(paraStart);
                  },
                ),
              if (onStartFromParagraph != null)
                ContextMenuButtonItem(
                  label: 'Start from paragraph',
                  onPressed: () {
                    editableTextState.hideToolbar();
                    onStartFromParagraph!();
                  },
                ),
              if (onAddBookmark != null)
                ContextMenuButtonItem(
                  label: 'Add bookmark',
                  onPressed: () {
                    editableTextState.hideToolbar();
                    onAddBookmark!(paraStart);
                  },
                ),
              if (onAddNote != null)
                ContextMenuButtonItem(
                  label: 'Add note',
                  onPressed: () {
                    editableTextState.hideToolbar();
                    onAddNote!(paraStart, paraEnd);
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
    );

    final rendered = slice.blockKind == ParagraphKind.code
        ? Container(
            key: Key('code-block-${slice.paragraphId}-${slice.startOffset}'),
            padding: const EdgeInsets.symmetric(
              horizontal: kCodeBlockHorizontalPadding,
              vertical: kCodeBlockVerticalPadding,
            ),
            decoration: BoxDecoration(
              color: codeBlockBg,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: palette.divider),
            ),
            child: selectable,
          )
        : selectable;
    final semanticRendered = slice.blockKind == ParagraphKind.heading
        ? Semantics(container: true, header: true, child: rendered)
        : rendered;

    return Padding(
      padding: EdgeInsets.only(top: topPadding),
      child: semanticRendered,
    );
  }
}
