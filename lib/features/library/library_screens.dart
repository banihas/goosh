import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../config/platform_info.dart';
import '../../data/book_repository.dart';
import '../../data/data_providers.dart';
import '../import/import_flow.dart';
import 'book_cover.dart';
import 'book_tile.dart';
import 'library_providers.dart';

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

Future<void> handleBookTileAction(
  BuildContext context,
  WidgetRef ref,
  LibraryBook entry,
  BookTileAction action,
) async {
  final repository = ref.read(bookRepositoryProvider);
  switch (action) {
    case BookTileAction.removeFromDevice:
      final confirmed = await showDialog<bool>(
        context: context,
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
      await repository.removeLocalBookData(entry.book.id);
      ref.invalidate(bookCoverBytesProvider(entry.book.id));
      ref.invalidate(pdfSourceForBookProvider(entry.book.id));
      if (context.mounted) {
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(
          const SnackBar(content: Text('Removed from this device')),
        );
      }
    case BookTileAction.deleteEverywhere:
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('Delete everywhere?'),
          content: Text(
            'This removes "${entry.book.title}", its reading progress, and '
            'its highlights from this device and your synced account. '
            'This cannot be undone.',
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
      await repository.deleteEverywhere(entry.book.id);
      ref.invalidate(bookCoverBytesProvider(entry.book.id));
      ref.invalidate(pdfSourceForBookProvider(entry.book.id));
      if (context.mounted) {
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(
          const SnackBar(content: Text('Book deleted')),
        );
      }
  }
}

class _ScreenHeader extends StatelessWidget {
  const _ScreenHeader({
    required this.title,
    this.subtitle,
    this.trailing,
  });

  final String title;
  final String? subtitle;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(28, 28, 28, 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: theme.textTheme.headlineSmall?.copyWith(
                    fontFamily: 'Literata',
                    fontWeight: FontWeight.w600,
                    fontSize: 28,
                  ),
                ),
                if (subtitle != null) ...[
                  const SizedBox(height: 4),
                  Text(
                    subtitle!,
                    style: theme.textTheme.bodyMedium?.copyWith(
                      color: theme.colorScheme.onSurface.withValues(alpha: 0.6),
                    ),
                  ),
                ],
              ],
            ),
          ),
          ?trailing,
        ],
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
    this.actionLabel = 'Import PDF',
  });

  final String title;
  final String message;
  final VoidCallback onImport;
  final String actionLabel;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 420),
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 72,
                height: 72,
                decoration: BoxDecoration(
                  color: theme.colorScheme.primary.withValues(alpha: 0.12),
                  shape: BoxShape.circle,
                ),
                child: Icon(
                  Icons.auto_stories_rounded,
                  size: 34,
                  color: theme.colorScheme.primary,
                ),
              ),
              const SizedBox(height: 20),
              Text(
                title,
                textAlign: TextAlign.center,
                style: theme.textTheme.titleLarge?.copyWith(
                  fontFamily: 'Literata',
                  fontWeight: FontWeight.w600,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                message,
                textAlign: TextAlign.center,
                style: theme.textTheme.bodyMedium?.copyWith(
                  color: theme.colorScheme.onSurface.withValues(alpha: 0.65),
                  height: 1.45,
                ),
              ),
              const SizedBox(height: 22),
              FilledButton.icon(
                onPressed: onImport,
                icon: const Icon(Icons.file_upload_outlined),
                label: Text(actionLabel),
              ),
              if (isWebTarget) ...[
                const SizedBox(height: 14),
                Text(
                  'You can also drag a PDF into this window.',
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: theme.colorScheme.onSurface.withValues(alpha: 0.5),
                  ),
                ),
              ],
            ],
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
    return library.when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (error, _) => Center(child: Text('Could not load library: $error')),
      data: (entries) {
        if (entries.isEmpty) {
          return EmptyLibraryView(
            title: 'Welcome to PageVoice',
            message:
                'Import a text-based PDF to read a clean reflowed edition, '
                'keep your place, highlight passages, and listen with AI narration.',
            onImport: () => runImportFlow(context, ref),
          );
        }
        final continueEntry = entries
            .where(
              (e) =>
                  e.position != null &&
                  !e.finished &&
                  e.book.lastOpenedAt != null,
            )
            .firstOrNull;
        final recent = [...entries]..sort((a, b) {
          final aDate =
              a.book.lastOpenedAt ?? a.book.addedAt;
          final bDate =
              b.book.lastOpenedAt ?? b.book.addedAt;
          return bDate.compareTo(aDate);
        });
        return CustomScrollView(
          slivers: [
            SliverToBoxAdapter(
              child: _ScreenHeader(
                title: 'Home',
                trailing: FilledButton.tonalIcon(
                  onPressed: () => runImportFlow(context, ref),
                  icon: const Icon(Icons.file_upload_outlined, size: 18),
                  label: const Text('Import PDF'),
                ),
              ),
            ),
            if (continueEntry != null)
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(28, 4, 28, 12),
                  child: _ContinueCard(
                    entry: continueEntry,
                    onResume: () => openLibraryBook(
                      context,
                      ref,
                      continueEntry,
                    ),
                  ),
                ),
              ),
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(28, 18, 28, 12),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        'Recent',
                        style: Theme.of(context).textTheme.titleMedium?.copyWith(
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    if (!isWideBrowserWidth(MediaQuery.sizeOf(context).width))
                      TextButton(
                        onPressed: () => context.go('/finished'),
                        child: const Text('Finished'),
                      ),
                  ],
                ),
              ),
            ),
            SliverToBoxAdapter(
              child: SizedBox(
                height: 292,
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
                        onOpen: () => openLibraryBook(context, ref, entry),
                        onImportPdf: () => runImportFlow(context, ref),
                        onAction: (action) => handleBookTileAction(
                          context,
                          ref,
                          entry,
                          action,
                        ),
                      ),
                    );
                  },
                ),
              ),
            ),
            const SliverToBoxAdapter(child: SizedBox(height: 24)),
          ],
        );
      },
    );
  }
}

