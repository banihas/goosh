import 'package:material_ui/material_ui.dart';

import '../../data/book_repository.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'book_cover.dart';

enum BookTileAction {
  editDetails,
  changeCover,
  removeCover,
  removeFromDevice,
  deleteEverywhere,
}

class BookTile extends StatelessWidget {
  const BookTile({
    super.key,
    required this.entry,
    required this.onOpen,
    required this.onImportPdf,
    this.onAction,
    this.onListen,
    this.showProgress = true,
    this.compact = false,
    this.isCurrent = false,
    this.collections = const [],
    this.queuePosition,
  });

  final LibraryBook entry;
  final VoidCallback onOpen;
  final VoidCallback onImportPdf;
  final void Function(BookTileAction action)? onAction;

  /// Optional per-item listen/resume action (opens the reader listening).
  final VoidCallback? onListen;
  final bool showProgress;
  final bool compact;

  /// Marks the book the Continue card currently points at.
  final bool isCurrent;

  /// Collection names this book belongs to (device-local), shown as a quiet
  /// cover badge without adding tile height.
  final List<String> collections;

  /// Zero-based reading queue position, or null when not queued.
  final int? queuePosition;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final book = entry.book;
    final position = entry.position;
    final metadataOnly = !entry.hasLocalPdf;
    final target = PageVoiceTargets.min(context);
    final author = book.author.trim();
    final percent = ((position?.percent ?? 0) * 100).round();
    final hasListening = entry.listening != null;
    final coverLabel = author.isEmpty
        ? 'Open ${book.title}'
        : 'Open ${book.title} by $author';
    final progressLabel = position == null ? '' : ', $percent% read';
    final currentLabel = isCurrent ? ', current book' : '';
    final listenLabel = hasListening
        ? 'Resume listening to ${book.title}'
        : 'Listen to ${book.title}';
    final collectionsLabel = collections.isEmpty
        ? ''
        : ', in collections ${collections.join(', ')}';
    final queueLabel = queuePosition == null
        ? ''
        : ', up next number ${queuePosition! + 1}';

