import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'library_prefs.dart';
import 'library_providers.dart';

/// Search, sort, and reading-status filter controls shared by Home's shelf and
/// the Library grid. Search is instant over the local DB (title/author,
/// case-insensitive) and preferences persist device-locally.
class LibraryControls extends ConsumerStatefulWidget {
  const LibraryControls({super.key, this.resultCount});

  /// Optional filtered result count shown next to the search field.
  final int? resultCount;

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
    final query = ref.watch(libraryQueryProvider);
    if (_controller.text != query && !_focusNode.hasFocus) {
      _controller.text = query;
      _controller.selection = TextSelection.collapsed(offset: query.length);
    }
    final prefs = ref.watch(libraryPrefsProvider);
    final tokens = PageVoiceTokens.of(context);
    final scheme = Theme.of(context).colorScheme;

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

    return Padding(
      padding: const EdgeInsets.fromLTRB(28, 0, 28, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          searchField,
          const SizedBox(height: PageVoiceSpace.sm),
          Wrap(
            spacing: PageVoiceSpace.md,
            runSpacing: PageVoiceSpace.sm,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              ConstrainedBox(
                constraints: const BoxConstraints(minWidth: 180, maxWidth: 240),
                child: sortDropdown,
              ),
              filterControl,
              if (widget.resultCount != null)
                Text(
                  '${widget.resultCount} ${widget.resultCount == 1 ? 'result' : 'results'}',
                  style: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    color: tokens.mutedText,
                  ),
                ),
            ],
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
    final message = trimmed.isNotEmpty
        ? 'No books match “$trimmed”'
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
                      .setFilter(LibraryFilter.all);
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
