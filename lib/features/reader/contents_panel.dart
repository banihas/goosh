import 'package:material_ui/material_ui.dart';

import '../../data/database.dart';
import '../../ui/theme.dart';

/// Combined Contents / Highlights panel. Desktop shows it as a 320px left
/// overlay; narrow layouts and Android show it in a modal bottom sheet.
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
    required this.snippetFor,
    this.onClose,
  });

  final List<TocEntry> tocEntries;
  final List<Chapter> chapters;
  final String? activeTocEntryId;
  final List<Highlight> highlights;
  final ReaderPalette palette;
  final ValueChanged<TocEntry> onSelectToc;
  final ValueChanged<Highlight> onSelectHighlight;
  final ValueChanged<Highlight> onDeleteHighlight;
  final String Function(Highlight) snippetFor;
  final VoidCallback? onClose;

  @override
  State<ContentsPanel> createState() => _ContentsPanelState();
}

class _ContentsPanelState extends State<ContentsPanel> {
  int _segment = 0;

  @override
  Widget build(BuildContext context) {
    final palette = widget.palette;
    return Material(
      color: palette.surface,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 16, 8, 8),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    'Contents',
                    style: TextStyle(
                      fontFamily: 'Literata',
                      fontSize: 20,
                      fontWeight: FontWeight.w600,
                      color: palette.ink,
                    ),
                  ),
                ),
                if (widget.onClose != null)
                  IconButton(
                    tooltip: 'Close contents',
                    onPressed: widget.onClose,
                    icon: Icon(Icons.close_rounded, color: palette.ink),
                  ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
            child: SegmentedButton<int>(
              key: const Key('contents-segment'),
              showSelectedIcon: false,
              style: SegmentedButton.styleFrom(
                foregroundColor: palette.ink,
                selectedForegroundColor: palette.accent,
                selectedBackgroundColor: palette.accent.withValues(
                  alpha: 0.14,
                ),
                side: BorderSide(color: palette.divider),
                textStyle: const TextStyle(
                  fontFamily: 'Inter',
                  fontSize: 13,
                  fontWeight: FontWeight.w500,
                ),
              ),
              segments: const [
                ButtonSegment(value: 0, label: Text('Contents')),
                ButtonSegment(value: 1, label: Text('Highlights')),
              ],
              selected: {_segment},
              onSelectionChanged: (selection) {
                setState(() => _segment = selection.first);
              },
            ),
          ),
          Divider(height: 1, color: palette.divider),
          Expanded(
            child: _segment == 0
                ? _buildToc(context)
                : _buildHighlights(context),
          ),
        ],
      ),
    );
  }

  Widget _buildToc(BuildContext context) {
    if (widget.tocEntries.isEmpty) {
      return Center(
        child: Text(
          'No table of contents',
          style: TextStyle(
            fontFamily: 'Inter',
            fontSize: 13,
            color: widget.palette.mutedInk,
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
    return ListView.builder(
      padding: const EdgeInsets.symmetric(vertical: 8),
      itemCount: widget.tocEntries.length,
      itemBuilder: (context, index) {
        final entry = widget.tocEntries[index];
        final isActive = entry.id == activeId;
        final isAncestor = ancestors.contains(entry.id);
        final palette = widget.palette;
        final emphasized =
            isActive || isAncestor || entry.depth == 0;
        return Padding(
          padding: EdgeInsets.only(left: 8.0 + entry.depth * 16.0, right: 8),
          child: Semantics(
            selected: isActive,
            button: true,
            child: Material(
              key: Key('toc-row-${entry.id}'),
              color: isActive
                  ? palette.accent.withValues(alpha: 0.12)
                  : Colors.transparent,
              borderRadius: BorderRadius.circular(8),
              child: InkWell(
                key: Key('toc-${entry.id}'),
                borderRadius: BorderRadius.circular(8),
                onTap: () => widget.onSelectToc(entry),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 10,
                  ),
                  child: Text(
                    entry.title,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontFamily: 'Inter',
                      fontSize: entry.depth == 0 ? 14 : 13,
                      fontWeight: emphasized
                          ? FontWeight.w600
                          : FontWeight.w400,
                      color: isActive ? palette.accent : palette.ink,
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

  Widget _buildHighlights(BuildContext context) {
    final palette = widget.palette;
    if (widget.highlights.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Text(
            'No highlights yet. Select text on a page to highlight it.',
            textAlign: TextAlign.center,
            style: TextStyle(
              fontFamily: 'Inter',
              fontSize: 13,
              height: 1.4,
              color: palette.mutedInk,
            ),
          ),
        ),
      );
    }
    return ListView.separated(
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
          onDismissed: (_) => widget.onDeleteHighlight(highlight),
          background: Container(
            color: Theme.of(context).colorScheme.error,
            alignment: Alignment.centerRight,
            padding: const EdgeInsets.only(right: 24),
            child: Icon(
              Icons.delete_outline_rounded,
              color: Theme.of(context).colorScheme.onError,
            ),
          ),
          child: ListTile(
            key: Key('highlight-row-${highlight.id}'),
            onTap: () => widget.onSelectHighlight(highlight),
            title: Text(
              snippet,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontFamily: 'Literata',
                fontSize: 14.5,
                height: 1.35,
                color: palette.ink,
              ),
            ),
            trailing: IconButton(
              tooltip: 'Remove highlight',
              onPressed: () => widget.onDeleteHighlight(highlight),
              icon: Icon(
                Icons.delete_outline_rounded,
                size: 20,
                color: palette.mutedInk,
              ),
            ),
          ),
        );
      },
    );
  }
}
