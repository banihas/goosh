import 'dart:async';
import 'dart:math' as math;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/database.dart';
import '../../ui/theme.dart';
import '../extraction/extraction_types.dart';
import 'image_highlight_dialog.dart';
import 'note_editor_dialog.dart';
import 'pagination/paginator.dart';
import 'reader_controller.dart';
import 'reader_figure.dart';
import 'reader_settings.dart';
import 'reader_slice_widget.dart';
import 'reader_styles.dart';
import 'sentence_gutter_ticks.dart';

/// One lazily built continuous-scroll block: an inline figure or a paragraph.
class _FlowEntry {
  _FlowEntry.paragraph({
    required this.paragraph,
    required this.chapterId,
    required this.index,
  }) : figure = null,
       beforeParagraphId = null;

  _FlowEntry.figure({
    required this.figure,
    required this.chapterId,
    required this.index,
  }) : paragraph = null,
       beforeParagraphId = null;

  final Paragraph? paragraph;
  final Figure? figure;
  final String chapterId;
  final int index;
  final String? beforeParagraphId;

  bool get isFigure => figure != null;
}

/// Continuous vertical-scroll reading view built from reflowed paragraphs and
/// figures. Lazy `ListView.builder` renders items incrementally; reading
/// position tracks paragraph + character offset; narration highlight,
/// listening ribbon, sentence gutter ticks, search jumps, TOC active tracking,
/// and auto-follow all reuse the reader controller.
class ContinuousReader extends ConsumerStatefulWidget {
  const ContinuousReader({
    super.key,
    required this.bookId,
    required this.scrollController,
  });

  final String bookId;
  final ScrollController scrollController;

  @override
  ConsumerState<ContinuousReader> createState() => _ContinuousReaderState();
}

class _ContinuousReaderState extends ConsumerState<ContinuousReader> {
  final Map<int, GlobalKey> _itemKeys = {};
  final Map<int, double> _measuredHeights = {};
  final GlobalKey _rootKey = GlobalKey();
  List<_FlowEntry> _entries = const [];
  String _entriesSignature = '';
  String? _lastReportedParagraph;
  int _lastReportedOffset = -1;
  int _lastJumpRequest = 0;
  bool _handlingJump = false;
  bool _didInitialJump = false;
  Timer? _persistTimer;
  String? _pendingPersistParagraph;
  int _pendingPersistOffset = 0;

  ReaderController get _controller =>
      ref.read(readerControllerProvider(widget.bookId).notifier);

  @override
  void dispose() {
    _persistTimer?.cancel();
    super.dispose();
  }

  List<_FlowEntry> _buildEntries(ReaderController controller) {
    final entries = <_FlowEntry>[];
    var index = 0;
    for (final chapter in controller.allChapters) {
      final paragraphs = controller.paragraphsForChapter(chapter.id);
      final figures = [...controller.figuresForChapter(chapter.id)]
        ..sort((a, b) => a.orderIndex.compareTo(b.orderIndex));
      final before = <String, List<Figure>>{};
      final tail = <Figure>[];
      for (final figure in figures) {
        final target = figure.beforeParagraphId;
        if (target == null) {
          tail.add(figure);
        } else {
          before.putIfAbsent(target, () => <Figure>[]).add(figure);
        }
      }
      final consumed = <String>{};
      for (final paragraph in paragraphs) {
        final leading = before[paragraph.id];
        if (leading != null) {
          consumed.add(paragraph.id);
          for (final figure in leading) {
            entries.add(
              _FlowEntry.figure(
                figure: figure,
                chapterId: chapter.id,
                index: index++,
              ),
            );
          }
        }
        if (ParagraphKind.fromWire(paragraph.kind) ==
                ParagraphKind.pagePlaceholder ||
            paragraph.content.isEmpty) {
          continue;
        }
        entries.add(
          _FlowEntry.paragraph(
            paragraph: paragraph,
            chapterId: chapter.id,
            index: index++,
          ),
        );
      }
      for (final entry in before.entries) {
        if (consumed.contains(entry.key)) continue;
        for (final figure in entry.value) {
          entries.add(
            _FlowEntry.figure(
              figure: figure,
              chapterId: chapter.id,
              index: index++,
            ),
          );
        }
      }
      for (final figure in tail) {
        entries.add(
          _FlowEntry.figure(
            figure: figure,
            chapterId: chapter.id,
            index: index++,
          ),
        );
      }
    }
    return entries;
  }

