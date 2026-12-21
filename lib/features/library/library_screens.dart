import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../config/platform_info.dart';
import '../../data/book_repository.dart';
import '../../data/data_providers.dart';
import '../../data/database.dart';
import '../../ui/brand.dart';
import '../../ui/controls.dart';
import '../../ui/motion.dart';
import '../../ui/theme.dart';
import '../import/import_flow.dart';
import '../tts/listening_ribbon.dart';
import '../tts/narration_engine.dart';
import '../tts/tts_providers.dart';
import 'book_cover.dart';
import 'book_tile.dart';
import 'collections_queue.dart';
import 'library_controls.dart';
import 'library_edit_dialog.dart';
import 'library_prefs.dart';
import 'library_providers.dart';

void _showSnack(ScaffoldMessengerState? messenger, String text) {
  if (messenger == null) return;
  messenger.clearSnackBars();
  messenger.showSnackBar(SnackBar(content: Text(text)));
}

void _undoBookDeletion({
  required BookRepository repository,
  required WidgetRef ref,
  required BookDeleteUndo undo,
  required String bookId,
  required ScaffoldMessengerState? messenger,
}) {
  unawaited(
    repository
        .undoBookDeletion(undo)
        .then((_) {
          ref.invalidate(bookCoverBytesProvider(bookId));
          ref.invalidate(pdfSourceForBookProvider(bookId));
          _showSnack(messenger, 'Book restored');
        })
        .catchError((Object _) {
          _showSnack(messenger, 'Could not restore the book.');
        }),
  );
}

Future<void> openLibraryBook(
  BuildContext context,
  WidgetRef ref,
  LibraryBook entry,
) async {
  final book = entry.book;
  if (book.localPdfPath != null) {
    context.push('/reader/${book.id}');
    return;
  }
  await runImportFlow(context, ref);
}

Future<void> openListeningBook(
  BuildContext context,
  WidgetRef ref,
  LibraryBook entry,
) async {
  final book = entry.book;
  if (book.localPdfPath != null) {
    context.push('/reader/${book.id}?listen=1');
    return;
  }
  await runImportFlow(context, ref);
}

Future<void> handleBookTileAction(
  BuildContext context,
  WidgetRef ref,
  LibraryBook entry,
  BookTileAction action,
) async {
  final repository = ref.read(bookRepositoryProvider);
  final messenger = ScaffoldMessenger.maybeOf(context);
  switch (action) {
    case BookTileAction.editDetails:
      await showEditBookMetadataDialog(
        context,
        ref,
        bookId: entry.book.id,
        initialTitle: entry.book.title,
        initialAuthor: entry.book.author,
      );
    case BookTileAction.changeCover:
      await replaceBookCoverFlow(
        context,
        ref,
        bookId: entry.book.id,
        title: entry.book.title,
      );
    case BookTileAction.removeCover:
      await removeBookCoverFlow(
        context,
        ref,
        bookId: entry.book.id,
        title: entry.book.title,
      );
    case BookTileAction.removeFromDevice:
      final confirmed = await showDialog<bool>(
        context: context,
        animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
        builder: (context) => AlertDialog(
          title: const Text('Remove from this device?'),
          content: const Text(
            'This removes the PDF, extracted chapters, cover cache, and '
            'narration cache from this device. Your reading progress, '
            'highlights, and book metadata stay in your library.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(context).pop(true),
              child: const Text('Remove'),
            ),
          ],
        ),
      );
      if (confirmed != true) return;
      final undo = await repository.removeLocalBookData(entry.book.id);
      ref.invalidate(bookCoverBytesProvider(entry.book.id));
      ref.invalidate(pdfSourceForBookProvider(entry.book.id));
      messenger?.clearSnackBars();
      messenger?.showSnackBar(
        SnackBar(
          content: const Text('Removed from this device'),
          duration: const Duration(seconds: 6),
          action: undo == null
              ? null
              : SnackBarAction(
                  key: const Key('book-undo-action'),
                  label: 'Undo',
                  onPressed: () => _undoBookDeletion(
                    repository: repository,
                    ref: ref,
                    undo: undo,
                    bookId: entry.book.id,
                    messenger: messenger,
                  ),
                ),
        ),
      );
    case BookTileAction.deleteEverywhere:
      final confirmed = await showDialog<bool>(
        context: context,
        animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
        builder: (context) => AlertDialog(
          title: const Text('Delete everywhere?'),
          content: Text(
            'This removes "${entry.book.title}", its reading progress, '
            'highlights, notes, and bookmarks from this device and your '
            'synced account. You can Undo right after this action.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              style: FilledButton.styleFrom(
                backgroundColor: Theme.of(context).colorScheme.error,
                foregroundColor: Theme.of(context).colorScheme.onError,
              ),
              onPressed: () => Navigator.of(context).pop(true),
              child: const Text('Delete everywhere'),
            ),
          ],
        ),
      );
      if (confirmed != true) return;
      final undo = await repository.deleteEverywhere(entry.book.id);
      ref.invalidate(bookCoverBytesProvider(entry.book.id));
      ref.invalidate(pdfSourceForBookProvider(entry.book.id));
      messenger?.clearSnackBars();
      messenger?.showSnackBar(
        SnackBar(
          content: const Text('Book deleted'),
          duration: const Duration(seconds: 6),
          action: undo == null
              ? null
              : SnackBarAction(
                  key: const Key('book-undo-action'),
                  label: 'Undo',
                  onPressed: () => _undoBookDeletion(
                    repository: repository,
                    ref: ref,
                    undo: undo,
                    bookId: entry.book.id,
                    messenger: messenger,
                  ),
                ),
        ),
      );
  }
}

