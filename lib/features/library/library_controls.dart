import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/book_repository.dart';
import '../../data/database.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'collections_queue.dart';
import 'library_prefs.dart';
import 'library_providers.dart';

/// Search, sort, and reading-status filter controls shared by Home's shelf and
/// the Library grid. Search is instant over the local DB (title/author,
/// case-insensitive) and preferences persist device-locally.
class LibraryControls extends ConsumerStatefulWidget {
  const LibraryControls({super.key, this.resultCount, this.onOpenBook});

  /// Optional filtered result count shown next to the search field.
  final int? resultCount;

  /// Optional handler used by the reading queue dialog to resume a book.
  final void Function(LibraryBook entry)? onOpenBook;

  @override
  ConsumerState<LibraryControls> createState() => _LibraryControlsState();
}

class _LibraryControlsState extends ConsumerState<LibraryControls> {
  late final TextEditingController _controller;
  final FocusNode _focusNode = FocusNode();

  @override
  void initState() {
    super.initState();
    _controller = TextEditingController(text: ref.read(libraryQueryProvider));
  }

  @override
  void dispose() {
    _controller.dispose();
    _focusNode.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    ref.listen<int>(librarySearchFocusRequestProvider, (previous, next) {
      if (previous != next) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted && _focusNode.canRequestFocus) _focusNode.requestFocus();
        });
      }
    });
    final query = ref.watch(libraryQueryProvider);
    if (_controller.text != query && !_focusNode.hasFocus) {
      _controller.text = query;
      _controller.selection = TextSelection.collapsed(offset: query.length);
    }
    final prefs = ref.watch(libraryPrefsProvider);
    final tokens = PageVoiceTokens.of(context);
    final scheme = Theme.of(context).colorScheme;
    final collections =
        ref.watch(collectionsProvider).value ?? const <Collection>[];
    final queue =
        ref.watch(readingQueueProvider).value ?? const <ReadingQueueItem>[];
    final selectedCollection = collections.any(
      (collection) => collection.id == prefs.collectionId,
    )
        ? prefs.collectionId
        : null;

    final searchField = TextField(
      key: const Key('library-search-field'),
      controller: _controller,
      focusNode: _focusNode,
      onChanged: (value) =>
          ref.read(libraryQueryProvider.notifier).setQuery(value),
      textInputAction: TextInputAction.search,
      style: PageVoiceType.ui(
        size: PageVoiceType.body,
        color: scheme.onSurface,
      ),
      decoration: InputDecoration(
        labelText: 'Search library',
        hintText: 'Search by title or author',
        prefixIcon: Icon(Icons.search_rounded, color: tokens.mutedText),
        suffixIcon: query.isEmpty
            ? null
            : IconButton(
                key: const Key('library-search-clear'),
                tooltip: 'Clear search',
                onPressed: () {
                  _controller.clear();
                  ref.read(libraryQueryProvider.notifier).clear();
                },
                icon: Icon(Icons.close_rounded, color: tokens.mutedText),
              ),
      ),
    );

    final sortDropdown = Semantics(
      container: true,
      label: 'Sort library',
      child: PageVoiceFocusRing(
        color: tokens.accentText,
        borderRadius: PageVoiceRadii.md,
        child: Container(
          constraints: BoxConstraints(minHeight: PageVoiceTargets.min(context)),
          padding: const EdgeInsets.symmetric(horizontal: 12),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(PageVoiceRadii.md),
            border: Border.all(color: scheme.outline),
          ),
          child: DropdownButtonHideUnderline(
            child: DropdownButton<LibrarySort>(
              key: const Key('library-sort-dropdown'),
              value: prefs.sort,
              isExpanded: true,
              borderRadius: BorderRadius.circular(PageVoiceRadii.md),
              dropdownColor: scheme.surface,
              style: PageVoiceType.ui(
                size: PageVoiceType.body,
                color: scheme.onSurface,
              ),
              onChanged: (value) {
                if (value != null) {
                  ref.read(libraryPrefsProvider.notifier).setSort(value);
                }
              },
              items: [
                for (final sort in LibrarySort.values)
                  DropdownMenuItem(
                    key: Key('library-sort-${sort.name}'),
                    value: sort,
                    child: Text(sort.label),
                  ),
              ],
            ),
          ),
        ),
      ),
    );

    final collectionDropdown = collections.isEmpty
        ? null
        : Semantics(
            container: true,
            label: 'Filter by collection',
            child: PageVoiceFocusRing(
              color: tokens.accentText,
              borderRadius: PageVoiceRadii.md,
              child: Container(
                constraints: BoxConstraints(
                  minHeight: PageVoiceTargets.min(context),
                ),
                padding: const EdgeInsets.symmetric(horizontal: 12),
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(PageVoiceRadii.md),
                  border: Border.all(color: scheme.outline),
                ),
                child: DropdownButtonHideUnderline(
                  child: DropdownButton<String>(
                    key: const Key('library-collection-filter-dropdown'),
                    value: selectedCollection ?? '__all__',
                    isExpanded: true,
                    borderRadius: BorderRadius.circular(PageVoiceRadii.md),
                    dropdownColor: scheme.surface,
                    style: PageVoiceType.ui(
                      size: PageVoiceType.body,
                      color: scheme.onSurface,
                    ),
                    onChanged: (value) {
                      if (value == null) return;
                      ref
                          .read(libraryPrefsProvider.notifier)
                          .setCollection(value == '__all__' ? null : value);
                    },
                    items: [
                      const DropdownMenuItem(
                        key: Key('library-collection-all'),
                        value: '__all__',
                        child: Text('All collections'),
                      ),
                      for (final collection in collections)
                        DropdownMenuItem(
                          key: Key('library-collection-${collection.id}'),
                          value: collection.id,
                          child: Text(collection.name),
                        ),
                    ],
                  ),
                ),
              ),
            ),
          );

    final collectionsButton = OutlinedButton.icon(
      key: const Key('library-collections-button'),
      onPressed: () => showCollectionsManagerDialog(
        context,
        ref,
        onSelectCollection: (id) =>
            ref.read(libraryPrefsProvider.notifier).setCollection(id),
      ),
      icon: const Icon(Icons.collections_bookmark_outlined, size: 18),
      label: const Text('Collections'),
    );

    final queueButton = OutlinedButton.icon(
      key: const Key('library-queue-button'),
      onPressed: () => showReadingQueueDialog(
        context,
        ref,
        onOpenBook: widget.onOpenBook,
      ),
      icon: const Icon(Icons.playlist_play_rounded, size: 18),
      label: Text(
        queue.isEmpty ? 'Reading queue' : 'Reading queue (${queue.length})',
      ),
    );

    final filterControl = PageVoiceSegmented<LibraryFilter>(
      key: const Key('library-filter-segment'),
      selected: prefs.filter,
      onSelected: (value) =>
          ref.read(libraryPrefsProvider.notifier).setFilter(value),
      options: [
        for (final filter in LibraryFilter.values)
          PageVoiceSegmentOption(
            value: filter,
            label: filter.label,
            semanticLabel: switch (filter) {
              LibraryFilter.all => 'All books',
              LibraryFilter.reading => 'Reading',
              LibraryFilter.finished => 'Completed',
            },
          ),
      ],
    );

    final controls = <Widget>[
      ConstrainedBox(
        constraints: const BoxConstraints(minWidth: 180, maxWidth: 240),
        child: sortDropdown,
      ),
      if (collectionDropdown != null)
        ConstrainedBox(
          constraints: const BoxConstraints(minWidth: 180, maxWidth: 260),
          child: collectionDropdown,
        ),
      filterControl,
      collectionsButton,
      queueButton,
      if (widget.resultCount != null)
        Text(
          '${widget.resultCount} ${widget.resultCount == 1 ? 'result' : 'results'}',
          style: PageVoiceType.ui(
            size: PageVoiceType.label,
            color: tokens.mutedText,
          ),
        ),
    ];

    final compact =
        MediaQuery.sizeOf(context).width < 460 ||
        MediaQuery.textScalerOf(context).scale(1.0) > 1.4;

    return Padding(
      padding: const EdgeInsets.fromLTRB(28, 0, 28, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          searchField,
          const SizedBox(height: PageVoiceSpace.sm),
          if (compact)
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  for (var i = 0; i < controls.length; i++) ...[
                    if (i > 0) const SizedBox(width: PageVoiceSpace.sm),
                    controls[i],
                  ],
                ],
              ),
            )
          else
            Wrap(
              spacing: PageVoiceSpace.md,
              runSpacing: PageVoiceSpace.sm,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: controls,
            ),
        ],
      ),
    );
  }
}

