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
import '../settings/reading_defaults_controller.dart';
import '../tts/narration_engine.dart';
import '../tts/sentence_bounds.dart';
import '../tts/tts_chunker.dart';
import '../tts/tts_models.dart';
import '../tts/tts_providers.dart';
import '../tts/tts_provider.dart';
import '../tts/text_filter_settings.dart';
import '../tts/tts_settings.dart';
import 'book_search.dart';
import 'pagination/paginator.dart';
import 'reader_settings.dart';
import 'reader_styles.dart';
import 'toc_active.dart';

/// Non-persisted in-book search match highlight (distinct from user highlights
/// and narration highlighting).
@immutable
class SearchMatchHighlight {
  const SearchMatchHighlight({
    required this.paragraphId,
    required this.startOffset,
    required this.endOffset,
  });

  final String paragraphId;
  final int startOffset;
  final int endOffset;

  @override
  bool operator ==(Object other) =>
      other is SearchMatchHighlight &&
      other.paragraphId == paragraphId &&
      other.startOffset == startOffset &&
      other.endOffset == endOffset;

  @override
  int get hashCode => Object.hash(paragraphId, startOffset, endOffset);
}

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
    this.wordRange,
  });

  final String paragraphId;
  final int startOffset;
  final int endOffset;
  final int sourcePage;

  /// Original paragraph ranges to highlight; when filters remove spans there
  /// may be several disjoint ranges so skipped spans are never highlighted.
  final List<NarrationRange> ranges;

  /// Optional word-level progress within the active sentence when the engine
  /// provides timings/boundary events; null falls back to the sentence range.
  final NarrationRange? wordRange;

  @override
  bool operator ==(Object other) =>
      other is NarrationHighlight &&
      other.paragraphId == paragraphId &&
      other.startOffset == startOffset &&
      other.endOffset == endOffset &&
      other.sourcePage == sourcePage &&
      listEquals(other.ranges, ranges) &&
      other.wordRange == wordRange;

  @override
  int get hashCode => Object.hash(
    paragraphId,
    startOffset,
    endOffset,
    sourcePage,
    Object.hashAll(ranges),
    wordRange,
  );
}

/// Placement cue shown when idle/paused and the exact sentence where Play will
/// begin. Anchored at sentence granularity using paragraph-relative offsets.
@immutable
class NarrationBookmark {
  const NarrationBookmark({
    required this.paragraphId,
    required this.startOffset,
    required this.endOffset,
    required this.sourcePage,
  });

  final String paragraphId;
  final int startOffset;
  final int endOffset;
  final int sourcePage;

  @override
  bool operator ==(Object other) =>
      other is NarrationBookmark &&
      other.paragraphId == paragraphId &&
      other.startOffset == startOffset &&
      other.endOffset == endOffset &&
      other.sourcePage == sourcePage;

  @override
  int get hashCode =>
      Object.hash(paragraphId, startOffset, endOffset, sourcePage);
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
    this.narrationPlaying = false,
    this.narrationHighlight,
    this.narrationBookmark,
    this.listeningPercent = 0,
    this.listeningSentenceIndex = 0,
    this.listeningSentenceCount = 0,
    this.bookmarks = const [],
    this.notes = const [],
    this.imageHighlights = const [],
    this.originalPageOverride,
    this.searchHighlight,
    this.jumpRequestId = 0,
    this.jumpParagraphId,
    this.jumpCharOffset = 0,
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

  /// True while narration is playing/buffering (as opposed to paused).
  final bool narrationPlaying;

  /// Active segment/sentence highlight while narration runs for this book.
  final NarrationHighlight? narrationHighlight;

  /// Persistent sentence-granular starting point used when narration is idle
  /// or paused and as the exact anchor where Play begins. This is the
  /// listening position, persisted separately from reading progress.
  final NarrationBookmark? narrationBookmark;

  /// Whole-book listening progress (0..1) and global sentence cursor used by
  /// the Listening Ribbon and its slider semantics.
  final double listeningPercent;
  final int listeningSentenceIndex;
  final int listeningSentenceCount;

  /// Device-local user bookmarks, notes, and image highlights for this book.
  final List<BookBookmark> bookmarks;
  final List<Note> notes;
  final List<ImageHighlight> imageHighlights;

  /// Direct page target from the Pages thumbnail picker / image highlight jump.
  final int? originalPageOverride;

  /// Active in-book search match highlight (not persisted as a user highlight).
  final SearchMatchHighlight? searchHighlight;

  /// Monotonic request used by continuous scroll to reveal a target paragraph.
  final int jumpRequestId;
  final String? jumpParagraphId;
  final int jumpCharOffset;

  bool get isContinuous => settings.layoutMode == ReaderLayoutMode.continuous;

  bool get canStartNarration {
    if (!narrationAvailable) return false;
    if (isSystemTtsProvider(ttsSettings.providerId)) return true;
    return ttsSettings.modelId.isNotEmpty &&
        (ttsSettings.providerId != 'elevenlabs' ||
            ttsSettings.voiceId.isNotEmpty);
  }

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

  /// True when there is a page or chapter before the current spread.
  bool get canGoPreviousPage =>
      pages.isNotEmpty && (chapterIndex > 0 || pageIndex > 0);

  /// True when another spread remains in this chapter or a later chapter.
  bool get canGoNextPage =>
      pages.isNotEmpty &&
      (chapterIndex < chapters.length - 1 ||
          pageIndex + (twoPage ? 2 : 1) < pageCount);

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
      originalPageOverride ??
      narrationHighlight?.sourcePage ??
      narrationSourcePage ??
      currentSourcePage;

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
    bool? narrationPlaying,
    Object? narrationHighlight = _unsetReaderState,
    Object? narrationBookmark = _unsetReaderState,
    double? listeningPercent,
    int? listeningSentenceIndex,
    int? listeningSentenceCount,
    List<BookBookmark>? bookmarks,
    List<Note>? notes,
    List<ImageHighlight>? imageHighlights,
    Object? originalPageOverride = _unsetReaderState,
    Object? searchHighlight = _unsetReaderState,
    int? jumpRequestId,
    Object? jumpParagraphId = _unsetReaderState,
    int? jumpCharOffset,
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
      narrationPlaying: narrationPlaying ?? this.narrationPlaying,
      narrationHighlight: narrationHighlight == _unsetReaderState
          ? this.narrationHighlight
          : narrationHighlight as NarrationHighlight?,
      narrationBookmark: narrationBookmark == _unsetReaderState
          ? this.narrationBookmark
          : narrationBookmark as NarrationBookmark?,
      listeningPercent: listeningPercent ?? this.listeningPercent,
      listeningSentenceIndex:
          listeningSentenceIndex ?? this.listeningSentenceIndex,
      listeningSentenceCount:
          listeningSentenceCount ?? this.listeningSentenceCount,
      bookmarks: bookmarks ?? this.bookmarks,
      notes: notes ?? this.notes,
      imageHighlights: imageHighlights ?? this.imageHighlights,
      originalPageOverride: originalPageOverride == _unsetReaderState
          ? this.originalPageOverride
          : originalPageOverride as int?,
      searchHighlight: searchHighlight == _unsetReaderState
          ? this.searchHighlight
          : searchHighlight as SearchMatchHighlight?,
      jumpRequestId: jumpRequestId ?? this.jumpRequestId,
      jumpParagraphId: jumpParagraphId == _unsetReaderState
          ? this.jumpParagraphId
          : jumpParagraphId as String?,
      jumpCharOffset: jumpCharOffset ?? this.jumpCharOffset,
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
  List<BookBookmark> _bookmarks = [];
  List<Note> _notes = [];
  List<ImageHighlight> _imageHighlights = [];
  final Map<String, ParagraphLayout> _layoutByParagraph = {};
  final Map<String, List<Figure>> _figuresByChapter = {};
  final Map<String, String> _chapterTitlesById = {};
  String? _pinnedTocAnchorParagraphId;
  ReadingPosition? _position;
  NarrationBookmark? _bookmark;
  ({String paragraphId, int charOffset})? _continuousAnchor;
  int _jumpSerial = 0;
  Size? _viewportSize;
  bool _twoPage = false;
  bool _resumed = false;
  bool _loaded = false;
  bool _finished = false;
  bool _readingDirty = false;
  Future<void> _saveChain = Future.value();
  Future<void> _listeningSaveChain = Future.value();
  List<({String paragraphId, int start, int end})> _bookSentences = const [];