class _ScreenHeader extends StatelessWidget {
  const _ScreenHeader({required this.title, this.subtitle, this.trailing});

  final String title;
  final String? subtitle;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(28, 28, 28, 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Semantics(
                  header: true,
                  child: Text(
                    title,
                    style: PageVoiceType.displayStyle(
                      size: PageVoiceType.headline,
                      weight: FontWeight.w600,
                      color: theme.colorScheme.onSurface,
                      height: 1.15,
                    ),
                  ),
                ),
                if (subtitle != null) ...[
                  const SizedBox(height: PageVoiceSpace.xs),
                  Text(
                    subtitle!,
                    style: PageVoiceType.ui(
                      size: PageVoiceType.label,
                      color: tokens.mutedText,
                      height: 1.4,
                    ),
                  ),
                ],
              ],
            ),
          ),
          if (trailing != null) ...[
            const SizedBox(width: PageVoiceSpace.md),
            trailing!,
          ],
        ],
      ),
    );
  }
}

/// Page-settle skeleton shown while the cold local database open completes.
/// Static, quiet, and never a whole-screen spinner.
class _LibrarySkeleton extends StatelessWidget {
  const _LibrarySkeleton();

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final fill = scheme.surfaceContainerHigh;
    return Semantics(
      label: 'Opening your library',
      child: Padding(
        padding: const EdgeInsets.fromLTRB(28, 28, 28, 32),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Container(
              width: 140,
              height: 28,
              decoration: BoxDecoration(
                color: fill,
                borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
              ),
            ),
            const SizedBox(height: PageVoiceSpace.xl),
            Expanded(
              child: LayoutBuilder(
                builder: (context, constraints) {
                  final columns = (constraints.maxWidth / 160).floor().clamp(
                    2,
                    6,
                  );
                  return GridView.builder(
                    physics: const NeverScrollableScrollPhysics(),
                    gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                      crossAxisCount: columns,
                      mainAxisSpacing: 20,
                      crossAxisSpacing: 20,
                      childAspectRatio: 2 / 3.45,
                    ),
                    itemCount: columns * 2,
                    itemBuilder: (_, _) => DecoratedBox(
                      decoration: BoxDecoration(
                        color: fill,
                        borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
                      ),
                    ),
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class EmptyLibraryView extends StatelessWidget {
  const EmptyLibraryView({
    super.key,
    required this.title,
    required this.message,
    required this.onImport,
    this.onLoadSample,
    this.actionLabel = 'Import PDF',
  });

  final String title;
  final String message;
  final VoidCallback onImport;
  final VoidCallback? onLoadSample;
  final String actionLabel;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final hasSample = onLoadSample != null;
    final wide = isWideBrowserWidth(MediaQuery.sizeOf(context).width);

    final bookplate = Container(
      width: 148,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
        boxShadow: [
          BoxShadow(
            color: theme.colorScheme.shadow.withValues(alpha: 0.18),
            blurRadius: 14,
            offset: const Offset(0, 6),
          ),
        ],
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
        child: const AspectRatio(
          aspectRatio: 2 / 3,
          child: BookplateCover(
            bookId: 'pagevoice-sample-first-welcome',
            title: 'The Goosh Sample',
            author: 'A short reading room tour',
          ),
        ),
      ),
    );

    final copy = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            const PageVoiceMark(size: 22),
            const SizedBox(width: PageVoiceSpace.sm),
            Text(
              'PRIVATE READING ROOM',
              style: PageVoiceType.ui(
                size: PageVoiceType.labelSmall,
                weight: FontWeight.w600,
                color: tokens.accentText,
                letterSpacing: 0.8,
              ),
            ),
          ],
        ),
        const SizedBox(height: PageVoiceSpace.md),
        Text(
          title,
          style: PageVoiceType.displayStyle(
            size: PageVoiceType.headline,
            weight: FontWeight.w600,
            color: theme.colorScheme.onSurface,
            height: 1.15,
          ),
        ),
        const SizedBox(height: PageVoiceSpace.sm),
        Text(
          message,
          style: PageVoiceType.ui(
            size: PageVoiceType.bodyLarge,
            color: tokens.mutedText,
            height: 1.45,
          ),
        ),
        const SizedBox(height: PageVoiceSpace.lg),
        if (hasSample) ...[
          FilledButton.icon(
            key: const Key('try-sample-pdf-empty'),
            onPressed: onLoadSample,
            icon: const Icon(Icons.auto_stories_rounded, size: 18),
            label: const Text('Read the sample'),
          ),
          // On mobile the app-bar upload action is the single import path in
          // context; wide layouts show one secondary import CTA here.
          if (wide) ...[
            const SizedBox(height: PageVoiceSpace.sm),
            TextButton.icon(
              key: const Key('empty-import-action'),
              onPressed: onImport,
              icon: const Icon(Icons.file_upload_outlined, size: 18),
              label: Text(actionLabel),
            ),
          ],
        ] else
          FilledButton.icon(
            key: const Key('empty-import-action'),
            onPressed: onImport,
            icon: const Icon(Icons.file_upload_outlined, size: 18),
            label: Text(actionLabel),
          ),
        const SizedBox(height: PageVoiceSpace.md),
        Text(
          kImportSupportHint,
          key: const Key('import-support-hint'),
          style: PageVoiceType.ui(
            size: PageVoiceType.labelSmall,
            color: tokens.mutedText,
            height: 1.4,
          ),
        ),
        if (isWebTarget) ...[
          const SizedBox(height: PageVoiceSpace.sm),
          Text(
            'You can also drag a PDF into this window.',
            style: PageVoiceType.ui(
              size: PageVoiceType.labelSmall,
              color: tokens.mutedText,
              height: 1.4,
            ),
          ),
        ],
      ],
    );

    return PageSettle(
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(28),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 720),
            child: LayoutBuilder(
              builder: (context, constraints) {
                if (constraints.maxWidth >= 600) {
                  return Row(
                    crossAxisAlignment: CrossAxisAlignment.center,
                    children: [
                      bookplate,
                      const SizedBox(width: PageVoiceSpace.xxl),
                      Expanded(child: copy),
                    ],
                  );
                }
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Align(
                      alignment: AlignmentDirectional.centerStart,
                      child: bookplate,
                    ),
                    const SizedBox(height: PageVoiceSpace.xl),
                    copy,
                  ],
                );
              },
            ),
          ),
        ),
      ),
    );
  }
}

