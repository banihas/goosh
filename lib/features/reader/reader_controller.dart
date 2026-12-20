import 'dart:async';
import 'dart:ui' show Size;

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/book_repository.dart';
import '../../data/data_providers.dart';
import '../../data/database.dart';
import '../../ui/theme.dart';
import '../extraction/extraction_types.dart';
import '../extraction/paragraph_layout.dart';
import '../import/import_service.dart';
import '../tts/narration_engine.dart';
import '../tts/tts_chunker.dart';
import '../tts/tts_models.dart';
import '../tts/tts_providers.dart';
import '../tts/tts_provider.dart';
import '../tts/text_filter_settings.dart';
import '../tts/tts_settings.dart';
import 'pagination/paginator.dart';
import 'reader_settings.dart';
import 'reader_styles.dart';
import 'toc_active.dart';

const Object _unsetReaderState = Object();

/// Active narration highlight in paragraph-relative offsets.
@immutable
class NarrationHighlight {
  const NarrationHighlight({
    required this.paragraphId,
    required this.startOffset,
    required this.endOffset,
    required this.sourcePage,
    this.ranges = const [],
  });

  final String paragraphId;
  final int startOffset;
  final int endOffset;
  final int sourcePage;

  /// Original paragraph ranges to highlight; when filters remove spans there
  /// may be several disjoint ranges so skipped spans are never highlighted.
  final List<NarrationRange> ranges;

  @override
  bool operator ==(Object other) =>
      other is NarrationHighlight &&
      other.paragraphId == paragraphId &&
      other.startOffset == startOffset &&
      other.endOffset == endOffset &&
      other.sourcePage == sourcePage &&
      listEquals(other.ranges, ranges);

  @override
  int get hashCode => Object.hash(
    paragraphId,
    startOffset,
    endOffset,
    sourcePage,
    Object.hashAll(ranges),
  );
}

@immutable
class ReaderState {
  const ReaderState({
    this.loading = true,
    this.ready = false,
    this.error,
    this.book,
    this.chapters = const [],
    this.tocEntries = const [],
    this.highlights = const [],
    this.settings = ReaderSettings.defaults,
    this.textFilter = TextFilterSettings.defaults,
    this.chapterIndex = 0,
    this.pages = const [],
    this.pageIndex = 0,
    this.bookPercent = 0,
    this.activeTocEntryId,
    this.originalPageVisible = false,
    this.twoPage = false,
    this.autoFollow = true,
    this.narrationSourcePage,
    this.ttsSettings = const TtsSettings(),
    this.narrationAvailable = false,
    this.narrationActive = false,
    this.narrationHighlight,
  });

  final bool loading;
  final bool ready;
  final String? error;
  final Book? book;
  final List<Chapter> chapters;
  final List<TocEntry> tocEntries;
  final List<Highlight> highlights;
  final ReaderSettings settings;

  /// App-wide narration text filter preferences (never alters displayed text).
  final TextFilterSettings textFilter;
  final int chapterIndex;

  /// Paginated virtual pages for the current chapter.
  final List<List<PageSlice>> pages;
  final int pageIndex;
  final double bookPercent;

  /// Single most-specific active table-of-contents entry for the current
  /// reading location, or null when the chapter has no usable TOC targets.
  final String? activeTocEntryId;
  final bool originalPageVisible;
  final bool twoPage;
  final bool autoFollow;

  /// When narration is active, the source page of the active segment; the
  /// original-page view follows it while audio plays.
  final int? narrationSourcePage;

  final TtsSettings ttsSettings;

  /// True when an API key is stored for the selected TTS provider.
  final bool narrationAvailable;

  /// True while the narration engine has an active session for this book.
  final bool narrationActive;

  /// Active segment/sentence highlight while narration runs for this book.
  final NarrationHighlight? narrationHighlight;

  bool get canStartNarration =>
      narrationAvailable &&
      ttsSettings.modelId.isNotEmpty &&
      (ttsSettings.providerId != 'elevenlabs' || ttsSettings.voiceId.isNotEmpty);

  Chapter? get currentChapter =>
      chapterIndex >= 0 && chapterIndex < chapters.length
      ? chapters[chapterIndex]
      : null;

  String? get currentChapterId => currentChapter?.id;

  TocEntry? get activeTocEntry {
    final id = activeTocEntryId;
    if (id == null) return null;
    for (final entry in tocEntries) {
      if (entry.id == id) return entry;
    }
    return null;
  }

  int get pageCount => pages.length;

  List<PageSlice> get currentSlices =>
      pageIndex >= 0 && pageIndex < pages.length ? pages[pageIndex] : const [];

  /// First source page on the current page (or the chapter start page).
  int get currentSourcePage {
    if (currentSlices.isNotEmpty) return currentSlices.first.sourcePage;
    return currentChapter?.startPage ?? 1;
  }

  /// Original-page viewer target: narration segment page while playing,
  /// otherwise the current reflowed page's source page.
  int get originalSourcePage =>
      narrationHighlight?.sourcePage ?? narrationSourcePage ?? currentSourcePage;