  GlobalKey _keyFor(int index) =>
      _itemKeys.putIfAbsent(index, () => GlobalKey(debugLabel: 'flow-$index'));

  _FlowEntry? _paragraphEntryAtOrAfter(int index) {
    final last = math.max(0, _entries.length - 1);
    final start = index.clamp(0, last).toInt();
    for (var i = start; i < _entries.length; i++) {
      if (!_entries[i].isFigure) return _entries[i];
    }
    for (var i = start - 1; i >= 0; i--) {
      if (!_entries[i].isFigure) return _entries[i];
    }
    return null;
  }

  int? _indexOfParagraph(String paragraphId) {
    for (var i = 0; i < _entries.length; i++) {
      final entry = _entries[i];
      final paragraph = entry.paragraph;
      if (paragraph != null && paragraph.id == paragraphId) return i;
    }
    return null;
  }

  RenderBox? get _rootBox {
    final render = _rootKey.currentContext?.findRenderObject();
    return render is RenderBox && render.attached ? render : null;
  }

  double _estimateOffsetForIndex(int target) {
    if (_entries.isEmpty) return 0;
    final measuredTotal = _measuredHeights.values.fold<double>(
      0,
      (sum, h) => sum + h,
    );
    final average = _measuredHeights.isEmpty
        ? 180.0
        : math.max(48.0, measuredTotal / _measuredHeights.length);
    var offset = 0.0;
    for (var i = 0; i < target && i < _entries.length; i++) {
      offset += _measuredHeights[i] ?? average;
    }
    return offset;
  }

  Future<void> _scrollToParagraph(
    String paragraphId,
    int charOffset, {
    bool persist = false,
  }) async {
    final index = _indexOfParagraph(paragraphId);
    if (index == null) return;
    _handlingJump = true;
    try {
      final ctx = _itemKeys[index]?.currentContext;
      if (ctx != null) {
        await Scrollable.ensureVisible(
          ctx,
          alignment: 0.06,
          duration: const Duration(milliseconds: 0),
        );
      } else if (widget.scrollController.hasClients) {
        final target = _estimateOffsetForIndex(index)
            .clamp(0.0, widget.scrollController.position.maxScrollExtent);
        widget.scrollController.jumpTo(target);
        await WidgetsBinding.instance.endOfFrame;
        if (!mounted) return;
        final built = _itemKeys[index]?.currentContext;
        if (built != null && built.mounted) {
          await Scrollable.ensureVisible(
            built,
            alignment: 0.06,
            duration: const Duration(milliseconds: 0),
          );
        }
      }
      if (mounted) {
        _lastReportedParagraph = paragraphId;
        _lastReportedOffset = charOffset;
        _controller.updateContinuousPosition(
          paragraphId: paragraphId,
          charOffset: charOffset,
        );
        if (persist) {
          unawaited(_controller.persistContinuousPosition());
        }
      }
    } finally {
      _handlingJump = false;
    }
  }