/// Empty search/filter state with a clear action.
class LibraryNoMatchView extends ConsumerWidget {
  const LibraryNoMatchView({
    super.key,
    required this.query,
    required this.filter,
  });

  final String query;
  final LibraryFilter filter;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final trimmed = query.trim();
    final prefs = ref.watch(libraryPrefsProvider);
    final hasCollection = prefs.collectionId != null;
    final message = trimmed.isNotEmpty
        ? 'No books match “$trimmed”'
        : hasCollection
        ? 'No books match the selected collection and filter'
        : 'No books match the ${filter.label.toLowerCase()} filter';
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(28),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 420),
          child: Column(
            key: const Key('library-no-match'),
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                message,
                textAlign: TextAlign.center,
                style: PageVoiceType.displayStyle(
                  size: PageVoiceType.titleLarge,
                  weight: FontWeight.w600,
                  color: theme.colorScheme.onSurface,
                ),
              ),
              const SizedBox(height: PageVoiceSpace.sm),
              Text(
                'Try a different title or author, or clear the search and '
                'filter to see every book.',
                textAlign: TextAlign.center,
                style: PageVoiceType.ui(
                  size: PageVoiceType.body,
                  color: tokens.mutedText,
                  height: 1.45,
                ),
              ),
              const SizedBox(height: PageVoiceSpace.lg),
              OutlinedButton.icon(
                key: const Key('library-clear-filters'),
                onPressed: () {
                  ref.read(libraryQueryProvider.notifier).clear();
                  ref
                      .read(libraryPrefsProvider.notifier)
                      .setFilter(LibraryFilter.all)
                      .then(
                        (_) => ref
                            .read(libraryPrefsProvider.notifier)
                            .setCollection(null),
                      );
                },
                icon: const Icon(Icons.filter_alt_off_rounded, size: 18),
                label: const Text('Clear search and filters'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