  ReaderState copyWith({
    bool? loading,
    bool? ready,
    String? error,
    Book? book,
    List<Chapter>? chapters,
    List<TocEntry>? tocEntries,
    List<Highlight>? highlights,
    ReaderSettings? settings,
    TextFilterSettings? textFilter,
    int? chapterIndex,
    List<List<PageSlice>>? pages,
    int? pageIndex,
    double? bookPercent,
    Object? activeTocEntryId = _unsetReaderState,
    bool? originalPageVisible,
    bool? twoPage,
    bool? autoFollow,
    int? narrationSourcePage,
    bool clearNarrationSourcePage = false,
    TtsSettings? ttsSettings,
    bool? narrationAvailable,
    bool? narrationActive,
    Object? narrationHighlight = _unsetReaderState,
  }) {
    return ReaderState(
      loading: loading ?? this.loading,
      ready: ready ?? this.ready,
      error: error ?? this.error,
      book: book ?? this.book,
      chapters: chapters ?? this.chapters,
      tocEntries: tocEntries ?? this.tocEntries,
      highlights: highlights ?? this.highlights,
      settings: settings ?? this.settings,
      textFilter: textFilter ?? this.textFilter,
      chapterIndex: chapterIndex ?? this.chapterIndex,
      pages: pages ?? this.pages,
      pageIndex: pageIndex ?? this.pageIndex,
      bookPercent: bookPercent ?? this.bookPercent,
      activeTocEntryId: activeTocEntryId == _unsetReaderState
          ? this.activeTocEntryId
          : activeTocEntryId as String?,
      originalPageVisible: originalPageVisible ?? this.originalPageVisible,
      twoPage: twoPage ?? this.twoPage,
      autoFollow: autoFollow ?? this.autoFollow,
      narrationSourcePage: clearNarrationSourcePage
          ? null
          : (narrationSourcePage ?? this.narrationSourcePage),
      ttsSettings: ttsSettings ?? this.ttsSettings,
      narrationAvailable: narrationAvailable ?? this.narrationAvailable,
      narrationActive: narrationActive ?? this.narrationActive,
      narrationHighlight: narrationHighlight == _unsetReaderState
          ? this.narrationHighlight
          : narrationHighlight as NarrationHighlight?,
    );
  }
}

final readerControllerProvider =
    NotifierProvider.family<ReaderController, ReaderState, String>(
      ReaderController.new,
    );

class ReaderController extends Notifier<ReaderState> {
  ReaderController(this.bookId);

  final String bookId;

  List<Chapter> _chapters = [];
  List<TocEntry> _tocEntries = [];
  List<Paragraph> _allParagraphs = [];
  final Map<String, List<Paragraph>> _paragraphsByChapter = {};
  final Map<String, Paragraph> _paragraphById = {};
  final Map<String, int> _paragraphOrderById = {};
  final Map<String, String> _paragraphChapterById = {};
  List<Highlight> _highlights = [];
  final Map<String, ParagraphLayout> _layoutByParagraph = {};
  final Map<String, List<Figure>> _figuresByChapter = {};
  String? _pinnedTocAnchorParagraphId;
  ReadingPosition? _position;
  Size? _viewportSize;
  bool _twoPage = false;
  bool _resumed = false;
  bool _loaded = false;
  bool _finished = false;
  Future<void> _saveChain = Future.value();

  NarrationEngine get _engine => ref.read(narrationEngineProvider);

  @override
  ReaderState build() {
    final repository = ref.read(bookRepositoryProvider);
    final subscription = repository
        .watchActiveHighlights(bookId)
        .listen((highlights) {
          _highlights = highlights;
          if (_loaded) {
            state = state.copyWith(highlights: highlights);
          }
        });
    ref.onDispose(subscription.cancel);
    final engine = ref.read(narrationEngineProvider);
    engine.stateListenable.addListener(_onEngineStateChanged);
    ref.onDispose(
      () => engine.stateListenable.removeListener(_onEngineStateChanged),
    );
    Future<void>.microtask(_load);
    return const ReaderState();
  }

  BookRepository get _repository => ref.read(bookRepositoryProvider);

  List<Chapter> get allChapters => _chapters;
  List<TocEntry> get allTocEntries => _tocEntries;
  List<Paragraph> get allParagraphs => _allParagraphs;

  List<Paragraph> paragraphsForChapter(String chapterId) =>
      _paragraphsByChapter[chapterId] ?? const [];

  Paragraph? paragraphById(String paragraphId) => _paragraphById[paragraphId];

  Future<void> _load() async {
    try {
      final repository = _repository;
      var book = await repository.getBook(bookId);
      if (book == null || book.deletedAt != null) {
        state = state.copyWith(
          loading: false,
          ready: false,
          error: 'This book is no longer in your library.',
        );
        return;
      }
      if (book.localPdfPath == null) {
        state = state.copyWith(
          loading: false,
          ready: false,
          error:
              "The PDF for this book isn't on this device. Import it from your library to read it.",
        );
        return;
      }

      final reconciled = await ref
          .read(importServiceProvider)
          .reconcileExtractionIfNeeded(bookId);
      if (reconciled) {
        book = await repository.getBook(bookId) ?? book;
      }

      final settingsRow = await repository.getSettings();
      final settings = ReaderSettings.decode(settingsRow.readerJson);
      final textFilter = TextFilterSettings.decode(
        settingsRow.textFilterJson,
      );
      final chapters = await repository.getChapters(bookId);
      final tocEntries = await repository.getTocEntries(bookId);
      final paragraphs = await repository.getParagraphs(bookId);
      final layoutRows = await repository.getParagraphLayouts(bookId);
      final figures = await repository.getFigures(bookId);
      final position = await repository.getReadingPosition(bookId);

      _chapters = chapters;
      _tocEntries = tocEntries;
      _allParagraphs = paragraphs;
      _paragraphsByChapter.clear();
      _paragraphById.clear();
      _paragraphOrderById.clear();
      _paragraphChapterById.clear();
      for (var i = 0; i < paragraphs.length; i++) {
        final paragraph = paragraphs[i];
        _paragraphsByChapter
            .putIfAbsent(paragraph.chapterId, () => <Paragraph>[])
            .add(paragraph);
        _paragraphById[paragraph.id] = paragraph;
        _paragraphOrderById[paragraph.id] = i;
        _paragraphChapterById[paragraph.id] = paragraph.chapterId;
      }
      _layoutByParagraph
        ..clear()
        ..addEntries(
          layoutRows.map(
            (row) => MapEntry(
              row.paragraphId,
              ParagraphLayout.decode(row.layoutJson),
            ),
          ),
        );
      _figuresByChapter.clear();
      for (final figure in figures) {
        _figuresByChapter
            .putIfAbsent(figure.chapterId, () => <Figure>[])
            .add(figure);
      }
      _position = position;
      _finished = position?.finished ?? false;
      _loaded = true;

      var chapterIndex = 0;
      if (position != null) {
        final index = chapters.indexWhere((c) => c.id == position.chapterId);
        if (index >= 0) chapterIndex = index;
      }
      if (chapters.isEmpty) chapterIndex = -1;

      state = _withActiveToc(
        state.copyWith(
          loading: false,
          ready: true,
          book: book,
          chapters: chapters,
          tocEntries: tocEntries,
          highlights: _highlights,
          settings: settings,
          textFilter: textFilter,
          chapterIndex: chapterIndex < 0 ? 0 : chapterIndex,
        ),
      );
      await repository.updateLastOpened(bookId);
      await refreshNarrationAvailability();
      _onEngineStateChanged();
      if (_viewportSize != null && !_resumed) {
        _resumeFromSavedPosition();
        _resumed = true;
      }
    } on ExtractionException catch (error) {
      state = state.copyWith(loading: false, error: error.message);
    } catch (_) {
      state = state.copyWith(loading: false, error: 'Could not open this book.');
    }
  }

