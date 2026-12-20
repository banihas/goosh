import 'package:material_ui/material_ui.dart';

import '../../data/database.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';

/// Combined Contents / Highlights "contents leaf": a paper panel with a
/// consistent top rule and an active notch (shape + weight + tint, never color
/// alone). Wide browser shows it docked or as an overlay; narrow layouts open
/// it as a modal sheet or a focus-trapped drawer.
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
            padding: const EdgeInsets.fromLTRB(20, 14, 8, 6),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    'Contents',
                    style: PageVoiceType.displayStyle(
                      size: PageVoiceType.titleLarge,
                      weight: FontWeight.w600,
                      color: palette.ink,
                    ),
                  ),
                ),
                if (widget.onClose != null)
                  IconButton(
                    key: const Key('contents-close-button'),
                    tooltip: 'Close contents',
                    onPressed: widget.onClose,
                    icon: Icon(Icons.close_rounded, color: palette.ink),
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
              onSelected: (selection) => setState(() => _segment = selection),
              options: const [
                PageVoiceSegmentOption(value: 0, label: 'Contents'),
                PageVoiceSegmentOption(value: 1, label: 'Highlights'),
              ],
            ),
          ),
          Container(height: 1, color: palette.divider),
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
          child: Semantics(
            selected: isActive,
            button: true,
            label: entry.title,
            onTap: () => widget.onSelectToc(entry),
            excludeSemantics: true,
            child: Material(
              key: Key('toc-row-${entry.id}'),
              color: isActive
                  ? palette.accent.withValues(alpha: 0.12)
                  : Colors.transparent,
              borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
              child: InkWell(
                key: Key('toc-${entry.id}'),
                borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
                onTap: () => widget.onSelectToc(entry),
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
        );
      },
    );
  }

  Color bidiColor(bool isActive, ReaderPalette palette) =>
      isActive ? palette.accent : palette.ink;

  Widget _buildHighlights(BuildContext context) {
    final palette = widget.palette;
    if (widget.highlights.isEmpty) {
      return Center(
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
            alignment: AlignmentDirectional.centerEnd,
            padding: const EdgeInsetsDirectional.only(end: 24),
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
              style: PageVoiceType.displayStyle(
                size: PageVoiceType.bodyLarge,
                weight: FontWeight.w400,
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
