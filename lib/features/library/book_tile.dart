import 'package:material_ui/material_ui.dart';

import '../../data/book_repository.dart';
import 'book_cover.dart';

enum BookTileAction { removeFromDevice, deleteEverywhere }

class BookTile extends StatelessWidget {
  const BookTile({
    super.key,
    required this.entry,
    required this.onOpen,
    required this.onImportPdf,
    this.onAction,
    this.showProgress = true,
    this.compact = false,
  });

  final LibraryBook entry;
  final VoidCallback onOpen;
  final VoidCallback onImportPdf;
  final void Function(BookTileAction action)? onAction;
  final bool showProgress;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final book = entry.book;
    final position = entry.position;
    final metadataOnly = !entry.hasLocalPdf;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Stack(
          children: [
            Material(
              color: Colors.transparent,
              borderRadius: BorderRadius.circular(10),
              child: InkWell(
                borderRadius: BorderRadius.circular(10),
                onTap: metadataOnly ? onImportPdf : onOpen,
                child: BookCover(bookId: book.id, title: book.title),
              ),
            ),
            if (onAction != null)
              Positioned(
                top: 2,
                right: 2,
                child: Material(
                  color: theme.colorScheme.surface.withValues(alpha: 0.82),
                  shape: const CircleBorder(),
                  clipBehavior: Clip.antiAlias,
                  child: PopupMenuButton<BookTileAction>(
                    tooltip: 'Book actions',
                    padding: EdgeInsets.zero,
                    iconSize: 18,
                    icon: const Icon(Icons.more_horiz_rounded),
                    onSelected: onAction,
                    itemBuilder: (context) => [
                      if (!metadataOnly)
                        const PopupMenuItem(
                          value: BookTileAction.removeFromDevice,
                          child: Text('Remove from this device'),
                        ),
                      const PopupMenuItem(
                        value: BookTileAction.deleteEverywhere,
                        child: Text('Delete everywhere'),
                      ),
                    ],
                  ),
                ),
              ),
            if (metadataOnly)
              Positioned(
                left: 8,
                right: 8,
                bottom: 8,
                child: FilledButton.tonalIcon(
                  onPressed: onImportPdf,
                  icon: const Icon(Icons.file_upload_outlined, size: 16),
                  label: const Text('Import PDF'),
                  style: FilledButton.styleFrom(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 8,
                    ),
                    minimumSize: const Size(0, 34),
                    textStyle: const TextStyle(
                      fontFamily: 'Inter',
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ),
          ],
        ),
        const SizedBox(height: 8),
        Text(
          book.title,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: theme.textTheme.titleSmall?.copyWith(
            fontFamily: 'Inter',
            fontWeight: FontWeight.w600,
            fontSize: compact ? 13 : 14,
            height: 1.25,
          ),
        ),
        const SizedBox(height: 2),
        Text(
          book.author,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: theme.textTheme.bodySmall?.copyWith(
            color: theme.colorScheme.onSurface.withValues(alpha: 0.62),
            fontSize: compact ? 11.5 : 12.5,
          ),
        ),
        if (showProgress && position != null) ...[
          const SizedBox(height: 6),
          ClipRRect(
            borderRadius: BorderRadius.circular(2),
            child: LinearProgressIndicator(
              value: position.percent.clamp(0.0, 1.0),
              minHeight: 3,
              backgroundColor: theme.colorScheme.onSurface.withValues(alpha: 0.08),
            ),
          ),
          const SizedBox(height: 4),
          Text(
            position.finished
                ? 'Finished'
                : '${(position.percent * 100).round()}% read',
            style: theme.textTheme.labelSmall?.copyWith(
              color: theme.colorScheme.onSurface.withValues(alpha: 0.55),
            ),
          ),
        ],
      ],
    );
  }
}

/// Responsive 2:3 cover grid used by Library, Finished and Home recents.
class BookGrid extends StatelessWidget {
  const BookGrid({
    super.key,
    required this.entries,
    required this.onOpen,
    required this.onImportPdf,
    this.onAction,
    this.padding = const EdgeInsets.fromLTRB(28, 8, 28, 32),
    this.maxCrossAxisExtent = 176,
  });

  final List<LibraryBook> entries;
  final void Function(LibraryBook entry) onOpen;
  final void Function(LibraryBook entry) onImportPdf;
  final void Function(LibraryBook entry, BookTileAction action)? onAction;
  final EdgeInsets padding;
  final double maxCrossAxisExtent;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final available = constraints.maxWidth - padding.horizontal;
        final crossAxisCount = (available / maxCrossAxisExtent)
            .floor()
            .clamp(2, 8);
        final tileWidth =
            (available - (crossAxisCount - 1) * 20) / crossAxisCount;
        final coverHeight = tileWidth * 1.5;
        // Cover + title + author + progress + spacing.
        final tileHeight = coverHeight + 106;
        return GridView.builder(
          padding: padding,
          gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: crossAxisCount,
            mainAxisSpacing: 24,
            crossAxisSpacing: 20,
            childAspectRatio: tileWidth / tileHeight,
          ),
          itemCount: entries.length,
          itemBuilder: (context, index) {
            final entry = entries[index];
            return BookTile(
              entry: entry,
              onOpen: () => onOpen(entry),
              onImportPdf: () => onImportPdf(entry),
              onAction: onAction == null
                  ? null
                  : (action) => onAction!(entry, action),
            );
          },
        );
      },
    );
  }
}