  /// Called by the reader layout when the reading viewport changes. The
  /// current chapter is repaginated and the exact paragraph/offset anchor is
  /// preserved (or the saved position is restored on first layout).
  void updateLayout(Size viewportSize, {required bool twoPage}) {
    if (!state.ready) return;
    if (viewportSize.width <= 0 || viewportSize.height <= 0) return;
    final unchanged = _viewportSize == viewportSize && _twoPage == twoPage;
    if (unchanged && _resumed) return;

    final anchor = _currentAnchor();
    final previousPageIndex = state.pageIndex;
    _viewportSize = viewportSize;
    _twoPage = twoPage;

    if (!_resumed) {
      _resumeFromSavedPosition();
      _resumed = true;
      return;
    }
    if (_chapters.isEmpty ||
        state.chapterIndex < 0 ||
        state.chapterIndex >= _chapters.length) {
      state = _withActiveToc(
        state.copyWith(
          twoPage: twoPage,
          pages: const [],
          pageIndex: 0,
          bookPercent: 0,
        ),
      );
      return;
    }
    final pagination = _paginateChapter(state.chapterIndex);
    var pageIndex = previousPageIndex;
    if (pagination.pages.isNotEmpty) {
      if (anchor != null) {
        pageIndex =
            pagination.pageForAnchor(anchor.paragraphId, anchor.charOffset) ??
            pagination.pageForParagraph(anchor.paragraphId) ??
            previousPageIndex.clamp(0, pagination.pageCount - 1);
      } else {
        pageIndex = previousPageIndex.clamp(0, pagination.pageCount - 1);
      }
      pageIndex = _spreadStart(pageIndex, pagination.pageCount);
    }
    _setPages(state.chapterIndex, pagination.pages, pageIndex);
  }

  void _resumeFromSavedPosition() {
    if (_chapters.isEmpty) {
      state = _withActiveToc(
        state.copyWith(
          pages: const [],
          pageIndex: 0,
          chapterIndex: 0,
          twoPage: _twoPage,
          bookPercent: 0,
        ),
      );
      return;
    }
    final saved = _position;
    var chapterIndex = 0;
    if (saved != null) {
      final index = _chapters.indexWhere((c) => c.id == saved.chapterId);
      if (index >= 0) chapterIndex = index;
    }
    // If the saved chapter has no content, fall back to the first paragraph of
    // the book (first chapter that has paragraphs).
    if (paragraphsForChapter(_chapters[chapterIndex].id).isEmpty) {
      final firstWithContent = _chapters.indexWhere(
        (c) => paragraphsForChapter(c.id).isNotEmpty,
      );
      if (firstWithContent >= 0) chapterIndex = firstWithContent;
    }
    final pagination = _paginateChapter(chapterIndex);
    var pageIndex = 0;
    if (saved != null && pagination.pages.isNotEmpty) {
      pageIndex =
          pagination.pageForAnchor(saved.paragraphId, saved.charOffset) ??
          pagination.pageForParagraph(saved.paragraphId) ??
          0;
    }
    if (pagination.pages.isNotEmpty) {
      pageIndex = _spreadStart(pageIndex, pagination.pageCount);
    }
    _setPages(chapterIndex, pagination.pages, pageIndex);
  }

  int _spreadStart(int page, int pageCount) {
    if (pageCount <= 0) return 0;
    var result = page.clamp(0, pageCount - 1);
    if (_twoPage && result.isOdd) result -= 1;
    return result;
  }

  FlowFigure _flowFigure(Figure figure) {
    var aspect = 1.0;
    if (figure.intrinsicWidth > 0 && figure.intrinsicHeight > 0) {
      aspect = figure.intrinsicWidth / figure.intrinsicHeight;
    } else if (figure.width > 0 && figure.height > 0) {
      aspect = figure.width / figure.height;
    }
    return FlowFigure(
      id: figure.id,
      imagePath: figure.imagePath,
      label: figure.label,
      aspectRatio: aspect,
      sourcePage: figure.sourcePage,
    );
  }