class _ContinueCard extends StatelessWidget {
  const _ContinueCard({required this.entry, required this.onResume});

  final LibraryBook entry;
  final VoidCallback onResume;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final book = entry.book;
    final percent = (entry.percent * 100).round();
    return Container(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(20),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(
              alpha: theme.brightness == Brightness.dark ? 0.28 : 0.06,
            ),
            blurRadius: 18,
            offset: const Offset(0, 6),
          ),
        ],
      ),
      child: Material(
        color: theme.colorScheme.surface,
        borderRadius: BorderRadius.circular(20),
        clipBehavior: Clip.antiAlias,
        child: Container(
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(20),
            border: Border.all(
              color: theme.colorScheme.onSurface.withValues(alpha: 0.06),
            ),
          ),
          padding: const EdgeInsets.all(18),
          child: LayoutBuilder(
        builder: (context, constraints) {
          final coverWidth = constraints.maxWidth < 420 ? 84.0 : 108.0;
          return Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              SizedBox(
                width: coverWidth,
                child: InkWell(
                  borderRadius: BorderRadius.circular(8),
                  onTap: onResume,
                  child: BookCover(
                    bookId: book.id,
                    title: book.title,
                  ),
                ),
              ),
              const SizedBox(width: 18),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      'CONTINUE READING',
                      style: theme.textTheme.labelSmall?.copyWith(
                        color: theme.colorScheme.primary,
                        fontWeight: FontWeight.w600,
                        letterSpacing: 0.8,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      book.title,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.titleLarge?.copyWith(
                        fontFamily: 'Literata',
                        fontWeight: FontWeight.w600,
                        fontSize: 22,
                        height: 1.2,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      book.author,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.bodyMedium?.copyWith(
                        color: theme.colorScheme.onSurface.withValues(
                          alpha: 0.6,
                        ),
                      ),
                    ),
                    const SizedBox(height: 12),
                    Row(
                      children: [
                        Expanded(
                          child: ClipRRect(
                            borderRadius: BorderRadius.circular(2),
                            child: LinearProgressIndicator(
                              value: entry.percent.clamp(0.0, 1.0),
                              minHeight: 4,
                              backgroundColor: theme.colorScheme.onSurface
                                  .withValues(alpha: 0.08),
                            ),
                          ),
                        ),
                        const SizedBox(width: 10),
                        Text(
                          '$percent%',
                          style: theme.textTheme.labelSmall?.copyWith(
                            color: theme.colorScheme.onSurface.withValues(
                              alpha: 0.6,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 14),
                    FilledButton.icon(
                      onPressed: onResume,
                      icon: const Icon(Icons.play_arrow_rounded, size: 18),
                      label: Text(entry.percent > 0 ? 'Resume' : 'Start reading'),
                    ),
                  ],
                ),
              ),
            ],
          );
        },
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
    return library.when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (error, _) => Center(child: Text('Could not load library: $error')),
      data: (entries) {
        if (entries.isEmpty) {
          return EmptyLibraryView(
            title: 'Your library is empty',
            message:
                'Import a text-based PDF to add your first book. '
                'PageVoice stores your PDFs and reading data on this device.',
            onImport: () => runImportFlow(context, ref),
          );
        }
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _ScreenHeader(
              title: 'Library',
              subtitle:
                  '${entries.length} ${entries.length == 1 ? 'book' : 'books'}',
              trailing: FilledButton.tonalIcon(
                onPressed: () => runImportFlow(context, ref),
                icon: const Icon(Icons.file_upload_outlined, size: 18),
                label: const Text('Import PDF'),
              ),
            ),
            Expanded(
              child: BookGrid(
                entries: entries,
                onOpen: (entry) => openLibraryBook(context, ref, entry),
                onImportPdf: (_) => runImportFlow(context, ref),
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

class FinishedScreen extends ConsumerWidget {
  const FinishedScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final library = ref.watch(libraryProvider);
    return library.when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (error, _) => Center(child: Text('Could not load library: $error')),
      data: (all) {
        final finished = all.where((entry) => entry.finished).toList();
        if (finished.isEmpty) {
          return EmptyLibraryView(
            title: 'Nothing finished yet',
            message:
                'Books you reach the end of will appear here. '
                'Import a PDF to start reading.',
            onImport: () => runImportFlow(context, ref),
          );
        }
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _ScreenHeader(
              title: 'Finished',
              subtitle:
                  '${finished.length} ${finished.length == 1 ? 'book' : 'books'}',
            ),
            Expanded(
              child: BookGrid(
                entries: finished,
                onOpen: (entry) => openLibraryBook(context, ref, entry),
                onImportPdf: (_) => runImportFlow(context, ref),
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
