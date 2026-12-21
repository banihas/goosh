import 'package:material_ui/material_ui.dart';

import '../../data/database.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'page_thumbnail_grid.dart';

/// Formats a local annotation timestamp compactly (YYYY-MM-DD HH:MM).
String formatAnnotationTimestamp(DateTime value) {
  final local = value.toLocal();
  final y = local.year.toString().padLeft(4, '0');
  final m = local.month.toString().padLeft(2, '0');
  final d = local.day.toString().padLeft(2, '0');
  final h = local.hour.toString().padLeft(2, '0');
  final min = local.minute.toString().padLeft(2, '0');
  return '$y-$m-$d $h:$min';
}

/// Combined Contents / Highlights / Bookmarks / Notes "contents leaf": a paper
/// panel with a consistent top rule and an active notch (shape + weight + tint,
/// never color alone). Wide browser shows it docked or as an overlay; narrow
/// layouts open it as a modal sheet or a focus-trapped drawer.
class ContentsPanel extends StatefulWidget {
  const ContentsPanel({
    super.key,
    required this.tocEntries,
    required this.chapters,
    required this.activeTocEntryId,
    required this.highlights,
    required this.palette,
    required this.onSelectToc,
    required this.onSelectHighlight,
    required this.onDeleteHighlight,
    this.onRestoreHighlight,
    required this.snippetFor,
    this.bookmarks = const [],
    this.notes = const [],
    this.snippetForBookmark,
    this.snippetForNote,
    this.onAddBookmark,
    this.onSelectBookmark,
    this.onDeleteBookmark,
    this.onAddNote,
    this.onSelectNote,
    this.onEditNote,
    this.onDeleteNote,
    this.onSearch,
    this.onExport,
    this.onClose,
    this.initialSegment = 0,
    this.imageHighlights = const [],
    this.onSelectImageHighlight,
    this.onEditImageHighlight,
    this.onDeleteImageHighlight,
    this.onAddPageHighlight,
    this.pageCount = 0,
    this.currentSourcePage = 1,
    this.onSelectPage,
    this.bookId = '',
  });

  final String bookId;

  /// Initial tab index (0 Contents, 1 Highlights, 2 Bookmarks, 3 Notes,
  /// 4 Pages, 5 Images). Ignored after the panel is built.
  final int initialSegment;
  final List<ImageHighlight> imageHighlights;
  final ValueChanged<ImageHighlight>? onSelectImageHighlight;
  final ValueChanged<ImageHighlight>? onEditImageHighlight;
  final ValueChanged<ImageHighlight>? onDeleteImageHighlight;
  final VoidCallback? onAddPageHighlight;
  final int pageCount;
  final int currentSourcePage;
  final ValueChanged<int>? onSelectPage;

  final List<TocEntry> tocEntries;
  final List<Chapter> chapters;
  final String? activeTocEntryId;
  final List<Highlight> highlights;
  final List<BookBookmark> bookmarks;
  final List<Note> notes;
  final ReaderPalette palette;
  final ValueChanged<TocEntry> onSelectToc;
  final ValueChanged<Highlight> onSelectHighlight;
  final ValueChanged<Highlight> onDeleteHighlight;
  final ValueChanged<Highlight>? onRestoreHighlight;
  final String Function(Highlight) snippetFor;
  final String Function(BookBookmark)? snippetForBookmark;
  final String Function(Note)? snippetForNote;
  final VoidCallback? onAddBookmark;
  final ValueChanged<BookBookmark>? onSelectBookmark;
  final ValueChanged<BookBookmark>? onDeleteBookmark;
  final VoidCallback? onAddNote;
  final ValueChanged<Note>? onSelectNote;
  final ValueChanged<Note>? onEditNote;
  final ValueChanged<Note>? onDeleteNote;
  final VoidCallback? onSearch;
  final VoidCallback? onExport;
  final VoidCallback? onClose;

  @override
  State<ContentsPanel> createState() => _ContentsPanelState();
}

class _ContentsPanelState extends State<ContentsPanel> {
  late int _segment = widget.initialSegment.clamp(0, 5);
  Highlight? _lastDeletedHighlight;

  void _deleteHighlight(Highlight highlight) {
    widget.onDeleteHighlight(highlight);
    if (widget.onRestoreHighlight != null) {
      setState(() => _lastDeletedHighlight = highlight);
    }
  }

