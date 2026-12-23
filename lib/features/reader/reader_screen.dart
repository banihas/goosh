import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../config/platform_info.dart';
import '../../data/database.dart';
import '../../ui/brand.dart';
import '../../ui/controls.dart';
import '../../ui/motion.dart';
import '../../ui/theme.dart';
import '../commands/command_palette_host.dart';
import '../commands/reader_ui_actions.dart';
import '../commands/shortcuts.dart';
import '../extraction/extraction_types.dart';
import '../tts/listening_ribbon.dart';
import '../tts/narration_engine.dart';
import '../tts/narration_mini_player.dart';
import '../tts/tts_providers.dart';
import '../tts/tts_settings.dart';
import '../tts/voice_source.dart';
import 'appearance_sheet.dart';
import 'continuous_reader.dart';
import 'contents_panel.dart';
import 'export_sheet.dart';
import 'image_highlight_dialog.dart';
import 'note_editor_dialog.dart';
import 'original_page_pane.dart';
import 'pagination/paginator.dart';
import 'reader_controller.dart';
import 'reader_figure.dart';
import 'reader_search_sheet.dart';
import 'reader_settings.dart';
import 'reader_slice_widget.dart';
import 'reader_styles.dart';
import 'reading_ruler.dart';
import 'sentence_gutter_ticks.dart';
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
  const ReaderScreen({
    super.key,
    required this.bookId,
    this.autoListen = false,
  });

  final String bookId;

  /// When opened from Home's Continue Listening row, reveal the listening
  /// anchor and begin playback there without moving the reading position.
  final bool autoListen;

  @override
  ConsumerState<ReaderScreen> createState() => _ReaderScreenState();
}