  void _syncVisiblePosition() {
    if (!mounted || _handlingJump || _entries.isEmpty) return;
    final root = _rootBox;
    if (root == null || !root.hasSize) return;
    int? chosenIndex;
    double chosenTop = double.infinity;
    double chosenHeight = 1;
    for (var i = 0; i < _entries.length; i++) {
      final itemContext = _itemKeys[i]?.currentContext;
      if (itemContext == null) continue;
      final box = itemContext.findRenderObject();
      if (box is! RenderBox || !box.attached || !box.hasSize) continue;
      final top = box.localToGlobal(Offset.zero, ancestor: root).dy;
      final height = box.size.height;
      _measuredHeights[i] = height;
      if (top <= 8 && top + height > 8) {
        chosenIndex = i;
        chosenTop = top;
        chosenHeight = height;
        break;
      }
      if (top > 8 && top < chosenTop) {
        chosenTop = top;
        chosenIndex = i;
        chosenHeight = height;
      }
    }
    if (chosenIndex == null) return;
    final entry = _entries[chosenIndex];
    String paragraphId;
    int charOffset = 0;
    if (entry.isFigure) {
      final anchor = _paragraphEntryAtOrAfter(chosenIndex);
      if (anchor == null || anchor.paragraph == null) return;
      paragraphId = anchor.paragraph!.id;
      charOffset = 0;
    } else {
      final paragraph = entry.paragraph!;
      paragraphId = paragraph.id;
      final fraction = chosenTop <= 0
          ? ((-chosenTop) / chosenHeight).clamp(0.0, 1.0)
          : 0.0;
      final maxOffset = math.max(0, paragraph.content.length - 1);
      charOffset = (paragraph.content.length * fraction).round().clamp(
        0,
        maxOffset,
      );
    }
    final sameParagraph = paragraphId == _lastReportedParagraph;
    if (sameParagraph &&
        (charOffset - _lastReportedOffset).abs() < 6 &&
        charOffset != 0) {
      return;
    }
    _lastReportedParagraph = paragraphId;
    _lastReportedOffset = charOffset;
    _controller.updateContinuousPosition(
      paragraphId: paragraphId,
      charOffset: charOffset,
    );
    _pendingPersistParagraph = paragraphId;
    _pendingPersistOffset = charOffset;
    _persistTimer?.cancel();
    _persistTimer = Timer(const Duration(milliseconds: 280), () {
      final pid = _pendingPersistParagraph;
      if (pid == null || !mounted) return;
      _controller.updateContinuousPosition(
        paragraphId: pid,
        charOffset: _pendingPersistOffset,
      );
      unawaited(_controller.persistContinuousPosition());
    });
  }