  Widget _highlightUndoBanner() {
    final highlight = _lastDeletedHighlight;
    if (highlight == null || widget.onRestoreHighlight == null) {
      return const SizedBox.shrink();
    }
    final palette = widget.palette;
    return Semantics(
      container: true,
      liveRegion: true,
      child: Material(
        key: const Key('highlight-undo-banner'),
        color: palette.accent.withValues(alpha: 0.12),
        child: Padding(
          padding: const EdgeInsetsDirectional.only(start: 16, end: 8),
          child: Row(
            children: [
              Icon(
                Icons.delete_outline_rounded,
                size: 18,
                color: palette.accent,
              ),
              const SizedBox(width: PageVoiceSpace.sm),
              Expanded(
                child: Text(
                  'Highlight removed',
                  style: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    weight: FontWeight.w600,
                    color: palette.ink,
                  ),
                ),
              ),
              TextButton(
                key: const Key('highlight-undo-action'),
                onPressed: () {
                  final restore = highlight;
                  setState(() => _lastDeletedHighlight = null);
                  widget.onRestoreHighlight!(restore);
                },
                child: Text(
                  'Undo',
                  style: PageVoiceType.ui(
                    size: PageVoiceType.body,
                    weight: FontWeight.w600,
                    color: palette.accent,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final palette = widget.palette;
    return Material(
      color: palette.surface,
      child: LayoutBuilder(
        builder: (context, constraints) {
          final headerMaxHeight = constraints.maxHeight.isFinite
              ? constraints.maxHeight * 0.55
              : double.infinity;
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              ConstrainedBox(
                constraints: BoxConstraints(maxHeight: headerMaxHeight),
                child: SingleChildScrollView(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Padding(
                        padding: const EdgeInsetsDirectional.fromSTEB(
                          20,
                          14,
                          4,
                          6,
                        ),
                        child: Row(
                          children: [
                            Expanded(
                              child: Semantics(
                                header: true,
                                child: Text(
                                  'Contents',
                                  style: PageVoiceType.displayStyle(
                                    size: PageVoiceType.titleLarge,
                                    weight: FontWeight.w600,
                                    color: palette.ink,
                                  ),
                                ),
                              ),
                            ),
                            if (widget.onSearch != null)
                              PageVoiceFocusRing(
                                color: palette.accent,
                                child: IconButton(
                                  key: const Key('contents-search-button'),
                                  tooltip: 'Search in book',
                                  onPressed: widget.onSearch,
                                  icon: Icon(
                                    Icons.search_rounded,
                                    color: palette.ink,
                                  ),
                                ),
                              ),
                            if (widget.onExport != null)
                              PageVoiceFocusRing(
                                color: palette.accent,
                                child: IconButton(
                                  key: const Key('contents-export-button'),
                                  tooltip: 'Export annotations',
                                  onPressed: widget.onExport,
                                  icon: Icon(
                                    Icons.download_rounded,
                                    color: palette.ink,
                                  ),
                                ),
                              ),
                            if (widget.onClose != null)
                              PageVoiceFocusRing(
                                color: palette.accent,
                                child: IconButton(
                                  key: const Key('contents-close-button'),
                                  tooltip: 'Close contents',
                                  onPressed: widget.onClose,
                                  icon: Icon(
                                    Icons.close_rounded,
                                    color: palette.ink,
                                  ),
                                ),
                              ),
                          ],
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
                        child: PageVoiceSegmented<int>(
                          key: const Key('contents-segment'),
                          palette: palette,
                          selected: _segment,
                          onSelected: (selection) =>
                              setState(() => _segment = selection),
                          options: [
                            const PageVoiceSegmentOption(
                              value: 0,
                              label: 'Contents',
                            ),
                            const PageVoiceSegmentOption(
                              value: 1,
                              label: 'Highlights',
                            ),
                            const PageVoiceSegmentOption(
                              value: 2,
                              label: 'Bookmarks',
                            ),
                            const PageVoiceSegmentOption(
                              value: 3,
                              label: 'Notes',
                            ),
                            if (widget.pageCount > 0)
                              const PageVoiceSegmentOption(
                                value: 4,
                                label: 'Pages',
                              ),
                            const PageVoiceSegmentOption(
                              value: 5,
                              label: 'Images',
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              Container(height: 1, color: palette.divider),
              Expanded(
                child: switch (_segment) {
                  0 => _buildToc(context),
                  1 => _buildHighlights(context),
                  2 => _buildBookmarks(context),
                  3 => _buildNotes(context),
                  4 => _buildPages(context),
                  _ => _buildImageHighlights(context),
                },
              ),
            ],
          );
        },
      ),
    );
  }

  Widget _buildToc(BuildContext context) {
    final palette = widget.palette;
    if (widget.tocEntries.isEmpty) {
      return Center(
        child: Text(
          'No table of contents',
          style: PageVoiceType.ui(
            size: PageVoiceType.label,
            color: palette.mutedInk,
          ),
        ),
      );
    }
    final activeId = widget.activeTocEntryId;
    final ancestors = <String>{};
    if (activeId != null) {
      String? parentId;
      for (final entry in widget.tocEntries) {
        if (entry.id == activeId) {
          parentId = entry.parentId;
          break;
        }
      }
      var guard = 0;
      while (parentId != null && guard < 32) {
        ancestors.add(parentId);
        String? nextParent;
        for (final entry in widget.tocEntries) {
          if (entry.id == parentId) {
            nextParent = entry.parentId;
            break;
          }
        }
        parentId = nextParent;
        guard++;
      }
    }
    final minHeight = PageVoiceTargets.min(context);
    return ListView.builder(
      padding: const EdgeInsets.symmetric(vertical: 8),
      itemCount: widget.tocEntries.length,
      itemBuilder: (context, index) {
        final entry = widget.tocEntries[index];
        final isActive = entry.id == activeId;
        final isAncestor = ancestors.contains(entry.id);
        final emphasized = isActive || isAncestor || entry.depth == 0;
        return Padding(
          padding: EdgeInsetsDirectional.only(
            start: 8.0 + entry.depth * 16.0,
            end: 8,
          ),
          child: MergeSemantics(
            child: Semantics(
              selected: isActive,
              button: true,
              label: entry.title,
              onTap: () => widget.onSelectToc(entry),
              child: PageVoiceFocusRing(
                color: palette.accent,
                child: Material(
                  key: Key('toc-row-${entry.id}'),
                  color: isActive
                      ? palette.accent.withValues(alpha: 0.12)
                      : Colors.transparent,
                  borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
                  child: InkWell(
                    key: Key('toc-${entry.id}'),
                    excludeFromSemantics: true,
                    borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
                    onTap: () => widget.onSelectToc(entry),
                    child: ExcludeSemantics(
                      child: ConstrainedBox(
                        constraints: BoxConstraints(minHeight: minHeight),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 8,
                            vertical: 8,
                          ),
                          child: Row(
                            children: [
                              SizedBox(
                                width: 3,
                                height: 22,
                                child: DecoratedBox(
                                  decoration: BoxDecoration(
                                    color: isActive
                                        ? palette.accent
                                        : Colors.transparent,
                                    borderRadius: BorderRadius.circular(
                                      PageVoiceRadii.pill,
                                    ),
                                  ),
                                ),
                              ),
                              const SizedBox(width: PageVoiceSpace.sm),
                              Expanded(
                                child: Text(
                                  entry.title,
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                  style: PageVoiceType.ui(
                                    size: entry.depth == 0
                                        ? PageVoiceType.body
                                        : PageVoiceType.label,
                                    weight: emphasized
                                        ? FontWeight.w600
                                        : FontWeight.w400,
                                    color: bidiColor(isActive, palette),
                                    height: 1.3,
                                  ),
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
          ),
        );
      },
    );
  }

  Color bidiColor(bool isActive, ReaderPalette palette) =>
      isActive ? palette.accent : palette.ink;

  Widget _buildHighlights(BuildContext context) {
    final palette = widget.palette;
    final banner = _highlightUndoBanner();
    if (widget.highlights.isEmpty) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          banner,
          Expanded(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Text(
                  'No highlights yet. Select text on a page to highlight it.',
                  textAlign: TextAlign.center,
                  style: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    height: 1.4,
                    color: palette.mutedInk,
                  ),
                ),
              ),
            ),
          ),
        ],
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        banner,
        Expanded(
          child: ListView.separated(
            padding: const EdgeInsets.symmetric(vertical: 8),
            itemCount: widget.highlights.length,
            separatorBuilder: (_, _) => Divider(
              height: 1,
              indent: 16,
              endIndent: 16,
              color: palette.divider.withValues(alpha: 0.6),
            ),
            itemBuilder: (context, index) {
              final highlight = widget.highlights[index];
              final snippet = widget.snippetFor(highlight);
              return Dismissible(
                key: ValueKey('highlight-${highlight.id}'),
                direction: DismissDirection.endToStart,
                onDismissed: (_) => _deleteHighlight(highlight),
                background: Container(
                  color: Theme.of(context).colorScheme.error,
                  alignment: AlignmentDirectional.centerEnd,
                  padding: const EdgeInsetsDirectional.only(end: 24),
                  child: Icon(
                    Icons.delete_outline_rounded,
                    color: Theme.of(context).colorScheme.onError,
                  ),
                ),
                child: PageVoiceFocusRing(
                  color: palette.accent,
                  child: ListTile(
                    key: Key('highlight-row-${highlight.id}'),
                    onTap: () => widget.onSelectHighlight(highlight),
                    title: Text(
                      snippet,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: PageVoiceType.displayStyle(
                        size: PageVoiceType.bodyLarge,
                        weight: FontWeight.w400,
                        height: 1.35,
                        color: palette.ink,
                      ),
                    ),
                    subtitle: Text(
                      formatAnnotationTimestamp(highlight.createdAt),
                      style: PageVoiceType.ui(
                        size: PageVoiceType.labelSmall,
                        color: palette.mutedInk,
                      ),
                    ),
                    trailing: PageVoiceFocusRing(
                      color: palette.accent,
                      child: IconButton(
                        tooltip: 'Remove highlight',
                        onPressed: () => _deleteHighlight(highlight),
                        icon: Icon(
                          Icons.delete_outline_rounded,
                          size: 20,
                          color: palette.mutedInk,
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
    );
  }

  Widget _headerAction({
    required Key key,
    required String label,
    required IconData icon,
    required VoidCallback onPressed,
  }) {
    final palette = widget.palette;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
      child: Align(
        alignment: AlignmentDirectional.centerStart,
        child: PageVoiceFocusRing(
          color: palette.accent,
          child: OutlinedButton.icon(
            key: key,
            onPressed: onPressed,
            icon: Icon(icon, size: 18),
            label: Text(label),
            style: OutlinedButton.styleFrom(
              foregroundColor: palette.ink,
              side: BorderSide(color: palette.mutedInk),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildBookmarks(BuildContext context) {
    final palette = widget.palette;
    final bookmarks = widget.bookmarks;
    final addButton = widget.onAddBookmark == null
        ? null
        : _headerAction(
            key: const Key('add-bookmark-button'),
            label: 'Bookmark current position',
            icon: Icons.bookmark_add_outlined,
            onPressed: widget.onAddBookmark!,
          );
    if (bookmarks.isEmpty) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          ?addButton,
          Expanded(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Text(
                  'No bookmarks yet. Bookmarks stay on this device. Add one '
                  'from your current reading position or a selected sentence.',
                  textAlign: TextAlign.center,
                  style: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    height: 1.4,
                    color: palette.mutedInk,
                  ),
                ),
              ),
            ),
          ),
        ],
      );
    }
    final snippetFor = widget.snippetForBookmark;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ?addButton,
        Expanded(
          child: ListView.separated(
            padding: const EdgeInsets.symmetric(vertical: 4),
            itemCount: bookmarks.length,
            separatorBuilder: (_, _) => Divider(
              height: 1,
              indent: 16,
              endIndent: 16,
              color: palette.divider.withValues(alpha: 0.6),
            ),
            itemBuilder: (context, index) {
              final bookmark = bookmarks[index];
              final chapter = _chapterTitle(bookmark.chapterId);
              final snippet = snippetFor?.call(bookmark) ?? '';
              return PageVoiceFocusRing(
                color: palette.accent,
                child: ListTile(
                  key: Key('bookmark-row-${bookmark.id}'),
                  onTap: widget.onSelectBookmark == null
                      ? null
                      : () => widget.onSelectBookmark!(bookmark),
                  leading: Icon(
                    Icons.bookmark_rounded,
                    size: 20,
                    color: palette.accent,
                  ),
                  title: Text(
                    snippet.isEmpty ? chapter : snippet,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: PageVoiceType.displayStyle(
                      size: PageVoiceType.bodyLarge,
                      height: 1.35,
                      color: palette.ink,
                    ),
                  ),
                  subtitle: Text(
                    [
                      if (chapter.isNotEmpty) chapter,
                      formatAnnotationTimestamp(bookmark.createdAt),
                    ].join(' · '),
                    style: PageVoiceType.ui(
                      size: PageVoiceType.labelSmall,
                      color: palette.mutedInk,
                    ),
                  ),
                  trailing: widget.onDeleteBookmark == null
                      ? null
                      : PageVoiceFocusRing(
                          color: palette.accent,
                          child: IconButton(
                            key: Key('remove-bookmark-${bookmark.id}'),
                            tooltip: 'Remove bookmark',
                            onPressed: () => widget.onDeleteBookmark!(bookmark),
                            icon: Icon(
                              Icons.delete_outline_rounded,
                              size: 20,
                              color: palette.mutedInk,
                            ),
                          ),
                        ),
                ),
              );
            },
          ),
        ),
      ],
    );
  }

  Widget _buildNotes(BuildContext context) {
    final palette = widget.palette;
    final notes = widget.notes;
    final addButton = widget.onAddNote == null
        ? null
        : _headerAction(
            key: const Key('add-note-button'),
            label: 'Add note at current position',
            icon: Icons.note_add_outlined,
            onPressed: widget.onAddNote!,
          );
    if (notes.isEmpty) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          ?addButton,
          Expanded(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Text(
                  'No notes yet. Notes stay on this device. Add one for the '
                  'current position or select text and choose Add note.',
                  textAlign: TextAlign.center,
                  style: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    height: 1.4,
                    color: palette.mutedInk,
                  ),
                ),
              ),
            ),
          ),
        ],
      );
    }
    final snippetFor = widget.snippetForNote;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ?addButton,
        Expanded(
          child: ListView.separated(
            padding: const EdgeInsets.symmetric(vertical: 4),
            itemCount: notes.length,
            separatorBuilder: (_, _) => Divider(
              height: 1,
              indent: 16,
              endIndent: 16,
              color: palette.divider.withValues(alpha: 0.6),
            ),
            itemBuilder: (context, index) {
              final note = notes[index];
              final chapter = _chapterTitle(note.chapterId);
              final snippet = snippetFor?.call(note) ?? '';
              return PageVoiceFocusRing(
                color: palette.accent,
                child: ListTile(
                  key: Key('note-row-${note.id}'),
                  onTap: widget.onSelectNote == null
                      ? null
                      : () => widget.onSelectNote!(note),
                  leading: Icon(
                    Icons.sticky_note_2_outlined,
                    size: 20,
                    color: palette.accent,
                  ),
                  title: Text(
                    note.content,
                    maxLines: 3,
                    overflow: TextOverflow.ellipsis,
                    style: PageVoiceType.ui(
                      size: PageVoiceType.body,
                      color: palette.ink,
                      height: 1.4,
                    ),
                  ),
                  subtitle: Text(
                    [
                      if (snippet.isNotEmpty) snippet,
                      if (chapter.isNotEmpty) chapter,
                      formatAnnotationTimestamp(note.updatedAt),
                    ].join(' · '),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: PageVoiceType.ui(
                      size: PageVoiceType.labelSmall,
                      color: palette.mutedInk,
                      height: 1.35,
                    ),
                  ),
                  trailing: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (widget.onEditNote != null)
                        PageVoiceFocusRing(
                          color: palette.accent,
                          child: IconButton(
                            key: Key('edit-note-${note.id}'),
                            tooltip: 'Edit note',
                            onPressed: () => widget.onEditNote!(note),
                            icon: Icon(
                              Icons.edit_outlined,
                              size: 20,
                              color: palette.mutedInk,
                            ),
                          ),
                        ),
                      if (widget.onDeleteNote != null)
                        PageVoiceFocusRing(
                          color: palette.accent,
                          child: IconButton(
                            key: Key('delete-note-${note.id}'),
                            tooltip: 'Delete note',
                            onPressed: () => widget.onDeleteNote!(note),
                            icon: Icon(
                              Icons.delete_outline_rounded,
                              size: 20,
                              color: palette.mutedInk,
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              );
            },
          ),
        ),
      ],
    );
  }

  Widget _buildPages(BuildContext context) {
    final palette = widget.palette;
    if (widget.pageCount <= 0 || widget.bookId.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Text(
            'Page thumbnails are unavailable for this book.',
            textAlign: TextAlign.center,
            style: PageVoiceType.ui(
              size: PageVoiceType.label,
              height: 1.4,
              color: palette.mutedInk,
            ),
          ),
        ),
      );
    }
    return PageThumbnailGrid(
      bookId: widget.bookId,
      pageCount: widget.pageCount,
      selectedPage: widget.currentSourcePage,
      palette: palette,
      imageHighlights: widget.imageHighlights,
      onSelectPage: (page) => widget.onSelectPage?.call(page),
    );
  }

  Widget _buildImageHighlights(BuildContext context) {
    final palette = widget.palette;
    final items = widget.imageHighlights;
    final addButton = widget.onAddPageHighlight == null
        ? null
        : _headerAction(
            key: const Key('add-page-highlight-button'),
            label: 'Highlight page ${widget.currentSourcePage} region',
            icon: Icons.crop_rounded,
            onPressed: widget.onAddPageHighlight!,
          );
    if (items.isEmpty) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          ?addButton,
          Expanded(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Text(
                  'No image highlights yet. Choose Highlight figure on a '
                  'figure, or highlight a rectangular region of the original '
                  'page. Image highlights stay on this device.',
                  key: const Key('image-highlights-empty'),
                  textAlign: TextAlign.center,
                  style: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    height: 1.4,
                    color: palette.mutedInk,
                  ),
                ),
              ),
            ),
          ),
        ],
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ?addButton,
        Expanded(
          child: ListView.separated(
            padding: const EdgeInsets.symmetric(vertical: 4),
            itemCount: items.length,
            separatorBuilder: (_, _) => Divider(
              height: 1,
              indent: 16,
              endIndent: 16,
              color: palette.divider.withValues(alpha: 0.6),
            ),
            itemBuilder: (context, index) {
              final highlight = items[index];
              final isFigure = highlight.targetKind == 'figure';
              final target = isFigure
                  ? 'Figure highlight · page ${highlight.pageNumber}'
                  : 'Page ${highlight.pageNumber} region';
              final region =
                  'left ${(highlight.left * 100).round()}%, '
                  'top ${(highlight.top * 100).round()}%, '
                  'width ${(highlight.width * 100).round()}%, '
                  'height ${(highlight.height * 100).round()}%';
              final note = highlight.note?.trim();
              return PageVoiceFocusRing(
                color: palette.accent,
                child: ListTile(
                  key: Key('image-highlight-row-${highlight.id}'),
                  onTap: widget.onSelectImageHighlight == null
                      ? null
                      : () => widget.onSelectImageHighlight!(highlight),
                  leading: Icon(
                    isFigure
                        ? Icons.image_outlined
                        : Icons.crop_free_rounded,
                    size: 20,
                    color: palette.accent,
                  ),
                  title: Text(
                    target,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: PageVoiceType.ui(
                      size: PageVoiceType.body,
                      weight: FontWeight.w600,
                      height: 1.35,
                      color: palette.ink,
                    ),
                  ),
                  subtitle: Text(
                    [
                      region,
                      if (note != null && note.isNotEmpty) note,
                      formatAnnotationTimestamp(highlight.createdAt),
                    ].join(' · '),
                    maxLines: 3,
                    overflow: TextOverflow.ellipsis,
                    style: PageVoiceType.ui(
                      size: PageVoiceType.labelSmall,
                      color: palette.mutedInk,
                      height: 1.35,
                    ),
                  ),
                  trailing:
                      widget.onEditImageHighlight == null &&
                          widget.onDeleteImageHighlight == null
                      ? null
                      : Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (widget.onEditImageHighlight != null)
                              PageVoiceFocusRing(
                                color: palette.accent,
                                child: IconButton(
                                  key: Key(
                                    'image-highlight-edit-${highlight.id}',
                                  ),
                                  tooltip: 'Edit note',
                                  onPressed: () => widget
                                      .onEditImageHighlight!(highlight),
                                  icon: Icon(
                                    Icons.edit_note_rounded,
                                    size: 20,
                                    color: palette.mutedInk,
                                  ),
                                ),
                              ),
                            if (widget.onDeleteImageHighlight != null)
                              PageVoiceFocusRing(
                                color: palette.accent,
                                child: IconButton(
                                  key: Key(
                                    'image-highlight-delete-${highlight.id}',
                                  ),
                                  tooltip: 'Remove image highlight',
                                  onPressed: () =>
                                      widget.onDeleteImageHighlight!(highlight),
                                  icon: Icon(
                                    Icons.delete_outline_rounded,
                                    size: 20,
                                    color: palette.mutedInk,
                                  ),
                                ),
                              ),
                          ],
                        ),
                ),
              );
            },
          ),
        ),
      ],
    );
  }

  String _chapterTitle(String chapterId) {
    for (final chapter in widget.chapters) {
      if (chapter.id == chapterId) return chapter.title.trim();
    }
    return '';
  }
}