  PaginationResult _paginateChapter(int chapterIndex) {
    final viewport = _viewportSize;
    if (viewport == null) return const PaginationResult(pages: []);
    final chapter = _chapters[chapterIndex];
    final paragraphs = _paragraphsByChapter[chapter.id] ?? const <Paragraph>[];
    final settings = state.settings;
    final palette = PageVoiceTheme.readerPalette(settings.theme);
    final style = paginationStyleFor(settings, palette);
    final figures = [...?_figuresByChapter[chapter.id]]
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
    final blocks = <FlowBlock>[];
    final consumed = <String>{};
    for (final paragraph in paragraphs) {
      final leading = before[paragraph.id];
      if (leading != null) {
        consumed.add(paragraph.id);
        for (final figure in leading) {
          blocks.add(FlowBlock.figure(figure: _flowFigure(figure)));
        }
      }
      blocks.add(
        FlowBlock(
          paragraphId: paragraph.id,
          text: paragraph.content,
          kind: ParagraphKind.fromWire(paragraph.kind),
          sourcePage: paragraph.sourcePage,
          inlineCodeRuns:
              _layoutByParagraph[paragraph.id]?.inlineCodeRuns ?? const [],
        ),
      );
    }
    for (final entry in before.entries) {
      if (consumed.contains(entry.key)) continue;
      for (final figure in entry.value) {
        blocks.add(FlowBlock.figure(figure: _flowFigure(figure)));
      }
    }
    for (final figure in tail) {
      blocks.add(FlowBlock.figure(figure: _flowFigure(figure)));
    }
    return const Paginator().paginate(
      blocks: blocks,
      viewportSize: viewport,
      style: style,
    );
  }

  void _setPages(
    int chapterIndex,
    List<List<PageSlice>> pages,
    int pageIndex,
  ) {
    final clamped = pages.isEmpty
        ? 0
        : pageIndex.clamp(0, pages.length - 1);
    state = _withActiveToc(
      state.copyWith(
        chapterIndex: chapterIndex,
        pages: pages,
        pageIndex: clamped,
        twoPage: _twoPage,
        bookPercent: _computePercentForPage(clamped, pages),
      ),
    );
  }

  String? _anchorParagraphIdForActiveToc(ReaderState next) {
    if (next.pages.isEmpty) return null;
    final index = next.pageIndex.clamp(0, next.pages.length - 1);
    final currentFirst = _firstTextSlice(next.pages[index]);
    if (currentFirst != null) return currentFirst.paragraphId;
    // Figure-only page: keep the previous text anchor in this chapter when
    // available so an upcoming subsection heading is not highlighted early.
    for (var p = index - 1; p >= 0; p--) {
      final slice = _firstTextSlice(next.pages[p]);
      if (slice != null) return slice.paragraphId;
    }
    for (var p = index + 1; p < next.pages.length; p++) {
      final slice = _firstTextSlice(next.pages[p]);
      if (slice != null) return slice.paragraphId;
    }
    return null;
  }

  ReaderState _withActiveToc(ReaderState next) {
    final active = resolveActiveTocEntryId(
      tocEntries: _tocEntries,
      currentChapterId: next.currentChapterId,
      paragraphOrderById: _paragraphOrderById,
      paragraphChapterById: _paragraphChapterById,
      anchorParagraphId:
          _pinnedTocAnchorParagraphId ??
          _anchorParagraphIdForActiveToc(next),
    );
    return next.copyWith(activeTocEntryId: active);
  }

  PageSlice? _firstTextSlice(List<PageSlice> slices) {
    for (final slice in slices) {
      if (!slice.isFigure) return slice;
    }
    return null;
  }

  PageSlice? _textAnchorSliceForPage(
    int pageIndex,
    List<List<PageSlice>> pages,
  ) {
    if (pages.isEmpty) return null;
    final p = pageIndex.clamp(0, pages.length - 1);
    final direct = _firstTextSlice(pages[p]);
    if (direct != null) return direct;
    for (var i = p + 1; i < pages.length; i++) {
      final slice = _firstTextSlice(pages[i]);
      if (slice != null) return slice;
    }
    for (var i = p - 1; i >= 0; i--) {
      final slice = _firstTextSlice(pages[i]);
      if (slice != null) return slice;
    }
    return null;
  }

  double _computePercentForPage(int pageIndex, List<List<PageSlice>> pages) {
    if (pages.isEmpty || _allParagraphs.isEmpty) return 0;
    final p = pageIndex.clamp(0, pages.length - 1);
    final slices = pages[p];
    final first = _firstTextSlice(slices);
    if (first == null) return state.bookPercent;
    return _percentForParagraph(first.paragraphId);
  }

  double _percentForParagraph(String paragraphId) {
    if (_allParagraphs.isEmpty) return 0;
    final order = _paragraphOrderById[paragraphId];
    if (order == null) return state.bookPercent;
    return ((order + 1) / _allParagraphs.length).clamp(0.0, 1.0);
  }

  ({String paragraphId, int charOffset})? _currentAnchor() {
    if (state.pages.isEmpty) return null;
    final index = state.pageIndex.clamp(0, state.pages.length - 1);
    final slices = state.pages[index];
    final first = _firstTextSlice(slices);
    if (first == null) return null;
    return (paragraphId: first.paragraphId, charOffset: first.startOffset);
  }

  bool _containsLastParagraph(int pageIndex, List<List<PageSlice>> pages) {
    if (_allParagraphs.isEmpty) return false;
    final lastId = _allParagraphs.last.id;
    final candidates = <int>[pageIndex, if (_twoPage) pageIndex + 1];
    for (final p in candidates) {
      if (p < 0 || p >= pages.length) continue;
      for (final slice in pages[p]) {
        if (slice.paragraphId == lastId) return true;
      }
    }
    return false;
  }

