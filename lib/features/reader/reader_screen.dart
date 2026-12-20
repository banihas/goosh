import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../config/platform_info.dart';
import '../../ui/theme.dart';
import '../extraction/extraction_types.dart';
import '../tts/narration_engine.dart';
import '../tts/narration_mini_player.dart';
import '../tts/tts_providers.dart';
import 'appearance_sheet.dart';
import 'contents_panel.dart';
import 'original_page_pane.dart';
import 'pagination/paginator.dart';
import 'reader_controller.dart';
import 'reader_figure.dart';
import 'reader_settings.dart';
import 'reader_slice_widget.dart';
import 'reader_styles.dart';
import 'text_filter_sheet.dart';

class ReaderScreen extends ConsumerStatefulWidget {
  const ReaderScreen({super.key, required this.bookId});

  final String bookId;

  @override
  ConsumerState<ReaderScreen> createState() => _ReaderScreenState();
}

class _ReaderScreenState extends ConsumerState<ReaderScreen>
    with WidgetsBindingObserver {
  final PageController _pageController = PageController();
  ReaderController? _controllerRef;
  Size? _lastViewport;
  bool? _lastTwoPage;
  int _lastSpreadCount = 0;
  bool _showContents = false;
  int? _pendingSpread;
  bool _pendingJump = false;
  int? _swipePointer;
  Offset? _swipeStart;
  Duration? _swipeStartTime;

  void _onPointerDown(PointerDownEvent event) {
    if (isWebTarget || _swipePointer != null) return;
    _swipePointer = event.pointer;
    _swipeStart = event.position;
    _swipeStartTime = event.timeStamp;
  }

  void _onPointerUp(PointerUpEvent event) {
    if (event.pointer != _swipePointer) return;
    final start = _swipeStart;
    final started = _swipeStartTime;
    _swipePointer = null;
    _swipeStart = null;
    _swipeStartTime = null;
    final controller = _controllerRef;
    if (controller == null || start == null || started == null) return;
    final delta = event.position - start;
    final elapsed = event.timeStamp - started;
    if (elapsed > const Duration(milliseconds: 550)) return;
    if (delta.dx.abs() < 48 || delta.dx.abs() < delta.dy.abs() * 1.4) return;
    if (delta.dx < 0) {
      controller.nextPage(manual: true);
    } else {
      controller.previousPage(manual: true);
    }
  }

  void _onPointerCancel(PointerCancelEvent event) {
    if (event.pointer == _swipePointer) {
      _swipePointer = null;
      _swipeStart = null;
      _swipeStartTime = null;
    }
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    final controller = _controllerRef;
    if (controller != null) {
      unawaited(controller.persistCurrentPosition());
    }
    _pageController.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.inactive ||
        state == AppLifecycleState.detached ||
        state == AppLifecycleState.hidden) {
      _controllerRef?.persistCurrentPosition();
    } else if (state == AppLifecycleState.resumed) {
      _controllerRef?.refreshNarrationAvailability();
    }
  }

  Future<void> _openSpeechSettings(
    BuildContext context,
    ReaderController controller,
  ) async {
    await context.push('/settings/speech');
    if (mounted) {
      await controller.refreshNarrationAvailability();
    }
  }

  Future<void> _handlePlayPause(
    BuildContext context,
    ReaderController controller,
  ) async {
    final engine = ref.read(narrationEngineProvider);
    final engineState = engine.state;
    final activeHere =
        engineState.bookId == widget.bookId && engineState.hasActiveSession;
    if (activeHere) {
      await controller.toggleNarration();
      return;
    }
    final ready = await controller.ensureNarrationReady();
    if (!context.mounted) return;
    if (!ready) {
      await _openSpeechSettings(context, controller);
      return;
    }
    await controller.toggleNarration();
  }

  KeyEventResult _handleKeyEvent(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent && event is! KeyRepeatEvent) {
      return KeyEventResult.ignored;
    }
    final controller = _controllerRef;
    if (controller == null) return KeyEventResult.ignored;
    final key = event.logicalKey;
    if (key == LogicalKeyboardKey.arrowRight ||
        key == LogicalKeyboardKey.pageDown) {
      controller.nextPage(manual: true);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowLeft ||
        key == LogicalKeyboardKey.pageUp) {
      controller.previousPage(manual: true);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.escape && _showContents) {
      setState(() => _showContents = false);
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  void _scheduleSpreadJump(int targetSpread) {
    if (_pendingJump && _pendingSpread == targetSpread) return;
    _pendingJump = true;
    _pendingSpread = targetSpread;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _pendingJump = false;
      if (!mounted || !_pageController.hasClients) return;
      final desired = _pendingSpread ?? targetSpread;
      final current = _pageController.page?.round();
      final maxIndex = _lastSpreadCount > 0 ? _lastSpreadCount - 1 : 0;
      final clamped = desired.clamp(0, maxIndex);
      if (current != clamped) {
        _pageController.jumpToPage(clamped);
      }
    });
  }

  Future<void> _leaveReader() async {
    await _controllerRef?.persistCurrentPosition();
    if (!mounted) return;
    if (context.canPop()) {
      context.pop();
    } else {
      context.go('/');
    }
  }

  void _openContents(BuildContext context) {
    if (isWideBrowserWidth(MediaQuery.sizeOf(context).width)) {
      setState(() => _showContents = !_showContents);
      return;
    }
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (sheetContext) => Consumer(
        builder: (context, ref, _) {
          final state = ref.watch(readerControllerProvider(widget.bookId));
          final controller = ref.read(
            readerControllerProvider(widget.bookId).notifier,
          );
          final palette = PageVoiceTheme.readerPalette(state.settings.theme);
          return ClipRRect(
            borderRadius: const BorderRadius.vertical(
              top: Radius.circular(22),
            ),
            child: SizedBox(
              height: MediaQuery.sizeOf(sheetContext).height * 0.72,
              child: ContentsPanel(
                tocEntries: state.tocEntries,
                chapters: state.chapters,
                currentChapterId: state.currentChapterId,
                highlights: state.highlights,
                palette: palette,
                snippetFor: controller.snippetForHighlight,
                onSelectToc: (entry) {
                  Navigator.of(sheetContext).pop();
                  controller.jumpToTocEntry(entry);
                },
                onSelectHighlight: (highlight) {
                  Navigator.of(sheetContext).pop();
                  controller.jumpToHighlight(highlight);
                },
                onDeleteHighlight: (highlight) {
                  controller.removeHighlight(highlight.id);
                },
                onClose: () => Navigator.of(sheetContext).pop(),
              ),
            ),
          );
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(readerControllerProvider(widget.bookId));
    final controller = ref.read(
      readerControllerProvider(widget.bookId).notifier,
    );
    _controllerRef = controller;

    if (state.loading) {
      return Scaffold(
        backgroundColor: PageVoiceTheme.readerPaper.background,
        body: const Center(child: CircularProgressIndicator()),
      );
    }
    if (!state.ready || state.book == null || state.error != null) {
      return _buildErrorView(state.error ?? 'Could not open this book.');
    }

    final settings = state.settings;
    final palette = PageVoiceTheme.readerPalette(settings.theme);
    final isWeb = isWebTarget;
    final windowWidth = MediaQuery.sizeOf(context).width;
    final wideWeb = isWideBrowserWidth(windowWidth);
    final book = state.book!;
    final hasLocalPdf = book.localPdfPath != null;

    Widget readingContent;
    if (state.originalPageVisible && hasLocalPdf && !wideWeb) {
      readingContent = OriginalPagePane(
        bookId: widget.bookId,
        targetPage: state.originalSourcePage,
        palette: palette,
        showReadingViewButton: true,
        onReadingView: controller.toggleOriginalPage,
      );
    } else if (state.originalPageVisible && hasLocalPdf && wideWeb) {
      readingContent = LayoutBuilder(
        builder: (context, constraints) {
          return Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SizedBox(
                width: constraints.maxWidth * 0.45,
                child: OriginalPagePane(
                  key: const Key('original-page-split'),
                  bookId: widget.bookId,
                  targetPage: state.originalSourcePage,
                  palette: palette,
                ),
              ),
              Container(width: 1, color: palette.divider),
              Expanded(
                child: _buildReflowPane(
                  context,
                  state,
                  palette,
                  settings,
                  isWeb,
                  controller,
                ),
              ),
            ],
          );
        },
      );
    } else {
      readingContent = _buildReflowPane(
        context,
        state,
        palette,
        settings,
        isWeb,
        controller,
      );
    }

    return Scaffold(
      backgroundColor: palette.background,
      body: Material(
        color: palette.background,
        child: SafeArea(
        child: Focus(
          autofocus: true,
          onKeyEvent: _handleKeyEvent,
          child: Column(
            children: [
              _buildTopBar(
                context,
                state,
                palette,
                controller,
              ),
              Expanded(
                child: Stack(
                  children: [
                    Positioned.fill(child: readingContent),
                    if (state.narrationActive && !state.autoFollow)
                      Positioned(
                        top: 10,
                        right: 14,
                        child: Material(
                          color: palette.surface,
                          elevation: 3,
                          shadowColor: Colors.black38,
                          borderRadius: BorderRadius.circular(20),
                          child: ActionChip(
                            key: const Key('follow-narration-chip'),
                            avatar: Icon(
                              Icons.my_location_rounded,
                              size: 16,
                              color: palette.accent,
                            ),
                            label: Text(
                              'Follow narration',
                              style: TextStyle(
                                fontFamily: 'Inter',
                                fontSize: 12.5,
                                fontWeight: FontWeight.w600,
                                color: palette.ink,
                              ),
                            ),
                            backgroundColor: palette.surface,
                            side: BorderSide(color: palette.divider),
                            onPressed: controller.enableAutoFollow,
                          ),
                        ),
                      ),
                    if (_showContents && wideWeb)
                      Positioned.fill(
                        child: _buildDesktopContentsOverlay(
                          context,
                          state,
                          palette,
                          controller,
                        ),
                      ),
                  ],
                ),
              ),
              _buildFooter(state, palette, settings),
              NarrationMiniPlayer(palette: palette),
            ],
          ),
        ),
        ),
      ),
    );
  }

  Widget _buildErrorView(String message) {
    return Scaffold(
      backgroundColor: PageVoiceTheme.readerPaper.background,
      body: SafeArea(
        child: Column(
          children: [
            Align(
              alignment: Alignment.centerLeft,
              child: IconButton(
                tooltip: 'Back',
                onPressed: () {
                  if (context.canPop()) {
                    context.pop();
                  } else {
                    context.go('/');
                  }
                },
                icon: const Icon(Icons.arrow_back_rounded),
              ),
            ),
            Expanded(
              child: Center(
                child: Padding(
                  padding: const EdgeInsets.all(32),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(
                        Icons.menu_book_outlined,
                        size: 42,
                        color: PageVoiceTheme.readerPaper.accent,
                      ),
                      const SizedBox(height: 16),
                      Text(
                        message,
                        textAlign: TextAlign.center,
                        style: const TextStyle(
                          fontFamily: 'Inter',
                          fontSize: 15,
                          height: 1.45,
                        ),
                      ),
                      const SizedBox(height: 20),
                      FilledButton(
                        onPressed: () => context.go('/library'),
                        child: const Text('Back to library'),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildTopBar(
    BuildContext context,
    ReaderState state,
    ReaderPalette palette,
    ReaderController controller,
  ) {
    final bookTitle = state.book?.title ?? '';
    final chapterTitle = state.currentChapter?.title ?? '';
    return Container(
      height: 56,
      padding: const EdgeInsets.symmetric(horizontal: 6),
      decoration: BoxDecoration(
        color: palette.background,
        border: Border(
          bottom: BorderSide(color: palette.divider.withValues(alpha: 0.7)),
        ),
      ),
      child: Row(
        children: [
          IconButton(
            key: const Key('reader-back-button'),
            tooltip: 'Back',
            onPressed: _leaveReader,
            icon: Icon(Icons.arrow_back_rounded, color: palette.ink),
          ),
          const SizedBox(width: 2),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Text(
                  bookTitle,
                  key: const Key('reader-book-title'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontFamily: 'Inter',
                    fontSize: 11,
                    height: 1.2,
                    color: palette.mutedInk,
                  ),
                ),
                Text(
                  chapterTitle,
                  key: const Key('reader-chapter-title'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontFamily: 'Inter',
                    fontSize: 13.5,
                    height: 1.25,
                    fontWeight: FontWeight.w600,
                    color: palette.ink,
                  ),
                ),
              ],
            ),
          ),
          IconButton(
            key: const Key('contents-toggle'),
            tooltip: 'Contents',
            onPressed: () => _openContents(context),
            icon: Icon(
              Icons.format_list_bulleted_rounded,
              color: palette.ink,
            ),
          ),
          IconButton(
            key: const Key('appearance-toggle'),
            tooltip: 'Appearance',
            onPressed: () => showAppearanceSheet(
              context,
              bookId: widget.bookId,
            ),
            icon: Icon(Icons.text_fields_rounded, color: palette.ink),
          ),
          IconButton(
            key: const Key('original-page-toggle'),
            tooltip: 'Original page',
            onPressed: controller.toggleOriginalPage,
            icon: Icon(
              state.originalPageVisible
                  ? Icons.auto_stories_rounded
                  : Icons.picture_as_pdf_outlined,
              color: state.originalPageVisible ? palette.accent : palette.ink,
            ),
          ),
          ValueListenableBuilder<NarrationState>(
            valueListenable: ref.read(narrationEngineProvider).stateListenable,
            builder: (context, engineState, _) {
              final activeHere =
                  engineState.bookId == widget.bookId &&
                  engineState.hasActiveSession;
              final playing = activeHere && engineState.isPlaying;
              return IconButton(
                key: const Key('play-pause-button'),
                tooltip: playing ? 'Pause narration' : 'Play narration',
                onPressed: () => _handlePlayPause(context, controller),
                icon: Icon(
                  playing ? Icons.pause_rounded : Icons.play_arrow_rounded,
                  color: palette.ink,
                ),
              );
            },
          ),
          PopupMenuButton<String>(
            key: const Key('reader-more-menu'),
            tooltip: 'More options',
            icon: Icon(Icons.more_vert, color: palette.ink),
            onSelected: (value) {
              if (value == 'text-filter') {
                showTextFilterSheet(context, bookId: widget.bookId);
              }
            },
            itemBuilder: (context) => [
              PopupMenuItem<String>(
                key: const Key('text-filter-menu-item'),
                value: 'text-filter',
                child: Row(
                  children: [
                    Icon(Icons.filter_alt_outlined, size: 18),
                    const SizedBox(width: 10),
                    const Text('Text Filter'),
                  ],
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildFooter(
    ReaderState state,
    ReaderPalette palette,
    ReaderSettings settings,
  ) {
    final chapterTitle = state.currentChapter?.title ?? '';
    final pageText = state.pageCount == 0
        ? 'Page 0 of 0'
        : 'Page ${state.pageIndex + 1} of ${state.pageCount}';
    return Container(
      height: 38,
      padding: const EdgeInsets.symmetric(horizontal: 20),
      decoration: BoxDecoration(
        color: palette.background,
        border: Border(
          top: BorderSide(color: palette.divider.withValues(alpha: 0.7)),
        ),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(
              chapterTitle,
              key: const Key('reader-footer-chapter'),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontFamily: 'Inter',
                fontSize: 11.5,
                color: palette.mutedInk,
              ),
            ),
          ),
          Text(
            pageText,
            key: const Key('reader-footer-page'),
            style: TextStyle(
              fontFamily: 'Inter',
              fontSize: 11.5,
              color: palette.mutedInk,
            ),
          ),
          const SizedBox(width: 16),
          SizedBox(
            width: 44,
            child: Text(
              '${(state.bookPercent * 100).round()}%',
              key: const Key('reader-footer-percent'),
              textAlign: TextAlign.right,
              style: TextStyle(
                fontFamily: 'Inter',
                fontSize: 11.5,
                fontWeight: FontWeight.w600,
                color: palette.mutedInk,
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildDesktopContentsOverlay(
    BuildContext context,
    ReaderState state,
    ReaderPalette palette,
    ReaderController controller,
  ) {
    return Row(
      children: [
        SizedBox(
          width: 320,
          child: Material(
            elevation: 10,
            shadowColor: Colors.black45,
            color: palette.surface,
            child: ContentsPanel(
              tocEntries: state.tocEntries,
              chapters: state.chapters,
              currentChapterId: state.currentChapterId,
              highlights: state.highlights,
              palette: palette,
              snippetFor: controller.snippetForHighlight,
              onSelectToc: (entry) {
                setState(() => _showContents = false);
                controller.jumpToTocEntry(entry);
              },
              onSelectHighlight: (highlight) {
                setState(() => _showContents = false);
                controller.jumpToHighlight(highlight);
              },
              onDeleteHighlight: (highlight) {
                controller.removeHighlight(highlight.id);
              },
              onClose: () => setState(() => _showContents = false),
            ),
          ),
        ),
        Expanded(
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => setState(() => _showContents = false),
            child: ColoredBox(color: Colors.black.withValues(alpha: 0.24)),
          ),
        ),
      ],
    );
  }

  Widget _buildReflowPane(
    BuildContext context,
    ReaderState state,
    ReaderPalette palette,
    ReaderSettings settings,
    bool isWeb,
    ReaderController controller,
  ) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final availableWidth = constraints.maxWidth;
        final availableHeight = constraints.maxHeight;
        final windowWidth = MediaQuery.sizeOf(context).width;
        // Wide browser viewports (>= 1000 logical px) pair consecutive pages.
        // The split original-page pane keeps a single reflowed page beside it.
        final canTwoPage =
            isWeb &&
            windowWidth >= kWideBrowserBreakpoint &&
            !state.originalPageVisible;
        final double slotWidth;
        final double outer;
        final double gutter;
        if (canTwoPage) {
          outer = 40;
          gutter = 48;
          slotWidth = math.max(
            80,
            ((availableWidth - outer * 2 - gutter) / 2).floorToDouble(),
          );
        } else {
          outer = 16;
          gutter = 0;
          slotWidth = math.max(80, (availableWidth - outer * 2).floorToDouble());
        }

        final textWidth = Paginator.measureWidth(
          viewportWidth: slotWidth,
          fontSize: settings.fontSize,
        ).clamp(40.0, slotWidth);
        const verticalPad = 18.0;
        final contentHeight = math.max(
          40.0,
          availableHeight - verticalPad * 2 - 6,
        );
        final viewport = Size(textWidth, contentHeight);

        if (_lastViewport != viewport || _lastTwoPage != canTwoPage) {
          _lastViewport = viewport;
          _lastTwoPage = canTwoPage;
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (!mounted) return;
            controller.updateLayout(viewport, twoPage: canTwoPage);
          });
        }

        final pages = state.pages;
        // Guard against a stale pagination mode on the first frame after the
        // reading pane changes width (e.g. toggling the original-page split).
        final twoPage = canTwoPage && state.twoPage;
        final spreadCount = pages.isEmpty
            ? 0
            : (twoPage ? (pages.length + 1) ~/ 2 : pages.length);
        _lastSpreadCount = spreadCount;
        if (spreadCount == 0) {
          return const SizedBox.shrink();
        }
        final targetSpread = twoPage
            ? (state.pageIndex ~/ 2).clamp(0, spreadCount - 1)
            : state.pageIndex.clamp(0, spreadCount - 1);
        _scheduleSpreadJump(targetSpread);

        final pageView = PageView.builder(
          key: const Key('reader-page-view'),
          controller: _pageController,
          itemCount: spreadCount,
          physics: isWeb
              ? const PageScrollPhysics()
              : const NeverScrollableScrollPhysics(),
          onPageChanged: (spread) {
            controller.onPageSettled(spread);
          },
          itemBuilder: (context, spreadIndex) {
            final leftIndex = twoPage ? spreadIndex * 2 : spreadIndex;
            final rightIndex = twoPage ? leftIndex + 1 : null;
            return Padding(
              padding: EdgeInsets.symmetric(
                horizontal: outer,
                vertical: verticalPad,
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  SizedBox(
                    key: ValueKey('reader-page-left-$spreadIndex'),
                    width: slotWidth,
                    child: _buildSinglePage(
                      context,
                      state,
                      leftIndex < pages.length
                          ? pages[leftIndex]
                          : const [],
                      textWidth,
                      palette,
                      settings,
                      controller,
                    ),
                  ),
                  if (twoPage) ...[
                    SizedBox(
                      width: gutter,
                      child: Center(
                        child: Container(
                          width: 1,
                          color: palette.divider.withValues(alpha: 0.55),
                        ),
                      ),
                    ),
                    SizedBox(
                      key: ValueKey('reader-page-right-$spreadIndex'),
                      width: slotWidth,
                      child: rightIndex! < pages.length
                          ? _buildSinglePage(
                              context,
                              state,
                              pages[rightIndex],
                              textWidth,
                              palette,
                              settings,
                              controller,
                            )
                          : const SizedBox.shrink(),
                    ),
                  ],
                ],
              ),
            );
          },
        );
        if (isWeb) return pageView;
        // On Android, swipe anywhere on the page (including over text)
        // to turn pages while SelectableText keeps long-press selection.
        return Listener(
          behavior: HitTestBehavior.translucent,
          onPointerDown: _onPointerDown,
          onPointerUp: _onPointerUp,
          onPointerCancel: _onPointerCancel,
          child: pageView,
        );
      },
    );
  }

  Widget _buildSinglePage(
    BuildContext context,
    ReaderState state,
    List<PageSlice> slices,
    double textWidth,
    ReaderPalette palette,
    ReaderSettings settings,
    ReaderController controller,
  ) {
    final paginationStyle = paginationStyleFor(settings, palette);
    return Align(
      alignment: Alignment.topCenter,
      child: SizedBox(
        width: textWidth,
        child: SingleChildScrollView(
          physics: const NeverScrollableScrollPhysics(),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              for (final slice in slices)
                if (slice.isFigure && slice.figure != null)
                  ReaderFigureBlock(
                    key: Key('figure-${slice.figure!.id}'),
                    figure: slice.figure!,
                    height:
                        slice.figureHeight ??
                        Paginator.figureHeightFor(
                          slice.figure!,
                          width: textWidth,
                          pageHeight: MediaQuery.sizeOf(context).height,
                        ),
                    spacingBefore: slice.spacingBefore,
                    palette: palette,
                  )
                else
                  ReaderSliceText(
                    key: Key(
                      'slice-${slice.paragraphId}-${slice.startOffset}',
                    ),
                    slice: slice,
                    style: switch (slice.blockKind) {
                      ParagraphKind.heading => paginationStyle.headingStyle,
                      ParagraphKind.quote => paginationStyle.quoteStyle,
                      _ => paginationStyle.bodyStyle,
                    },
                    palette: palette,
                    highlights: state.highlights,
                    narrationStart:
                        state.narrationHighlight?.paragraphId ==
                            slice.paragraphId
                        ? state.narrationHighlight!.startOffset
                        : null,
                    narrationEnd:
                        state.narrationHighlight?.paragraphId ==
                            slice.paragraphId
                        ? state.narrationHighlight!.endOffset
                        : null,
                    narrationRanges:
                        state.narrationHighlight?.paragraphId ==
                            slice.paragraphId
                        ? [
                            for (final range
                                in state.narrationHighlight!.ranges)
                              if (range.paragraphId == slice.paragraphId)
                                (
                                  start: range.startOffset,
                                  end: range.endOffset,
                                ),
                            if (state.narrationHighlight!.ranges.isEmpty)
                              (
                                start: state.narrationHighlight!.startOffset,
                                end: state.narrationHighlight!.endOffset,
                              ),
                          ]
                        : null,
                    onHighlight: (start, end) {
                      controller.addHighlight(
                        paragraphId: slice.paragraphId,
                        startOffset: start,
                        endOffset: end,
                      );
                    },
                    onRemoveHighlights: (start, end) {
                      controller.removeHighlightsOverlapping(
                        paragraphId: slice.paragraphId,
                        startOffset: start,
                        endOffset: end,
                      );
                    },
                    onListenFromHere: state.canStartNarration
                        ? (charOffset) {
                            controller.listenFromHere(
                              slice.paragraphId,
                              charOffset,
                            );
                          }
                        : null,
                  ),
            ],
          ),
        ),
      ),
    );
  }
}
