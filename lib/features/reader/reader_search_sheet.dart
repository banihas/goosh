import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'book_search.dart';
import 'reader_controller.dart';

Future<void> showReaderSearchSheet(
  BuildContext context, {
  required String bookId,
}) {
  final reduceMotion = PageVoiceMotion.reduced(context);
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    barrierLabel: 'Close search',
    sheetAnimationStyle: reduceMotion ? AnimationStyle.noAnimation : null,
    constraints: const BoxConstraints(maxWidth: 640),
    builder: (context) => ClipRRect(
      borderRadius: const BorderRadius.vertical(
        top: Radius.circular(PageVoiceRadii.lg),
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.85,
        ),
        child: ReaderSearchSheet(bookId: bookId),
      ),
    ),
  );
}

class ReaderSearchSheet extends ConsumerStatefulWidget {
  const ReaderSearchSheet({super.key, required this.bookId});

  final String bookId;

  @override
  ConsumerState<ReaderSearchSheet> createState() => _ReaderSearchSheetState();
}

class _ReaderSearchSheetState extends ConsumerState<ReaderSearchSheet> {
  final TextEditingController _queryController = TextEditingController();
  final FocusNode _queryFocus = FocusNode();
  BookSearchResult _results = const BookSearchResult.empty();
  int _activeIndex = -1;

  @override
  void dispose() {
    _queryController.dispose();
    _queryFocus.dispose();
    super.dispose();
  }

  ReaderController get _controller =>
      ref.read(readerControllerProvider(widget.bookId).notifier);

  void _onQueryChanged(String value) {
    final result = value.trim().isEmpty
        ? const BookSearchResult.empty()
        : _controller.searchBook(value);
    if (value.trim().isEmpty) _controller.clearSearchHighlight();
    setState(() {
      _results = result;
      _activeIndex = -1;
    });
  }

  Future<void> _jumpTo(int index) async {
    if (_results.matches.isEmpty) return;
    final safe = index.clamp(0, _results.matches.length - 1);
    setState(() => _activeIndex = safe);
    await _controller.jumpToSearchMatch(_results.matches[safe]);
  }

  Future<void> _next() async {
    if (_results.matches.isEmpty) return;
    final next = _activeIndex < 0
        ? 0
        : (_activeIndex + 1) % _results.matches.length;
    await _jumpTo(next);
  }

  Future<void> _previous() async {
    if (_results.matches.isEmpty) return;
    final previous = _activeIndex < 0
        ? _results.matches.length - 1
        : (_activeIndex - 1 + _results.matches.length) %
              _results.matches.length;
    await _jumpTo(previous);
  }