  ({
    String chapterId,
    String paragraphId,
    int charOffset,
    double percent,
    bool finished,
  })?
  _snapshotCurrentPosition() {
    if (!state.ready || state.pages.isEmpty || _chapters.isEmpty) return null;
    final p = state.pageIndex.clamp(0, state.pages.length - 1);
    final slices = state.pages[p];
    if (slices.isEmpty) return null;
    final chapterIndex = state.chapterIndex.clamp(0, _chapters.length - 1);
    final chapter = _chapters[chapterIndex];
    final first = _textAnchorSliceForPage(p, state.pages);
    if (first == null) return null;
    if (_containsLastParagraph(p, state.pages)) _finished = true;
    final percent = _finished
        ? 1.0
        : _percentForParagraph(first.paragraphId).clamp(0.0, 1.0);
    return (
      chapterId: chapter.id,
      paragraphId: first.paragraphId,
      charOffset: first.startOffset,
      percent: percent,
      finished: _finished,
    );
  }

  Future<void> _persistPosition() {
    final snapshot = _snapshotCurrentPosition();
    if (snapshot == null) return Future.value();
    final repository = _repository;
    _saveChain = _saveChain
        .catchError((Object _) {})
        .then(
          (_) => repository.saveReadingPosition(
            bookId: bookId,
            chapterId: snapshot.chapterId,
            paragraphId: snapshot.paragraphId,
            charOffset: snapshot.charOffset,
            percent: snapshot.percent,
            finished: snapshot.finished,
          ),
        );
    return _saveChain;
  }

  /// Persist the current position; called on app pause and when leaving.
  Future<void> persistCurrentPosition() => _persistPosition();

  /// Called when the PageView settles on a spread.
  void onPageSettled(int spreadIndex) {
    if (!state.ready || state.pages.isEmpty) return;
    final pageCount = state.pages.length;
    final rawTarget = _twoPage ? spreadIndex * 2 : spreadIndex;
    final target = rawTarget.clamp(0, pageCount - 1);
    if (target != state.pageIndex) {
      // The PageView moved without controller pre-updating pageIndex: a
      // manual swipe/turn during narration stops auto-follow.
      _notifyManualPageTurn();
      _pinnedTocAnchorParagraphId = null;
      state = _withActiveToc(
        state.copyWith(
          pageIndex: target,
          bookPercent: _computePercentForPage(target, state.pages),
        ),
      );
    }
    unawaited(_persistPosition());
  }

  void _moveToPage(int target) {
    _pinnedTocAnchorParagraphId = null;
    state = _withActiveToc(
      state.copyWith(
        pageIndex: target,
        bookPercent: _computePercentForPage(target, state.pages),
      ),
    );
  }

  bool _moveToNeighborChapter({required bool forward}) {
    if (_viewportSize == null || _chapters.isEmpty) return false;
    _pinnedTocAnchorParagraphId = null;
    final current = state.chapterIndex.clamp(0, _chapters.length - 1);
    var target = current + (forward ? 1 : -1);
    while (target >= 0 && target < _chapters.length) {
      final pagination = _paginateChapter(target);
      if (pagination.pages.isNotEmpty) {
        if (forward) {
          _setPages(target, pagination.pages, 0);
        } else {
          final lastPage = _spreadStart(
            pagination.pageCount - 1,
            pagination.pageCount,
          );
          _setPages(target, pagination.pages, lastPage);
        }
        return true;
      }
      target += forward ? 1 : -1;
    }
    return false;
  }

  void nextPage({bool manual = false}) {
    if (!state.ready || state.pages.isEmpty) return;
    if (manual) _notifyManualPageTurn();
    final pageCount = state.pages.length;
    var moved = false;
    if (_twoPage) {
      final spread = state.pageIndex ~/ 2;
      final next = (spread + 1) * 2;
      if (next < pageCount) {
        _moveToPage(next);
        moved = true;
      } else {
        moved = _moveToNeighborChapter(forward: true);
      }
    } else {
      if (state.pageIndex < pageCount - 1) {
        _moveToPage(state.pageIndex + 1);
        moved = true;
      } else {
        moved = _moveToNeighborChapter(forward: true);
      }
    }
    if (moved) unawaited(_persistPosition());
  }

  void previousPage({bool manual = false}) {
    if (!state.ready || state.pages.isEmpty) return;
    if (manual) _notifyManualPageTurn();
    var moved = false;
    if (_twoPage) {
      final spreadStart = (state.pageIndex ~/ 2) * 2;
      final previous = spreadStart - 2;
      if (previous >= 0) {
        _moveToPage(previous);
        moved = true;
      } else {
        moved = _moveToNeighborChapter(forward: false);
      }
    } else {
      if (state.pageIndex > 0) {
        _moveToPage(state.pageIndex - 1);
        moved = true;
      } else {
        moved = _moveToNeighborChapter(forward: false);
      }
    }
    if (moved) unawaited(_persistPosition());
  }

  Future<void> updateSettings(ReaderSettings next) async {
    final normalized = next.normalized();
    if (!state.ready) {
      state = state.copyWith(settings: normalized);
      return;
    }
    if (normalized == state.settings) return;
    final anchor = _currentAnchor();
    final previousPageIndex = state.pageIndex;
    if (normalized.pageLayout == ReaderPageLayout.single) {
      _twoPage = false;
    }
    state = state.copyWith(settings: normalized);
    if (_viewportSize != null &&
        _chapters.isNotEmpty &&
        state.chapterIndex >= 0 &&
        state.chapterIndex < _chapters.length) {
      final pagination = _paginateChapter(state.chapterIndex);
      var pageIndex = previousPageIndex;
      if (pagination.pages.isNotEmpty) {
        pageIndex =
            (anchor != null
                ? (pagination.pageForAnchor(
                        anchor.paragraphId,
                        anchor.charOffset,
                      ) ??
                      pagination.pageForParagraph(anchor.paragraphId))
                : null) ??
            previousPageIndex.clamp(0, pagination.pageCount - 1);
        pageIndex = _spreadStart(pageIndex, pagination.pageCount);
      }
      _setPages(state.chapterIndex, pagination.pages, pageIndex);
    }
    await _repository.saveReaderSettingsJson(normalized.encode());
  }

