import 'dart:async';
import 'dart:ui' show Size;

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/book_repository.dart';
import '../../data/data_providers.dart';
import '../../data/database.dart';
import '../../ui/theme.dart';
import '../extraction/extraction_types.dart';
import '../import/import_service.dart';
import 'pagination/paginator.dart';
import 'reader_settings.dart';
import 'reader_styles.dart';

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
    this.chapterIndex = 0,
    this.pages = const [],
    this.pageIndex = 0,
    this.bookPercent = 0,
    this.originalPageVisible = false,
    this.twoPage = false,
    this.autoFollow = true,
    this.narrationSourcePage,
  });

  final bool loading;
  final bool ready;
  final String? error;
  final Book? book;
  final List<Chapter> chapters;
  final List<TocEntry> tocEntries;
  final List<Highlight> highlights;
  final ReaderSettings settings;
  final int chapterIndex;

  /// Paginated virtual pages for the current chapter.
  final List<List<PageSlice>> pages;
  final int pageIndex;
  final double bookPercent;
  final bool originalPageVisible;
  final bool twoPage;
  final bool autoFollow;

  /// When narration is active, the source page of the active segment; the
  /// original-page view follows it while audio plays.
  final int? narrationSourcePage;

  Chapter? get currentChapter =>
      chapterIndex >= 0 && chapterIndex < chapters.length
      ? chapters[chapterIndex]
      : null;

  String? get currentChapterId => currentChapter?.id;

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
  int get originalSourcePage => narrationSourcePage ?? currentSourcePage;

  ReaderState copyWith({
    bool? loading,
    bool? ready,
    String? error,
    Book? book,
    List<Chapter>? chapters,
    List<TocEntry>? tocEntries,
    List<Highlight>? highlights,
    ReaderSettings? settings,
    int? chapterIndex,
    List<List<PageSlice>>? pages,
    int? pageIndex,
    double? bookPercent,
    bool? originalPageVisible,
    bool? twoPage,
    bool? autoFollow,
    int? narrationSourcePage,
    bool clearNarrationSourcePage = false,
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
      chapterIndex: chapterIndex ?? this.chapterIndex,
      pages: pages ?? this.pages,
      pageIndex: pageIndex ?? this.pageIndex,
      bookPercent: bookPercent ?? this.bookPercent,
      originalPageVisible: originalPageVisible ?? this.originalPageVisible,
      twoPage: twoPage ?? this.twoPage,
      autoFollow: autoFollow ?? this.autoFollow,
      narrationSourcePage: clearNarrationSourcePage
          ? null
          : (narrationSourcePage ?? this.narrationSourcePage),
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
  List<Highlight> _highlights = [];
  ReadingPosition? _position;
  Size? _viewportSize;
  bool _twoPage = false;
  bool _resumed = false;
  bool _loaded = false;
  bool _finished = false;
  Future<void> _saveChain = Future.value();

  /// Optional callback invoked when the user manually jumps (TOC/highlight)
  /// while narration is playing, so playback can clear `autoFollow`.
  VoidCallback? onManualNavigation;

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
      final chapters = await repository.getChapters(bookId);
      final tocEntries = await repository.getTocEntries(bookId);
      final paragraphs = await repository.getParagraphs(bookId);
      final position = await repository.getReadingPosition(bookId);

      _chapters = chapters;
      _tocEntries = tocEntries;
      _allParagraphs = paragraphs;
      _paragraphsByChapter.clear();
      _paragraphById.clear();
      _paragraphOrderById.clear();
      for (var i = 0; i < paragraphs.length; i++) {
        final paragraph = paragraphs[i];
        _paragraphsByChapter
            .putIfAbsent(paragraph.chapterId, () => <Paragraph>[])
            .add(paragraph);
        _paragraphById[paragraph.id] = paragraph;
        _paragraphOrderById[paragraph.id] = i;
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

      state = state.copyWith(
        loading: false,
        ready: true,
        book: book,
        chapters: chapters,
        tocEntries: tocEntries,
        highlights: _highlights,
        settings: settings,
        chapterIndex: chapterIndex < 0 ? 0 : chapterIndex,
      );
      await repository.updateLastOpened(bookId);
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
      state = state.copyWith(
        twoPage: twoPage,
        pages: const [],
        pageIndex: 0,
        bookPercent: 0,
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
      state = state.copyWith(
        pages: const [],
        pageIndex: 0,
        chapterIndex: 0,
        twoPage: _twoPage,
        bookPercent: 0,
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

  PaginationResult _paginateChapter(int chapterIndex) {
    final viewport = _viewportSize;
    if (viewport == null) return const PaginationResult(pages: []);
    final chapter = _chapters[chapterIndex];
    final paragraphs = _paragraphsByChapter[chapter.id] ?? const <Paragraph>[];
    final settings = state.settings;
    final palette = PageVoiceTheme.readerPalette(settings.theme);
    final style = paginationStyleFor(settings, palette);
    final blocks = [
      for (final paragraph in paragraphs)
        FlowBlock(
          paragraphId: paragraph.id,
          text: paragraph.content,
          kind: ParagraphKind.fromWire(paragraph.kind),
          sourcePage: paragraph.sourcePage,
        ),
    ];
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
    state = state.copyWith(
      chapterIndex: chapterIndex,
      pages: pages,
      pageIndex: clamped,
      twoPage: _twoPage,
      bookPercent: _computePercentForPage(clamped, pages),
    );
  }

  double _computePercentForPage(int pageIndex, List<List<PageSlice>> pages) {
    if (pages.isEmpty || _allParagraphs.isEmpty) return 0;
    final p = pageIndex.clamp(0, pages.length - 1);
    final slices = pages[p];
    if (slices.isEmpty) return state.bookPercent;
    return _percentForParagraph(slices.first.paragraphId);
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
    if (slices.isEmpty) return null;
    final first = slices.first;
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
    final first = slices.first;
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
      state = state.copyWith(
        pageIndex: target,
        bookPercent: _computePercentForPage(target, state.pages),
      );
    }
    unawaited(_persistPosition());
  }

  void nextPage() {
    if (!state.ready || state.pages.isEmpty) return;
    final pageCount = state.pages.length;
    if (_twoPage) {
      final spread = state.pageIndex ~/ 2;
      final next = (spread + 1) * 2;
      if (next >= pageCount) return;
      state = state.copyWith(
        pageIndex: next,
        bookPercent: _computePercentForPage(next, state.pages),
      );
    } else {
      if (state.pageIndex >= pageCount - 1) return;
      final next = state.pageIndex + 1;
      state = state.copyWith(
        pageIndex: next,
        bookPercent: _computePercentForPage(next, state.pages),
      );
    }
    unawaited(_persistPosition());
  }

  void previousPage() {
    if (!state.ready || state.pages.isEmpty) return;
    if (_twoPage) {
      final spreadStart = (state.pageIndex ~/ 2) * 2;
      final previous = spreadStart - 2;
      if (previous < 0) return;
      state = state.copyWith(
        pageIndex: previous,
        bookPercent: _computePercentForPage(previous, state.pages),
      );
    } else {
      if (state.pageIndex <= 0) return;
      final previous = state.pageIndex - 1;
      state = state.copyWith(
        pageIndex: previous,
        bookPercent: _computePercentForPage(previous, state.pages),
      );
    }
    unawaited(_persistPosition());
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
    onManualNavigation?.call();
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
}