  void _clear() {
    _queryController.clear();
    _controller.clearSearchHighlight();
    setState(() {
      _results = const BookSearchResult.empty();
      _activeIndex = -1;
    });
    _queryFocus.requestFocus();
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(readerControllerProvider(widget.bookId));
    final settings = state.settings;
    final palette = PageVoiceTheme.readerPalette(settings.theme);
    final query = _queryController.text.trim();
    final matches = _results.matches;
    final activeIndex = _activeIndex;
    final countLabel = _results.totalCount == 0
        ? null
        : activeIndex >= 0
        ? '${activeIndex + 1} of ${_results.totalCount}'
        : '${_results.totalCount} '
              '${_results.totalCount == 1 ? 'match' : 'matches'}';

    return Material(
      color: palette.surface,
      child: SafeArea(
        top: false,
        child: Padding(
          padding: EdgeInsets.fromLTRB(
            20,
            14,
            20,
            16 + MediaQuery.viewInsetsOf(context).bottom,
          ),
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
                        'Search in book',
                        style: PageVoiceType.displayStyle(
                          size: PageVoiceType.titleLarge,
                          weight: FontWeight.w600,
                          color: palette.ink,
                        ),
                      ),
                    ),
                  ),
                  PageVoiceFocusRing(
                    color: palette.accent,
                    child: IconButton(
                      key: const Key('reader-search-close'),
                      tooltip: 'Close search',
                      onPressed: () => Navigator.of(context).pop(),
                      icon: Icon(Icons.close_rounded, color: palette.ink),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: PageVoiceSpace.sm),
              TextField(
                key: const Key('in-book-search-field'),
                controller: _queryController,
                focusNode: _queryFocus,
                autofocus: true,
                textInputAction: TextInputAction.search,
                style: PageVoiceType.ui(
                  size: PageVoiceType.body,
                  color: palette.ink,
                ),
                onChanged: _onQueryChanged,
                onSubmitted: (_) => _next(),
                decoration: InputDecoration(
                  labelText: 'Search in this book',
                  hintText: 'Find a word or phrase',
                  labelStyle: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    color: palette.mutedInk,
                  ),
                  hintStyle: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    color: palette.mutedInk,
                  ),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(PageVoiceRadii.md),
                    borderSide: BorderSide(color: palette.mutedInk),
                  ),
                  enabledBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(PageVoiceRadii.md),
                    borderSide: BorderSide(color: palette.mutedInk),
                  ),
                  focusedBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(PageVoiceRadii.md),
                    borderSide: BorderSide(color: palette.accent, width: 2),
                  ),
                  prefixIcon: Icon(
                    Icons.search_rounded,
                    color: palette.mutedInk,
                  ),
                  suffixIcon: query.isEmpty
                      ? null
                      : PageVoiceFocusRing(
                          color: palette.accent,
                          child: IconButton(
                            key: const Key('reader-search-clear'),
                            tooltip: 'Clear search',
                            onPressed: _clear,
                            icon: Icon(
                              Icons.close_rounded,
                              color: palette.mutedInk,
                            ),
                          ),
                        ),
                ),
              ),
              const SizedBox(height: PageVoiceSpace.sm),
              if (matches.isNotEmpty)
                Wrap(
                  spacing: PageVoiceSpace.sm,
                  runSpacing: PageVoiceSpace.xs,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Semantics(
                      liveRegion: true,
                      label: countLabel,
                      child: Text(
                        countLabel!,
                        key: const Key('reader-search-count'),
                        style: PageVoiceType.ui(
                          size: PageVoiceType.label,
                          weight: FontWeight.w600,
                          color: palette.mutedInk,
                        ),
                      ),
                    ),
                    PageVoiceFocusRing(
                      color: palette.accent,
                      child: OutlinedButton.icon(
                        key: const Key('reader-search-previous'),
                        onPressed: _previous,
                        icon: const Icon(Icons.chevron_left_rounded, size: 18),
                        label: const Text('Previous'),
                        style: OutlinedButton.styleFrom(
                          foregroundColor: palette.ink,
                          side: BorderSide(color: palette.mutedInk),
                        ),
                      ),
                    ),
                    PageVoiceFocusRing(
                      color: palette.accent,
                      child: OutlinedButton.icon(
                        key: const Key('reader-search-next'),
                        onPressed: _next,
                        icon: const Icon(Icons.chevron_right_rounded, size: 18),
                        label: const Text('Next'),
                        style: OutlinedButton.styleFrom(
                          foregroundColor: palette.ink,
                          side: BorderSide(color: palette.mutedInk),
                        ),
                      ),
                    ),
                  ],
                ),
              if (_results.truncated) ...[
                const SizedBox(height: PageVoiceSpace.xs),
                Text(
                  'Showing the first ${matches.length} matches. Narrow your '
                  'search for better precision.',
                  style: PageVoiceType.ui(
                    size: PageVoiceType.labelSmall,
                    color: palette.mutedInk,
                  ),
                ),
              ],
              const SizedBox(height: PageVoiceSpace.sm),
              Divider(height: 1, color: palette.divider),
              Flexible(
                child: query.isEmpty
                    ? Padding(
                        key: const Key('reader-search-empty-query'),
                        padding: const EdgeInsets.symmetric(vertical: 28),
                        child: Text(
                          'Type a word or phrase to search the extracted text '
                          'of this book.',
                          textAlign: TextAlign.center,
                          style: PageVoiceType.ui(
                            size: PageVoiceType.body,
                            color: palette.mutedInk,
                            height: 1.45,
                          ),
                        ),
                      )
                    : matches.isEmpty
                    ? Semantics(
                        liveRegion: true,
                        child: Padding(
                          key: const Key('reader-search-no-matches'),
                          padding: const EdgeInsets.symmetric(vertical: 28),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(
                                'No matches for “$query”.',
                                textAlign: TextAlign.center,
                                style: PageVoiceType.displayStyle(
                                  size: PageVoiceType.title,
                                  weight: FontWeight.w600,
                                  color: palette.ink,
                                ),
                              ),
                              const SizedBox(height: PageVoiceSpace.sm),
                              Text(
                                'Check the spelling or try a shorter phrase.',
                                textAlign: TextAlign.center,
                                style: PageVoiceType.ui(
                                  size: PageVoiceType.body,
                                  color: palette.mutedInk,
                                ),
                              ),
                            ],
                          ),
                        ),
                      )
                    : ListView.separated(
                        shrinkWrap: true,
                        padding: const EdgeInsets.symmetric(vertical: 8),
                        itemCount: matches.length,
                        separatorBuilder: (_, _) => Divider(
                          height: 1,
                          color: palette.divider.withValues(alpha: 0.6),
                        ),
                        itemBuilder: (context, index) {
                          final match = matches[index];
                          final selected = index == activeIndex;
                          return MergeSemantics(
                            child: Semantics(
                              button: true,
                              selected: selected,
                              label:
                                  'Match ${index + 1}'
                                  '${match.chapterTitle.trim().isEmpty ? '' : ' in ${match.chapterTitle.trim()}'}'
                                  ': ${match.snippet}',
                              onTap: () => _jumpTo(index),
                              child: PageVoiceFocusRing(
                                color: palette.accent,
                                child: Material(
                                  color: selected
                                      ? palette.accent.withValues(alpha: 0.12)
                                      : Colors.transparent,
                                  child: InkWell(
                                    key: Key('reader-search-result-$index'),
                                    excludeFromSemantics: true,
                                    onTap: () => _jumpTo(index),
                                    child: ExcludeSemantics(
                                      child: ConstrainedBox(
                                        constraints: BoxConstraints(
                                          minHeight: PageVoiceTargets.min(
                                            context,
                                          ),
                                        ),
                                        child: Padding(
                                          padding: const EdgeInsets.symmetric(
                                            horizontal: 8,
                                            vertical: 10,
                                          ),
                                          child: Column(
                                            crossAxisAlignment:
                                                CrossAxisAlignment.start,
                                            mainAxisSize: MainAxisSize.min,
                                            children: [
                                              if (match.chapterTitle
                                                  .trim()
                                                  .isNotEmpty)
                                                Text(
                                                  match.chapterTitle.trim(),
                                                  style: PageVoiceType.ui(
                                                    size: PageVoiceType
                                                        .labelSmall,
                                                    weight: FontWeight.w600,
                                                    color: palette.accent,
                                                  ),
                                                ),
                                              const SizedBox(
                                                height: PageVoiceSpace.xxs,
                                              ),
                                              Text(
                                                match.snippet,
                                                maxLines: 3,
                                                overflow: TextOverflow.ellipsis,
                                                style: PageVoiceType.ui(
                                                  size: PageVoiceType.body,
                                                  color: palette.ink,
                                                  height: 1.4,
                                                ),
                                              ),
                                            ],
                                          ),
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          );
                        },
                      ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