  /// Updates app-wide Text Filter preferences. Reflowed text/figures and
  /// pagination stay unchanged; narration restarts cleanly from the active
  /// reading position when a session for this book is running.
  Future<void> updateTextFilter(TextFilterSettings next) async {
    final normalized = next.normalized();
    if (normalized == state.textFilter) return;
    state = state.copyWith(textFilter: normalized);
    await _repository.saveTextFilterJson(normalized.encode());
    final engineState = _engine.state;
    final activeHere =
        engineState.bookId == bookId && engineState.hasActiveSession;
    if (activeHere) {
      final range = engineState.activeRange;
      final segment = engineState.currentSegment;
      final paragraphId = range?.paragraphId ?? segment?.paragraphId;
      final charOffset =
          range?.startOffset ?? segment?.startOffset ?? 0;
      await startNarration(
        fromParagraphId: paragraphId,
        charOffset: charOffset,
      );
    }
  }

  void toggleOriginalPage() {
    state = state.copyWith(originalPageVisible: !state.originalPageVisible);
  }

  Future<void> jumpToTocEntry(TocEntry entry) {
    return _jumpToLocation(
      chapterId: entry.targetChapterId,
      paragraphId: entry.targetParagraphId,
      charOffset: 0,
    );
  }

  Future<void> jumpToHighlight(Highlight highlight) {
    return _jumpToLocation(
      chapterId: highlight.chapterId,
      paragraphId: highlight.paragraphId,
      charOffset: highlight.startOffset,
    );
  }

  Future<void> _jumpToLocation({
    required String chapterId,
    required String paragraphId,
    required int charOffset,
  }) async {
    if (!state.ready || _viewportSize == null || _chapters.isEmpty) return;
    final paragraph = _paragraphById[paragraphId];
    final effectiveChapterId = paragraph?.chapterId ?? chapterId;
    var chapterIndex = _chapters.indexWhere((c) => c.id == effectiveChapterId);
    if (chapterIndex < 0) {
      chapterIndex = _chapters.indexWhere((c) => c.id == chapterId);
    }
    if (chapterIndex < 0) {
      chapterIndex = state.chapterIndex.clamp(0, _chapters.length - 1);
    }
    final pagination = _paginateChapter(chapterIndex);
    var pageIndex = 0;
    if (pagination.pages.isNotEmpty) {
      pageIndex =
          pagination.pageForAnchor(paragraphId, charOffset) ??
          pagination.pageForParagraph(paragraphId) ??
          0;
      pageIndex = _spreadStart(pageIndex, pagination.pageCount);
    }
    _notifyManualPageTurn();
    _pinnedTocAnchorParagraphId = paragraphId;
    _setPages(chapterIndex, pagination.pages, pageIndex);
    await _persistPosition();
  }

  Future<Highlight?> addHighlight({
    required String paragraphId,
    required int startOffset,
    required int endOffset,
  }) async {
    final paragraph = _paragraphById[paragraphId];
    if (paragraph == null || endOffset <= startOffset) return null;
    final length = paragraph.content.length;
    final start = startOffset.clamp(0, length);
    final end = endOffset.clamp(0, length);
    if (end <= start) return null;
    final highlight = await _repository.addHighlight(
      bookId: bookId,
      chapterId: paragraph.chapterId,
      paragraphId: paragraphId,
      startOffset: start,
      endOffset: end,
    );
    _highlights = [
      ..._highlights.where((h) => h.id != highlight.id),
      highlight,
    ]..sort((a, b) => a.createdAt.compareTo(b.createdAt));
    state = state.copyWith(highlights: _highlights);
    return highlight;
  }

  Future<void> removeHighlight(String highlightId) async {
    final previous = _highlights;
    _highlights = _highlights.where((h) => h.id != highlightId).toList();
    state = state.copyWith(highlights: _highlights);
    try {
      await _repository.removeHighlight(highlightId);
    } catch (_) {
      _highlights = previous;
      state = state.copyWith(highlights: _highlights);
      rethrow;
    }
  }

  Future<void> removeHighlightsOverlapping({
    required String paragraphId,
    required int startOffset,
    required int endOffset,
  }) async {
    final overlapping = _highlights
        .where(
          (h) =>
              h.paragraphId == paragraphId &&
              h.startOffset < endOffset &&
              h.endOffset > startOffset,
        )
        .toList();
    if (overlapping.isEmpty) return;
    final previous = _highlights;
    final ids = overlapping.map((h) => h.id).toSet();
    _highlights = _highlights.where((h) => !ids.contains(h.id)).toList();
    state = state.copyWith(highlights: _highlights);
    try {
      for (final highlight in overlapping) {
        await _repository.removeHighlight(highlight.id);
      }
    } catch (_) {
      _highlights = previous;
      state = state.copyWith(highlights: _highlights);
      rethrow;
    }
  }

  String snippetForHighlight(Highlight highlight) {
    final paragraph = _paragraphById[highlight.paragraphId];
    if (paragraph == null) return highlight.paragraphId;
    final text = paragraph.content;
    final start = highlight.startOffset.clamp(0, text.length);
    final end = highlight.endOffset.clamp(0, text.length);
    final selected = text.substring(start, end).trim();
    return selected.isNotEmpty ? selected : text;
  }

  // ---------------------------------------------------------------------------
  // AI narration integration
  // ---------------------------------------------------------------------------