class HomeScreen extends ConsumerWidget {
  const HomeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final library = ref.watch(libraryProvider);
    final prefs = ref.watch(libraryPrefsProvider);
    final query = ref.watch(libraryQueryProvider);
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final collections =
        ref.watch(collectionsProvider).value ?? const <Collection>[];
    final memberships =
        ref.watch(collectionBooksProvider).value ?? const <CollectionBook>[];
    final queue =
        ref.watch(readingQueueProvider).value ?? const <ReadingQueueItem>[];
    return library.when(
      loading: () => const _LibrarySkeleton(),
      error: (error, _) => Center(
        child: Semantics(
          liveRegion: true,
          child: Text('Could not load library: $error'),
        ),
      ),
      data: (entries) {
        if (entries.isEmpty) {
          return EmptyLibraryView(
            title: 'Welcome to Goosh',
            message:
                'Start with the bundled sample: read a clean reflowed edition, '
                'highlight passages, and listen with device speech. Your PDFs '
                'and reading data stay on this device.',
            onImport: () => runImportFlow(context, ref),
            onLoadSample: () => runSampleImportFlow(context, ref),
          );
        }
        final selectedCollectionId = collections.any(
          (collection) => collection.id == prefs.collectionId,
        )
            ? prefs.collectionId
            : null;
        final collectionBookIds = selectedCollectionId == null
            ? null
            : {
                for (final membership in memberships)
                  if (membership.collectionId == selectedCollectionId)
                    membership.bookId,
              };
        final namesByBook = collectionNamesByBook(
          collections: collections,
          memberships: memberships,
        );
        final queueByBook = <String, int>{
          for (var i = 0; i < queue.length; i++) queue[i].bookId: i,
        };
        final entryById = {for (final entry in entries) entry.book.id: entry};
        final queuedEntries = [
          for (final item in queue)
            if (entryById[item.bookId] != null) entryById[item.bookId]!,
        ];
        final filtering =
            query.trim().isNotEmpty ||
            prefs.filter != LibraryFilter.all ||
            selectedCollectionId != null;
        final continueEntry = filtering
            ? null
            : entries
                  .where(
                    (e) =>
                        ((e.position != null && !e.finished) ||
                            e.listening != null) &&
                        e.book.lastOpenedAt != null,
                  )
                  .firstOrNull;
        final recent = filterAndSortLibrary(
          entries,
          prefs: prefs,
          query: query,
          collectionBookIds: collectionBookIds,
        );
        final wide = isWideBrowserWidth(MediaQuery.sizeOf(context).width);
        final textScale = MediaQuery.textScalerOf(context).scale(1.0);
        final shelfHeight = (302 + (textScale > 1 ? (textScale - 1) * 150 : 0))
            .toDouble();
        return CustomScrollView(
          slivers: [
            SliverToBoxAdapter(
              child: _ScreenHeader(
                title: 'Home',
                trailing: wide
                    ? FilledButton.tonalIcon(
                        key: const Key('home-import-action'),
                        onPressed: () => runImportFlow(context, ref),
                        style: PageVoiceTheme.tonalButtonStyle(context),
                        icon: const Icon(Icons.file_upload_outlined, size: 18),
                        label: const Text('Import PDF'),
                      )
                    : null,
              ),
            ),
            if (continueEntry != null)
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(28, 4, 28, 12),
                  child: PageSettle(
                    child: _ContinueCard(
                      entry: continueEntry,
                      onResume: () =>
                          openLibraryBook(context, ref, continueEntry),
                      onResumeListening: () =>
                          openListeningBook(context, ref, continueEntry),
                    ),
                  ),
                ),
              ),
            if (queuedEntries.isNotEmpty && !filtering)
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(28, 0, 28, 12),
                  child: _UpNextCard(
                    entries: queuedEntries,
                    onResumeNext: () =>
                        openLibraryBook(context, ref, queuedEntries.first),
                    onManage: () => showReadingQueueDialog(
                      context,
                      ref,
                      onOpenBook: (entry) =>
                          openLibraryBook(context, ref, entry),
                    ),
                  ),
                ),
              ),
            SliverToBoxAdapter(
              child: LibraryControls(
                resultCount: filtering ? recent.length : null,
                onOpenBook: (entry) =>
                    openLibraryBook(context, ref, entry),
              ),
            ),
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(28, 6, 28, 12),
                child: Text(
                  filtering ? 'Results' : 'Recent',
                  style: PageVoiceType.displayStyle(
                    size: PageVoiceType.title,
                    weight: FontWeight.w600,
                    color: theme.colorScheme.onSurface,
                  ),
                ),
              ),
            ),
            if (recent.isEmpty)
              SliverFillRemaining(
                hasScrollBody: false,
                child: LibraryNoMatchView(query: query, filter: prefs.filter),
              )
            else
              SliverToBoxAdapter(
                child: SizedBox(
                  height: shelfHeight,
                  child: ListView.separated(
                    scrollDirection: Axis.horizontal,
                    padding: const EdgeInsets.fromLTRB(28, 0, 28, 16),
                    itemCount: recent.length,
                    separatorBuilder: (_, _) => const SizedBox(width: 18),
                    itemBuilder: (context, index) {
                      final entry = recent[index];
                      return SizedBox(
                        width: 126,
                        child: BookTile(
                          entry: entry,
                          compact: true,
                          showProgress: true,
                          isCurrent: entry.book.id == continueEntry?.book.id,
                          collections: namesByBook[entry.book.id] ?? const [],
                          queuePosition: queueByBook[entry.book.id],
                          onOpen: () => openLibraryBook(context, ref, entry),
                          onImportPdf: () => runImportFlow(context, ref),
                          onListen: () =>
                              openListeningBook(context, ref, entry),
                          onAction: (action) =>
                              handleBookTileAction(context, ref, entry, action),
                        ),
                      );
                    },
                  ),
                ),
              ),
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(28, 0, 28, 24),
                child: Row(
                  children: [
                    Icon(
                      Icons.lock_outline_rounded,
                      size: 16,
                      color: tokens.mutedText,
                    ),
                    const SizedBox(width: PageVoiceSpace.sm),
                    Expanded(
                      child: Text(
                        'Your PDFs stay on this device. Only reading progress, '
                        'highlights, and preferences sync if you sign in.',
                        style: PageVoiceType.ui(
                          size: PageVoiceType.labelSmall,
                          color: tokens.mutedText,
                          height: 1.4,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ],
        );
      },
    );
  }
}

