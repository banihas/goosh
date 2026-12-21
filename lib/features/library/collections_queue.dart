import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/book_repository.dart';
import '../../data/data_providers.dart';
import '../../data/database.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'library_providers.dart';

Future<void> showCollectionsManagerDialog(
  BuildContext context,
  WidgetRef ref, {
  ValueChanged<String>? onSelectCollection,
  String? highlightCollectionId,
}) {
  return showDialog<void>(
    context: context,
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (dialogContext) => Dialog(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 560),
        child: CollectionsManagerDialog(
          onSelectCollection: onSelectCollection == null
              ? null
              : (id) {
                  onSelectCollection(id);
                  Navigator.of(dialogContext).pop();
                },
          highlightCollectionId: highlightCollectionId,
        ),
      ),
    ),
  );
}

class CollectionsManagerDialog extends ConsumerStatefulWidget {
  const CollectionsManagerDialog({
    super.key,
    this.onSelectCollection,
    this.highlightCollectionId,
  });

  final ValueChanged<String>? onSelectCollection;
  final String? highlightCollectionId;

  @override
  ConsumerState<CollectionsManagerDialog> createState() =>
      _CollectionsManagerDialogState();
}

class _CollectionsManagerDialogState
    extends ConsumerState<CollectionsManagerDialog> {
  final TextEditingController _name = TextEditingController();
  bool _busy = false;
  String? _status;
  String? _error;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  Future<void> _create() async {
    if (_busy) return;
    final raw = _name.text;
    setState(() {
      _busy = true;
      _error = null;
      _status = null;
    });
    try {
      final collection = await ref
          .read(bookRepositoryProvider)
          .createCollection(raw);
      if (!mounted) return;
      _name.clear();
      setState(() {
        _busy = false;
        _status = 'Created ${collection.name}.';
      });
    } on ArgumentError catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = error.message?.toString() ?? 'Enter a collection name.';
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = 'Could not create the collection.';
      });
    }
  }

  Future<void> _rename(Collection collection) async {
    final newName = await showDialog<String>(
      context: context,
      animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
      builder: (context) => _RenameCollectionDialog(name: collection.name),
    );
    if (newName == null || !mounted) return;
    try {
      await ref
          .read(bookRepositoryProvider)
          .renameCollection(collection.id, newName);
      if (!mounted) return;
      setState(() {
        _error = null;
        _status = 'Renamed collection.';
      });
    } on ArgumentError catch (error) {
      if (!mounted) return;
      setState(() {
        _status = null;
        _error = error.message?.toString() ?? 'Enter a collection name.';
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _status = null;
        _error = 'Could not rename the collection.';
      });
    }
  }

  Future<void> _delete(Collection collection) async {
    final confirmed = await showDialog<bool>(
      context: context,
      animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
      builder: (context) => AlertDialog(
        title: Text('Delete “${collection.name}”?'),
        content: const Text(
          'The collection is removed from this device. Its books stay in your '
          'library with their progress and annotations unchanged.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            key: const Key('collection-delete-confirm'),
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('Delete collection'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    try {
      await ref.read(bookRepositoryProvider).deleteCollection(collection.id);
      final prefs = ref.read(libraryPrefsProvider);
      if (prefs.collectionId == collection.id) {
        await ref.read(libraryPrefsProvider.notifier).setCollection(null);
      }
      if (!mounted) return;
      setState(() {
        _error = null;
        _status = 'Collection deleted.';
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _status = null;
        _error = 'Could not delete the collection.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final collections =
        ref.watch(collectionsProvider).value ?? const <Collection>[];
    final memberships =
        ref.watch(collectionBooksProvider).value ?? const <CollectionBook>[];
    final counts = <String, int>{};
    for (final membership in memberships) {
      counts[membership.collectionId] =
          (counts[membership.collectionId] ?? 0) + 1;
    }
    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: Semantics(
                    header: true,
                    child: Text(
                      'Collections',
                      style: PageVoiceType.displayStyle(
                        size: PageVoiceType.titleLarge,
                        weight: FontWeight.w600,
                        color: theme.colorScheme.onSurface,
                      ),
                    ),
                  ),
                ),
                PageVoiceFocusRing(
                  color: tokens.accentText,
                  child: IconButton(
                    key: const Key('collections-close-button'),
                    tooltip: 'Close collections',
                    onPressed: () => Navigator.of(context).pop(),
                    icon: Icon(
                      Icons.close_rounded,
                      color: theme.colorScheme.onSurface,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: PageVoiceSpace.xs),
            Text(
              'Organize books into collections. Collections stay on this '
              'device and are not synced.',
              style: PageVoiceType.ui(
                size: PageVoiceType.label,
                color: tokens.mutedText,
                height: 1.4,
              ),
            ),
            if (_error != null) ...[
              const SizedBox(height: PageVoiceSpace.sm),
              Semantics(
                liveRegion: true,
                child: Text(
                  _error!,
                  key: const Key('collection-error'),
                  style: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    color: theme.colorScheme.error,
                    weight: FontWeight.w600,
                  ),
                ),
              ),
            ],
            if (_status != null) ...[
              const SizedBox(height: PageVoiceSpace.sm),
              Semantics(
                liveRegion: true,
                child: Text(
                  _status!,
                  key: const Key('collection-status'),
                  style: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    color: tokens.success,
                    weight: FontWeight.w600,
                  ),
                ),
              ),
            ],
            const SizedBox(height: PageVoiceSpace.md),
            if (collections.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 12),
                child: Text(
                  'No collections yet. Create one below, then add books from '
                  'a book’s menu or this dialog.',
                  key: const Key('collections-empty'),
                  style: PageVoiceType.ui(
                    size: PageVoiceType.body,
                    color: tokens.mutedText,
                    height: 1.4,
                  ),
                ),
              )
            else
              for (final collection in collections)
                Container(
                  key: Key('collection-row-${collection.id}'),
                  margin: const EdgeInsets.only(bottom: PageVoiceSpace.sm),
                  padding: const EdgeInsets.symmetric(
                    horizontal: PageVoiceSpace.md,
                    vertical: PageVoiceSpace.xs,
                  ),
                  decoration: BoxDecoration(
                    color: theme.colorScheme.surfaceContainerLow,
                    borderRadius: BorderRadius.circular(PageVoiceRadii.md),
                    border: Border.all(
                      color: widget.highlightCollectionId == collection.id
                          ? tokens.accentText
                          : tokens.hairline,
                      width: widget.highlightCollectionId == collection.id
                          ? 2
                          : 1,
                    ),
                  ),
                  child: Row(
                    children: [
                      Expanded(
                        child: widget.onSelectCollection == null
                            ? Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    collection.name,
                                    style: PageVoiceType.ui(
                                      size: PageVoiceType.bodyLarge,
                                      weight: FontWeight.w600,
                                      color: theme.colorScheme.onSurface,
                                    ),
                                  ),
                                  Text(
                                    '${counts[collection.id] ?? 0} '
                                    '${(counts[collection.id] ?? 0) == 1 ? 'book' : 'books'}',
                                    style: PageVoiceType.ui(
                                      size: PageVoiceType.labelSmall,
                                      color: tokens.mutedText,
                                    ),
                                  ),
                                ],
                              )
                            : TextButton(
                                key: Key(
                                  'collection-filter-${collection.id}',
                                ),
                                onPressed: () =>
                                    widget.onSelectCollection!(collection.id),
                                style: TextButton.styleFrom(
                                  alignment: AlignmentDirectional.centerStart,
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 0,
                                    vertical: 8,
                                  ),
                                ),
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      collection.name,
                                      style: PageVoiceType.ui(
                                        size: PageVoiceType.bodyLarge,
                                        weight: FontWeight.w600,
                                        color: tokens.accentText,
                                      ),
                                    ),
                                    Text(
                                      'Show ${counts[collection.id] ?? 0} '
                                      '${(counts[collection.id] ?? 0) == 1 ? 'book' : 'books'}',
                                      style: PageVoiceType.ui(
                                        size: PageVoiceType.labelSmall,
                                        color: tokens.mutedText,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                      ),
                      PageVoiceFocusRing(
                        color: tokens.accentText,
                        child: IconButton(
                          key: Key('collection-books-${collection.id}'),
                          tooltip: 'Manage books in ${collection.name}',
                          onPressed: _busy
                              ? null
                              : () => showCollectionBooksDialog(
                                  context,
                                  ref,
                                  collection: collection,
                                ),
                          icon: Icon(
                            Icons.playlist_add_check_rounded,
                            size: 20,
                            color: theme.colorScheme.onSurface,
                          ),
                        ),
                      ),
                      PageVoiceFocusRing(
                        color: tokens.accentText,
                        child: IconButton(
                          key: Key('collection-rename-${collection.id}'),
                          tooltip: 'Rename ${collection.name}',
                          onPressed: _busy ? null : () => _rename(collection),
                          icon: Icon(
                            Icons.edit_outlined,
                            size: 20,
                            color: theme.colorScheme.onSurface,
                          ),
                        ),
                      ),
                      PageVoiceFocusRing(
                        color: tokens.accentText,
                        child: IconButton(
                          key: Key('collection-delete-${collection.id}'),
                          tooltip: 'Delete ${collection.name}',
                          onPressed: _busy ? null : () => _delete(collection),
                          icon: Icon(
                            Icons.delete_outline_rounded,
                            size: 20,
                            color: tokens.mutedText,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
            const SizedBox(height: PageVoiceSpace.md),
            TextField(
              key: const Key('collection-name-field'),
              controller: _name,
              enabled: !_busy,
              maxLength: 60,
              textInputAction: TextInputAction.done,
              onSubmitted: (_) => _create(),
              decoration: const InputDecoration(
                labelText: 'New collection name',
                hintText: 'For example: Research, To reread',
                counterText: '',
              ),
            ),
            const SizedBox(height: PageVoiceSpace.sm),
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: FilledButton.icon(
                key: const Key('collection-create-button'),
                onPressed: _busy ? null : _create,
                icon: const Icon(Icons.add_rounded, size: 18),
                label: const Text('Create collection'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _RenameCollectionDialog extends StatefulWidget {
  const _RenameCollectionDialog({required this.name});

  final String name;

  @override
  State<_RenameCollectionDialog> createState() => _RenameCollectionDialogState();
}

class _RenameCollectionDialogState extends State<_RenameCollectionDialog> {
  late final TextEditingController _controller = TextEditingController(
    text: widget.name,
  );

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Rename collection'),
      content: TextField(
        key: const Key('collection-rename-field'),
        controller: _controller,
        autofocus: true,
        decoration: const InputDecoration(labelText: 'Collection name'),
        onSubmitted: (value) => Navigator.of(context).pop(value),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(
          key: const Key('collection-rename-save'),
          onPressed: () => Navigator.of(context).pop(_controller.text),
          child: const Text('Save'),
        ),
      ],
    );
  }
}

/// Lets the user add or remove library books in a collection.
Future<void> showCollectionBooksDialog(
  BuildContext context,
  WidgetRef ref, {
  required Collection collection,
}) {
  return showDialog<void>(
    context: context,
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (dialogContext) => Dialog(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 520, maxHeight: 560),
        child: _CollectionBooksDialog(collection: collection),
      ),
    ),
  );
}

class _CollectionBooksDialog extends ConsumerStatefulWidget {
  const _CollectionBooksDialog({required this.collection});

  final Collection collection;

  @override
  ConsumerState<_CollectionBooksDialog> createState() =>
      _CollectionBooksDialogState();
}

class _CollectionBooksDialogState
    extends ConsumerState<_CollectionBooksDialog> {
  String? _error;

  Future<void> _toggle(String bookId, bool add) async {
    setState(() => _error = null);
    try {
      final repository = ref.read(bookRepositoryProvider);
      if (add) {
        await repository.addBookToCollection(widget.collection.id, bookId);
      } else {
        await repository.removeBookFromCollection(widget.collection.id, bookId);
      }
    } catch (_) {
      if (!mounted) return;
      setState(() => _error = 'Could not update the collection.');
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final library = ref.watch(libraryProvider).value ?? const <LibraryBook>[];
    final memberships =
        ref.watch(collectionBooksProvider).value ?? const <CollectionBook>[];
    final memberIds = {
      for (final membership in memberships)
        if (membership.collectionId == widget.collection.id) membership.bookId,
    };
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: Semantics(
                    header: true,
                    child: Text(
                      'Books in ${widget.collection.name}',
                      style: PageVoiceType.displayStyle(
                        size: PageVoiceType.title,
                        weight: FontWeight.w600,
                        color: theme.colorScheme.onSurface,
                      ),
                    ),
                  ),
                ),
                PageVoiceFocusRing(
                  color: tokens.accentText,
                  child: IconButton(
                    key: const Key('collection-books-close'),
                    tooltip: 'Close collection books',
                    onPressed: () => Navigator.of(context).pop(),
                    icon: Icon(
                      Icons.close_rounded,
                      color: theme.colorScheme.onSurface,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: PageVoiceSpace.xs),
            Text(
              'Check books to add them to this collection. Membership stays '
              'on this device and is not synced.',
              style: PageVoiceType.ui(
                size: PageVoiceType.label,
                color: tokens.mutedText,
              ),
            ),
            if (_error != null) ...[
              const SizedBox(height: PageVoiceSpace.sm),
              Semantics(
                liveRegion: true,
                child: Text(
                  _error!,
                  style: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    color: theme.colorScheme.error,
                    weight: FontWeight.w600,
                  ),
                ),
              ),
            ],
            const SizedBox(height: PageVoiceSpace.sm),
            if (library.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 16),
                child: Text(
                  'Your library is empty. Import a book first.',
                  style: PageVoiceType.ui(
                    size: PageVoiceType.body,
                    color: tokens.mutedText,
                  ),
                ),
              )
            else
              Flexible(
                child: ListView(
                  shrinkWrap: true,
                  children: [
                    for (final entry in library)
                      CheckboxListTile(
                        key: Key('collection-book-checkbox-${entry.book.id}'),
                        value: memberIds.contains(entry.book.id),
                        onChanged: (checked) => _toggle(
                          entry.book.id,
                          checked ?? false,
                        ),
                        title: Text(
                          entry.book.title,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                        ),
                        subtitle: Text(
                          entry.book.author.trim().isEmpty
                              ? 'Unknown author'
                              : entry.book.author,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        controlAffinity: ListTileControlAffinity.leading,
                        contentPadding: EdgeInsets.zero,
                      ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}

Future<void> showReadingQueueDialog(
  BuildContext context,
  WidgetRef ref, {
  void Function(LibraryBook entry)? onOpenBook,
}) {
  return showDialog<void>(
    context: context,
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (dialogContext) => Dialog(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 560),
        child: ReadingQueueDialog(onOpenBook: onOpenBook),
      ),
    ),
  );
}

/// Ordered want-to-read list. Reordering uses explicit up/down buttons (never
/// drag-only) and persists device-locally.
class ReadingQueueDialog extends ConsumerWidget {
  const ReadingQueueDialog({super.key, this.onOpenBook});

  final void Function(LibraryBook entry)? onOpenBook;

  void _open(BuildContext context, LibraryBook entry) {
    final callback = onOpenBook;
    if (callback != null) {
      Navigator.of(context).pop();
      callback(entry);
      return;
    }
    if (entry.book.localPdfPath != null) {
      Navigator.of(context).pop();
      context.push('/reader/${entry.book.id}');
      return;
    }
    ScaffoldMessenger.maybeOf(context)?.showSnackBar(
      const SnackBar(
        content: Text(
          'The PDF for this book isn’t on this device. Import it from Library.',
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final queue = ref.watch(readingQueueProvider).value ?? const <ReadingQueueItem>[];
    final library = ref.watch(libraryProvider).value ?? const <LibraryBook>[];
    final entryById = {for (final entry in library) entry.book.id: entry};
    final queued = [
      for (final item in queue)
        if (entryById[item.bookId] != null) entryById[item.bookId]!,
    ];
    final repository = ref.read(bookRepositoryProvider);

    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.82,
        ),
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Semantics(
                      header: true,
                      child: Text(
                        'Reading queue',
                        style: PageVoiceType.displayStyle(
                          size: PageVoiceType.titleLarge,
                          weight: FontWeight.w600,
                          color: theme.colorScheme.onSurface,
                        ),
                      ),
                    ),
                  ),
                  PageVoiceFocusRing(
                    color: tokens.accentText,
                    child: IconButton(
                      key: const Key('reading-queue-close'),
                      tooltip: 'Close reading queue',
                      onPressed: () => Navigator.of(context).pop(),
                      icon: Icon(
                        Icons.close_rounded,
                        color: theme.colorScheme.onSurface,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: PageVoiceSpace.xs),
              Text(
                'Up next, in order. Reorder with the up and down buttons. '
                'The queue stays on this device and is not synced.',
                style: PageVoiceType.ui(
                  size: PageVoiceType.label,
                  color: tokens.mutedText,
                  height: 1.4,
                ),
              ),
              const SizedBox(height: PageVoiceSpace.sm),
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: OutlinedButton.icon(
                  key: const Key('queue-add-books-button'),
                  onPressed: () => showDialog<void>(
                    context: context,
                    animationStyle: PageVoiceMotion.dialogAnimationStyle(
                      context,
                    ),
                    builder: (dialogContext) => Dialog(
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(
                          maxWidth: 520,
                          maxHeight: 560,
                        ),
                        child: const _AddQueueBooksDialog(),
                      ),
                    ),
                  ),
                  icon: const Icon(Icons.add_rounded, size: 18),
                  label: const Text('Add books to queue'),
                ),
              ),
              const SizedBox(height: PageVoiceSpace.md),
              if (queued.isEmpty)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 24),
                  child: Text(
                    'Your queue is empty. Add books from a book’s menu in '
                    'Library or Home to plan what to read next.',
                    key: const Key('reading-queue-empty'),
                    textAlign: TextAlign.center,
                    style: PageVoiceType.ui(
                      size: PageVoiceType.body,
                      color: tokens.mutedText,
                      height: 1.45,
                    ),
                  ),
                )
              else ...[
                Flexible(
                  child: ListView.separated(
                    shrinkWrap: true,
                    itemCount: queued.length,
                    separatorBuilder: (_, _) => Divider(
                      height: 1,
                      color: tokens.hairline,
                    ),
                    itemBuilder: (context, index) {
                      final entry = queued[index];
                      final book = entry.book;
                      return Padding(
                        key: Key('queue-item-${book.id}'),
                        padding: const EdgeInsets.symmetric(vertical: 8),
                        child: Row(
                          children: [
                            SizedBox(
                              width: 38,
                              child: Text(
                                '#${index + 1}',
                                semanticsLabel: 'Queue position ${index + 1}',
                                style: PageVoiceType.ui(
                                  size: PageVoiceType.label,
                                  weight: FontWeight.w600,
                                  color: tokens.accentText,
                                ),
                              ),
                            ),
                            const SizedBox(width: PageVoiceSpace.sm),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    book.title,
                                    maxLines: 2,
                                    overflow: TextOverflow.ellipsis,
                                    style: PageVoiceType.ui(
                                      size: PageVoiceType.body,
                                      weight: FontWeight.w600,
                                      color: theme.colorScheme.onSurface,
                                    ),
                                  ),
                                  Text(
                                    book.author.trim().isEmpty
                                        ? 'Unknown author'
                                        : book.author,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: PageVoiceType.ui(
                                      size: PageVoiceType.labelSmall,
                                      color: tokens.mutedText,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                            PageVoiceFocusRing(
                              color: tokens.accentText,
                              child: IconButton(
                                key: Key('queue-open-${book.id}'),
                                tooltip: 'Resume ${book.title}',
                                onPressed: () => _open(context, entry),
                                icon: Icon(
                                  Icons.auto_stories_rounded,
                                  size: 20,
                                  color: theme.colorScheme.onSurface,
                                ),
                              ),
                            ),
                            PageVoiceFocusRing(
                              color: tokens.accentText,
                              child: IconButton(
                                key: Key('queue-up-${book.id}'),
                                tooltip: 'Move ${book.title} up',
                                onPressed: index == 0
                                    ? null
                                    : () => repository.moveReadingQueueItem(
                                        book.id,
                                        -1,
                                      ),
                                icon: Icon(
                                  Icons.arrow_upward_rounded,
                                  size: 20,
                                  color: index == 0
                                      ? tokens.mutedText
                                      : theme.colorScheme.onSurface,
                                ),
                              ),
                            ),
                            PageVoiceFocusRing(
                              color: tokens.accentText,
                              child: IconButton(
                                key: Key('queue-down-${book.id}'),
                                tooltip: 'Move ${book.title} down',
                                onPressed: index == queued.length - 1
                                    ? null
                                    : () => repository.moveReadingQueueItem(
                                        book.id,
                                        1,
                                      ),
                                icon: Icon(
                                  Icons.arrow_downward_rounded,
                                  size: 20,
                                  color: index == queued.length - 1
                                      ? tokens.mutedText
                                      : theme.colorScheme.onSurface,
                                ),
                              ),
                            ),
                            PageVoiceFocusRing(
                              color: tokens.accentText,
                              child: IconButton(
                                key: Key('queue-remove-${book.id}'),
                                tooltip: 'Remove ${book.title} from queue',
                                onPressed: () =>
                                    repository.removeFromReadingQueue(book.id),
                                icon: Icon(
                                  Icons.close_rounded,
                                  size: 20,
                                  color: tokens.mutedText,
                                ),
                              ),
                            ),
                          ],
                        ),
                      );
                    },
                  ),
                ),
                const SizedBox(height: PageVoiceSpace.sm),
                Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: FilledButton.icon(
                    key: const Key('queue-resume-next'),
                    onPressed: () => _open(context, queued.first),
                    icon: const Icon(Icons.play_arrow_rounded, size: 18),
                    label: const Text('Resume next'),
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

class _AddQueueBooksDialog extends ConsumerWidget {
  const _AddQueueBooksDialog();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final library = ref.watch(libraryProvider).value ?? const <LibraryBook>[];
    final queue =
        ref.watch(readingQueueProvider).value ?? const <ReadingQueueItem>[];
    final queuedIds = {for (final item in queue) item.bookId};
    final repository = ref.read(bookRepositoryProvider);
    final sorted = [...library]
      ..sort(
        (a, b) =>
            a.book.title.toLowerCase().compareTo(b.book.title.toLowerCase()),
      );
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: Semantics(
                    header: true,
                    child: Text(
                      'Add books to queue',
                      style: PageVoiceType.displayStyle(
                        size: PageVoiceType.title,
                        weight: FontWeight.w600,
                        color: theme.colorScheme.onSurface,
                      ),
                    ),
                  ),
                ),
                PageVoiceFocusRing(
                  color: tokens.accentText,
                  child: IconButton(
                    key: const Key('queue-add-books-close'),
                    tooltip: 'Close add books',
                    onPressed: () => Navigator.of(context).pop(),
                    icon: Icon(
                      Icons.close_rounded,
                      color: theme.colorScheme.onSurface,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: PageVoiceSpace.xs),
            Text(
              'Check books to add them to the end of your reading queue.',
              style: PageVoiceType.ui(
                size: PageVoiceType.label,
                color: tokens.mutedText,
              ),
            ),
            const SizedBox(height: PageVoiceSpace.sm),
            if (sorted.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 16),
                child: Text(
                  'Your library is empty. Import a book first.',
                  style: PageVoiceType.ui(
                    size: PageVoiceType.body,
                    color: tokens.mutedText,
                  ),
                ),
              )
            else
              Flexible(
                child: ListView(
                  shrinkWrap: true,
                  children: [
                    for (final entry in sorted)
                      CheckboxListTile(
                        key: Key('queue-book-checkbox-${entry.book.id}'),
                        value: queuedIds.contains(entry.book.id),
                        onChanged: (checked) {
                          if (checked == true) {
                            repository.addToReadingQueue(entry.book.id);
                          } else {
                            repository.removeFromReadingQueue(entry.book.id);
                          }
                        },
                        title: Text(
                          entry.book.title,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                        ),
                        subtitle: Text(
                          entry.book.author.trim().isEmpty
                              ? 'Unknown author'
                              : entry.book.author,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        controlAffinity: ListTileControlAffinity.leading,
                        contentPadding: EdgeInsets.zero,
                      ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}