  /// Re-reads persisted TTS preferences and checks whether a key is stored for
  /// the selected provider. Returns true when a model (and, for ElevenLabs, a
  /// voice) is configured as well.
  Future<bool> refreshNarrationAvailability() async {
    try {
      final row = await _repository.getSettings();
      final prefs = TtsSettings.decode(row.ttsJson);
      final key = await ref
          .read(ttsCredentialStoreProvider)
          .readKey(prefs.providerId);
      final hasKey = key != null && key.trim().isNotEmpty;
      if (_loaded && state.ready) {
        state = state.copyWith(
          ttsSettings: prefs,
          narrationAvailable: hasKey,
        );
      }
      return hasKey &&
          prefs.modelId.isNotEmpty &&
          (prefs.providerId != 'elevenlabs' || prefs.voiceId.isNotEmpty);
    } catch (_) {
      if (_loaded && state.ready) {
        state = state.copyWith(narrationAvailable: false);
      }
      return false;
    }
  }

  Future<bool> ensureNarrationReady() => refreshNarrationAvailability();

  void _notifyManualPageTurn() {
    if (!_loaded || !state.ready) return;
    if (state.narrationActive && state.autoFollow) {
      state = state.copyWith(autoFollow: false);
    }
  }

  void _onEngineStateChanged() {
    if (!_loaded || !state.ready) return;
    final engineState = _engine.state;
    final sameBook = engineState.bookId == bookId;
    final active = sameBook && engineState.status != NarrationStatus.idle;
    if (!sameBook) {
      if (state.narrationActive || state.narrationHighlight != null) {
        state = state.copyWith(
          narrationActive: false,
          narrationHighlight: null,
        );
      }
      return;
    }
    if (engineState.completed) {
      unawaited(_markFinishedFromNarration());
    }
    NarrationHighlight? highlight;
    if (active) {
      final range = engineState.activeRange;
      final segment = engineState.currentSegment;
      final activeRanges = engineState.activeRanges;
      final paragraphId = range?.paragraphId ??
          (activeRanges.isNotEmpty ? activeRanges.first.paragraphId : null) ??
          segment?.paragraphId;
      final paragraph = paragraphId == null ? null : _paragraphById[paragraphId];
      if (paragraph != null) {
        List<NarrationRange> ranges = activeRanges.isNotEmpty
            ? activeRanges
            : (range != null ? [range] : const <NarrationRange>[]);
        ranges = ranges
            .where((r) => r.paragraphId == paragraphId)
            .toList(growable: false);
        if (ranges.isNotEmpty) {
          highlight = NarrationHighlight(
            paragraphId: paragraphId!,
            startOffset: ranges.first.startOffset,
            endOffset: ranges.last.endOffset,
            sourcePage: paragraph.sourcePage,
            ranges: ranges,
          );
        } else if (range != null) {
          highlight = NarrationHighlight(
            paragraphId: range.paragraphId,
            startOffset: range.startOffset,
            endOffset: range.endOffset,
            sourcePage: paragraph.sourcePage,
            ranges: [range],
          );
        } else if (segment != null) {
          highlight = NarrationHighlight(
            paragraphId: segment.paragraphId,
            startOffset: segment.startOffset,
            endOffset: segment.endOffset,
            sourcePage: paragraph.sourcePage,
            ranges: [
              NarrationRange(
                paragraphId: segment.paragraphId,
                startOffset: segment.startOffset,
                endOffset: segment.endOffset,
              ),
            ],
          );
        }
      }
    }
    if (state.narrationActive != active ||
        state.narrationHighlight != highlight) {
      state = state.copyWith(
        narrationActive: active,
        narrationHighlight: highlight,
      );
    }
    if (active && highlight != null && state.autoFollow) {
      _followNarrationHighlight(highlight);
    }
  }

  void _followNarrationHighlight(NarrationHighlight highlight) {
    if (!state.ready || _viewportSize == null) return;
    final paragraph = _paragraphById[highlight.paragraphId];
    if (paragraph == null) return;
    final chapterIndex = _chapters.indexWhere(
      (c) => c.id == paragraph.chapterId,
    );
    if (chapterIndex < 0) return;
    _pinnedTocAnchorParagraphId = highlight.paragraphId;
    if (chapterIndex != state.chapterIndex || state.pages.isEmpty) {
      final pagination = _paginateChapter(chapterIndex);
      if (pagination.pages.isEmpty) return;
      var pageIndex =
          pagination.pageForAnchor(highlight.paragraphId, highlight.startOffset) ??
          pagination.pageForParagraph(highlight.paragraphId) ??
          0;
      pageIndex = _spreadStart(pageIndex, pagination.pageCount);
      _setPages(chapterIndex, pagination.pages, pageIndex);
      unawaited(_persistPosition());
      return;
    }
    final pagination = PaginationResult(pages: state.pages);
    var target =
        pagination.pageForAnchor(highlight.paragraphId, highlight.startOffset) ??
        pagination.pageForParagraph(highlight.paragraphId);
    if (target == null) return;
    target = _spreadStart(target, pagination.pageCount);
    if (target != state.pageIndex) {
      state = _withActiveToc(
        state.copyWith(
          pageIndex: target,
          bookPercent: _computePercentForPage(target, state.pages),
        ),
      );
      unawaited(_persistPosition());
    } else {
      final next = _withActiveToc(state);
      if (next.activeTocEntryId != state.activeTocEntryId) {
        state = next;
      }
    }
  }

  void enableAutoFollow() {
    state = state.copyWith(autoFollow: true);
    final highlight = state.narrationHighlight;
    if (highlight != null) {
      _followNarrationHighlight(highlight);
    }
  }

  Future<void> _markFinishedFromNarration() async {
    if (_allParagraphs.isEmpty) return;
    _finished = true;
    final last = _allParagraphs.last;
    if (state.ready) {
      state = state.copyWith(bookPercent: 1.0);
    }
    await _repository.saveReadingPosition(
      bookId: bookId,
      chapterId: last.chapterId,
      paragraphId: last.id,
      charOffset: last.content.length,
      percent: 1,
      finished: true,
    );
  }