class _ReaderScreenState extends ConsumerState<ReaderScreen>
    with WidgetsBindingObserver {
  PageController _pageController = PageController();
  final ScrollController _continuousScrollController = ScrollController();
  final List<PageController> _retiredControllers = [];
  final FocusNode _contentsToggleFocus = FocusNode(
    debugLabel: 'ContentsToggle',
  );
  final FocusNode _appearanceToggleFocus = FocusNode(
    debugLabel: 'AppearanceToggle',
  );
  final FocusScopeNode _contentsOverlayScope = FocusScopeNode(
    debugLabel: 'ContentsOverlay',
  );
  FocusNode? _moreMenuInvokerFocus;
  bool _overlayFocusPending = false;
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
  bool _clearDesk = false;
  bool _chromeRevealed = false;
  bool _autoListenHandled = false;
  int _contentsInitialSegment = 0;
  ReaderUiActionsController? _readerActionsController;

  bool _isContinuous() {
    return ref.read(readerControllerProvider(widget.bookId)).isContinuous;
  }

  void _onPointerDown(PointerDownEvent event) {
    if (_isContinuous()) return;
    if (_swipePointer != null) return;
    // Mouse drags stay reserved for text selection; wheel/trackpad scrolling
    // and keyboard navigation still turn pages on web.
    if (event.kind == PointerDeviceKind.mouse) return;
    _swipePointer = event.pointer;
    _swipeStart = event.position;
    _swipeStartTime = event.timeStamp;
  }

  void _onPointerUp(PointerUpEvent event) {
    if (_isContinuous()) return;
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
    if (_isContinuous()) return;
    final controller = _controllerRef;
    if (controller == null) return;
    final dx = event.scrollDelta.dx;
    final dy = event.scrollDelta.dy;
    if (dx == 0 && dy == 0) return;
    final vertical = _orientation == ReaderOrientation.vertical;
    final delta = vertical ? dy : (dx.abs() > dy.abs() ? dx : dy);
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
    _readerActionsController = ref.read(readerUiActionsProvider.notifier);
    Future<void>.microtask(() {
      if (mounted) {
        _readerActionsController?.register(_buildReaderUiActions());
      }
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    final actionsController = _readerActionsController;
    final bookId = widget.bookId;
    Future<void>.microtask(() => actionsController?.clear(bookId));
    final controller = _controllerRef;
    if (controller != null) {
      unawaited(controller.persistCurrentPosition());
    }
    _pageController.dispose();
    _continuousScrollController.dispose();
    _contentsToggleFocus.dispose();
    _appearanceToggleFocus.dispose();
    _contentsOverlayScope.dispose();
    for (final retired in _retiredControllers) {
      retired.dispose();
    }
    _retiredControllers.clear();
    super.dispose();
  }

  void _restoreFocus(FocusNode? node) {
    final target = node;
    if (target == null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && target.context != null && target.canRequestFocus) {
        target.requestFocus();
      }
    });
  }

  void _restoreAfterSheet() {
    final invoker = _moreMenuInvokerFocus;
    if (invoker != null && invoker.context != null) {
      _restoreFocus(invoker);
    } else {
      _restoreFocus(_contentsToggleFocus);
    }
  }

  void _scheduleContentsOverlayFocus() {
    _overlayFocusPending = true;
  }

  void _focusContentsOverlay() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final descendants = _contentsOverlayScope.traversalDescendants.where(
        (node) => node.canRequestFocus && node.context != null,
      );
      for (final node in descendants) {
        node.requestFocus();
        return;
      }
      _contentsOverlayScope.requestFocus();
    });
  }

  void _closeFixedContents({bool restoreFocus = true}) {
    if (_fixedContentsOpen == false) return;
    setState(() => _fixedContentsOpen = false);
    if (restoreFocus) _restoreFocus(_contentsToggleFocus);
  }

  void _closeDesktopContents({bool restoreFocus = true}) {
    if (!_showContents) return;
    setState(() => _showContents = false);
    if (restoreFocus) _restoreFocus(_contentsToggleFocus);
  }

  void _showReaderSnack(String text) {
    if (!mounted) return;
    final messenger = ScaffoldMessenger.maybeOf(context);
    if (messenger == null) return;
    messenger.clearSnackBars();
    messenger.showSnackBar(SnackBar(content: Text(text)));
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

  ReaderUiActions _buildReaderUiActions() {
    return ReaderUiActions(
      bookId: widget.bookId,
      openContents: () => _openContentsAtSegment(0),
      openBookmarks: () => _openContentsAtSegment(2),
      openNotes: () => _openContentsAtSegment(3),
      openSearch: () {
        if (mounted) unawaited(_openSearch());
      },
      openAppearance: () {
        if (mounted) unawaited(_openAppearanceAction());
      },
      openTextFilter: () {
        if (mounted) unawaited(_openTextFilter());
      },
      togglePlayPause: () {
        final controller = _controllerRef;
        if (controller != null && mounted) {
          unawaited(_handlePlayPause(context, controller));
        }
      },
      toggleClearDesk: () {
        if (mounted) _toggleClearDesk();
      },
      openExport: () {
        if (mounted) unawaited(_openExport());
      },
      toggleOriginalPage: () {
        _controllerRef?.toggleOriginalPage();
      },
      nextPage: () {
        final controller = _controllerRef;
        if (controller == null) return;
        if (_isContinuous()) {
          _scrollContinuous(1);
        } else {
          controller.nextPage(manual: true);
        }
      },
      previousPage: () {
        final controller = _controllerRef;
        if (controller == null) return;
        if (_isContinuous()) {
          _scrollContinuous(-1);
        } else {
          controller.previousPage(manual: true);
        }
      },
      addBookmark: () {
        final controller = _controllerRef;
        if (controller != null) {
          unawaited(controller.addBookmarkAtCurrentPosition());
        }
      },
    );
  }

  Future<void> _openAppearanceAction() async {
    if (!mounted) return;
    await showAppearanceSheet(context, bookId: widget.bookId);
    if (mounted) _restoreFocus(_appearanceToggleFocus);
  }

  void _openContentsAtSegment(int segment) {
    if (!mounted) return;
    final settings = ref.read(readerControllerProvider(widget.bookId)).settings;
    setState(() => _contentsInitialSegment = segment);
    if (settings.fixedToc) {
      if (!isWideBrowserWidth(MediaQuery.sizeOf(context).width)) {
        setState(() => _fixedContentsOpen = true);
        _scheduleContentsOverlayFocus();
      } else {
        setState(() => _fixedContentsOpen = true);
      }
      return;
    }
    if (isWideBrowserWidth(MediaQuery.sizeOf(context).width)) {
      if (!_showContents) {
        setState(() => _showContents = true);
        _scheduleContentsOverlayFocus();
      }
      return;
    }
    unawaited(_openContents(context, settings));
  }

  void _toggleContentsShortcut() {
    if (!mounted) return;
    final settings = ref.read(readerControllerProvider(widget.bookId)).settings;
    if (settings.fixedToc) {
      unawaited(_openContents(context, settings));
      return;
    }
    _openContentsAtSegment(0);
  }

  void _changeFontSize(double delta) {
    final controller = _controllerRef;
    if (controller == null || !mounted) return;
    final settings = ref.read(readerControllerProvider(widget.bookId)).settings;
    final nextSize = (settings.fontSize + delta).clamp(
      ReaderSettings.minFontSize,
      ReaderSettings.maxFontSize,
    );
    unawaited(controller.updateSettings(settings.copyWith(fontSize: nextSize)));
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

  bool _isShortcutContextFree() => !readerTextEditingHasFocus();

  void _toggleClearDesk() {
    setState(() {
      _clearDesk = !_clearDesk;
      _chromeRevealed = false;
    });
  }

  void _revealChrome() {
    if (!_clearDesk || _chromeRevealed) return;
    setState(() => _chromeRevealed = true);
  }

  void _exitClearDesk() {
    if (!_clearDesk && !_chromeRevealed) return;
    setState(() {
      _clearDesk = false;
      _chromeRevealed = false;
    });
  }

  KeyEventResult _handleKeyEvent(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent && event is! KeyRepeatEvent) {
      return KeyEventResult.ignored;
    }
    final controller = _controllerRef;
    if (controller == null) return KeyEventResult.ignored;
    final readerState = ref.read(readerControllerProvider(widget.bookId));
    final key = event.logicalKey;
    final hardware = HardwareKeyboard.instance;
    final noModifiers =
        !hardware.isControlPressed &&
        !hardware.isMetaPressed &&
        !hardware.isAltPressed;
    if (key == LogicalKeyboardKey.space) {
      if (event is KeyDownEvent && _isShortcutContextFree() && noModifiers) {
        unawaited(_handlePlayPause(context, controller));
        return KeyEventResult.handled;
      }
      return KeyEventResult.ignored;
    }
    if (event is KeyDownEvent && _isShortcutContextFree() && noModifiers) {
      if (key == LogicalKeyboardKey.keyT) {
        _toggleContentsShortcut();
        return KeyEventResult.handled;
      }
      if (key == LogicalKeyboardKey.keyA) {
        unawaited(_openAppearanceAction());
        return KeyEventResult.handled;
      }
      if (key == LogicalKeyboardKey.slash && !hardware.isShiftPressed) {
        unawaited(_openSearch());
        return KeyEventResult.handled;
      }
      if (key == LogicalKeyboardKey.equal ||
          key == LogicalKeyboardKey.add ||
          key == LogicalKeyboardKey.numpadAdd) {
        _changeFontSize(1);
        return KeyEventResult.handled;
      }
      if (key == LogicalKeyboardKey.minus ||
          key == LogicalKeyboardKey.numpadSubtract) {
        _changeFontSize(-1);
        return KeyEventResult.handled;
      }
    }
    if (event is KeyDownEvent &&
        _isShortcutContextFree() &&
        noModifiers &&
        (key == LogicalKeyboardKey.keyJ || key == LogicalKeyboardKey.keyK)) {
      final delta = key == LogicalKeyboardKey.keyJ ? -1 : 1;
      unawaited(controller.moveListeningBySentence(delta));
      return KeyEventResult.handled;
    }
    if (event is KeyDownEvent &&
        _isShortcutContextFree() &&
        noModifiers &&
        key == LogicalKeyboardKey.keyF) {
      _toggleClearDesk();
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.escape) {
      if (_clearDesk) {
        _exitClearDesk();
        return KeyEventResult.handled;
      }
      if (readerState.settings.fixedToc && (_fixedContentsOpen ?? true)) {
        _closeFixedContents();
        return KeyEventResult.handled;
      }
      if (_showContents) {
        _closeDesktopContents();
        return KeyEventResult.handled;
      }
    }
    if (key == LogicalKeyboardKey.arrowRight ||
        key == LogicalKeyboardKey.arrowDown ||
        key == LogicalKeyboardKey.pageDown) {
      if (readerState.isContinuous) {
        _scrollContinuous(1);
      } else {
        controller.nextPage(manual: true);
      }
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowLeft ||
        key == LogicalKeyboardKey.arrowUp ||
        key == LogicalKeyboardKey.pageUp) {
      if (readerState.isContinuous) {
        _scrollContinuous(-1);
      } else {
        controller.previousPage(manual: true);
      }
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  void _scrollContinuous(int direction) {
    if (!_continuousScrollController.hasClients) return;
    final position = _continuousScrollController.position;
    final delta = position.viewportDimension * 0.85 * direction;
    final target = (position.pixels + delta).clamp(
      position.minScrollExtent,
      position.maxScrollExtent,
    );
    _continuousScrollController.jumpTo(target);
  }

  Future<void> _openSearch() async {
    if (!mounted) return;
    await showReaderSearchSheet(context, bookId: widget.bookId);
    if (mounted) _restoreAfterSheet();
  }

  Future<void> _openExport() async {
    if (!mounted) return;
    final theme = ref
        .read(readerControllerProvider(widget.bookId))
        .settings
        .theme;
    await showAnnotationExportSheet(
      context,
      bookId: widget.bookId,
      theme: theme,
    );
    if (mounted) _restoreAfterSheet();
  }

  Future<void> _openTextFilter() async {
    if (!mounted) return;
    await showTextFilterSheet(context, bookId: widget.bookId);
    if (mounted) _restoreAfterSheet();
  }

  void _deleteHighlightWithUndo(Highlight highlight) {
    final controller = _controllerRef;
    if (controller == null) return;
    unawaited(
      controller.removeHighlight(highlight.id).catchError((Object _) {}),
    );
  }

  Future<void> _highlightFigure(String figureId, String fallbackLabel) async {
    final controller = _controllerRef;
    if (controller == null || !mounted) return;
    final figure = controller.figureById(figureId);
    if (figure == null) return;
    final label = figure.label.trim().isEmpty ? fallbackLabel : figure.label;
    final note = await showFigureHighlightNoteDialog(
      context,
      figureLabel: label,
    );
    if (note == null || !mounted) return;
    await controller.addFigureImageHighlight(
      figure,
      note: note.isEmpty ? null : note,
    );
    if (mounted) _showReaderSnack('Figure highlighted');
  }

  Future<void> _editImageHighlight(ImageHighlight highlight) async {
    final controller = _controllerRef;
    if (controller == null || !mounted) return;
    final note = await showImageHighlightNoteDialog(
      context,
      title: 'Edit image highlight note',
      initialNote: highlight.note,
    );
    if (note == null || !mounted) return;
    await controller.updateImageHighlightNote(
      highlight.id,
      note.isEmpty ? null : note,
    );
    if (mounted) _showReaderSnack('Image highlight updated');
  }

  void _deleteImageHighlight(ImageHighlight highlight) {
    final controller = _controllerRef;
    if (controller == null) return;
    unawaited(
      controller
          .removeImageHighlight(highlight.id)
          .then((_) {
            if (!mounted) return;
            final messenger = ScaffoldMessenger.maybeOf(context);
            messenger?.clearSnackBars();
            messenger?.showSnackBar(
              SnackBar(
                content: const Text('Image highlight removed'),
                duration: const Duration(seconds: 6),
                action: SnackBarAction(
                  key: const Key('image-highlight-undo-action'),
                  label: 'Undo',
                  onPressed: () {
                    unawaited(controller.restoreImageHighlight(highlight));
                  },
                ),
              ),
            );
          })
          .catchError((Object _) {}),
    );
  }

  Future<void> _addPageHighlight() async {
    final controller = _controllerRef;
    if (controller == null || !mounted) return;
    final state = ref.read(readerControllerProvider(widget.bookId));
    final pageNumber = state.originalSourcePage;
    final palette = PageVoiceTheme.readerPalette(state.settings.theme);
    final saved = await showPageRegionHighlightDialog(
      context,
      bookId: widget.bookId,
      pageNumber: pageNumber,
      palette: palette,
      onSave:
          ({
            required double left,
            required double top,
            required double width,
            required double height,
            String? note,
          }) async {
            await controller.addPageImageHighlight(
              pageNumber: pageNumber,
              left: left,
              top: top,
              width: width,
              height: height,
              note: note,
            );
          },
    );
    if (saved && mounted) _showReaderSnack('Page highlight saved');
  }

  Future<void> _addNoteAt({
    String? paragraphId,
    int? startOffset,
    int? endOffset,
  }) async {
    final controller = _controllerRef;
    if (controller == null) return;
    final state = ref.read(readerControllerProvider(widget.bookId));
    if (!state.ready) return;
    final palette = PageVoiceTheme.readerPalette(state.settings.theme);
    final anchor = controller.currentAnchor;
    final pid =
        paragraphId ??
        anchor?.paragraphId ??
        state.narrationBookmark?.paragraphId;
    final start =
        startOffset ??
        anchor?.charOffset ??
        state.narrationBookmark?.startOffset ??
        0;
    final end = endOffset ?? start;
    final snippet = pid == null
        ? null
        : controller.snippetForRange(pid, start, end);
    if (!mounted) return;
    final saved = await showNoteEditorDialog(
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
        if (note == null) throw StateError('Could not anchor note');
      },
    );
    if (saved) _showReaderSnack('Note saved');
  }

  Future<void> _editNote(Note note) async {
    final controller = _controllerRef;
    if (controller == null || !mounted) return;
    final state = ref.read(readerControllerProvider(widget.bookId));
    final palette = PageVoiceTheme.readerPalette(state.settings.theme);
    final saved = await showNoteEditorDialog(
      context,
      palette: palette,
      title: 'Edit note',
      initialText: note.content,
      contextSnippet: controller.snippetForNote(note),
      onSave: (text) async {
        final updated = await controller.updateNote(note, text);
        if (updated == null) throw StateError('Note not found');
      },
    );
    if (saved) _showReaderSnack('Note updated');
  }

  Future<void> _startListeningAtSentence(
    BuildContext context,
    ReaderController controller,
    String paragraphId,
    int offset,
  ) async {
    controller.unlockSystemSpeechGesture();
    final ready = await controller.ensureNarrationReady();
    if (!context.mounted) return;
    if (!ready) {
      await _openSpeechSettings(context, controller);
      return;
    }
    await controller.listenFromHere(paragraphId, offset);
  }

  Future<void> _startListeningFromBookmark(
    BuildContext context,
    ReaderController controller,
  ) async {
    controller.unlockSystemSpeechGesture();
    final engine = ref.read(narrationEngineProvider);
    if (engine.state.bookId == widget.bookId && engine.state.hasActiveSession) {
      await controller.showListeningPosition();
      if (engine.state.status == NarrationStatus.paused ||
          engine.state.status == NarrationStatus.error) {
        await controller.toggleNarration();
      }
      return;
    }
    final ready = await controller.ensureNarrationReady();
    if (!context.mounted) return;
    if (!ready) {
      await _openSpeechSettings(context, controller);
      return;
    }
    await controller.startListeningFromBookmark();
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

  ContentsPanel _contentsPanel({
    required ReaderState state,
    required ReaderPalette palette,
    required ReaderController controller,
    VoidCallback? onClose,
    bool closeOnSelect = false,
  }) {
    void openAfterClose(VoidCallback action) {
      onClose?.call();
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) action();
      });
    }

    return ContentsPanel(
      key: ValueKey('contents-panel-$_contentsInitialSegment'),
      bookId: widget.bookId,
      initialSegment: _contentsInitialSegment,
      tocEntries: state.tocEntries,
      chapters: state.chapters,
      activeTocEntryId: state.activeTocEntryId,
      highlights: state.highlights,
      imageHighlights: state.imageHighlights,
      palette: palette,
      snippetFor: controller.snippetForHighlight,
      bookmarks: state.bookmarks,
      notes: state.notes,
      snippetForBookmark: controller.snippetForBookmark,
      snippetForNote: controller.snippetForNote,
      pageCount: state.book?.pageCount ?? 0,
      currentSourcePage: state.originalSourcePage,
      onSelectPage: (page) {
        if (closeOnSelect) onClose?.call();
        unawaited(controller.jumpToSourcePage(page));
      },
      onSelectImageHighlight: (highlight) {
        if (closeOnSelect) onClose?.call();
        unawaited(controller.jumpToImageHighlight(highlight));
      },
      onEditImageHighlight: (highlight) =>
          unawaited(_editImageHighlight(highlight)),
      onDeleteImageHighlight: _deleteImageHighlight,
      onAddPageHighlight: () => unawaited(_addPageHighlight()),
      onSelectToc: (entry) {
        if (closeOnSelect) onClose?.call();
        controller.jumpToTocEntry(entry);
      },
      onSelectHighlight: (highlight) {
        if (closeOnSelect) onClose?.call();
        controller.jumpToHighlight(highlight);
      },
      onDeleteHighlight: _deleteHighlightWithUndo,
      onRestoreHighlight: (highlight) {
        unawaited(
          controller
              .restoreHighlight(highlight.id)
              .then((_) => _showReaderSnack('Highlight restored'))
              .catchError((Object _) {}),
        );
      },
      onAddBookmark: () {
        unawaited(controller.addBookmarkAtCurrentPosition());
      },
      onSelectBookmark: (bookmark) {
        if (closeOnSelect) onClose?.call();
        unawaited(controller.jumpToBookmark(bookmark));
      },
      onDeleteBookmark: (bookmark) {
        unawaited(
          controller
              .removeBookmark(bookmark.id)
              .then((_) => _showReaderSnack('Bookmark removed'))
              .catchError((Object _) {}),
        );
      },
      onAddNote: () => unawaited(_addNoteAt()),
      onSelectNote: (note) {
        if (closeOnSelect) onClose?.call();
        unawaited(controller.jumpToNote(note));
      },
      onEditNote: (note) => unawaited(_editNote(note)),
      onDeleteNote: (note) {
        unawaited(
          controller
              .deleteNote(note.id)
              .then((_) => _showReaderSnack('Note deleted'))
              .catchError((Object _) {}),
        );
      },
      onSearch: () => openAfterClose(() => unawaited(_openSearch())),
      onExport: () => openAfterClose(() => unawaited(_openExport())),
      onClose: onClose,
    );
  }

  Future<void> _openContents(
    BuildContext context,
    ReaderSettings settings,
  ) async {
    if (settings.fixedToc) {
      final visible = _fixedContentsOpen ?? true;
      if (visible) {
        _closeFixedContents();
      } else {
        setState(() => _fixedContentsOpen = true);
        if (!isWideBrowserWidth(MediaQuery.sizeOf(context).width)) {
          _scheduleContentsOverlayFocus();
        }
      }
      return;
    }
    if (isWideBrowserWidth(MediaQuery.sizeOf(context).width)) {
      if (_showContents) {
        _closeDesktopContents();
      } else {
        setState(() => _showContents = true);
        _scheduleContentsOverlayFocus();
      }
      return;
    }
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      barrierLabel: 'Close contents',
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
              height: MediaQuery.sizeOf(sheetContext).height * 0.78,
              child: _contentsPanel(
                state: state,
                palette: palette,
                controller: controller,
                closeOnSelect: true,
                onClose: () => Navigator.of(sheetContext).pop(),
              ),
            ),
          );
        },
      ),
    );
    if (mounted) _restoreFocus(_contentsToggleFocus);
  }

  Future<void> _openRibbonTransport(
    BuildContext context,
    ReaderController controller,
    ReaderPalette palette,
  ) {
    return showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      barrierLabel: 'Close listening controls',
      constraints: const BoxConstraints(maxWidth: 560),
      sheetAnimationStyle: PageVoiceMotion.reduced(context)
          ? AnimationStyle.noAnimation
          : null,
      builder: (sheetContext) => Consumer(
        builder: (context, ref, _) {
          final state = ref.watch(readerControllerProvider(widget.bookId));
          final currentController = ref.read(
            readerControllerProvider(widget.bookId).notifier,
          );
          final engine = ref.watch(narrationEngineProvider);
          final pal = PageVoiceTheme.readerPalette(state.settings.theme);
          return ValueListenableBuilder<NarrationState>(
            valueListenable: engine.stateListenable,
            builder: (context, engineState, _) {
              final activeHere =
                  engineState.bookId == widget.bookId &&
                  engineState.hasActiveSession;
              final playing = activeHere && engineState.isPlaying;
              final excerpt =
                  (activeHere ? engineState.sentenceText : null) ??
                  currentController.currentListeningExcerpt() ??
                  'Narration';
              final percent = state.listeningPercent;
              final sentenceIndex = state.listeningSentenceIndex;
              final count = state.listeningSentenceCount;
              final chapter = currentController.currentListeningChapterTitle();
              final progressParts = [
                if (chapter != null && chapter.trim().isNotEmpty)
                  chapter.trim(),
                if (count > 0) 'Sentence ${sentenceIndex + 1} of $count',
                '${(percent * 100).round()}% listening',
              ];
              final progressText = progressParts.join(' · ');
              final statusText = engineState.status == NarrationStatus.buffering
                  ? 'Preparing sentence…'
                  : activeHere && engineState.providerId != null
                  ? voiceSourceLabel(engineState.providerId)
                  : null;
              return RibbonTransportPanel(
                palette: pal,
                excerpt: excerpt,
                percent: percent,
                progressText: progressText,
                playing: playing,
                hasActiveSession: activeHere,
                statusText: statusText,
                errorText: engineState.status == NarrationStatus.error
                    ? engineState.errorMessage
                    : null,
                close: () => Navigator.of(sheetContext).pop(),
                onStop: () => unawaited(engine.stop()),
                onListenFromHere: () async {
                  currentController.unlockSystemSpeechGesture();
                  final ready = await currentController.ensureNarrationReady();
                  if (!sheetContext.mounted) return;
                  if (!ready) {
                    Navigator.of(sheetContext).pop();
                    if (mounted) {
                      await _openSpeechSettings(context, currentController);
                    }
                    return;
                  }
                  await currentController.startListeningFromBookmark();
                },
                onTogglePlayPause: () async {
                  currentController.unlockSystemSpeechGesture();
                  if (activeHere) {
                    await currentController.toggleNarration();
                    return;
                  }
                  final ready = await currentController.ensureNarrationReady();
                  if (!sheetContext.mounted) return;
                  if (!ready) {
                    Navigator.of(sheetContext).pop();
                    if (mounted) {
                      await _openSpeechSettings(context, currentController);
                    }
                    return;
                  }
                  await currentController.startListeningFromBookmark();
                },
              );
            },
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
      if (settings.fixedToc && !wideWeb) _scheduleContentsOverlayFocus();
    }
    _orientation = settings.orientation;
    final fixedTocVisible =
        settings.fixedToc && (_fixedContentsOpen ?? settings.fixedToc);

    late Widget readingContent;

    Widget buildContents({VoidCallback? onClose, required bool closeOnSelect}) {
      return _contentsPanel(
        state: state,
        palette: palette,
        controller: controller,
        onClose: onClose,
        closeOnSelect: closeOnSelect,
      );
    }

    Widget readingStack() {
      final ribbonWidth = PageVoiceTargets.min(context);
      final hasListeningAnchor = state.narrationBookmark != null;
      final ribbonReserve = hasListeningAnchor ? ribbonWidth : 0.0;
      final rulerWrapped = settings.readingRuler
          ? ReadingRulerHost(
              palette: palette,
              lineHeightPx:
                  settings.fontSize *
                  settings.lineHeight *
                  MediaQuery.textScalerOf(context).scale(1.0),
              child: readingContent,
            )
          : readingContent;
      return Stack(
        children: [
          Positioned.fill(child: rulerWrapped),
          if (state.narrationActive && !state.autoFollow)
            PositionedDirectional(
              top: 10,
              end: 14 + ribbonReserve,
              child: MergeSemantics(
                child: Semantics(
                  button: true,
                  label: 'Follow narration',
                  onTap: controller.enableAutoFollow,
                  child: PageVoiceFocusRing(
                    color: palette.accent,
                    borderRadius: PageVoiceRadii.pill,
                    child: Material(
                      color: palette.surface,
                      borderRadius: BorderRadius.circular(PageVoiceRadii.pill),
                      child: InkWell(
                        key: const Key('follow-narration-chip'),
                        excludeFromSemantics: true,
                        borderRadius: BorderRadius.circular(
                          PageVoiceRadii.pill,
                        ),
                        onTap: controller.enableAutoFollow,
                        child: ExcludeSemantics(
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
                ),
              ),
            ),
          if (hasListeningAnchor)
            PositionedDirectional(
              end: 0,
              top: 0,
              bottom: 0,
              width: ribbonWidth,
              child: ListeningRibbon(
                key: const Key('listening-ribbon'),
                percent: state.listeningPercent,
                sentenceIndex: state.listeningSentenceIndex,
                sentenceCount: state.listeningSentenceCount,
                palette: palette,
                valueText: _ribbonValueText(state),
                onOpenTransport: () =>
                    _openRibbonTransport(context, controller, palette),
                onMoveSentence: (delta) {
                  unawaited(controller.moveListeningBySentence(delta));
                },
                onSeekFraction: (fraction) {
                  unawaited(controller.seekListeningToFraction(fraction));
                },
                onSeekStart: () {
                  unawaited(controller.seekListeningToEdge(end: false));
                },
                onSeekEnd: () {
                  unawaited(controller.seekListeningToEdge(end: true));
                },
              ),
            ),
        ],
      );
    }

    final pageHighlightCount = state.imageHighlights
        .where(
          (highlight) =>
              highlight.targetKind == 'page' &&
              highlight.pageNumber == state.originalSourcePage,
        )
        .length;
    if (state.originalPageVisible && hasLocalPdf && !wideWeb) {
      final ribbonReserve = state.narrationBookmark != null
          ? PageVoiceTargets.min(context)
          : 0.0;
      readingContent = Padding(
        padding: EdgeInsetsDirectional.only(end: ribbonReserve),
        child: OriginalPagePane(
          bookId: widget.bookId,
          targetPage: state.originalSourcePage,
          palette: palette,
          showReadingViewButton: true,
          onReadingView: controller.toggleOriginalPage,
          onOpenPages: () => _openContentsAtSegment(4),
          onHighlightRegion: () => unawaited(_addPageHighlight()),
          pageHighlightCount: pageHighlightCount,
        ),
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
                  onOpenPages: () => _openContentsAtSegment(4),
                  onHighlightRegion: () => unawaited(_addPageHighlight()),
                  pageHighlightCount: pageHighlightCount,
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

    final chromeHidden = _clearDesk && !_chromeRevealed;
    final modalFixedToc = !chromeHidden && fixedTocVisible && !wideWeb;
    final modalContents =
        !chromeHidden && !settings.fixedToc && _showContents && wideWeb;
    final modalOverlayOpen = modalFixedToc || modalContents;
    if (modalOverlayOpen && _overlayFocusPending) {
      _overlayFocusPending = false;
      _focusContentsOverlay();
    } else if (!modalOverlayOpen) {
      _overlayFocusPending = false;
    }
    if (widget.autoListen && !_autoListenHandled && state.ready) {
      _autoListenHandled = true;
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        if (!mounted || !context.mounted) return;
        await controller.showListeningPosition();
        if (!mounted || !context.mounted) return;
        await _startListeningFromBookmark(context, controller);
      });
    }

    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: PageVoiceTheme.readerSystemOverlayStyle(palette),
      child: PopScope(
        canPop: !modalOverlayOpen && !_clearDesk,
        onPopInvokedWithResult: (didPop, _) {
          if (didPop) return;
          if (modalFixedToc) {
            _closeFixedContents();
          } else if (modalContents) {
            _closeDesktopContents();
          } else if (_clearDesk) {
            _exitClearDesk();
          }
        },
        child: Scaffold(
          backgroundColor: palette.background,
          body: Material(
            color: palette.background,
            child: SafeArea(
              child: Focus(
                autofocus: true,
                onKeyEvent: _handleKeyEvent,
                child: Stack(
                  children: [
                    IgnorePointer(
                      ignoring: modalOverlayOpen,
                      child: ExcludeSemantics(
                        excluding: modalOverlayOpen,
                        child: Column(
                          children: [
                            if (!chromeHidden)
                              _buildTopBar(context, state, palette, controller)
                            else
                              _buildFocusRunningHead(state, palette),
                            Expanded(
                              child: !chromeHidden && wideWeb && fixedTocVisible
                                  ? Row(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.stretch,
                                      children: [
                                        SizedBox(
                                          width: 320,
                                          child: PageSettle(
                                            child: Material(
                                              key: const Key('fixed-toc-panel'),
                                              color: palette.surface,
                                              child: buildContents(
                                                closeOnSelect: false,
                                                onClose: () =>
                                                    _closeFixedContents(),
                                              ),
                                            ),
                                          ),
                                        ),
                                        Container(
                                          width: 1,
                                          color: palette.divider,
                                        ),
                                        Expanded(child: readingStack()),
                                      ],
                                    )
                                  : readingStack(),
                            ),
                            if (!chromeHidden &&
                                settings.pageNavButtons &&
                                !state.isContinuous)
                              _buildPageNavBar(state, palette, controller),
                            if (!chromeHidden)
                              _buildFooter(state, palette, settings),
                            if (!chromeHidden)
                              NarrationMiniPlayer(palette: palette),
                          ],
                        ),
                      ),
                    ),
                    if (modalFixedToc)
                      _buildFixedTocOverlay(
                        context,
                        state,
                        palette,
                        controller,
                        buildContents,
                        windowWidth,
                      ),
                    if (modalContents)
                      _buildDesktopContentsOverlay(
                        context,
                        state,
                        palette,
                        controller,
                      ),
                    if (chromeHidden) ...[
                      PositionedDirectional(
                        start: 0,
                        end: 0,
                        top: 0,
                        height: 20,
                        child: _EdgeRevealZone(
                          key: const Key('clear-desk-top-edge'),
                          onReveal: _revealChrome,
                        ),
                      ),
                      PositionedDirectional(
                        start: 0,
                        end: 0,
                        bottom: 0,
                        height: 20,
                        child: _EdgeRevealZone(
                          key: const Key('clear-desk-bottom-edge'),
                          onReveal: _revealChrome,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildFixedTocOverlay(
    BuildContext context,
    ReaderState state,
    ReaderPalette palette,
    ReaderController controller,
    Widget Function({VoidCallback? onClose, required bool closeOnSelect})
    buildContents,
    double windowWidth,
  ) {
    final tokens = PageVoiceTokens.of(context);
    return Stack(
      children: [
        Positioned.fill(
          child: ModalBarrier(
            dismissible: true,
            onDismiss: () => _closeFixedContents(),
            color: tokens.scrim,
            semanticsLabel: 'Close contents',
          ),
        ),
        PositionedDirectional(
          start: PageVoiceSpace.sm,
          top: PageVoiceSpace.sm,
          bottom: PageVoiceSpace.sm,
          width: math.min(320, windowWidth * 0.86),
          child: PageSettle(
            child: FocusScope(
              node: _contentsOverlayScope,
              autofocus: true,
              child: Semantics(
                scopesRoute: true,
                namesRoute: true,
                label: 'Contents',
                explicitChildNodes: true,
                child: Material(
                  key: const Key('fixed-toc-panel'),
                  color: palette.surface,
                  borderRadius: BorderRadius.circular(PageVoiceRadii.lg),
                  clipBehavior: Clip.antiAlias,
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(PageVoiceRadii.lg),
                      border: Border.all(color: palette.mutedInk),
                    ),
                    child: buildContents(
                      closeOnSelect: false,
                      onClose: () => _closeFixedContents(),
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

  Widget _buildErrorView(String message) {
    const palette = PageVoiceTheme.readerRosePineDawn;
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: PageVoiceTheme.readerSystemOverlayStyle(palette),
      child: Scaffold(
        backgroundColor: palette.background,
        body: SafeArea(
          child: Column(
            children: [
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: PageVoiceIconButton(
                  label: 'Back',
                  focusRingColor: palette.accent,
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
                        Semantics(
                          liveRegion: true,
                          child: Text(
                            message,
                            textAlign: TextAlign.center,
                            style: PageVoiceType.ui(
                              size: PageVoiceType.bodyLarge,
                              color: palette.ink,
                              height: 1.45,
                            ),
                          ),
                        ),
                        const SizedBox(height: PageVoiceSpace.xl),
                        PageVoiceFocusRing(
                          color: palette.onAccent,
                          child: FilledButton(
                            style: FilledButton.styleFrom(
                              backgroundColor: palette.accent,
                              foregroundColor: palette.onAccent,
                            ),
                            onPressed: () => context.go('/library'),
                            child: const Text('Back to library'),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  String _ribbonValueText(ReaderState state) {
    final parts = <String>[
      '${(state.listeningPercent.clamp(0.0, 1.0) * 100).round()}%',
      if (state.listeningSentenceCount > 0)
        'Sentence ${state.listeningSentenceIndex.clamp(0, state.listeningSentenceCount - 1) + 1} '
            'of ${state.listeningSentenceCount}',
    ];
    return parts.join(' · ');
  }

  Widget _buildFocusRunningHead(ReaderState state, ReaderPalette palette) {
    final bookTitle = state.book?.title.trim() ?? '';
    final chapterTitle = state.currentChapter?.title.trim() ?? '';
    final running = [
      if (bookTitle.isNotEmpty) bookTitle,
      if (chapterTitle.isNotEmpty) chapterTitle,
    ].join(' · ');
    return Container(
      key: const Key('clear-desk-running-head'),
      padding: const EdgeInsetsDirectional.fromSTEB(12, 2, 4, 2),
      decoration: BoxDecoration(
        color: palette.background,
        border: Border(
          bottom: BorderSide(color: palette.divider.withValues(alpha: 0.7)),
        ),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  running.isEmpty ? 'Goosh' : running,
                  key: const Key('clear-desk-running-title'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: PageVoiceType.ui(
                    size: PageVoiceType.labelSmall,
                    weight: FontWeight.w600,
                    color: palette.ink,
                    height: 1.25,
                  ),
                ),
              ),
              PageVoiceIconButton(
                buttonKey: const Key('clear-desk-hint'),
                label: 'Show controls (Esc or F)',
                focusRingColor: palette.accent,
                onPressed: _revealChrome,
                icon: Icon(
                  Icons.keyboard_arrow_down_rounded,
                  color: palette.ink,
                ),
              ),
            ],
          ),
          Padding(
            padding: const EdgeInsetsDirectional.only(end: 8, bottom: 4),
            child: Text(
              'Clear desk · Esc or F to show controls',
              key: const Key('clear-desk-hint-text'),
              style: PageVoiceType.ui(
                size: PageVoiceType.labelSmall,
                color: palette.mutedInk,
                height: 1.3,
              ),
            ),
          ),
        ],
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
    final largeText = MediaQuery.textScalerOf(context).scale(1.0) > 1.4;
    final titleBlock = Column(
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
        Semantics(
          header: true,
          child: Text(
            chapterTitle,
            key: const Key('reader-chapter-title'),
            maxLines: largeText ? 2 : 1,
            overflow: TextOverflow.ellipsis,
            style: PageVoiceType.displayStyle(
              size: PageVoiceType.title,
              weight: FontWeight.w600,
              color: palette.ink,
              height: 1.25,
            ),
          ),
        ),
      ],
    );
    final backButton = PageVoiceIconButton(
      buttonKey: const Key('reader-back-button'),
      label: 'Back',
      focusRingColor: palette.accent,
      onPressed: _leaveReader,
      icon: Icon(Icons.arrow_back_rounded, color: palette.ink),
    );
    final actions = <Widget>[
      PageVoiceIconButton(
        buttonKey: const Key('contents-toggle'),
        label: 'Contents',
        focusNode: _contentsToggleFocus,
        focusRingColor: palette.accent,
        onPressed: () => _openContents(context, state.settings),
        icon: Icon(Icons.format_list_bulleted_rounded, color: palette.ink),
      ),
      PageVoiceIconButton(
        buttonKey: const Key('appearance-toggle'),
        label: 'Appearance',
        focusNode: _appearanceToggleFocus,
        focusRingColor: palette.accent,
        onPressed: _openAppearanceAction,
        icon: Icon(Icons.text_fields_rounded, color: palette.ink),
      ),
      PageVoiceIconButton(
        buttonKey: const Key('original-page-toggle'),
        label: 'Original page',
        selected: state.originalPageVisible,
        focusRingColor: palette.accent,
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
          return PageVoiceIconButton(
            buttonKey: const Key('play-pause-button'),
            label: playing ? 'Pause narration' : 'Play narration',
            focusRingColor: palette.accent,
            onPressed: () => _handlePlayPause(context, controller),
            icon: Icon(
              playing ? Icons.pause_rounded : Icons.play_arrow_rounded,
              color: palette.ink,
            ),
          );
        },
      ),
      PageVoiceIconButton(
        buttonKey: const Key('clear-desk-toggle'),
        label: 'Clear desk',
        tooltip: 'Clear desk (F)',
        selected: _clearDesk,
        focusRingColor: palette.accent,
        onPressed: _toggleClearDesk,
        icon: Icon(
          _clearDesk ? Icons.fullscreen_exit_rounded : Icons.fullscreen_rounded,
          color: _clearDesk ? palette.accent : palette.ink,
        ),
      ),
      PageVoiceIconButton(
        buttonKey: const Key('reader-palette-button'),
        label: 'Commands',
        tooltip: 'Commands (Ctrl/Cmd+K)',
        focusRingColor: palette.accent,
        onPressed: () => CommandPaletteScope.maybeOf(context)?.openPalette(),
        icon: Icon(Icons.keyboard_command_key_rounded, color: palette.ink),
      ),
      PageVoiceFocusRing(
        color: palette.accent,
        child: PopupMenuButton<String>(
          key: const Key('reader-more-menu'),
          tooltip: 'More options',
          icon: Icon(Icons.more_vert, color: palette.ink),
          onOpened: () {
            _moreMenuInvokerFocus = FocusManager.instance.primaryFocus;
          },
          onSelected: (value) {
            if (value == 'text-filter') {
              unawaited(_openTextFilter());
            } else if (value == 'search') {
              unawaited(_openSearch());
            } else if (value == 'export') {
              unawaited(_openExport());
            } else if (value == 'palette') {
              CommandPaletteScope.maybeOf(context)?.openPalette();
            } else if (value == 'shortcuts') {
              showShortcutsHelpDialog(context);
            }
          },
          itemBuilder: (context) => [
            PopupMenuItem<String>(
              key: const Key('reader-search-menu-item'),
              value: 'search',
              child: Row(
                children: [
                  Icon(Icons.search_rounded, size: 18),
                  const SizedBox(width: 10),
                  const Flexible(child: Text('Search in book')),
                ],
              ),
            ),
            PopupMenuItem<String>(
              key: const Key('reader-export-menu-item'),
              value: 'export',
              child: Row(
                children: [
                  Icon(Icons.download_rounded, size: 18),
                  const SizedBox(width: 10),
                  const Flexible(child: Text('Export annotations')),
                ],
              ),
            ),
            PopupMenuItem<String>(
              key: const Key('text-filter-menu-item'),
              value: 'text-filter',
              child: Row(
                children: [
                  Icon(Icons.filter_alt_outlined, size: 18),
                  const SizedBox(width: 10),
                  const Flexible(child: Text('Text Filter')),
                ],
              ),
            ),
            PopupMenuItem<String>(
              key: const Key('reader-palette-menu-item'),
              value: 'palette',
              child: Row(
                children: [
                  Icon(Icons.keyboard_command_key_rounded, size: 18),
                  const SizedBox(width: 10),
                  const Flexible(child: Text('Commands')),
                ],
              ),
            ),
            PopupMenuItem<String>(
              key: const Key('reader-shortcuts-menu-item'),
              value: 'shortcuts',
              child: Row(
                children: [
                  Icon(Icons.keyboard_outlined, size: 18),
                  const SizedBox(width: 10),
                  const Flexible(child: Text('Keyboard shortcuts')),
                ],
              ),
            ),
          ],
        ),
      ),
    ];
    // Thin running head (book · chapter) with intrinsic height so 200% text
    // scale grows the bar instead of clipping. On very narrow widths actions
    // wrap to a second run rather than overflowing the 6–7 48 dp targets.
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
      decoration: BoxDecoration(
        color: palette.background,
        border: Border(
          bottom: BorderSide(color: palette.divider.withValues(alpha: 0.7)),
        ),
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          // 7 icon actions plus back consume ~384 dp; keep the running head
          // readable on phone widths and large text instead of squeezing it to
          // a few characters, and wrap actions to a second run.
          final stackActions = constraints.maxWidth < 620 || largeText;
          if (stackActions) {
            return Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    backButton,
                    const SizedBox(width: 2),
                    Expanded(child: titleBlock),
                  ],
                ),
                Align(
                  alignment: AlignmentDirectional.centerEnd,
                  child: Wrap(alignment: WrapAlignment.end, children: actions),
                ),
              ],
            );
          }
          return Row(
            children: [
              backButton,
              const SizedBox(width: 2),
              Expanded(child: titleBlock),
              ...actions,
            ],
          );
        },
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
          PageVoiceIconButton(
            buttonKey: const Key('previous-page-button'),
            label: 'Previous page',
            enabled: canPrevious,
            focusRingColor: palette.accent,
            onPressed: canPrevious
                ? () => controller.previousPage(manual: true)
                : null,
            icon: Icon(
              Icons.chevron_left_rounded,
              color: canPrevious ? palette.ink : palette.mutedInk,
            ),
          ),
          const SizedBox(width: PageVoiceSpace.xl),
          PageVoiceIconButton(
            buttonKey: const Key('next-page-button'),
            label: 'Next page',
            enabled: canNext,
            focusRingColor: palette.accent,
            onPressed: canNext ? () => controller.nextPage(manual: true) : null,
            icon: Icon(
              Icons.chevron_right_rounded,
              color: canNext ? palette.ink : palette.mutedInk,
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
    final pageText = state.isContinuous
        ? 'Continuous scroll'
        : state.pageCount == 0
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
                Align(
                  alignment: AlignmentDirectional.centerEnd,
                  child: pageWidget,
                ),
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
            onDismiss: () => _closeDesktopContents(),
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
              node: _contentsOverlayScope,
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
                        end: BorderSide(color: palette.mutedInk),
                      ),
                    ),
                    child: _contentsPanel(
                      state: state,
                      palette: palette,
                      controller: controller,
                      closeOnSelect: true,
                      onClose: () => _closeDesktopContents(),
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
    final ribbonReserve = state.narrationBookmark != null
        ? PageVoiceTargets.min(context)
        : 0.0;
    if (settings.layoutMode == ReaderLayoutMode.continuous) {
      final continuous = ContinuousReader(
        key: const Key('continuous-reader'),
        bookId: widget.bookId,
        scrollController: _continuousScrollController,
      );
      if (ribbonReserve <= 0) return continuous;
      return Padding(
        padding: EdgeInsetsDirectional.only(end: ribbonReserve),
        child: continuous,
      );
    }
    final layout = LayoutBuilder(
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
          slotWidth = math.max(
            80,
            (availableWidth - outer * 2).floorToDouble(),
          );
        }

        final leadingGutter = PageVoiceTargets.min(context);
        final textViewportWidth = math.max(40.0, slotWidth - leadingGutter);
        final textWidth = Paginator.measureWidth(
          viewportWidth: textViewportWidth,
          fontSize: settings.fontSize,
          maxChars: settings.measureChars.toDouble(),
        ).clamp(40.0, textViewportWidth);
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
                      leftIndex < pages.length ? pages[leftIndex] : const [],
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
    if (ribbonReserve <= 0) return layout;
    return Padding(
      padding: EdgeInsetsDirectional.only(end: ribbonReserve),
      child: layout,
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
    final leadingGutter = PageVoiceTargets.min(context);
    String? preferredParagraphId;
    String? bodyFallbackParagraphId;
    String? anyFallbackParagraphId;
    final activeParagraphId = state.narrationActive
        ? state.narrationHighlight?.paragraphId
        : null;
    final bookmarkParagraphId = state.narrationBookmark?.paragraphId;
    for (final slice in slices) {
      if (slice.isFigure || slice.text.trim().isEmpty) continue;
      anyFallbackParagraphId ??= slice.paragraphId;
      final isBody = slice.blockKind != ParagraphKind.heading;
      if (isBody) bodyFallbackParagraphId ??= slice.paragraphId;
      if (activeParagraphId != null && slice.paragraphId == activeParagraphId) {
        preferredParagraphId = activeParagraphId;
        break;
      }
      if (preferredParagraphId == null &&
          bookmarkParagraphId != null &&
          slice.paragraphId == bookmarkParagraphId &&
          isBody) {
        preferredParagraphId = bookmarkParagraphId;
      }
    }
    final currentParagraphId =
        preferredParagraphId ??
        bodyFallbackParagraphId ??
        anyFallbackParagraphId;
    // Measure the current paragraph slice's top offset so page-level gutter
    // ticks align near its sentence lines while target boxes may extend within
    // the page's reserved gutter without clipping or altering text layout.
    final scaler = MediaQuery.textScalerOf(context);
    final direction = Directionality.of(context);
    PageSlice? tickSlice;
    TextStyle? tickStyle;
    double? tickTextTop;
    var cursorY = 0.0;
    for (final slice in slices) {
      if (slice.isFigure && slice.figure != null) {
        final figureHeight =
            slice.figureHeight ??
            Paginator.figureHeightFor(
              slice.figure!,
              width: textWidth,
              pageHeight: MediaQuery.sizeOf(context).height,
            );
        cursorY += slice.spacingBefore + math.max(40.0, figureHeight);
        continue;
      }
      final style = _sliceStyleFor(slice, paginationStyle);
      final isCode = slice.blockKind == ParagraphKind.code;
      final layoutWidth = isCode
          ? math.max(24.0, textWidth - 2 * kCodeBlockHorizontalPadding)
          : textWidth;
      final painter = TextPainter(
        text: TextSpan(text: slice.text, style: style),
        textDirection: direction,
        textScaler: scaler,
        maxLines: null,
      )..layout(maxWidth: layoutWidth);
      final sliceHeight =
          slice.spacingBefore +
          painter.height +
          (isCode ? 2 * kCodeBlockVerticalPadding : 0);
      if (tickSlice == null &&
          slice.paragraphId == currentParagraphId &&
          !isCode &&
          slice.text.trim().isNotEmpty) {
        tickSlice = slice;
        tickStyle = style;
        tickTextTop = cursorY + slice.spacingBefore;
      }
      painter.dispose();
      cursorY += sliceHeight;
    }
    final tickParagraph = tickSlice == null
        ? null
        : controller.paragraphById(tickSlice.paragraphId);
    Widget? tickOverlay;
    if (tickSlice != null &&
        tickStyle != null &&
        tickParagraph != null &&
        tickTextTop != null) {
      final slice = tickSlice;
      final activeOffset =
          state.narrationHighlight?.paragraphId == slice.paragraphId
          ? state.narrationHighlight!.startOffset
          : (state.narrationBookmark?.paragraphId == slice.paragraphId
                ? state.narrationBookmark!.startOffset
                : null);
      tickOverlay = PositionedDirectional(
        start: 0,
        top: 0,
        bottom: 0,
        width: leadingGutter,
        child: SentenceGutterTicks(
          key: Key('sentence-gutter-${slice.paragraphId}'),
          slice: slice,
          paragraphContent: tickParagraph.content,
          style: tickStyle,
          textWidth: textWidth,
          palette: palette,
          topOffset: tickTextTop,
          activeOffset: activeOffset,
          onListenFromSentence: (offset) {
            unawaited(
              _startListeningAtSentence(
                context,
                controller,
                slice.paragraphId,
                offset,
              ),
            );
          },
        ),
      );
    }
    final column = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        for (final slice in slices)
          if (slice.isFigure && slice.figure != null)
            Padding(
              padding: EdgeInsetsDirectional.only(start: leadingGutter),
              child: ReaderFigureBlock(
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
                imageHighlights: [
                  for (final highlight in state.imageHighlights)
                    if (highlight.targetKind == 'figure' &&
                        highlight.figureId == slice.figure!.id)
                      highlight,
                ],
                onHighlightFigure: () => unawaited(
                  _highlightFigure(slice.figure!.id, slice.figure!.label),
                ),
                onDeleteImageHighlight: _deleteImageHighlight,
              ),
            )
          else
            _buildTextSlice(
              context,
              state,
              slice,
              leadingGutter,
              paginationStyle,
              palette,
              bookmark,
              showBookmark,
              controller,
            ),
      ],
    );
    return Align(
      alignment: Alignment.topCenter,
      child: SizedBox(
        width: leadingGutter + textWidth,
        child: SingleChildScrollView(
          physics: const NeverScrollableScrollPhysics(),
          child: Stack(
            clipBehavior: Clip.none,
            children: [column, ?tickOverlay],
          ),
        ),
      ),
    );
  }

  TextStyle _sliceStyleFor(PageSlice slice, PaginationStyle paginationStyle) {
    return switch (slice.blockKind) {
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
  }

  Widget _buildTextSlice(
    BuildContext context,
    ReaderState state,
    PageSlice slice,
    double leadingGutter,
    PaginationStyle paginationStyle,
    ReaderPalette palette,
    NarrationBookmark? bookmark,
    bool showBookmark,
    ReaderController controller,
  ) {
    final sliceStyle = _sliceStyleFor(slice, paginationStyle);
    final search = state.searchHighlight;
    final searchStart =
        search != null && search.paragraphId == slice.paragraphId
        ? search.startOffset
        : null;
    final searchEnd = search != null && search.paragraphId == slice.paragraphId
        ? search.endOffset
        : null;
    return Padding(
      padding: EdgeInsetsDirectional.only(start: leadingGutter),
      child: ReaderSliceText(
        key: Key('slice-${slice.paragraphId}-${slice.startOffset}'),
        slice: slice,
        style: sliceStyle,
        palette: palette,
        highlights: state.highlights,
        narrationStart:
            state.narrationHighlight?.paragraphId == slice.paragraphId
            ? state.narrationHighlight!.startOffset
            : null,
        narrationEnd: state.narrationHighlight?.paragraphId == slice.paragraphId
            ? state.narrationHighlight!.endOffset
            : null,
        narrationRanges:
            state.narrationHighlight?.paragraphId == slice.paragraphId
            ? [
                for (final range in state.narrationHighlight!.ranges)
                  if (range.paragraphId == slice.paragraphId)
                    (start: range.startOffset, end: range.endOffset),
                if (state.narrationHighlight!.ranges.isEmpty)
                  (
                    start: state.narrationHighlight!.startOffset,
                    end: state.narrationHighlight!.endOffset,
                  ),
              ]
            : null,
        narrationWordStart:
            state.narrationHighlight?.wordRange?.paragraphId ==
                slice.paragraphId
            ? state.narrationHighlight!.wordRange!.startOffset
            : null,
        narrationWordEnd:
            state.narrationHighlight?.wordRange?.paragraphId ==
                slice.paragraphId
            ? state.narrationHighlight!.wordRange!.endOffset
            : null,
        bookmarkStart:
            showBookmark && bookmark?.paragraphId == slice.paragraphId
            ? bookmark!.startOffset
            : null,
        bookmarkEnd: showBookmark && bookmark?.paragraphId == slice.paragraphId
            ? bookmark!.endOffset
            : null,
        searchStart: searchStart,
        searchEnd: searchEnd,
        onAddBookmark: (charOffset) {
          controller.addBookmarkAtCurrentPosition(
            paragraphId: slice.paragraphId,
            charOffset: charOffset,
          );
        },
        onAddNote: (start, end) {
          unawaited(
            _addNoteAt(
              paragraphId: slice.paragraphId,
              startOffset: start,
              endOffset: end,
            ),
          );
        },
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
                controller.listenFromHere(slice.paragraphId, charOffset);
              }
            : null,
        onSetListeningStart: (charOffset) {
          controller.setListeningStart(slice.paragraphId, charOffset);
        },
        onStartFromParagraph: state.canStartNarration
            ? () {
                controller.unlockSystemSpeechGesture();
                controller.startFromParagraph(slice.paragraphId);
              }
            : null,
      ),
    );
  }
}

class _ReaderLoadingSkeleton extends StatelessWidget {
  const _ReaderLoadingSkeleton();

  @override
  Widget build(BuildContext context) {
    const palette = PageVoiceTheme.readerRosePineDawn;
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

/// Invisible top/bottom edge zone used in Clear desk to reveal chrome on
/// hover, tap/click, or keyboard focus without requesting focus itself.
class _EdgeRevealZone extends StatefulWidget {
  const _EdgeRevealZone({super.key, required this.onReveal});

  final VoidCallback onReveal;

  @override
  State<_EdgeRevealZone> createState() => _EdgeRevealZoneState();
}

class _EdgeRevealZoneState extends State<_EdgeRevealZone> {
  final FocusNode _focusNode = FocusNode(debugLabel: 'EdgeRevealZone');

  @override
  void dispose() {
    _focusNode.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Focus(
      focusNode: _focusNode,
      canRequestFocus: true,
      onFocusChange: (focused) {
        if (focused) widget.onReveal();
      },
      child: Semantics(
        container: true,
        button: true,
        focusable: true,
        focused: _focusNode.hasFocus,
        onFocus: _focusNode.requestFocus,
        label: 'Show reading controls',
        onTap: widget.onReveal,
        child: ExcludeSemantics(
          child: MouseRegion(
            onEnter: (_) => widget.onReveal(),
            child: GestureDetector(
              behavior: HitTestBehavior.translucent,
              excludeFromSemantics: true,
              onTap: widget.onReveal,
              child: const SizedBox.expand(),
            ),
          ),
        ),
      ),
    );
  }
}