  NarrationEngine get _engine => ref.read(narrationEngineProvider);

  @override
  ReaderState build() {
    final repository = ref.read(bookRepositoryProvider);
    final subscription = repository.watchActiveHighlights(bookId).listen((
      highlights,
    ) {
      _highlights = highlights;
      if (_loaded) {
        state = state.copyWith(highlights: highlights);
      }
    });
    ref.onDispose(subscription.cancel);
    final bookmarkSub = repository.watchBookmarks(bookId).listen((rows) {
      _bookmarks = rows;
      if (_loaded) state = state.copyWith(bookmarks: rows);
    });
    ref.onDispose(bookmarkSub.cancel);
    final noteSub = repository.watchNotes(bookId).listen((rows) {
      _notes = rows;
      if (_loaded) state = state.copyWith(notes: rows);
    });
    ref.onDispose(noteSub.cancel);
    final imageSub = repository.watchImageHighlights(bookId).listen((rows) {
      _imageHighlights = rows;
      if (_loaded) state = state.copyWith(imageHighlights: rows);
    });
    ref.onDispose(imageSub.cancel);
    final bookSub = repository.watchBook(bookId).listen((book) {
      if (!_loaded || !state.ready || book == null || book.deletedAt != null) {
        return;
      }
      final current = state.book;
      if (current == null ||
          current.title != book.title ||
          current.author != book.author) {
        state = state.copyWith(book: book);
      }
    });
    ref.onDispose(bookSub.cancel);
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

  List<Figure> figuresForChapter(String chapterId) =>
      _figuresByChapter[chapterId] ?? const [];

  ParagraphLayout? layoutForParagraph(String paragraphId) =>
      _layoutByParagraph[paragraphId];

  String chapterTitleFor(String chapterId) =>
      _chapterTitlesById[chapterId] ?? '';

  ({String paragraphId, int charOffset})? get continuousAnchor =>
      _continuousAnchor;

  ({String paragraphId, int charOffset})? get currentAnchor => _currentAnchor();

  Paragraph? paragraphById(String paragraphId) => _paragraphById[paragraphId];

  Figure? figureById(String figureId) {
    for (final figures in _figuresByChapter.values) {
      for (final figure in figures) {
        if (figure.id == figureId) return figure;
      }
    }
    return null;
  }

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
          error: "The PDF for this book isn't on this device. Import it from your library to read it.",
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
      final textFilter = TextFilterSettings.decode(settingsRow.textFilterJson);
      final chapters = await repository.getChapters(bookId);
      final tocEntries = await repository.getTocEntries(bookId);
      final paragraphs = await repository.getParagraphs(bookId);
      final layoutRows = await repository.getParagraphLayouts(bookId);
      final figures = await repository.getFigures(bookId);
      final position = await repository.getReadingPosition(bookId);
      final listeningRow = await repository.getListeningPosition(bookId);
      final bookmarks = await repository.getBookmarks(bookId);
      final notes = await repository.getNotes(bookId);
      final imageHighlights = await repository.getImageHighlights(bookId);

      _chapters = chapters;
      _tocEntries = tocEntries;
      _allParagraphs = paragraphs;
      _bookmarks = bookmarks;
      _notes = notes;
      _imageHighlights = imageHighlights;
      _chapterTitlesById
        ..clear()
        ..addEntries(chapters.map((c) => MapEntry(c.id, c.title)));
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
      _bookSentences = _buildBookSentences(paragraphs);
      _position = position;
      _finished = position?.finished ?? false;
      _continuousAnchor = null;
      _bookmark = null;
      if (listeningRow != null &&
          _paragraphById.containsKey(listeningRow.paragraphId)) {
        _assignBookmark(listeningRow.paragraphId, listeningRow.charOffset);
      } else if (position != null &&
          _paragraphById.containsKey(position.paragraphId)) {
        // Legacy migration: the existing persisted bookmark/position seeds the
        // initial listening anchor without moving or losing reading progress.
        _assignBookmark(position.paragraphId, position.charOffset);
        final migrated = _bookmark;
        if (migrated != null) {
          await _saveListeningBookmark(migrated);
        }
      }
      if (position != null &&
          _paragraphById.containsKey(position.paragraphId)) {
        _continuousAnchor = (
          paragraphId: position.paragraphId,
          charOffset: position.charOffset,
        );
      } else if (_bookmark != null &&
          _paragraphById.containsKey(_bookmark!.paragraphId)) {
        _continuousAnchor = (
          paragraphId: _bookmark!.paragraphId,
          charOffset: _bookmark!.startOffset,
        );
      }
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
          narrationBookmark: _bookmark,
          listeningPercent: _listeningPercentForBookmark(_bookmark),
          listeningSentenceIndex: _bookSentenceIndexForBookmark(_bookmark),
          listeningSentenceCount: _bookSentences.length,
          bookPercent: settings.layoutMode == ReaderLayoutMode.continuous
              ? (position?.percent ?? 0)
              : 0,
          bookmarks: _bookmarks,
          notes: _notes,
          imageHighlights: _imageHighlights,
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
      state = state.copyWith(
        loading: false,
        error: 'Could not open this book.',
      );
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
      _bookmark = null;
      state = _withActiveToc(
        state.copyWith(
          pages: const [],
          pageIndex: 0,
          chapterIndex: 0,
          twoPage: _twoPage,
          bookPercent: 0,
          narrationBookmark: null,
          listeningPercent: 0,
          listeningSentenceIndex: 0,
          listeningSentenceCount: _bookSentences.length,
        ),
      );
      return;
    }
    final saved = _position;
    // Prefer the current continuous anchor (which tracks live scrolling) when
    // present; otherwise the reading position; if none exists yet, fall back
    // to the persisted listening anchor so a listen-first book opens where the
    // reader left listening (without overwriting reading progress).
    final listeningAnchor = _bookmark;
    final continuous = _continuousAnchor;
    String? anchorChapterId = saved?.chapterId;
    String? anchorParagraphId = saved?.paragraphId;
    int? anchorOffset = saved?.charOffset;
    if (continuous != null &&
        _paragraphById.containsKey(continuous.paragraphId)) {
      final paragraph = _paragraphById[continuous.paragraphId];
      anchorChapterId = paragraph?.chapterId;
      anchorParagraphId = continuous.paragraphId;
      anchorOffset = continuous.charOffset;
    } else if (anchorParagraphId == null && listeningAnchor != null) {
      final paragraph = _paragraphById[listeningAnchor.paragraphId];
      anchorChapterId = paragraph?.chapterId;
      anchorParagraphId = listeningAnchor.paragraphId;
      anchorOffset = listeningAnchor.startOffset;
    }
    var chapterIndex = 0;
    if (anchorChapterId != null) {
      final index = _chapters.indexWhere((c) => c.id == anchorChapterId);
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
    if (anchorParagraphId != null && pagination.pages.isNotEmpty) {
      pageIndex =
          pagination.pageForAnchor(anchorParagraphId, anchorOffset ?? 0) ??
          pagination.pageForParagraph(anchorParagraphId) ??
          0;
    }
    if (pagination.pages.isNotEmpty) {
      pageIndex = _spreadStart(pageIndex, pagination.pageCount);
      if (_bookmark == null) {
        _setBookmarkFromPage(pageIndex, pagination.pages);
        final initial = _bookmark;
        if (initial != null) {
          unawaited(_queuePersistListening(initial));
        }
      }
    }
    if (anchorParagraphId != null &&
        _paragraphById.containsKey(anchorParagraphId)) {
      _continuousAnchor = (
        paragraphId: anchorParagraphId,
        charOffset: anchorOffset ?? 0,
      );
    } else if (_chapters.isNotEmpty) {
      final chapterParagraphs = paragraphsForChapter(
        _chapters[chapterIndex].id,
      );
      if (chapterParagraphs.isNotEmpty) {
        _continuousAnchor = (
          paragraphId: chapterParagraphs.first.id,
          charOffset: 0,
        );
      }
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

  void _setPages(int chapterIndex, List<List<PageSlice>> pages, int pageIndex) {
    final clamped = pages.isEmpty ? 0 : pageIndex.clamp(0, pages.length - 1);
    state = _withActiveToc(
      state.copyWith(
        chapterIndex: chapterIndex,
        pages: pages,
        pageIndex: clamped,
        twoPage: _twoPage,
        bookPercent: _computePercentForPage(clamped, pages),
        narrationBookmark: _bookmark,
        listeningPercent: _listeningPercentForBookmark(_bookmark),
        listeningSentenceIndex: _bookSentenceIndexForBookmark(_bookmark),
        listeningSentenceCount: _bookSentences.length,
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
          _pinnedTocAnchorParagraphId ?? _anchorParagraphIdForActiveToc(next),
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
    final continuous = _continuousAnchor;
    if (state.settings.layoutMode == ReaderLayoutMode.continuous &&
        continuous != null &&
        _paragraphById.containsKey(continuous.paragraphId)) {
      return continuous;
    }
    if (state.pages.isEmpty) return null;
    final index = state.pageIndex.clamp(0, state.pages.length - 1);
    final slices = state.pages[index];
    final first = _firstTextSlice(slices);
    if (first == null) return null;
    return (paragraphId: first.paragraphId, charOffset: first.startOffset);
  }

  List<({String paragraphId, int start, int end})> _buildBookSentences(
    List<Paragraph> paragraphs,
  ) {
    final ordered = [...paragraphs]
      ..sort((a, b) => a.orderIndex.compareTo(b.orderIndex));
    final sentences = <({String paragraphId, int start, int end})>[];
    for (final paragraph in ordered) {
      if (ParagraphKind.fromWire(paragraph.kind) ==
          ParagraphKind.pagePlaceholder) {
        continue;
      }
      for (final span in sentenceSpans(paragraph.content)) {
        final text = paragraph.content.substring(span.start, span.end).trim();
        if (text.isEmpty) continue;
        sentences.add((
          paragraphId: paragraph.id,
          start: span.start,
          end: span.end,
        ));
      }
    }
    return sentences;
  }

  int _bookSentenceIndexForBookmark(NarrationBookmark? bookmark) {
    if (_bookSentences.isEmpty || bookmark == null) return 0;
    var fallback = -1;
    for (var i = 0; i < _bookSentences.length; i++) {
      final sentence = _bookSentences[i];
      if (sentence.paragraphId != bookmark.paragraphId) continue;
      if (fallback < 0) fallback = i;
      if (bookmark.startOffset >= sentence.start &&
          bookmark.startOffset < sentence.end) {
        return i;
      }
      if (bookmark.startOffset <= sentence.start) return i;
      fallback = i;
    }
    return fallback >= 0 ? fallback : 0;
  }

  double _listeningPercentForBookmark(NarrationBookmark? bookmark) {
    if (_allParagraphs.isEmpty || bookmark == null) return 0;
    final order = _paragraphOrderById[bookmark.paragraphId];
    if (order == null) return 0;
    final paragraph = _paragraphById[bookmark.paragraphId];
    final length = paragraph?.content.length ?? 0;
    final within = length <= 0
        ? 0.0
        : (bookmark.startOffset / length).clamp(0.0, 1.0);
    return ((order + within) / _allParagraphs.length).clamp(0.0, 1.0);
  }

  Future<void> _saveListeningBookmark(NarrationBookmark bookmark) async {
    final paragraph = _paragraphById[bookmark.paragraphId];
    if (paragraph == null) return;
    await _repository.saveListeningPosition(
      bookId: bookId,
      chapterId: paragraph.chapterId,
      paragraphId: bookmark.paragraphId,
      charOffset: bookmark.startOffset,
      percent: _listeningPercentForBookmark(bookmark),
    );
  }

  Future<void> _queuePersistListening(NarrationBookmark bookmark) {
    _listeningSaveChain = _listeningSaveChain
        .catchError((Object _) {})
        .then((_) => _saveListeningBookmark(bookmark));
    return _listeningSaveChain;
  }

  Future<void> _persistListeningPosition() {
    final bookmark = _bookmark;
    if (bookmark == null) return Future.value();
    return _queuePersistListening(bookmark);
  }

  /// Assigns the narration bookmark, snapping [rawOffset] to the start of the
  /// sentence that contains it so every persisted anchor has sentence
  /// granularity.
  void _assignBookmark(String paragraphId, int rawOffset) {
    final paragraph = _paragraphById[paragraphId];
    if (paragraph == null || paragraph.content.isEmpty) return;
    final text = paragraph.content;
    final index = rawOffset.clamp(0, text.length - 1);
    final bounds = sentenceBoundsAt(text, index);
    var start = bounds.start.clamp(0, text.length);
    var end = bounds.end.clamp(start, text.length);
    if (end <= start) {
      start = index;
      end = text.length;
    }
    _bookmark = NarrationBookmark(
      paragraphId: paragraphId,
      startOffset: start,
      endOffset: end,
      sourcePage: paragraph.sourcePage,
    );
  }

  /// Chooses the first sentence that starts on the given page as the bookmark,
  /// falling back to the sentence containing the page's first visible text.
  void _setBookmarkFromPage(int pageIndex, List<List<PageSlice>> pages) {
    if (pages.isEmpty) return;
    final p = pageIndex.clamp(0, pages.length - 1);
    final orderedPages = <int>[
      p,
      for (var i = p + 1; i < pages.length; i++) i,
      for (var i = p - 1; i >= 0; i--) i,
    ];
    for (final pageIdx in orderedPages) {
      final slices = pages[pageIdx];
      var sawText = false;
      for (final slice in slices) {
        if (slice.isFigure || slice.text.trim().isEmpty) continue;
        final paragraph = _paragraphById[slice.paragraphId];
        if (paragraph == null || paragraph.content.isEmpty) continue;
        sawText = true;
        final text = paragraph.content;
        final length = text.length;
        final sliceStart = slice.startOffset.clamp(0, length);
        final probe = sliceStart >= length ? length - 1 : sliceStart;
        final bounds = sentenceBoundsAt(text, probe);
        int? candidate;
        if (bounds.start >= sliceStart) {
          candidate = bounds.start;
        } else {
          var next = bounds.end;
          while (next < length &&
              (text[next] == ' ' ||
                  text[next] == '\n' ||
                  text[next] == '\r' ||
                  text[next] == '\t')) {
            next++;
          }
          if (next < length && next < slice.endOffset) {
            candidate = next;
          }
        }
        if (candidate != null) {
          _assignBookmark(slice.paragraphId, candidate);
          return;
        }
      }
      if (sawText) {
        final first = _firstTextSlice(slices);
        if (first != null) {
          _assignBookmark(first.paragraphId, first.startOffset);
        }
        return;
      }
    }
  }

  void _setBookmarkForCurrentPage() {
    if (state.pages.isEmpty) return;
    final p = state.pageIndex.clamp(0, state.pages.length - 1);
    _setBookmarkFromPage(p, state.pages);
    _syncBookmarkState();
  }

  void _syncBookmarkState() {
    if (!_loaded || !state.ready) return;
    final percent = _listeningPercentForBookmark(_bookmark);
    final index = _bookSentenceIndexForBookmark(_bookmark);
    final count = _bookSentences.length;
    if (state.narrationBookmark != _bookmark ||
        state.listeningPercent != percent ||
        state.listeningSentenceIndex != index ||
        state.listeningSentenceCount != count) {
      state = state.copyWith(
        narrationBookmark: _bookmark,
        listeningPercent: percent,
        listeningSentenceIndex: index,
        listeningSentenceCount: count,
      );
    }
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
    if (!state.ready || _chapters.isEmpty) return null;
    if (state.settings.layoutMode == ReaderLayoutMode.continuous) {
      final continuous = _continuousAnchor;
      if (continuous == null) return null;
      final paragraph = _paragraphById[continuous.paragraphId];
      if (paragraph == null) return null;
      final paragraphId = paragraph.id;
      final lastId = _allParagraphs.isEmpty ? null : _allParagraphs.last.id;
      if (paragraphId == lastId) _finished = true;
      final percent = _finished
          ? 1.0
          : _percentForParagraph(paragraphId).clamp(0.0, 1.0);
      return (
        chapterId: paragraph.chapterId,
        paragraphId: paragraphId,
        charOffset: continuous.charOffset,
        percent: percent,
        finished: _finished,
      );
    }
    if (state.pages.isEmpty) return null;
    final p = state.pageIndex.clamp(0, state.pages.length - 1);
    final slices = state.pages[p];
    if (slices.isEmpty) return null;
    final chapterIndex = state.chapterIndex.clamp(0, _chapters.length - 1);
    final chapter = _chapters[chapterIndex];
    final first = _textAnchorSliceForPage(p, state.pages);
    final paragraphId = first?.paragraphId;
    final charOffset = first?.startOffset;
    if (paragraphId == null || charOffset == null) return null;
    if (_containsLastParagraph(p, state.pages)) _finished = true;
    final percent = _finished
        ? 1.0
        : _percentForParagraph(paragraphId).clamp(0.0, 1.0);
    final chapterId = _paragraphById[paragraphId]?.chapterId ?? chapter.id;
    return (
      chapterId: chapterId,
      paragraphId: paragraphId,
      charOffset: charOffset,
      percent: percent,
      finished: _finished,
    );
  }

  Future<void> _persistPosition() {
    final snapshot = _snapshotCurrentPosition();
    if (snapshot == null) return Future.value();
    _readingDirty = false;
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

  /// Persist the current reading position; called on app pause and when
  /// leaving. Listening-only auto-follow never overwrites an existing reading
  /// position: only reading navigation marks it dirty.
  Future<void> persistCurrentPosition() {
    if (_readingDirty || _position == null) return _persistPosition();
    return Future.value();
  }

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
          narrationBookmark: _bookmark,
        ),
      );
      _readingDirty = true;
      unawaited(_persistPosition());
    }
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
    if (moved) {
      _readingDirty = true;
      unawaited(_persistPosition());
    }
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
    if (moved) {
      _readingDirty = true;
      unawaited(_persistPosition());
    }
  }

  Future<void> updateSettings(ReaderSettings next) async {
    final normalized = next.normalized();
    if (!state.ready) {
      state = state.copyWith(settings: normalized);
      return;
    }
    if (normalized == state.settings) return;
    // The selected Rosé Pine theme also drives app chrome; keep the shared
    // defaults provider (watched by MaterialApp) in step immediately.
    ref
        .read(readingDefaultsProvider.notifier)
        .syncFromReader(normalized);
    final anchor = _currentAnchor();
    final previousPageIndex = state.pageIndex;
    if (normalized.pageLayout == ReaderPageLayout.single) {
      _twoPage = false;
    }
    if (normalized.layoutMode == ReaderLayoutMode.continuous) {
      if (anchor != null) {
        _continuousAnchor = anchor;
        final paragraph = _paragraphById[anchor.paragraphId];
        if (paragraph != null) {
          final chapterIndex = _chapters.indexWhere(
            (c) => c.id == paragraph.chapterId,
          );
          _jumpSerial++;
          state = _withActiveToc(
            state.copyWith(
              settings: normalized,
              chapterIndex: chapterIndex >= 0
                  ? chapterIndex
                  : state.chapterIndex,
              bookPercent: _percentForParagraph(anchor.paragraphId),
              jumpRequestId: _jumpSerial,
              jumpParagraphId: anchor.paragraphId,
              jumpCharOffset: anchor.charOffset,
            ),
          );
        } else {
          state = state.copyWith(settings: normalized);
        }
      } else {
        state = state.copyWith(settings: normalized);
      }
      await _repository.saveReaderSettingsJson(normalized.encode());
      return;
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
      final charOffset = range?.startOffset ?? segment?.startOffset ?? 0;
      await startNarration(
        fromParagraphId: paragraphId,
        charOffset: charOffset,
      );
    }
  }

  void toggleOriginalPage() {
    final nextVisible = !state.originalPageVisible;
    state = state.copyWith(
      originalPageVisible: nextVisible,
      originalPageOverride: nextVisible ? state.originalPageOverride : null,
    );
  }

  /// Moves reading to [pageNumber]'s first paragraph. When the original-page
  /// view is visible, also targets that page in the PDF viewer.
  Future<void> jumpToSourcePage(int pageNumber) async {
    if (!state.ready || _chapters.isEmpty) return;
    final target =
        _allParagraphs
            .where((paragraph) => paragraph.sourcePage == pageNumber)
            .firstOrNull ??
        _allParagraphs
            .where((paragraph) => paragraph.sourcePage >= pageNumber)
            .firstOrNull ??
        _allParagraphs.lastOrNull;
    state = state.copyWith(originalPageOverride: pageNumber);
    if (target == null) return;
    await _jumpToLocation(
      chapterId: target.chapterId,
      paragraphId: target.id,
      charOffset: 0,
    );
  }

  /// Jumps to the figure or page referenced by an image highlight.
  Future<void> jumpToImageHighlight(ImageHighlight highlight) async {
    if (!state.ready) return;
    if (highlight.targetKind == 'figure' && highlight.figureId != null) {
      Figure? figure;
      for (final figures in _figuresByChapter.values) {
        for (final item in figures) {
          if (item.id == highlight.figureId) {
            figure = item;
            break;
          }
        }
        if (figure != null) break;
      }
      if (figure != null) {
        final pid =
            figure.beforeParagraphId ??
            figure.captionParagraphId ??
            _allParagraphs
                .where((paragraph) => paragraph.sourcePage == figure!.sourcePage)
                .firstOrNull
                ?.id;
        if (pid != null && _paragraphById.containsKey(pid)) {
          await _jumpToLocation(
            chapterId: figure.chapterId,
            paragraphId: pid,
            charOffset: 0,
          );
          return;
        }
      }
    }
    await jumpToSourcePage(highlight.pageNumber);
  }

  Future<ImageHighlight?> addFigureImageHighlight(
    Figure figure, {
    String? note,
  }) async {
    final row = await _repository.addImageHighlight(
      bookId: bookId,
      targetKind: 'figure',
      figureId: figure.id,
      pageNumber: figure.sourcePage,
      left: 0,
      top: 0,
      width: 1,
      height: 1,
      note: note,
    );
    _syncImageHighlights();
    return row;
  }

  Future<ImageHighlight?> addPageImageHighlight({
    required int pageNumber,
    required double left,
    required double top,
    required double width,
    required double height,
    String? note,
  }) async {
    final row = await _repository.addImageHighlight(
      bookId: bookId,
      targetKind: 'page',
      pageNumber: pageNumber,
      left: left,
      top: top,
      width: width,
      height: height,
      note: note,
    );
    _syncImageHighlights();
    return row;
  }

  Future<void> removeImageHighlight(String id) async {
    await _repository.deleteImageHighlight(id);
    _syncImageHighlights();
  }

  Future<void> restoreImageHighlight(ImageHighlight highlight) async {
    await _repository.restoreImageHighlight(highlight);
    _syncImageHighlights();
  }

  Future<ImageHighlight?> updateImageHighlightNote(
    String id,
    String? note,
  ) async {
    final updated = await _repository.updateImageHighlightNote(id, note);
    _syncImageHighlights();
    return updated;
  }

  void _syncImageHighlights() {
    unawaited(
      _repository.getImageHighlights(bookId).then((rows) {
        _imageHighlights = rows;
        if (_loaded) state = state.copyWith(imageHighlights: rows);
      }),
    );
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
    if (!state.ready || _chapters.isEmpty) return;
    final paragraph = _paragraphById[paragraphId];
    final effectiveChapterId = paragraph?.chapterId ?? chapterId;
    var chapterIndex = _chapters.indexWhere((c) => c.id == effectiveChapterId);
    if (chapterIndex < 0) {
      chapterIndex = _chapters.indexWhere((c) => c.id == chapterId);
    }
    if (chapterIndex < 0) {
      chapterIndex = state.chapterIndex.clamp(0, _chapters.length - 1);
    }
    _notifyManualPageTurn();
    _pinnedTocAnchorParagraphId = paragraphId;
    if (state.settings.layoutMode == ReaderLayoutMode.continuous ||
        _viewportSize == null) {
      _continuousAnchor = (
        paragraphId: paragraphId,
        charOffset: charOffset < 0 ? 0 : charOffset,
      );
      _jumpSerial++;
      state = _withActiveToc(
        state.copyWith(
          chapterIndex: chapterIndex,
          bookPercent: _percentForParagraph(paragraphId),
          jumpRequestId: _jumpSerial,
          jumpParagraphId: paragraphId,
          jumpCharOffset: charOffset,
        ),
      );
      _readingDirty = true;
      await _persistPosition();
      return;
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
    _setPages(chapterIndex, pagination.pages, pageIndex);
    _jumpSerial++;
    state = state.copyWith(
      jumpRequestId: _jumpSerial,
      jumpParagraphId: paragraphId,
      jumpCharOffset: charOffset,
    );
    _readingDirty = true;
    await _persistPosition();
  }

  // ---------------------------------------------------------------------------
  // In-book search (non-persisted match highlight)
  // ---------------------------------------------------------------------------

  BookSearchResult searchBook(String query, {int limit = 100}) {
    return searchParagraphs(
      paragraphs: _allParagraphs,
      query: query,
      chapterTitles: _chapterTitlesById,
      limit: limit,
    );
  }

  Future<void> jumpToSearchMatch(BookSearchMatch match) async {
    if (!state.ready) return;
    state = state.copyWith(
      searchHighlight: SearchMatchHighlight(
        paragraphId: match.paragraphId,
        startOffset: match.startOffset,
        endOffset: match.endOffset,
      ),
    );
    await _jumpToLocation(
      chapterId: match.chapterId,
      paragraphId: match.paragraphId,
      charOffset: match.startOffset,
    );
  }

  void clearSearchHighlight() {
    if (state.searchHighlight == null) return;
    state = state.copyWith(searchHighlight: null);
  }

  // ---------------------------------------------------------------------------
  // Continuous scroll position tracking
  // ---------------------------------------------------------------------------

  /// Updates the continuous-scroll reading anchor without persisting (the
  /// reader screen debounces persistence for scroll ticks).
  void updateContinuousPosition({
    required String paragraphId,
    required int charOffset,
  }) {
    if (!state.ready) return;
    final paragraph = _paragraphById[paragraphId];
    if (paragraph == null) return;
    final chapterIndex = _chapters.indexWhere(
      (c) => c.id == paragraph.chapterId,
    );
    if (chapterIndex < 0) return;
    final safeOffset = charOffset.clamp(0, paragraph.content.length);
    _continuousAnchor = (paragraphId: paragraphId, charOffset: safeOffset);
    _pinnedTocAnchorParagraphId = paragraphId;
    final percent = _percentForParagraph(paragraphId);
    state = _withActiveToc(
      state.copyWith(chapterIndex: chapterIndex, bookPercent: percent),
    );
  }

  Future<void> persistContinuousPosition() async {
    if (!state.ready) return;
    _readingDirty = true;
    await _persistPosition();
  }

  // ---------------------------------------------------------------------------
  // Device-local bookmarks and notes
  // ---------------------------------------------------------------------------

  /// Public snippet helper for UI dialogs/export previews.
  String snippetForRange(String paragraphId, int start, int end) =>
      _rangeSnippet(paragraphId, start, end);

  String _rangeSnippet(String paragraphId, int start, int end) {
    final paragraph = _paragraphById[paragraphId];
    if (paragraph == null) return '';
    final text = paragraph.content;
    final safeStart = start.clamp(0, text.length);
    final safeEnd = end.clamp(safeStart, text.length);
    return searchSnippet(text, safeStart, safeEnd);
  }

  String snippetForBookmark(BookBookmark bookmark) => _rangeSnippet(
    bookmark.paragraphId,
    bookmark.charOffset,
    bookmark.charOffset,
  );

  String snippetForNote(Note note) =>
      _rangeSnippet(note.paragraphId, note.startOffset, note.endOffset);

  Future<BookBookmark?> addBookmarkAtCurrentPosition({
    String? paragraphId,
    int? charOffset,
  }) async {
    if (!state.ready) return null;
    final anchor = _currentAnchor();
    final pid = paragraphId ?? anchor?.paragraphId ?? _bookmark?.paragraphId;
    if (pid == null) return null;
    final paragraph = _paragraphById[pid];
    if (paragraph == null) return null;
    final offset = (charOffset ?? anchor?.charOffset ?? 0).clamp(
      0,
      paragraph.content.length,
    );
    final bookmark = await _repository.addBookmark(
      bookId: bookId,
      chapterId: paragraph.chapterId,
      paragraphId: pid,
      charOffset: offset,
    );
    // The watch stream may have delivered this row before the insert future
    // resolved; replace by id so the same bookmark is never duplicated.
    _bookmarks = [
      ..._bookmarks.where((b) => b.id != bookmark.id),
      bookmark,
    ];
    state = state.copyWith(bookmarks: _bookmarks);
    return bookmark;
  }

  Future<void> removeBookmark(String bookmarkId) async {
    final previous = _bookmarks;
    _bookmarks = _bookmarks.where((b) => b.id != bookmarkId).toList();
    state = state.copyWith(bookmarks: _bookmarks);
    try {
      await _repository.removeBookmark(bookmarkId);
    } catch (_) {
      _bookmarks = previous;
      state = state.copyWith(bookmarks: previous);
      rethrow;
    }
  }

  Future<void> jumpToBookmark(BookBookmark bookmark) {
    return _jumpToLocation(
      chapterId: bookmark.chapterId,
      paragraphId: bookmark.paragraphId,
      charOffset: bookmark.charOffset,
    );
  }

  Future<Note?> addNote({
    String? paragraphId,
    int? startOffset,
    int? endOffset,
    required String text,
  }) async {
    if (!state.ready) return null;
    final anchor = _currentAnchor();
    final pid = paragraphId ?? anchor?.paragraphId ?? _bookmark?.paragraphId;
    if (pid == null) return null;
    final paragraph = _paragraphById[pid];
    if (paragraph == null) return null;
    final start = (startOffset ?? anchor?.charOffset ?? 0).clamp(
      0,
      paragraph.content.length,
    );
    final end = (endOffset ?? start).clamp(start, paragraph.content.length);
    final note = await _repository.addNote(
      bookId: bookId,
      chapterId: paragraph.chapterId,
      paragraphId: pid,
      startOffset: start,
      endOffset: end,
      content: text,
    );
    _notes = [..._notes.where((n) => n.id != note.id), note];
    state = state.copyWith(notes: _notes);
    return note;
  }

  Future<Note?> updateNote(Note note, String text) async {
    final updated = await _repository.updateNote(id: note.id, content: text);
    if (updated == null) return null;
    _notes = [
      for (final entry in _notes)
        if (entry.id == updated.id) updated else entry,
    ];
    state = state.copyWith(notes: _notes);
    return updated;
  }

  Future<void> deleteNote(String noteId) async {
    final previous = _notes;
    _notes = _notes.where((n) => n.id != noteId).toList();
    state = state.copyWith(notes: _notes);
    try {
      await _repository.deleteNote(noteId);
    } catch (_) {
      _notes = previous;
      state = state.copyWith(notes: previous);
      rethrow;
    }
  }

  Future<void> jumpToNote(Note note) {
    return _jumpToLocation(
      chapterId: note.chapterId,
      paragraphId: note.paragraphId,
      charOffset: note.startOffset,
    );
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
    _highlights = [..._highlights.where((h) => h.id != highlight.id), highlight]
      ..sort((a, b) => a.createdAt.compareTo(b.createdAt));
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

  Future<void> restoreHighlight(String highlightId) async {
    final restored = await _repository.restoreHighlight(highlightId);
    if (restored == null) return;
    _highlights = [..._highlights.where((h) => h.id != restored.id), restored]
      ..sort((a, b) => a.createdAt.compareTo(b.createdAt));
    state = state.copyWith(highlights: _highlights);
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

  /// Re-reads persisted TTS preferences and checks whether narration can start.
  /// System speech only checks platform availability (no key/catalog); paid
  /// providers require a stored key plus a configured model/voice.
  Future<bool> refreshNarrationAvailability() async {
    try {
      final row = await _repository.getSettings();
      final prefs = TtsSettings.decode(row.ttsJson);
      if (isSystemTtsProvider(prefs.providerId)) {
        bool available;
        try {
          available = await ref.read(systemSpeechBackendProvider).isAvailable();
        } catch (_) {
          available = false;
        }
        if (_loaded && state.ready) {
          state = state.copyWith(
            ttsSettings: prefs,
            narrationAvailable: available,
          );
        }
        return available;
      }
      final key = await ref
          .read(ttsCredentialStoreProvider)
          .readKey(prefs.providerId);
      final hasKey = key != null && key.trim().isNotEmpty;
      if (_loaded && state.ready) {
        state = state.copyWith(ttsSettings: prefs, narrationAvailable: hasKey);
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

  /// Establishes the browser speech unlock synchronously from a user gesture
  /// (Play / Listen from here / Start from paragraph) before any awaits.
  void unlockSystemSpeechGesture() {
    final providerId = _engine.state.providerId ?? state.ttsSettings.providerId;
    if (!isSystemTtsProvider(providerId)) return;
    try {
      ref.read(systemSpeechBackendProvider).unlock();
    } catch (_) {}
  }

  Future<bool> ensureNarrationReady() => refreshNarrationAvailability();

  void _notifyManualPageTurn() {
    if (!_loaded || !state.ready) return;
    if (state.narrationActive && state.autoFollow) {
      state = state.copyWith(autoFollow: false);
    }
  }

  /// Called when a user scrolls in continuous mode during active narration, so
  /// auto-follow yields just like a manual page turn.
  void notifyManualReadingMove() => _notifyManualPageTurn();

  void _onEngineStateChanged() {
    if (!_loaded || !state.ready) return;
    final engineState = _engine.state;
    final sameBook = engineState.bookId == bookId;
    final active = sameBook && engineState.status != NarrationStatus.idle;
    final playing = sameBook && engineState.isPlaying;
    if (!sameBook) {
      if (state.narrationActive ||
          state.narrationHighlight != null ||
          state.narrationPlaying) {
        final shouldPersist = state.narrationActive || state.narrationPlaying;
        state = state.copyWith(
          narrationActive: false,
          narrationHighlight: null,
          narrationPlaying: false,
        );
        if (shouldPersist) unawaited(_persistListeningPosition());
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
      final paragraphId =
          range?.paragraphId ??
          (activeRanges.isNotEmpty ? activeRanges.first.paragraphId : null) ??
          segment?.paragraphId;
      final paragraph = paragraphId == null
          ? null
          : _paragraphById[paragraphId];
      if (paragraph != null) {
        final activeWord = engineState.activeWordRange;
        final wordRange =
            activeWord != null && activeWord.paragraphId == paragraphId
            ? activeWord
            : null;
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
            wordRange: wordRange,
          );
        } else if (range != null) {
          highlight = NarrationHighlight(
            paragraphId: range.paragraphId,
            startOffset: range.startOffset,
            endOffset: range.endOffset,
            sourcePage: paragraph.sourcePage,
            ranges: [range],
            wordRange: wordRange,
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
            wordRange: wordRange,
          );
        }
      }
    }
    final previousHighlight = state.narrationHighlight;
    final sentenceChanged =
        previousHighlight == null ||
        highlight == null ||
        previousHighlight.paragraphId != highlight.paragraphId ||
        previousHighlight.startOffset != highlight.startOffset ||
        previousHighlight.endOffset != highlight.endOffset ||
        !listEquals(previousHighlight.ranges, highlight.ranges);
    var bookmarkChanged = false;
    if (active) {
      final previous = _bookmark;
      final engineSentence = _engine.currentSentence;
      if (engineSentence != null &&
          _paragraphById.containsKey(engineSentence.paragraphId)) {
        _assignBookmark(engineSentence.paragraphId, engineSentence.startOffset);
      } else if (highlight != null) {
        _assignBookmark(highlight.paragraphId, highlight.startOffset);
      }
      bookmarkChanged = _bookmark != previous;
    }
    final wasPlaying = state.narrationPlaying;
    final listeningPercent = _listeningPercentForBookmark(_bookmark);
    final listeningSentenceIndex = _bookSentenceIndexForBookmark(_bookmark);
    final listeningSentenceCount = _bookSentences.length;
    if (state.narrationActive != active ||
        state.narrationHighlight != highlight ||
        state.narrationPlaying != playing ||
        (bookmarkChanged && state.narrationBookmark != _bookmark) ||
        state.listeningPercent != listeningPercent ||
        state.listeningSentenceIndex != listeningSentenceIndex ||
        state.listeningSentenceCount != listeningSentenceCount) {
      state = state.copyWith(
        narrationActive: active,
        narrationHighlight: highlight,
        narrationPlaying: playing,
        narrationBookmark: _bookmark,
        listeningPercent: listeningPercent,
        listeningSentenceIndex: listeningSentenceIndex,
        listeningSentenceCount: listeningSentenceCount,
      );
    }
    if (active &&
        playing &&
        highlight != null &&
        state.autoFollow &&
        (sentenceChanged || !wasPlaying)) {
      _followNarrationHighlight(highlight);
    }
    // Listening progress and pause/stop update only the persisted listening
    // position; reading progress is never overwritten by narration.
    if (bookmarkChanged || (wasPlaying && !playing)) {
      unawaited(_persistListeningPosition());
    }
  }

  void _followNarrationHighlight(NarrationHighlight highlight) {
    if (!state.ready) return;
    final paragraph = _paragraphById[highlight.paragraphId];
    if (paragraph == null) return;
    if (state.settings.layoutMode == ReaderLayoutMode.continuous) {
      final chapterIndex = _chapters.indexWhere(
        (c) => c.id == paragraph.chapterId,
      );
      if (chapterIndex < 0) return;
      _continuousAnchor = (
        paragraphId: highlight.paragraphId,
        charOffset: highlight.startOffset,
      );
      _pinnedTocAnchorParagraphId = highlight.paragraphId;
      _jumpSerial++;
      state = _withActiveToc(
        state.copyWith(
          chapterIndex: chapterIndex,
          bookPercent: _percentForParagraph(highlight.paragraphId),
          jumpRequestId: _jumpSerial,
          jumpParagraphId: highlight.paragraphId,
          jumpCharOffset: highlight.startOffset,
        ),
      );
      return;
    }
    if (_viewportSize == null) return;
    final chapterIndex = _chapters.indexWhere(
      (c) => c.id == paragraph.chapterId,
    );
    if (chapterIndex < 0) return;
    _pinnedTocAnchorParagraphId = highlight.paragraphId;
    if (chapterIndex != state.chapterIndex || state.pages.isEmpty) {
      final pagination = _paginateChapter(chapterIndex);
      if (pagination.pages.isEmpty) return;
      var pageIndex =
          pagination.pageForAnchor(
            highlight.paragraphId,
            highlight.startOffset,
          ) ??
          pagination.pageForParagraph(highlight.paragraphId) ??
          0;
      pageIndex = _spreadStart(pageIndex, pagination.pageCount);
      _setPages(chapterIndex, pagination.pages, pageIndex);
      return;
    }
    final pagination = PaginationResult(pages: state.pages);
    var target =
        pagination.pageForAnchor(
          highlight.paragraphId,
          highlight.startOffset,
        ) ??
        pagination.pageForParagraph(highlight.paragraphId);
    if (target == null) return;
    target = _spreadStart(target, pagination.pageCount);
    if (target != state.pageIndex) {
      state = _withActiveToc(
        state.copyWith(
          pageIndex: target,
          bookPercent: _computePercentForPage(target, state.pages),
          narrationBookmark: _bookmark,
          listeningPercent: _listeningPercentForBookmark(_bookmark),
          listeningSentenceIndex: _bookSentenceIndexForBookmark(_bookmark),
          listeningSentenceCount: _bookSentences.length,
        ),
      );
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
    final last = _allParagraphs.last;
    _assignBookmark(last.id, last.content.length);
    if (state.ready) {
      state = state.copyWith(
        narrationBookmark: _bookmark,
        listeningPercent: _listeningPercentForBookmark(_bookmark),
        listeningSentenceIndex: _bookSentenceIndexForBookmark(_bookmark),
        listeningSentenceCount: _bookSentences.length,
      );
    }
    // Completing narration finishes the listening position only; the reader's
    // separate reading position (and finished state) stays untouched.
    await _persistListeningPosition();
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
      supportedVoices: [TtsVoice(id: prefs.voiceId, name: voiceName)],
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
    final cached = ref
        .read(ttsCatalogCacheProvider)
        .findVoice(prefs.providerId, prefs.voiceId);
    return TtsVoice(
      id: prefs.voiceId,
      name: cached?.name ?? prefs.voiceId,
    );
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

  Future<TtsVoice?> _resolveSystemVoice(String voiceId) async {
    if (voiceId.isEmpty) return null;
    try {
      final voices = await ref.read(systemSpeechBackendProvider).voices();
      for (final voice in voices) {
        if (voice.id == voiceId) return voice;
      }
    } catch (_) {
      // Fall back to an id-only label if the voice list is unavailable.
    }
    return TtsVoice(id: voiceId, name: voiceId);
  }

  Future<TtsVoice?> _resolveSecondaryVoice(
    TtsSettings prefs,
    TtsModel model,
    TtsVoice? primary,
  ) async {
    final id = prefs.secondaryVoiceId.trim();
    if (prefs.voiceCastMode == VoiceCastMode.off || id.isEmpty) return null;
    if (primary != null && primary.id == id) return null;
    if (isSystemTtsProvider(prefs.providerId)) {
      try {
        final voices = await ref.read(systemSpeechBackendProvider).voices();
        for (final voice in voices) {
          if (voice.id == id) return voice;
        }
      } catch (_) {
        // Missing/invalid secondary voice falls back to the primary voice.
      }
      return null;
    }
    if (model.supportedVoices.isNotEmpty) {
      for (final voice in model.supportedVoices) {
        if (voice.id == id) return voice;
      }
      return null;
    }
    // ElevenLabs voices are catalogued live; the settings screen validates the
    // selection against the loaded voice list before persisting it. Use the
    // cached display name when available so the transport reads naturally.
    final cached = ref
        .read(ttsCatalogCacheProvider)
        .findVoice(prefs.providerId, id);
    return TtsVoice(id: id, name: cached?.name ?? id);
  }

  Future<bool> startNarration({
    String? fromParagraphId,
    int? charOffset,
  }) async {
    if (fromParagraphId != null || charOffset != null) {
      final existing = _engine.state;
      if (existing.bookId == bookId && existing.hasActiveSession) {
        await _engine.stop();
      }
    }
    final ready = await refreshNarrationAvailability();
    if (!ready) return false;
    final prefs = state.ttsSettings;
    final system = isSystemTtsProvider(prefs.providerId);
    String? apiKey;
    if (!system) {
      apiKey =
          (await ref.read(ttsCredentialStoreProvider).readKey(prefs.providerId))
              ?.trim();
      if (apiKey == null || apiKey.isEmpty) return false;
    }
    final explicitSelection = fromParagraphId != null || charOffset != null;
    var bookmarkSelection = false;
    if (explicitSelection) {
      final pid =
          fromParagraphId ??
          _bookmark?.paragraphId ??
          _currentAnchor()?.paragraphId;
      if (pid != null) {
        _assignBookmark(pid, charOffset ?? 0);
        _syncBookmarkState();
        bookmarkSelection = true;
      }
    } else if (_bookmark == null) {
      _setBookmarkForCurrentPage();
      _syncBookmarkState();
      bookmarkSelection = true;
    }
    if (bookmarkSelection) {
      await _persistListeningPosition();
    }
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
        _bookmark?.paragraphId ??
        fromParagraphId ??
        anchor?.paragraphId ??
        _allParagraphs.first.id;
    final startOffset =
        _bookmark?.startOffset ?? charOffset ?? anchor?.charOffset ?? 0;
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
    final startLocalOffset =
        filteredOffsetForOriginalOffset(segments[startIndex], startOffset) ?? 0;
    final TtsModel model;
    final TtsVoice? voice;
    if (system) {
      model = const TtsModel(id: 'system', name: 'Device speech');
      voice = await _resolveSystemVoice(prefs.voiceId);
    } else {
      model = await _resolveNarrationModel(prefs, apiKey!);
      voice = _voiceForPrefs(prefs, model);
    }
    final secondaryVoice = await _resolveSecondaryVoice(prefs, model, voice);
    if (!state.ready) return false;
    state = state.copyWith(
      autoFollow: true,
      narrationBookmark: _bookmark,
      listeningPercent: _listeningPercentForBookmark(_bookmark),
      listeningSentenceIndex: _bookSentenceIndexForBookmark(_bookmark),
      listeningSentenceCount: _bookSentences.length,
    );
    await _engine.start(
      bookId: bookId,
      bookTitle: state.book?.title ?? 'Goosh',
      segments: segments,
      startIndex: startIndex,
      startLocalOffset: startLocalOffset,
      providerId: prefs.providerId,
      model: model,
      voice: voice,
      speed: prefs.speed,
      pitch: prefs.effectivePitchFor(prefs.providerId),
      pauseMode: prefs.pauseMode,
      pronunciations: prefs.enabledPronunciations,
      secondaryVoice: secondaryVoice,
      voiceCastMode: prefs.voiceCastMode,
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

  Future<NarrationBookmark?> _selectBookmark(
    String paragraphId,
    int charOffset, {
    bool movePage = true,
  }) async {
    final paragraph = _paragraphById[paragraphId];
    if (paragraph == null) return null;
    _assignBookmark(paragraphId, charOffset);
    final bookmark = _bookmark;
    if (bookmark == null) return null;
    if (movePage && state.ready && _chapters.isNotEmpty) {
      final chapterIndex = _chapters.indexWhere(
        (c) => c.id == paragraph.chapterId,
      );
      if (chapterIndex >= 0 && _viewportSize != null) {
        final pagination = _paginateChapter(chapterIndex);
        if (pagination.pages.isNotEmpty) {
          var pageIndex =
              pagination.pageForAnchor(
                bookmark.paragraphId,
                bookmark.startOffset,
              ) ??
              pagination.pageForParagraph(bookmark.paragraphId) ??
              0;
          pageIndex = _spreadStart(pageIndex, pagination.pageCount);
          _pinnedTocAnchorParagraphId = bookmark.paragraphId;
          _setPages(chapterIndex, pagination.pages, pageIndex);
        }
      }
    }
    _syncBookmarkState();
    return bookmark;
  }

  /// Moves the persistent listening-start bookmark to the sentence containing
  /// [charOffset] without speaking. Any active session is stopped so the next
  /// Play starts cleanly from the new location.
  Future<NarrationBookmark?> setListeningStart(
    String paragraphId,
    int charOffset,
  ) async {
    final bookmark = await _selectBookmark(paragraphId, charOffset);
    if (bookmark == null) return null;
    final engineState = _engine.state;
    if (engineState.bookId == bookId && engineState.hasActiveSession) {
      await _engine.stop();
    }
    await _persistListeningPosition();
    return bookmark;
  }

  /// "Listen from here" selection action; updates the bookmark and starts
  /// narration at that sentence, restarting any active session there.
  Future<bool> listenFromHere(String paragraphId, int charOffset) async {
    final existing = _engine.state;
    if (existing.bookId == bookId && existing.hasActiveSession) {
      await _engine.stop();
    }
    final bookmark = await _selectBookmark(paragraphId, charOffset);
    if (bookmark == null) return false;
    await _persistListeningPosition();
    state = state.copyWith(autoFollow: true);
    return startNarration(
      fromParagraphId: bookmark.paragraphId,
      charOffset: bookmark.startOffset,
    );
  }

  /// "Start from paragraph" selection action; starts at the beginning of the
  /// selected paragraph and updates the bookmark.
  Future<bool> startFromParagraph(String paragraphId) async {
    final paragraph = _paragraphById[paragraphId];
    if (paragraph == null) return false;
    return listenFromHere(paragraph.id, 0);
  }

  /// Starts/restarts playback from the persisted listening anchor. Used by the
  /// Listening Ribbon's "Listen from here" action.
  Future<bool> startListeningFromBookmark() async {
    final bookmark = _bookmark;
    if (bookmark == null) return startNarration();
    return listenFromHere(bookmark.paragraphId, bookmark.startOffset);
  }

  /// Reveals the persisted listening anchor in the reading view without
  /// moving or persisting the reading position.
  Future<void> showListeningPosition() async {
    final bookmark = _bookmark;
    if (bookmark == null) return;
    await _selectBookmark(bookmark.paragraphId, bookmark.startOffset);
  }

  String? currentListeningChapterTitle() {
    final bookmark = _bookmark;
    if (bookmark == null) return null;
    final paragraph = _paragraphById[bookmark.paragraphId];
    if (paragraph == null) return null;
    for (final chapter in _chapters) {
      if (chapter.id == paragraph.chapterId) return chapter.title;
    }
    return null;
  }

  /// Current listening sentence excerpt for the ribbon panel when idle.
  String? currentListeningExcerpt() {
    final bookmark = _bookmark;
    if (bookmark == null) return null;
    final paragraph = _paragraphById[bookmark.paragraphId];
    if (paragraph == null) return null;
    final text = paragraph.content;
    final start = bookmark.startOffset.clamp(0, text.length);
    final end = bookmark.endOffset.clamp(start, text.length);
    final snippet = text.substring(start, end).trim();
    return snippet.isEmpty ? text : snippet;
  }

  /// Moves the listening anchor by whole-book sentences. While narration is
  /// active this jumps/seeks the session; otherwise it updates the persisted
  /// bookmark and reveals its page (reading progress stays untouched).
  Future<void> moveListeningBySentence(int delta) async {
    if (_bookSentences.isEmpty || !state.ready) return;
    final current = _bookSentenceIndexForBookmark(_bookmark);
    final target = (current + delta).clamp(0, _bookSentences.length - 1);
    if (target == current) return;
    await _setListeningToBookSentence(target);
  }

  /// Slider-style mapping from a 0..1 book fraction to the nearest sentence.
  Future<void> seekListeningToFraction(double fraction) async {
    if (_bookSentences.isEmpty || !state.ready) return;
    final clamped = fraction.clamp(0.0, 1.0);
    final target = ((_bookSentences.length - 1) * clamped).round();
    await _setListeningToBookSentence(target);
  }

  Future<void> seekListeningToEdge({required bool end}) async {
    if (_bookSentences.isEmpty || !state.ready) return;
    await _setListeningToBookSentence(end ? _bookSentences.length - 1 : 0);
  }

  Future<void> _setListeningToBookSentence(int index) async {
    if (_bookSentences.isEmpty) return;
    final sentence = _bookSentences[index.clamp(0, _bookSentences.length - 1)];
    final engineState = _engine.state;
    final activeHere =
        engineState.bookId == bookId && engineState.hasActiveSession;
    if (activeHere) {
      final engineSentences = _engine.sentences;
      final engineIndex = engineSentences.indexWhere(
        (s) =>
            s.paragraphId == sentence.paragraphId &&
            s.startOffset <= sentence.start &&
            sentence.start < s.endOffset,
      );
      final bookmark = await _selectBookmark(
        sentence.paragraphId,
        sentence.start,
      );
      if (bookmark == null) return;
      await _persistListeningPosition();
      if (engineIndex >= 0) {
        await _engine.jumpToSentence(engineIndex);
        _syncBookmarkState();
        return;
      }
      await listenFromHere(sentence.paragraphId, sentence.start);
      return;
    }
    await setListeningStart(sentence.paragraphId, sentence.start);
  }
}