  Future<TtsModel> _resolveNarrationModel(
    TtsSettings prefs,
    String apiKey,
  ) async {
    final catalog = ref.read(ttsCatalogCacheProvider);
    final cached = catalog.findModel(prefs.providerId, prefs.modelId);
    if (cached != null) return cached;
    final provider = ref.read(ttsProvidersProvider)[prefs.providerId];
    if (provider != null) {
      try {
        final models = await provider.models(apiKey);
        catalog.setModels(prefs.providerId, models);
        final found = catalog.findModel(prefs.providerId, prefs.modelId);
        if (found != null) return found;
      } on TtsException {
        // Offline/cached playback can proceed with the reconstructed model id.
      } catch (_) {
        // Fall through to the minimal model description.
      }
    }
    final voiceName = prefs.voiceId.isEmpty ? 'Default voice' : prefs.voiceId;
    return TtsModel(
      id: prefs.modelId,
      name: prefs.modelId,
      supportedVoices: [
        TtsVoice(id: prefs.voiceId, name: voiceName),
      ],
      supportedFormats: const ['mp3'],
    );
  }

  TtsVoice? _voiceForPrefs(TtsSettings prefs, TtsModel model) {
    if (prefs.voiceId.isEmpty) return null;
    for (final voice in model.supportedVoices) {
      if (voice.id == prefs.voiceId) {
        return voice.id.isEmpty ? null : voice;
      }
    }
    return TtsVoice(id: prefs.voiceId, name: prefs.voiceId);
  }

  int _segmentIndexFor(
    String paragraphId,
    int charOffset,
    List<TtsSegment> segments,
  ) {
    var first = -1;
    int? nextAtOrAfter;
    for (var i = 0; i < segments.length; i++) {
      final segment = segments[i];
      if (segment.paragraphId != paragraphId) continue;
      if (first < 0) first = i;
      if (segment.containsOriginalOffset(charOffset)) return i;
      if (nextAtOrAfter == null && segment.startOffset >= charOffset) {
        nextAtOrAfter = i;
      }
    }
    if (nextAtOrAfter != null) return nextAtOrAfter;
    if (first >= 0) return first;
    // The paragraph itself is filtered out (or a placeholder page): advance to
    // the next kept paragraph in reading order instead of replaying the book.
    final targetOrder = _paragraphOrderById[paragraphId];
    if (targetOrder != null) {
      for (var i = 0; i < segments.length; i++) {
        final order = _paragraphOrderById[segments[i].paragraphId];
        if (order != null && order > targetOrder) return i;
      }
      return -1;
    }
    return 0;
  }

  Future<bool> startNarration({
    String? fromParagraphId,
    int? charOffset,
  }) async {
    final ready = await refreshNarrationAvailability();
    if (!ready) return false;
    final prefs = state.ttsSettings;
    final apiKey = await ref
        .read(ttsCredentialStoreProvider)
        .readKey(prefs.providerId);
    if (apiKey == null || apiKey.trim().isEmpty) return false;
    final chapterTitles = {
      for (final chapter in _chapters) chapter.id: chapter.title,
    };
    final segments = buildTtsSegments(
      paragraphs: _allParagraphs,
      chapterTitlesById: chapterTitles,
      layouts: _layoutByParagraph,
      textFilter: state.textFilter,
    );
    if (segments.isEmpty) return false;
    final anchor = _currentAnchor();
    final startParagraphId =
        fromParagraphId ?? anchor?.paragraphId ?? _allParagraphs.first.id;
    final startOffset = charOffset ?? anchor?.charOffset ?? 0;
    final startIndex = _segmentIndexFor(
      startParagraphId,
      startOffset,
      segments,
    );
    if (startIndex < 0) {
      final engineState = _engine.state;
      if (engineState.bookId == bookId && engineState.hasActiveSession) {
        await _engine.stop();
      }
      return false;
    }
    final model = await _resolveNarrationModel(prefs, apiKey.trim());
    final voice = _voiceForPrefs(prefs, model);
    if (!state.ready) return false;
    state = state.copyWith(autoFollow: true);
    await _engine.start(
      bookId: bookId,
      bookTitle: state.book?.title ?? 'PageVoice',
      segments: segments,
      startIndex: startIndex,
      providerId: prefs.providerId,
      model: model,
      voice: voice,
      speed: prefs.speed,
    );
    return true;
  }

  /// Top-bar / mini-player Play-Pause behavior. When a session for this book
  /// is active: pause while playing/buffering, otherwise resume/retry (pressing
  /// Play resets auto-follow). When idle/completed: start from the current
  /// page's first segment with auto-follow on.
  Future<void> toggleNarration() async {
    final engine = _engine;
    final engineState = engine.state;
    final activeHere =
        engineState.bookId == bookId && engineState.hasActiveSession;
    if (activeHere) {
      if (engineState.status == NarrationStatus.playing ||
          engineState.status == NarrationStatus.buffering) {
        await engine.pause();
      } else {
        state = state.copyWith(autoFollow: true);
        if (engineState.status == NarrationStatus.error) {
          await engine.retry();
        } else {
          await engine.play();
        }
      }
      return;
    }
    state = state.copyWith(autoFollow: true);
    await startNarration();
  }

  /// "Listen from here" selection action; starts at the segment containing
  /// [charOffset] within [paragraphId].
  Future<bool> listenFromHere(String paragraphId, int charOffset) async {
    state = state.copyWith(autoFollow: true);
    return startNarration(
      fromParagraphId: paragraphId,
      charOffset: charOffset,
    );
  }
}
