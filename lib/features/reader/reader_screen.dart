import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../config/platform_info.dart';
import '../../ui/brand.dart';
import '../../ui/motion.dart';
import '../../ui/theme.dart';
import '../extraction/extraction_types.dart';
import '../tts/narration_engine.dart';
import '../tts/narration_mini_player.dart';
import '../tts/tts_providers.dart';
import '../tts/tts_settings.dart';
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

/// True when keyboard focus sits in editable/selection text that consumes
/// Space. Used by the reader so Space toggles narration without breaking text
/// selection or copy.
bool readerTextEditingHasFocus() {
  final focusContext = FocusManager.instance.primaryFocus?.context;
  if (focusContext == null) return false;
  if (focusContext.widget is EditableText) return true;
  return focusContext.findAncestorWidgetOfExactType<EditableText>() != null;
}

class ReaderScreen extends ConsumerStatefulWidget {
  const ReaderScreen({super.key, required this.bookId});

  final String bookId;

  @override
  ConsumerState<ReaderScreen> createState() => _ReaderScreenState();
}

class _ReaderScreenState extends ConsumerState<ReaderScreen>
    with WidgetsBindingObserver {
  PageController _pageController = PageController();
  final List<PageController> _retiredControllers = [];
  int? _controllerChapterIndex;
  int _controllerSpreadCount = -1;
  ReaderController? _controllerRef;
  Size? _lastViewport;
  bool? _lastTwoPage;
  int _lastSpreadCount = 0;
  bool _showContents = false;
  bool? _fixedContentsOpen;
  bool _lastFixedTocPref = false;
  ReaderOrientation _orientation = ReaderOrientation.horizontal;
  int? _pendingSpread;
  bool _pendingJump = false;
  int? _swipePointer;
  Offset? _swipeStart;
  Duration? _swipeStartTime;
  double _wheelAccum = 0;
  Duration? _lastWheelTurn;

  void _onPointerDown(PointerDownEvent event) {
    if (_swipePointer != null) return;
    // Mouse drags stay reserved for text selection; wheel/trackpad scrolling
    // and keyboard navigation still turn pages on web.
    if (event.kind == PointerDeviceKind.mouse) return;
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
    final vertical = _orientation == ReaderOrientation.vertical;
    final primary = vertical ? delta.dy : delta.dx;
    final secondary = vertical ? delta.dx : delta.dy;
    if (primary.abs() < 48 || primary.abs() < secondary.abs() * 1.2) return;
    if (primary < 0) {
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

  void _onPointerSignal(PointerSignalEvent event) {
    if (event is! PointerScrollEvent) return;
    final controller = _controllerRef;
    if (controller == null) return;
    final dx = event.scrollDelta.dx;
    final dy = event.scrollDelta.dy;
    if (dx == 0 && dy == 0) return;
    final vertical = _orientation == ReaderOrientation.vertical;
    final delta = vertical
        ? dy
        : (dx.abs() > dy.abs() ? dx : dy);
    if (delta == 0) return;
    final last = _lastWheelTurn;
    if (last != null &&
        event.timeStamp - last < const Duration(milliseconds: 280)) {
      return;
    }
    if (_wheelAccum != 0 && _wheelAccum.sign != delta.sign) {
      _wheelAccum = 0;
    }
    _wheelAccum += delta;
    if (_wheelAccum.abs() < 40) return;
    _lastWheelTurn = event.timeStamp;
    if (_wheelAccum > 0) {
      controller.nextPage(manual: true);
    } else {
      controller.previousPage(manual: true);
    }
    _wheelAccum = 0;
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
    for (final retired in _retiredControllers) {
      retired.dispose();
    }
    _retiredControllers.clear();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.inactive ||
        state == AppLifecycleState.detached ||
        state == AppLifecycleState.hidden) {
      _controllerRef?.persistCurrentPosition();
      if (isWebTarget) {
        final engine = ref.read(narrationEngineProvider);
        if (engine.state.providerId == kSystemTtsProviderId &&
            engine.state.isPlaying) {
          unawaited(engine.pause());
        }
      }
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
    // Establish browser speech permission synchronously inside the click before
    // any awaits for system speech.
    controller.unlockSystemSpeechGesture();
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
    if (key == LogicalKeyboardKey.space) {
      if (event is KeyDownEvent && !readerTextEditingHasFocus()) {
        unawaited(_handlePlayPause(context, controller));
        return KeyEventResult.handled;
      }
      return KeyEventResult.ignored;
    }
    if (key == LogicalKeyboardKey.arrowRight ||
        key == LogicalKeyboardKey.arrowDown ||
        key == LogicalKeyboardKey.pageDown) {
      controller.nextPage(manual: true);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowLeft ||
        key == LogicalKeyboardKey.arrowUp ||
        key == LogicalKeyboardKey.pageUp) {
      controller.previousPage(manual: true);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.escape) {
      final state = ref.read(readerControllerProvider(widget.bookId));
      if (state.settings.fixedToc && (_fixedContentsOpen ?? true)) {
        setState(() => _fixedContentsOpen = false);
        return KeyEventResult.handled;
      }
      if (_showContents) {
        setState(() => _showContents = false);
        return KeyEventResult.handled;
      }
    }
    return KeyEventResult.ignored;
  }

  void _scheduleSpreadJump(int targetSpread) {
    if (_pendingJump && _pendingSpread == targetSpread) return;
    _pendingJump = true;
    _pendingSpread = targetSpread;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_pageController.hasClients) {
        _pendingJump = false;
        return;
      }
      final desired = _pendingSpread ?? targetSpread;
      final current = _pageController.page?.round();
      final maxIndex = _lastSpreadCount > 0 ? _lastSpreadCount - 1 : 0;
      final clamped = desired.clamp(0, maxIndex);
      if (current != clamped) {
        _pageController.jumpToPage(clamped);
      }
      WidgetsBinding.instance.addPostFrameCallback((_) {
        _pendingJump = false;
      });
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

  void _openContents(BuildContext context, ReaderSettings settings) {
    if (settings.fixedToc) {
      final visible = _fixedContentsOpen ?? true;
      setState(() => _fixedContentsOpen = !visible);
      return;
    }
    if (isWideBrowserWidth(MediaQuery.sizeOf(context).width)) {
      setState(() => _showContents = !_showContents);
      return;
    }
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      sheetAnimationStyle: PageVoiceMotion.reduced(context)
          ? AnimationStyle.noAnimation
          : null,
      builder: (sheetContext) => Consumer(
        builder: (context, ref, _) {
          final state = ref.watch(readerControllerProvider(widget.bookId));
          final controller = ref.read(
            readerControllerProvider(widget.bookId).notifier,
          );
          final palette = PageVoiceTheme.readerPalette(state.settings.theme);
          return ClipRRect(
            borderRadius: const BorderRadius.vertical(
              top: Radius.circular(PageVoiceRadii.lg),
            ),
            child: SizedBox(
              height: MediaQuery.sizeOf(sheetContext).height * 0.72,
              child: ContentsPanel(
                tocEntries: state.tocEntries,
                chapters: state.chapters,
                activeTocEntryId: state.activeTocEntryId,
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
      return const _ReaderLoadingSkeleton();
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
    if (settings.fixedToc != _lastFixedTocPref) {
      _lastFixedTocPref = settings.fixedToc;
      _fixedContentsOpen = settings.fixedToc;
    }
    _orientation = settings.orientation;
    final fixedTocVisible =
        settings.fixedToc && (_fixedContentsOpen ?? settings.fixedToc);

    late Widget readingContent;

    Widget buildContents({VoidCallback? onClose, required bool closeOnSelect}) {
      return ContentsPanel(
        tocEntries: state.tocEntries,
        chapters: state.chapters,
        activeTocEntryId: state.activeTocEntryId,
        highlights: state.highlights,
        palette: palette,
        snippetFor: controller.snippetForHighlight,
        onSelectToc: (entry) {
          if (closeOnSelect) onClose?.call();
          controller.jumpToTocEntry(entry);
        },
        onSelectHighlight: (highlight) {
          if (closeOnSelect) onClose?.call();
          controller.jumpToHighlight(highlight);
        },
        onDeleteHighlight: (highlight) {
          controller.removeHighlight(highlight.id);
        },
        onClose: onClose,
      );
    }

    Widget readingStack({bool showFixedOverlay = false}) {
      final tokens = PageVoiceTokens.of(context);
      return Stack(
        children: [
          Positioned.fill(child: readingContent),
          if (state.narrationActive && !state.autoFollow)
            PositionedDirectional(
              top: 10,
              end: 14,
              child: Semantics(
                button: true,
                label: 'Follow narration',
                onTap: controller.enableAutoFollow,
                excludeSemantics: true,
                child: Material(
                  color: palette.surface,
                  borderRadius: BorderRadius.circular(PageVoiceRadii.pill),
                  child: InkWell(
                    key: const Key('follow-narration-chip'),
                    borderRadius: BorderRadius.circular(PageVoiceRadii.pill),
                    onTap: controller.enableAutoFollow,
                    child: ConstrainedBox(
                      constraints: BoxConstraints(
                        minHeight: PageVoiceTargets.min(context),
                      ),
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 14,
                          vertical: 6,
                        ),
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(
                            PageVoiceRadii.pill,
                          ),
                          border: Border.all(color: palette.divider),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(
                              Icons.my_location_rounded,
                              size: 16,
                              color: palette.accent,
                            ),
                            const SizedBox(width: PageVoiceSpace.sm),
                            Text(
                              'Follow narration',
                              style: PageVoiceType.ui(
                                size: PageVoiceType.labelSmall,
                                weight: FontWeight.w600,
                                color: palette.ink,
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
          if (!settings.fixedToc && _showContents && wideWeb)
            Positioned.fill(
              child: _buildDesktopContentsOverlay(
                context,
                state,
                palette,
                controller,
              ),
            ),
          if (showFixedOverlay)
            Positioned.fill(
              child: Stack(
                children: [
                  ModalBarrier(
                    dismissible: true,
                    onDismiss: () =>
                        setState(() => _fixedContentsOpen = false),
                    color: tokens.scrim,
                    semanticsLabel: 'Close contents',
                  ),
                  PositionedDirectional(
                    start: PageVoiceSpace.sm,
                    top: PageVoiceSpace.sm,
                    bottom: PageVoiceSpace.sm,
                    width: math.min(320, windowWidth * 0.86),
                    child: PageSettle(
                      child: FocusScope(
                        autofocus: true,
                        child: Semantics(
                          scopesRoute: true,
                          namesRoute: true,
                          label: 'Contents',
                          explicitChildNodes: true,
                          child: Material(
                            key: const Key('fixed-toc-panel'),
                            color: palette.surface,
                            borderRadius: BorderRadius.circular(
                              PageVoiceRadii.lg,
                            ),
                            clipBehavior: Clip.antiAlias,
                            child: DecoratedBox(
                              decoration: BoxDecoration(
                                borderRadius: BorderRadius.circular(
                                  PageVoiceRadii.lg,
                                ),
                                border: Border.all(color: palette.divider),
                              ),
                              child: buildContents(
                                closeOnSelect: false,
                                onClose: () => setState(
                                  () => _fixedContentsOpen = false,
                                ),
                              ),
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
      );
    }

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
                child: wideWeb && fixedTocVisible
                    ? Row(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          SizedBox(
                            width: 320,
                            child: PageSettle(
                              child: Material(
                                key: const Key('fixed-toc-panel'),
                                color: palette.surface,
                                child: buildContents(
                                  closeOnSelect: false,
                                  onClose: () => setState(
                                    () => _fixedContentsOpen = false,
                                  ),
                                ),
                              ),
                            ),
                          ),
                          Container(width: 1, color: palette.divider),
                          Expanded(child: readingStack()),
                        ],
                      )
                    : readingStack(
                        showFixedOverlay: fixedTocVisible && !wideWeb,
                      ),
              ),
              if (settings.pageNavButtons)
                _buildPageNavBar(state, palette, controller),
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
    const palette = PageVoiceTheme.readerPaper;
    return Scaffold(
      backgroundColor: palette.background,
      body: SafeArea(
        child: Column(
          children: [
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: IconButton(
                tooltip: 'Back',
                onPressed: () {
                  if (context.canPop()) {
                    context.pop();
                  } else {
                    context.go('/');
                  }
                },
                icon: Icon(Icons.arrow_back_rounded, color: palette.ink),
              ),
            ),
            Expanded(
              child: Center(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.all(32),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const PageVoiceMark(size: 48),
                      const SizedBox(height: PageVoiceSpace.lg),
                      Text(
                        message,
                        textAlign: TextAlign.center,
                        style: PageVoiceType.ui(
                          size: PageVoiceType.bodyLarge,
                          color: palette.ink,
                          height: 1.45,
                        ),
                      ),
                      const SizedBox(height: PageVoiceSpace.xl),
                      FilledButton(
                        style: FilledButton.styleFrom(
                          backgroundColor: palette.accent,
                          foregroundColor: palette.onAccent,
                        ),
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
    // Thin running head (book · chapter) with intrinsic height so 200% text
    // scale grows the bar instead of clipping.
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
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
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  bookTitle,
                  key: const Key('reader-book-title'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: PageVoiceType.ui(
                    size: PageVoiceType.labelSmall,
                    color: palette.mutedInk,
                    height: 1.2,
                  ),
                ),
                Text(
                  chapterTitle,
                  key: const Key('reader-chapter-title'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: PageVoiceType.displayStyle(
                    size: PageVoiceType.title,
                    weight: FontWeight.w600,
                    color: palette.ink,
                    height: 1.25,
                  ),
                ),
              ],
            ),
          ),
          IconButton(
            key: const Key('contents-toggle'),
            tooltip: 'Contents',
            onPressed: () => _openContents(context, state.settings),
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
          Semantics(
            button: true,
            selected: state.originalPageVisible,
            label: 'Original page',
            onTap: controller.toggleOriginalPage,
            excludeSemantics: true,
            child: IconButton(
              key: const Key('original-page-toggle'),
              tooltip: 'Original page',
              onPressed: controller.toggleOriginalPage,
              icon: Icon(
                state.originalPageVisible
                    ? Icons.auto_stories_rounded
                    : Icons.picture_as_pdf_outlined,
                color: state.originalPageVisible
                    ? palette.accent
                    : palette.ink,
              ),
            ),
          ),
          ValueListenableBuilder<NarrationState>(
            valueListenable: ref.read(narrationEngineProvider).stateListenable,
            builder: (context, engineState, _) {
              final activeHere =
                  engineState.bookId == widget.bookId &&
                  engineState.hasActiveSession;
              final playing = activeHere && engineState.isPlaying;
              return Semantics(
                button: true,
                label: playing ? 'Pause narration' : 'Play narration',
                onTap: () => _handlePlayPause(context, controller),
                excludeSemantics: true,
                child: IconButton(
                  key: const Key('play-pause-button'),
                  tooltip: playing ? 'Pause narration' : 'Play narration',
                  onPressed: () => _handlePlayPause(context, controller),
                  icon: Icon(
                    playing ? Icons.pause_rounded : Icons.play_arrow_rounded,
                    color: palette.ink,
                  ),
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

  Widget _buildPageNavBar(
    ReaderState state,
    ReaderPalette palette,
    ReaderController controller,
  ) {
    final canPrevious = state.canGoPreviousPage;
    final canNext = state.canGoNextPage;
    final minHeight = PageVoiceTargets.min(context);
    return Container(
      key: const Key('page-nav-bar'),
      constraints: BoxConstraints(minHeight: minHeight),
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 2),
      decoration: BoxDecoration(color: palette.background),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Semantics(
            button: true,
            enabled: canPrevious,
            label: 'Previous page',
            onTap: canPrevious
                ? () => controller.previousPage(manual: true)
                : null,
            excludeSemantics: true,
            child: IconButton(
              key: const Key('previous-page-button'),
              tooltip: 'Previous page',
              onPressed: canPrevious
                  ? () => controller.previousPage(manual: true)
                  : null,
              icon: Icon(
                Icons.chevron_left_rounded,
                color: canPrevious ? palette.ink : palette.mutedInk,
              ),
            ),
          ),
          const SizedBox(width: PageVoiceSpace.xl),
          Semantics(
            button: true,
            enabled: canNext,
            label: 'Next page',
            onTap: canNext ? () => controller.nextPage(manual: true) : null,
            excludeSemantics: true,
            child: IconButton(
              key: const Key('next-page-button'),
              tooltip: 'Next page',
              onPressed: canNext
                  ? () => controller.nextPage(manual: true)
                  : null,
              icon: Icon(
                Icons.chevron_right_rounded,
                color: canNext ? palette.ink : palette.mutedInk,
              ),
            ),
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
    final activeTitle = state.activeTocEntry?.title.trim() ?? '';
    final subsectionTitle =
        activeTitle.isNotEmpty && activeTitle != chapterTitle.trim()
        ? activeTitle
        : null;
    final pageText = state.pageCount == 0
        ? 'Page 0 of 0'
        : 'Page ${state.pageIndex + 1} of ${state.pageCount}';
    final footerStyle = PageVoiceType.ui(
      size: PageVoiceType.labelSmall,
      color: palette.mutedInk,
    );
    final percentText = Text(
      '${(state.bookPercent * 100).round()}%',
      key: const Key('reader-footer-percent'),
      textAlign: TextAlign.end,
      maxLines: 1,
      softWrap: false,
      style: PageVoiceType.ui(
        size: PageVoiceType.label,
        weight: FontWeight.w600,
        color: palette.mutedInk,
      ),
    );
    final pageWidget = Text(
      pageText,
      key: const Key('reader-footer-page'),
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      softWrap: false,
      style: footerStyle,
    );
    final runningFoot = Row(
      children: [
        Flexible(
          flex: 2,
          child: Text(
            chapterTitle,
            key: const Key('reader-footer-chapter'),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: footerStyle,
          ),
        ),
        if (subsectionTitle != null) ...[
          Text(' · ', maxLines: 1, style: footerStyle),
          Flexible(
            flex: 3,
            child: Text(
              subsectionTitle,
              key: const Key('reader-footer-subsection'),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: footerStyle,
            ),
          ),
        ],
      ],
    );
    return Container(
      constraints: const BoxConstraints(minHeight: 38),
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      decoration: BoxDecoration(
        color: palette.background,
        border: Border(
          top: BorderSide(color: palette.divider.withValues(alpha: 0.7)),
        ),
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final scale = MediaQuery.textScalerOf(context).scale(1.0);
          final compact = constraints.maxWidth < 360 || scale > 1.6;
          if (compact) {
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              mainAxisSize: MainAxisSize.min,
              children: [
                Row(
                  children: [
                    Expanded(child: runningFoot),
                    const SizedBox(width: PageVoiceSpace.sm),
                    percentText,
                  ],
                ),
                const SizedBox(height: PageVoiceSpace.xxs),
                Align(alignment: AlignmentDirectional.centerEnd, child: pageWidget),
              ],
            );
          }
          return Row(
            children: [
              Expanded(child: runningFoot),
              const SizedBox(width: PageVoiceSpace.sm),
              pageWidget,
              const SizedBox(width: PageVoiceSpace.md),
              percentText,
            ],
          );
        },
      ),
    );
  }

  Widget _buildDesktopContentsOverlay(
    BuildContext context,
    ReaderState state,
    ReaderPalette palette,
    ReaderController controller,
  ) {
    final tokens = PageVoiceTokens.of(context);
    return Stack(
      children: [
        Positioned.fill(
          child: ModalBarrier(
            dismissible: true,
            onDismiss: () => setState(() => _showContents = false),
            color: tokens.scrim,
            semanticsLabel: 'Close contents',
          ),
        ),
        PositionedDirectional(
          start: 0,
          top: 0,
          bottom: 0,
          width: 320,
          child: PageSettle(
            child: FocusScope(
              autofocus: true,
              child: Semantics(
                scopesRoute: true,
                namesRoute: true,
                label: 'Contents',
                explicitChildNodes: true,
                child: Material(
                  color: palette.surface,
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      border: BorderDirectional(
                        end: BorderSide(color: palette.divider),
                      ),
                    ),
                    child: ContentsPanel(
                      tocEntries: state.tocEntries,
                      chapters: state.chapters,
                      activeTocEntryId: state.activeTocEntryId,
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
              ),
            ),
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
        // Wide browser viewports (>= 1000 logical px) pair consecutive pages
        // in Auto/Two-page layouts; Single page always stays single, and the
        // split original-page pane keeps one reflowed page beside it.
        final canTwoPage =
            settings.pageLayout != ReaderPageLayout.single &&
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
        if (_controllerChapterIndex != state.chapterIndex ||
            _controllerSpreadCount != spreadCount) {
          final old = _pageController;
          _pageController = PageController(initialPage: targetSpread);
          _controllerChapterIndex = state.chapterIndex;
          _controllerSpreadCount = spreadCount;
          _retiredControllers.add(old);
          _pendingJump = true;
          _pendingSpread = targetSpread;
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (_retiredControllers.remove(old)) {
              try {
                old.dispose();
              } catch (_) {
                // Old controller may already be detached.
              }
            }
            if (mounted && _pageController.hasClients) {
              final current = _pageController.page?.round();
              if (current != targetSpread) {
                _pageController.jumpToPage(
                  targetSpread.clamp(
                    0,
                    _lastSpreadCount > 0 ? _lastSpreadCount - 1 : 0,
                  ),
                );
              }
            }
            _pendingJump = false;
          });
        } else {
          _scheduleSpreadJump(targetSpread);
        }

        final vertical = settings.orientation == ReaderOrientation.vertical;
        final pageView = PageView.builder(
          key: const Key('reader-page-view'),
          controller: _pageController,
          scrollDirection: vertical ? Axis.vertical : Axis.horizontal,
          itemCount: spreadCount,
          physics: const NeverScrollableScrollPhysics(),
          onPageChanged: (spread) {
            if (_pendingJump) return;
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
        // Swipe anywhere on the page (including over text) turns pages on
        // every target while SelectableText keeps long-press selection. Wheel
        // and trackpad scrolls also advance in both orientations.
        return Listener(
          behavior: HitTestBehavior.translucent,
          onPointerDown: _onPointerDown,
          onPointerUp: _onPointerUp,
          onPointerCancel: _onPointerCancel,
          onPointerSignal: _onPointerSignal,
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
    final bookmark = state.narrationBookmark;
    final showBookmark = bookmark != null && !state.narrationPlaying;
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
                      ParagraphKind.code =>
                        paginationStyle.codeStyle ??
                            paginationStyle.bodyStyle.copyWith(
                              fontFamily: kCodeFontFamily,
                              letterSpacing: 0,
                            ),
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
                    bookmarkStart: showBookmark &&
                            bookmark.paragraphId == slice.paragraphId
                        ? bookmark.startOffset
                        : null,
                    bookmarkEnd: showBookmark &&
                            bookmark.paragraphId == slice.paragraphId
                        ? bookmark.endOffset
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
                            controller.unlockSystemSpeechGesture();
                            controller.listenFromHere(
                              slice.paragraphId,
                              charOffset,
                            );
                          }
                        : null,
                    onSetListeningStart: (charOffset) {
                      controller.setListeningStart(
                        slice.paragraphId,
                        charOffset,
                      );
                    },
                    onStartFromParagraph: state.canStartNarration
                        ? () {
                            controller.unlockSystemSpeechGesture();
                            controller.startFromParagraph(slice.paragraphId);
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

class _ReaderLoadingSkeleton extends StatelessWidget {
  const _ReaderLoadingSkeleton();

  @override
  Widget build(BuildContext context) {
    const palette = PageVoiceTheme.readerPaper;
    final fill = palette.ink.withValues(alpha: 0.08);
    Widget line(double widthFactor) => FractionallySizedBox(
      widthFactor: widthFactor,
      child: Container(
        height: 14,
        decoration: BoxDecoration(
          color: fill,
          borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
        ),
      ),
    );
    return Scaffold(
      backgroundColor: palette.background,
      body: SafeArea(
        child: Semantics(
          label: 'Opening book',
          child: Padding(
            padding: const EdgeInsets.fromLTRB(24, 18, 24, 24),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: 180,
                  height: 22,
                  decoration: BoxDecoration(
                    color: fill,
                    borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
                  ),
                ),
                const SizedBox(height: PageVoiceSpace.xl),
                for (final factor in const [1.0, 0.96, 0.99, 0.72]) ...[
                  Align(
                    alignment: Alignment.center,
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 640),
                      child: Column(
                        children: [
                          line(factor),
                          const SizedBox(height: PageVoiceSpace.md),
                        ],
                      ),
                    ),
                  ),
                ],
                const SizedBox(height: PageVoiceSpace.lg),
                for (final factor in const [0.98, 0.93, 1.0, 0.88]) ...[
                  Align(
                    alignment: Alignment.center,
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 640),
                      child: Column(
                        children: [
                          line(factor),
                          const SizedBox(height: PageVoiceSpace.md),
                        ],
                      ),
                    ),
                  ),
                ],
                const Spacer(),
                const PageVoiceMark(size: 26),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