/// Colophon Continue card: flat paper surface with a 3 px voice-ribbon edge.
/// Shows the single Resume reading/listening card when positions coincide, and
/// only when reading/listening diverge shows two labelled rows (with the
/// ribbon/notch as the listening cue) that each resume their own position.
class _ContinueCard extends ConsumerWidget {
  const _ContinueCard({
    required this.entry,
    required this.onResume,
    required this.onResumeListening,
  });

  final LibraryBook entry;
  final VoidCallback onResume;
  final VoidCallback onResumeListening;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final book = entry.book;
    final chapters = ref
        .watch(bookChaptersProvider(book.id))
        .when(
          data: (value) => value,
          loading: () => const <Chapter>[],
          error: (_, _) => const <Chapter>[],
        );
    String chapterTitleFor(String? chapterId) {
      if (chapterId == null) return '';
      for (final chapter in chapters) {
        if (chapter.id == chapterId) return chapter.title.trim();
      }
      return '';
    }

    final reading = entry.position;
    final listeningPosition = entry.listening;
    final readingActive = reading != null && !reading.finished;
    final listeningActive = listeningPosition != null;
    final diverged =
        readingActive &&
        listeningActive &&
        (reading.chapterId != listeningPosition.chapterId ||
            reading.paragraphId != listeningPosition.paragraphId);
    final readingPercent = ((reading?.percent ?? entry.percent) * 100).round();
    final listeningPercent = ((listeningPosition?.percent ?? 0) * 100).round();
    final readingChapter = chapterTitleFor(reading?.chapterId);
    final listeningChapter = chapterTitleFor(listeningPosition?.chapterId);
    final readingLabel =
        'Reading: ${readingChapter.isNotEmpty ? '$readingChapter, ' : ''}'
        '$readingPercent%';
    final listeningLabel =
        'Listening: ${listeningChapter.isNotEmpty ? '$listeningChapter, ' : ''}'
        '$listeningPercent%';
    final engine = ref.watch(narrationEngineProvider);
    return ValueListenableBuilder<NarrationState>(
      valueListenable: engine.stateListenable,
      builder: (context, narration, _) {
        final activeListening =
            narration.bookId == book.id && narration.hasActiveSession;
        final singleIsListening = diverged
            ? false
            : (activeListening || (!readingActive && listeningActive));
        final singlePercent = singleIsListening && !readingActive
            ? listeningPercent
            : readingPercent;
        final singleProgress = singleIsListening && !readingActive
            ? (listeningPosition?.percent ?? 0).clamp(0.0, 1.0)
            : entry.percent.clamp(0.0, 1.0);
        final singleOnResume = singleIsListening ? onResumeListening : onResume;
        final singleLabel = singleIsListening
            ? 'Resume listening'
            : (entry.percent > 0 ? 'Resume reading' : 'Start reading');
        return Material(
          color: theme.colorScheme.surface,
          borderRadius: BorderRadius.circular(PageVoiceRadii.lg),
          clipBehavior: Clip.antiAlias,
          child: Stack(
            children: [
              PositionedDirectional(
                start: 0,
                top: 0,
                bottom: 0,
                width: 3,
                child: ColoredBox(color: tokens.accentFill),
              ),
              Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(21, 18, 18, 18),
                child: LayoutBuilder(
                  builder: (context, constraints) {
                    final coverWidth = constraints.maxWidth < 420
                        ? 84.0
                        : 108.0;
                    return Row(
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        SizedBox(
                          width: coverWidth,
                          child: MergeSemantics(
                            child: Semantics(
                              button: true,
                              label: 'Resume ${book.title}',
                              onTap: singleOnResume,
                              child: PageVoiceFocusRing(
                                color: tokens.accentText,
                                child: InkWell(
                                  excludeFromSemantics: true,
                                  borderRadius: BorderRadius.circular(
                                    PageVoiceRadii.sm,
                                  ),
                                  onTap: singleOnResume,
                                  child: BookCover(
                                    bookId: book.id,
                                    title: book.title,
                                    author: book.author,
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(width: PageVoiceSpace.lg),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(
                                diverged
                                    ? 'CONTINUE'
                                    : (singleIsListening
                                          ? 'CONTINUE LISTENING'
                                          : 'CONTINUE READING'),
                                style: PageVoiceType.ui(
                                  size: PageVoiceType.labelSmall,
                                  weight: FontWeight.w600,
                                  color: tokens.accentText,
                                  letterSpacing: 0.8,
                                ),
                              ),
                              const SizedBox(height: PageVoiceSpace.xs),
                              Text(
                                book.title,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: PageVoiceType.displayStyle(
                                  size: PageVoiceType.titleLarge,
                                  weight: FontWeight.w600,
                                  color: theme.colorScheme.onSurface,
                                  height: 1.2,
                                ),
                              ),
                              const SizedBox(height: PageVoiceSpace.xxs),
                              Text(
                                book.author,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: PageVoiceType.ui(
                                  size: PageVoiceType.body,
                                  color: tokens.mutedText,
                                ),
                              ),
                              if (diverged) ...[
                                const SizedBox(height: PageVoiceSpace.md),
                                _ContinuePositionRow(
                                  rowKey: const Key('continue-reading-row'),
                                  labelKey: const Key('continue-reading-label'),
                                  actionKey: const Key(
                                    'continue-resume-reading',
                                  ),
                                  cue: Icon(
                                    Icons.auto_stories_rounded,
                                    size: 18,
                                    color: tokens.accentText,
                                  ),
                                  label: readingLabel,
                                  actionLabel: 'Resume reading',
                                  primary: true,
                                  onAction: onResume,
                                ),
                                const SizedBox(height: PageVoiceSpace.sm),
                                _ContinuePositionRow(
                                  rowKey: const Key('continue-listening-row'),
                                  labelKey: const Key(
                                    'continue-listening-label',
                                  ),
                                  actionKey: const Key(
                                    'continue-resume-listening',
                                  ),
                                  cue: RibbonNotchIcon(
                                    size: 19,
                                    color: tokens.accentText,
                                    background: theme.colorScheme.surface,
                                  ),
                                  label: listeningLabel,
                                  actionLabel: 'Resume listening',
                                  onAction: onResumeListening,
                                ),
                              ] else ...[
                                const SizedBox(height: PageVoiceSpace.md),
                                Row(
                                  children: [
                                    Expanded(
                                      child: Semantics(
                                        label: singleIsListening
                                            ? 'Listening progress'
                                            : 'Reading progress',
                                        value: '$singlePercent%',
                                        child: ExcludeSemantics(
                                          child: ClipRRect(
                                            borderRadius: BorderRadius.circular(
                                              PageVoiceRadii.pill,
                                            ),
                                            child: LinearProgressIndicator(
                                              value: singleProgress,
                                              minHeight: 4,
                                              backgroundColor:
                                                  theme.colorScheme.outline,
                                            ),
                                          ),
                                        ),
                                      ),
                                    ),
                                    const SizedBox(width: PageVoiceSpace.sm),
                                    Text(
                                      '$singlePercent%',
                                      style: PageVoiceType.ui(
                                        size: PageVoiceType.label,
                                        weight: FontWeight.w600,
                                        color: tokens.mutedText,
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: PageVoiceSpace.md),
                                FilledButton.icon(
                                  key: const Key('continue-resume-action'),
                                  onPressed: singleOnResume,
                                  icon: Icon(
                                    singleIsListening
                                        ? Icons.graphic_eq_rounded
                                        : Icons.auto_stories_rounded,
                                    size: 18,
                                  ),
                                  label: Text(singleLabel),
                                ),
                              ],
                            ],
                          ),
                        ),
                      ],
                    );
                  },
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _ContinuePositionRow extends StatelessWidget {
  const _ContinuePositionRow({
    required this.rowKey,
    required this.labelKey,
    required this.actionKey,
    required this.cue,
    required this.label,
    required this.actionLabel,
    required this.onAction,
    this.primary = false,
  });

  final Key rowKey;
  final Key labelKey;
  final Key actionKey;
  final Widget cue;
  final String label;
  final String actionLabel;
  final VoidCallback onAction;

  /// The current reading position stays the single filled primary action;
  /// listening is its tonal secondary.
  final bool primary;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final labelWidget = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        cue,
        const SizedBox(width: PageVoiceSpace.sm),
        Flexible(
          child: Text(
            label,
            key: labelKey,
            style: PageVoiceType.ui(
              size: PageVoiceType.body,
              weight: FontWeight.w600,
              color: theme.colorScheme.onSurface,
              height: 1.35,
            ),
          ),
        ),
      ],
    );
    final target = PageVoiceTargets.min(context);
    final padding = const EdgeInsets.symmetric(horizontal: 14, vertical: 10);
    final buttonStyle = primary
        ? FilledButton.styleFrom(
            minimumSize: Size(target, target),
            padding: padding,
          )
        : PageVoiceTheme.tonalButtonStyle(context).copyWith(
            minimumSize: WidgetStatePropertyAll(Size(target, target)),
            padding: WidgetStatePropertyAll(padding),
          );
    final button = FilledButton(
      key: actionKey,
      onPressed: onAction,
      style: buttonStyle,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Icon(Icons.play_arrow_rounded, size: 18),
          const SizedBox(width: PageVoiceSpace.sm),
          Flexible(child: Text(actionLabel)),
        ],
      ),
    );
    return Container(
      key: rowKey,
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final stacked =
              constraints.maxWidth < 320 ||
              MediaQuery.textScalerOf(context).scale(1.0) > 1.5;
          if (stacked) {
            return Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                labelWidget,
                const SizedBox(height: PageVoiceSpace.sm),
                button,
              ],
            );
          }
          return Row(
            children: [
              Expanded(child: labelWidget),
              const SizedBox(width: PageVoiceSpace.sm),
              button,
            ],
          );
        },
      ),
    );
  }
}

class _UpNextCard extends StatelessWidget {
  const _UpNextCard({
    required this.entries,
    required this.onResumeNext,
    required this.onManage,
  });

  final List<LibraryBook> entries;
  final VoidCallback onResumeNext;
  final VoidCallback onManage;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final next = entries.first;
    final queueLabel =
        'Up next, ${entries.length} ${entries.length == 1 ? 'book' : 'books'} in queue';
    return Material(
      key: const Key('home-up-next-card'),
      color: theme.colorScheme.surface,
      borderRadius: BorderRadius.circular(PageVoiceRadii.lg),
      clipBehavior: Clip.antiAlias,
      child: Padding(
        padding: const EdgeInsetsDirectional.fromSTEB(18, 14, 16, 14),
        child: Semantics(
          container: true,
          label:
              '$queueLabel. Next: ${next.book.title} by ${next.book.author}.',
          explicitChildNodes: true,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Icon(
                    Icons.playlist_play_rounded,
                    size: 18,
                    color: tokens.accentText,
                  ),
                  const SizedBox(width: PageVoiceSpace.sm),
                  Expanded(
                    child: Text(
                      'UP NEXT · 1 OF ${entries.length}',
                      style: PageVoiceType.ui(
                        size: PageVoiceType.labelSmall,
                        weight: FontWeight.w600,
                        color: tokens.accentText,
                        letterSpacing: 0.8,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: PageVoiceSpace.sm),
              Text(
                next.book.title,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: PageVoiceType.displayStyle(
                  size: PageVoiceType.title,
                  weight: FontWeight.w600,
                  color: theme.colorScheme.onSurface,
                ),
              ),
              const SizedBox(height: PageVoiceSpace.xxs),
              Text(
                next.book.author.trim().isEmpty
                    ? 'Unknown author'
                    : next.book.author,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: PageVoiceType.ui(
                  size: PageVoiceType.label,
                  color: tokens.mutedText,
                ),
              ),
              const SizedBox(height: PageVoiceSpace.md),
              Wrap(
                spacing: PageVoiceSpace.sm,
                runSpacing: PageVoiceSpace.sm,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  FilledButton.tonalIcon(
                    key: const Key('home-queue-resume'),
                    onPressed: onResumeNext,
                    style: PageVoiceTheme.tonalButtonStyle(context),
                    icon: const Icon(Icons.play_arrow_rounded, size: 18),
                    label: const Text('Resume next'),
                  ),
                  TextButton.icon(
                    key: const Key('home-queue-manage'),
                    onPressed: onManage,
                    icon: const Icon(Icons.list_rounded, size: 18),
                    label: const Text('Manage queue'),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class LibraryScreen extends ConsumerWidget {
  const LibraryScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final library = ref.watch(libraryProvider);
    final prefs = ref.watch(libraryPrefsProvider);
    final query = ref.watch(libraryQueryProvider);
    final collections =
        ref.watch(collectionsProvider).value ?? const <Collection>[];
    final memberships =
        ref.watch(collectionBooksProvider).value ?? const <CollectionBook>[];
    final queue =
        ref.watch(readingQueueProvider).value ?? const <ReadingQueueItem>[];
    final wide = isWideBrowserWidth(MediaQuery.sizeOf(context).width);
    return library.when(
      loading: () => const _LibrarySkeleton(),
      error: (error, _) => Center(
        child: Semantics(
          liveRegion: true,
          child: Text('Could not load library: $error'),
        ),
      ),
      data: (entries) {
        if (entries.isEmpty) {
          return EmptyLibraryView(
            title: 'Your library is empty',
            message:
                'Open the sample to see reflowed reading, highlights, and '
                'device narration — or import a text-based PDF of your own. '
                'Your files stay on this device.',
            onImport: () => runImportFlow(context, ref),
            onLoadSample: () => runSampleImportFlow(context, ref),
          );
        }
        final selectedCollectionId = collections.any(
          (collection) => collection.id == prefs.collectionId,
        )
            ? prefs.collectionId
            : null;
        final collectionBookIds = selectedCollectionId == null
            ? null
            : {
                for (final membership in memberships)
                  if (membership.collectionId == selectedCollectionId)
                    membership.bookId,
              };
        final namesByBook = collectionNamesByBook(
          collections: collections,
          memberships: memberships,
        );
        final queueByBook = <String, int>{
          for (var i = 0; i < queue.length; i++) queue[i].bookId: i,
        };
        final filtered = filterAndSortLibrary(
          entries,
          prefs: prefs,
          query: query,
          collectionBookIds: collectionBookIds,
        );
        final filtering =
            query.trim().isNotEmpty ||
            prefs.filter != LibraryFilter.all ||
            selectedCollectionId != null;
        final subtitle = filtering
            ? '${filtered.length} of ${entries.length} books'
            : '${entries.length} ${entries.length == 1 ? 'book' : 'books'}';
        final currentEntry = entries
            .where(
              (e) =>
                  ((e.position != null && !e.finished) ||
                      e.listening != null) &&
                  e.book.lastOpenedAt != null,
            )
            .firstOrNull;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _ScreenHeader(
              title: 'Library',
              subtitle: subtitle,
              trailing: wide
                  ? FilledButton.tonalIcon(
                      key: const Key('library-import-action'),
                      onPressed: () => runImportFlow(context, ref),
                      style: PageVoiceTheme.tonalButtonStyle(context),
                      icon: const Icon(Icons.file_upload_outlined, size: 18),
                      label: const Text('Import PDF'),
                    )
                  : null,
            ),
            LibraryControls(
              resultCount: filtering ? filtered.length : null,
              onOpenBook: (entry) => openLibraryBook(context, ref, entry),
            ),
            Expanded(
              child: filtered.isEmpty
                  ? LibraryNoMatchView(query: query, filter: prefs.filter)
                  : BookGrid(
                      entries: filtered,
                      collectionsByBook: namesByBook,
                      queueByBook: queueByBook,
                      currentBookId: currentEntry?.book.id,
                      onOpen: (entry) => openLibraryBook(context, ref, entry),
                      onImportPdf: (_) => runImportFlow(context, ref),
                      onListen: (entry) =>
                          openListeningBook(context, ref, entry),
                      onAction: (entry, action) =>
                          handleBookTileAction(context, ref, entry, action),
                    ),
            ),
          ],
        );
      },
    );
  }
}