  bool _onScrollNotification(ScrollNotification notification) {
    if (notification.depth != 0) return false;
    if (_handlingJump) return false;
    final state = ref.read(readerControllerProvider(widget.bookId));
    if (state.narrationActive &&
        state.autoFollow &&
        notification is ScrollStartNotification &&
        notification.dragDetails != null) {
      _controller.notifyManualReadingMove();
    }
    if (notification is ScrollUpdateNotification ||
        notification is ScrollEndNotification) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _syncVisiblePosition();
      });
    }
    return false;
  }

  Future<void> _addNoteAtSelection(
    ReaderPalette palette,
    String paragraphId,
    int startOffset,
    int endOffset,
  ) async {
    final controller = _controller;
    final snippet = controller.snippetForRange(
      paragraphId,
      startOffset,
      endOffset,
    );
    await showNoteEditorDialog(
      context,
      palette: palette,
      title: 'Add note',
      contextSnippet: snippet,
      onSave: (text) async {
        final note = await controller.addNote(
          paragraphId: paragraphId,
          startOffset: startOffset,
          endOffset: endOffset,
          text: text,
        );
        if (note == null) throw StateError('No note anchor');
      },
    );
  }

  Future<void> _addBookmarkAt(
    ReaderPalette palette,
    String paragraphId,
    int charOffset,
  ) async {
    final bookmark = await _controller.addBookmarkAtCurrentPosition(
      paragraphId: paragraphId,
      charOffset: charOffset,
    );
    if (bookmark != null && mounted) {
      ScaffoldMessenger.maybeOf(context)
          ?.showSnackBar(const SnackBar(content: Text('Bookmark added')));
    }
  }

  Widget _buildParagraph(
    BuildContext context,
    _FlowEntry entry,
    ReaderState state,
    ReaderPalette palette,
    ReaderSettings settings,
    ReaderController controller,
    PaginationStyle paginationStyle,
    double textWidth,
    double leadingGutter,
    double spacingBefore,
    double pageHeight,
  ) {
    final paragraph = entry.paragraph!;
    final kind = ParagraphKind.fromWire(paragraph.kind);
    final slice = PageSlice(
      paragraphId: paragraph.id,
      text: paragraph.content,
      startOffset: 0,
      endOffset: paragraph.content.length,
      blockKind: kind,
      sourcePage: paragraph.sourcePage,
      spacingBefore: spacingBefore,
      inlineCodeRuns:
          controller.layoutForParagraph(paragraph.id)?.inlineCodeRuns ??
          const [],
    );
    final style = switch (kind) {
      ParagraphKind.heading => paginationStyle.headingStyle,
      ParagraphKind.quote => paginationStyle.quoteStyle,
      ParagraphKind.code =>
        paginationStyle.codeStyle ??
            paginationStyle.bodyStyle.copyWith(
              fontFamily: kCodeFontFamily,
              letterSpacing: 0,
            ),
      _ => paginationStyle.bodyStyle,
    };
    final bookmark = state.narrationBookmark;
    final showBookmark = bookmark != null && !state.narrationPlaying;
    final bookmarkMatch = showBookmark && bookmark.paragraphId == paragraph.id
        ? bookmark
        : null;
    final search = state.searchHighlight;
    final searchMatch = search != null && search.paragraphId == paragraph.id
        ? search
        : null;
    final narration = state.narrationHighlight;
    final narrationMatch =
        narration != null && narration.paragraphId == paragraph.id
        ? narration
        : null;
    final activeOffset = state.narrationHighlight?.paragraphId == paragraph.id
        ? state.narrationHighlight!.startOffset
        : (bookmark?.paragraphId == paragraph.id
              ? bookmark!.startOffset
              : null);
    final text = ReaderSliceText(
      key: Key('continuous-slice-${paragraph.id}'),
      slice: slice,
      style: style,
      palette: palette,
      highlights: state.highlights,
      narrationStart: narrationMatch?.startOffset,
      narrationEnd: narrationMatch?.endOffset,
      narrationRanges: narrationMatch == null
          ? null
          : [
              for (final range in narrationMatch.ranges)
                if (range.paragraphId == paragraph.id)
                  (start: range.startOffset, end: range.endOffset),
              if (narrationMatch.ranges.isEmpty)
                (
                  start: narrationMatch.startOffset,
                  end: narrationMatch.endOffset,
                ),
            ],
      narrationWordStart:
          narrationMatch?.wordRange?.paragraphId == paragraph.id
          ? narrationMatch!.wordRange!.startOffset
          : null,
      narrationWordEnd: narrationMatch?.wordRange?.paragraphId == paragraph.id
          ? narrationMatch!.wordRange!.endOffset
          : null,
      bookmarkStart: bookmarkMatch?.startOffset,
      bookmarkEnd: bookmarkMatch?.endOffset,
      searchStart: searchMatch?.startOffset,
      searchEnd: searchMatch?.endOffset,
      onHighlight: (start, end) {
        controller.addHighlight(
          paragraphId: paragraph.id,
          startOffset: start,
          endOffset: end,
        );
      },
      onRemoveHighlights: (start, end) {
        controller.removeHighlightsOverlapping(
          paragraphId: paragraph.id,
          startOffset: start,
          endOffset: end,
        );
      },
      onListenFromHere: state.canStartNarration
          ? (charOffset) {
              controller.unlockSystemSpeechGesture();
              controller.listenFromHere(paragraph.id, charOffset);
            }
          : null,
      onSetListeningStart: (charOffset) {
        controller.setListeningStart(paragraph.id, charOffset);
      },
      onStartFromParagraph: state.canStartNarration
          ? () {
              controller.unlockSystemSpeechGesture();
              controller.startFromParagraph(paragraph.id);
            }
          : null,
      onAddBookmark: (charOffset) =>
          unawaited(_addBookmarkAt(palette, paragraph.id, charOffset)),
      onAddNote: (start, end) =>
          unawaited(_addNoteAtSelection(palette, paragraph.id, start, end)),
    );

    Widget? ticks;
    if (kind != ParagraphKind.code && paragraph.content.trim().isNotEmpty) {
      ticks = PositionedDirectional(
        start: 0,
        top: 0,
        bottom: 0,
        width: leadingGutter,
        child: SentenceGutterTicks(
          key: Key('continuous-gutter-${paragraph.id}'),
          slice: slice,
          paragraphContent: paragraph.content,
          style: style,
          textWidth: textWidth,
          palette: palette,
          topOffset: spacingBefore,
          activeOffset: activeOffset,
          onListenFromSentence: (offset) {
            controller.unlockSystemSpeechGesture();
            controller.listenFromHere(paragraph.id, offset);
          },
        ),
      );
    }

    return Align(
      alignment: Alignment.topCenter,
      child: SizedBox(
        width: leadingGutter + textWidth,
        child: Stack(
          clipBehavior: Clip.none,
          children: [
            Padding(
              padding: EdgeInsetsDirectional.only(start: leadingGutter),
              child: text,
            ),
            ?ticks,
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(readerControllerProvider(widget.bookId));
    final controller = ref.read(
      readerControllerProvider(widget.bookId).notifier,
    );
    final settings = state.settings;
    final palette = PageVoiceTheme.readerPalette(settings.theme);
    final chapters = controller.allChapters;
    final paragraphCount = controller.allParagraphs.length;
    final figureCount = chapters.fold<int>(
      0,
      (sum, chapter) => sum + controller.figuresForChapter(chapter.id).length,
    );
    final signature = '${chapters.length}:$paragraphCount:$figureCount';
    if (signature != _entriesSignature || _entries.isEmpty) {
      _entriesSignature = signature;
      _entries = _buildEntries(controller);
      _itemKeys.clear();
      _measuredHeights.clear();
    }

    final targetJump = state.jumpRequestId;
    if (targetJump != _lastJumpRequest && state.jumpParagraphId != null) {
      _lastJumpRequest = targetJump;
      _didInitialJump = true;
      final paragraphId = state.jumpParagraphId!;
      final charOffset = state.jumpCharOffset;
      final narrationFollow =
          state.narrationActive && state.narrationPlaying && state.autoFollow;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        unawaited(
          _scrollToParagraph(
            paragraphId,
            charOffset,
            persist: !narrationFollow,
          ),
        );
      });
    } else if (!_didInitialJump && state.ready) {
      _didInitialJump = true;
      final anchor = controller.continuousAnchor;
      final initialParagraph =
          anchor?.paragraphId ??
          state.narrationBookmark?.paragraphId ??
          (_entries.isEmpty
              ? null
              : _paragraphEntryAtOrAfter(0)?.paragraph?.id);
      if (initialParagraph != null) {
        final offset = anchor?.charOffset ?? 0;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (!mounted) return;
          unawaited(
            _scrollToParagraph(initialParagraph, offset, persist: false),
          );
        });
      }
    }

    return LayoutBuilder(
      builder: (context, constraints) {
        final availableWidth = constraints.maxWidth;
        final height = constraints.maxHeight;
        final leadingGutter = PageVoiceTargets.min(context);
        final outer = availableWidth >= 700 ? 32.0 : 16.0;
        final usable = math.max(40.0, availableWidth - outer * 2);
        final textWidth = Paginator.measureWidth(
          viewportWidth: math.max(40.0, usable - leadingGutter),
          fontSize: settings.fontSize,
          maxChars: settings.measureChars.toDouble(),
        ).clamp(40.0, usable);
        final paginationStyle = paginationStyleFor(settings, palette);

        return NotificationListener<ScrollNotification>(
          onNotification: _onScrollNotification,
          child: ListView.builder(
            key: _rootKey,
            controller: widget.scrollController,
            padding: EdgeInsets.fromLTRB(outer, 18, outer, 48),
            itemCount: _entries.length,
            scrollCacheExtent: const ScrollCacheExtent.pixels(1400),
            itemBuilder: (context, index) {
              final entry = _entries[index];
              final previous = index > 0 ? _entries[index - 1] : null;
              double gap = 0;
              if (previous != null) {
                final prevKind = previous.paragraph == null
                    ? ParagraphKind.body
                    : ParagraphKind.fromWire(previous.paragraph!.kind);
                final curKind = entry.paragraph == null
                    ? ParagraphKind.body
                    : ParagraphKind.fromWire(entry.paragraph!.kind);
                if (prevKind == ParagraphKind.heading ||
                    curKind == ParagraphKind.heading) {
                  gap = paginationStyle.headingSpacing;
                } else {
                  gap = paginationStyle.paragraphSpacing;
                }
              }
              final child = entry.isFigure
                  ? Align(
                      alignment: Alignment.topCenter,
                      child: SizedBox(
                        width: leadingGutter + textWidth,
                        child: Padding(
                          padding: EdgeInsetsDirectional.only(
                            start: leadingGutter,
                          ),
                          child: ReaderFigureBlock(
                            figure: FlowFigure(
                              id: entry.figure!.id,
                              imagePath: entry.figure!.imagePath,
                              label: entry.figure!.label,
                              aspectRatio:
                                  entry.figure!.intrinsicWidth > 0 &&
                                      entry.figure!.intrinsicHeight > 0
                                  ? entry.figure!.intrinsicWidth /
                                        entry.figure!.intrinsicHeight
                                  : (entry.figure!.width > 0 &&
                                            entry.figure!.height > 0
                                        ? entry.figure!.width /
                                              entry.figure!.height
                                        : 1.0),
                              sourcePage: entry.figure!.sourcePage,
                            ),
                            height: Paginator.figureHeightFor(
                              FlowFigure(
                                id: entry.figure!.id,
                                imagePath: entry.figure!.imagePath,
                                label: entry.figure!.label,
                                aspectRatio:
                                    entry.figure!.intrinsicWidth > 0 &&
                                        entry.figure!.intrinsicHeight > 0
                                    ? entry.figure!.intrinsicWidth /
                                          entry.figure!.intrinsicHeight
                                    : (entry.figure!.width > 0 &&
                                              entry.figure!.height > 0
                                          ? entry.figure!.width /
                                                entry.figure!.height
                                          : 1.0),
                                sourcePage: entry.figure!.sourcePage,
                              ),
                              width: textWidth,
                              pageHeight: height,
                            ),
                            spacingBefore: gap,
                            palette: palette,
                            imageHighlights: [
                              for (final highlight in state.imageHighlights)
                                if (highlight.targetKind == 'figure' &&
                                    highlight.figureId == entry.figure!.id)
                                  highlight,
                            ],
                            onHighlightFigure: () async {
                              final figure = entry.figure!;
                              final note =
                                  await showFigureHighlightNoteDialog(
                                    context,
                                    figureLabel: figure.label,
                                  );
                              if (note == null) return;
                              await _controller.addFigureImageHighlight(
                                figure,
                                note: note.isEmpty ? null : note,
                              );
                              if (context.mounted) {
                                ScaffoldMessenger.maybeOf(
                                  context,
                                )?.showSnackBar(
                                  const SnackBar(
                                    content: Text('Figure highlighted'),
                                  ),
                                );
                              }
                            },
                            onDeleteImageHighlight: (highlight) {
                              final messenger = ScaffoldMessenger.maybeOf(
                                context,
                              );
                              unawaited(
                                _controller
                                    .removeImageHighlight(highlight.id)
                                    .then((_) {
                                      if (!context.mounted) return;
                                      messenger?.clearSnackBars();
                                      messenger?.showSnackBar(
                                        SnackBar(
                                          content: const Text(
                                            'Image highlight removed',
                                          ),
                                          duration: const Duration(seconds: 6),
                                          action: SnackBarAction(
                                            label: 'Undo',
                                            onPressed: () {
                                              unawaited(
                                                _controller
                                                    .restoreImageHighlight(
                                                      highlight,
                                                    ),
                                              );
                                            },
                                          ),
                                        ),
                                      );
                                    })
                                    .catchError((Object _) {}),
                              );
                            },
                          ),
                        ),
                      ),
                    )
                  : _buildParagraph(
                      context,
                      entry,
                      state,
                      palette,
                      settings,
                      controller,
                      paginationStyle,
                      textWidth,
                      leadingGutter,
                      gap,
                      height,
                    );
              return KeyedSubtree(
                key: _keyFor(index),
                child: RepaintBoundary(child: child),
              );
            },
          ),
        );
      },
    );
  }
}