    return Semantics(
      container: true,
      explicitChildNodes: true,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Stack(
            children: [
              MergeSemantics(
                child: Semantics(
                  button: true,
                  label: metadataOnly
                      ? '${metadataOnly ? 'Import' : 'Open'} ${book.title}'
                      : coverLabel,
                  hint: metadataOnly
                      ? 'The PDF for this book is not on this device'
                      : 'Opens the reader',
                  onTap: metadataOnly ? onImportPdf : onOpen,
                  child: PageVoiceFocusRing(
                    color: tokens.accentText,
                    child: Material(
                      color: Colors.transparent,
                      borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
                      child: InkWell(
                        key: Key('book-cover-${book.id}'),
                        excludeFromSemantics: true,
                        borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
                        onTap: metadataOnly ? onImportPdf : onOpen,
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
              if (isCurrent)
                PositionedDirectional(
                  start: 0,
                  top: 0,
                  bottom: 0,
                  width: 4,
                  child: IgnorePointer(
                    child: DecoratedBox(
                      key: Key('book-current-${book.id}'),
                      decoration: BoxDecoration(
                        color: tokens.accentFill,
                        borderRadius: const BorderRadiusDirectional.only(
                          topStart: Radius.circular(PageVoiceRadii.sm),
                          bottomStart: Radius.circular(PageVoiceRadii.sm),
                        ),
                      ),
                    ),
                  ),
                ),
              if (collections.isNotEmpty || queuePosition != null)
                PositionedDirectional(
                  top: 6,
                  start: 6,
                  child: IgnorePointer(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        if (collections.isNotEmpty)
                          Container(
                            key: Key('book-collections-${book.id}'),
                            constraints: const BoxConstraints(maxWidth: 116),
                            padding: const EdgeInsets.symmetric(
                              horizontal: 6,
                              vertical: 3,
                            ),
                            decoration: BoxDecoration(
                              color: theme.colorScheme.surfaceContainerHigh,
                              borderRadius: BorderRadius.circular(
                                PageVoiceRadii.pill,
                              ),
                              border: Border.all(color: tokens.hairline),
                            ),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(
                                  Icons.collections_bookmark_outlined,
                                  size: 12,
                                  color: tokens.mutedText,
                                ),
                                const SizedBox(width: 4),
                                Flexible(
                                  child: Text(
                                    collections.length == 1
                                        ? collections.first
                                        : '${collections.length} collections',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    textScaler: TextScaler.noScaling,
                                    style: PageVoiceType.ui(
                                      size: PageVoiceType.labelSmall,
                                      weight: FontWeight.w600,
                                      color: tokens.mutedText,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        if (queuePosition != null) ...[
                          if (collections.isNotEmpty)
                            const SizedBox(height: PageVoiceSpace.xs),
                          Container(
                            key: Key('book-queue-${book.id}'),
                            padding: const EdgeInsets.symmetric(
                              horizontal: 6,
                              vertical: 3,
                            ),
                            decoration: BoxDecoration(
                              color: tokens.selectedBackground,
                              borderRadius: BorderRadius.circular(
                                PageVoiceRadii.pill,
                              ),
                            ),
                            child: Text(
                              'Up next #${queuePosition! + 1}',
                              maxLines: 1,
                              textScaler: TextScaler.noScaling,
                              style: PageVoiceType.ui(
                                size: PageVoiceType.labelSmall,
                                weight: FontWeight.w600,
                                color: tokens.accentText,
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
              if (onAction != null)
                PositionedDirectional(
                  top: 4,
                  end: 4,
                  child: Material(
                    color: theme.colorScheme.surfaceContainerHigh,
                    shape: const CircleBorder(),
                    elevation: 1,
                    clipBehavior: Clip.antiAlias,
                    child: SizedBox(
                      width: target,
                      height: target,
                      child: PageVoiceFocusRing(
                        color: tokens.accentText,
                        borderRadius: PageVoiceRadii.pill,
                        child: PopupMenuButton<BookTileAction>(
                          key: Key('book-actions-${book.id}'),
                          tooltip: 'Book actions',
                          padding: EdgeInsets.zero,
                          iconSize: 20,
                          icon: Icon(
                            Icons.more_horiz_rounded,
                            color: theme.colorScheme.onSurface,
                          ),
                          onSelected: onAction,
                          itemBuilder: (context) => [
                            const PopupMenuItem(
                              key: Key('book-action-edit'),
                              value: BookTileAction.editDetails,
                              child: Text('Edit details'),
                            ),
                            const PopupMenuItem(
                              key: Key('book-action-change-cover'),
                              value: BookTileAction.changeCover,
                              child: Text('Change cover'),
                            ),
                            const PopupMenuItem(
                              key: Key('book-action-remove-cover'),
                              value: BookTileAction.removeCover,
                              child: Text('Remove cover'),
                            ),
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
                  ),
                ),
              if (!metadataOnly && onListen != null)
                PositionedDirectional(
                  bottom: 4,
                  end: 4,
                  child: Material(
                    color: theme.colorScheme.surfaceContainerHigh,
                    shape: const CircleBorder(),
                    elevation: 1,
                    clipBehavior: Clip.antiAlias,
                    child: SizedBox(
                      width: target,
                      height: target,
                      child: PageVoiceIconButton(
                        buttonKey: Key('book-listen-${book.id}'),
                        label: listenLabel,
                        tooltip: hasListening ? 'Resume listening' : 'Listen',
                        focusRingColor: tokens.accentText,
                        focusRingBorderRadius: PageVoiceRadii.pill,
                        onPressed: onListen,
                        constraints: BoxConstraints.tightFor(
                          width: target,
                          height: target,
                        ),
                        style: IconButton.styleFrom(
                          minimumSize: Size(target, target),
                          padding: EdgeInsets.zero,
                          tapTargetSize: MaterialTapTargetSize.padded,
                          foregroundColor: theme.colorScheme.onSurface,
                          backgroundColor: Colors.transparent,
                          shape: const CircleBorder(),
                        ),
                        icon: Icon(
                          hasListening
                              ? Icons.graphic_eq_rounded
                              : Icons.play_arrow_rounded,
                          size: 20,
                          color: hasListening
                              ? tokens.accentText
                              : theme.colorScheme.onSurface,
                        ),
                      ),
                    ),
                  ),
                ),
              if (metadataOnly)
                PositionedDirectional(
                  start: 6,
                  end: 6,
                  bottom: 6,
                  child: FilledButton.tonalIcon(
                    key: Key('book-import-${book.id}'),
                    onPressed: onImportPdf,
                    icon: const Icon(Icons.file_upload_outlined, size: 16),
                    label: const Text(
                      'Import PDF',
                      textAlign: TextAlign.center,
                      maxLines: 2,
                    ),
                    style: PageVoiceTheme.tonalButtonStyle(context).copyWith(
                      padding: const WidgetStatePropertyAll(
                        EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                      ),
                      minimumSize: WidgetStatePropertyAll(
                        Size(0, PageVoiceTargets.min(context)),
                      ),
                      textStyle: WidgetStatePropertyAll(
                        PageVoiceType.ui(
                          size: PageVoiceType.labelSmall,
                          weight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ),
                ),
            ],
          ),
          const SizedBox(height: PageVoiceSpace.sm),
          MergeSemantics(
            child: Semantics(
              container: true,
              label:
                  '${book.title}${author.isEmpty ? '' : ' by $author'}$progressLabel'
                  '$currentLabel$collectionsLabel$queueLabel',
              excludeSemantics: true,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    book.title,
                    maxLines: 3,
                    overflow: TextOverflow.ellipsis,
                    style: PageVoiceType.ui(
                      size: PageVoiceType.body,
                      weight: FontWeight.w600,
                      color: theme.colorScheme.onSurface,
                      height: 1.25,
                    ),
                  ),
                  const SizedBox(height: PageVoiceSpace.xxs),
                  Text(
                    author.isEmpty ? 'Unknown author' : author,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: PageVoiceType.ui(
                      size: PageVoiceType.labelSmall,
                      color: tokens.mutedText,
                      height: 1.3,
                    ),
                  ),
                  if (showProgress && position != null) ...[
                    const SizedBox(height: PageVoiceSpace.xs),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(PageVoiceRadii.pill),
                      child: LinearProgressIndicator(
                        value: position.percent.clamp(0.0, 1.0),
                        minHeight: 3,
                        backgroundColor: theme.colorScheme.outline,
                      ),
                    ),
                    const SizedBox(height: PageVoiceSpace.xs),
                    Text(
                      isCurrent ? 'Current · $percent% read' : '$percent% read',
                      style: PageVoiceType.ui(
                        size: PageVoiceType.labelSmall,
                        weight: isCurrent ? FontWeight.w600 : FontWeight.w400,
                        color: isCurrent ? tokens.accentText : tokens.mutedText,
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Responsive 2:3 cover grid used by Library and Home recents. The tile height
/// reserves extra room for wrapped metadata at large text scale so nothing
/// clips at 200%.
class BookGrid extends StatelessWidget {
  const BookGrid({
    super.key,
    required this.entries,
    required this.onOpen,
    required this.onImportPdf,
    this.onAction,
    this.onListen,
    this.currentBookId,
    this.padding = const EdgeInsets.fromLTRB(28, 8, 28, 32),
    this.maxCrossAxisExtent = 176,
    this.collectionsByBook = const {},
    this.queueByBook = const {},
  });

  final List<LibraryBook> entries;
  final void Function(LibraryBook entry) onOpen;
  final void Function(LibraryBook entry) onImportPdf;
  final void Function(LibraryBook entry, BookTileAction action)? onAction;
  final void Function(LibraryBook entry)? onListen;
  final String? currentBookId;
  final EdgeInsets padding;
  final double maxCrossAxisExtent;
  final Map<String, List<String>> collectionsByBook;
  final Map<String, int> queueByBook;

  @override
  Widget build(BuildContext context) {
    final textScale = MediaQuery.textScalerOf(context).scale(1.0);
    return LayoutBuilder(
      builder: (context, constraints) {
        final available = constraints.maxWidth - padding.horizontal;
        final crossAxisCount = (available / maxCrossAxisExtent).floor().clamp(
          2,
          8,
        );
        final tileWidth =
            (available - (crossAxisCount - 1) * 20) / crossAxisCount;
        final coverHeight = tileWidth * 1.5;
        // Cover + title + author + progress + spacing, with room for 200%.
        final tileHeight =
            coverHeight + 104 + (textScale > 1 ? (textScale - 1) * 160 : 0);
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
              isCurrent: entry.book.id == currentBookId,
              onOpen: () => onOpen(entry),
              onImportPdf: () => onImportPdf(entry),
              onListen: onListen == null ? null : () => onListen!(entry),
              collections: collectionsByBook[entry.book.id] ?? const [],
              queuePosition: queueByBook[entry.book.id],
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
