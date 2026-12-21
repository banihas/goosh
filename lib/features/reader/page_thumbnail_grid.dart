import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/database.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'page_thumbnail_provider.dart';

/// Lazy page-thumbnail grid used by Contents > Pages and the original-page page
/// picker. Thumbnails are generated locally, cached in the device blob store,
/// and rendered with accessible labels, selection state, and keyboard/tap
/// navigation. Books with many pages only build/generate visible tiles.
class PageThumbnailGrid extends ConsumerWidget {
  const PageThumbnailGrid({
    super.key,
    required this.bookId,
    required this.pageCount,
    required this.selectedPage,
    required this.palette,
    required this.onSelectPage,
    this.imageHighlights = const [],
  });

  final String bookId;
  final int pageCount;
  final int selectedPage;
  final ReaderPalette palette;
  final ValueChanged<int> onSelectPage;
  final List<ImageHighlight> imageHighlights;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scale = MediaQuery.textScalerOf(context).scale(1.0);
    final aspect = 0.60 - (scale > 1 ? (scale - 1) * 0.16 : 0);
    return GridView.builder(
      key: const Key('page-thumbnail-grid'),
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 20),
      gridDelegate: SliverGridDelegateWithMaxCrossAxisExtent(
        maxCrossAxisExtent: 132,
        mainAxisSpacing: 12,
        crossAxisSpacing: 12,
        childAspectRatio: aspect.clamp(0.34, 0.60),
      ),
      itemCount: pageCount,
      itemBuilder: (context, index) {
        final page = index + 1;
        final pageHighlights = imageHighlights
            .where(
              (highlight) =>
                  highlight.targetKind == 'page' &&
                  highlight.pageNumber == page,
            )
            .toList(growable: false);
        return _PageThumbnailTile(
          bookId: bookId,
          page: page,
          selected: page == selectedPage,
          palette: palette,
          highlights: pageHighlights,
          onTap: () => onSelectPage(page),
        );
      },
    );
  }
}

class _PageThumbnailTile extends ConsumerWidget {
  const _PageThumbnailTile({
    required this.bookId,
    required this.page,
    required this.selected,
    required this.palette,
    required this.highlights,
    required this.onTap,
  });

  final String bookId;
  final int page;
  final bool selected;
  final ReaderPalette palette;
  final List<ImageHighlight> highlights;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(
      pageThumbnailProvider((bookId: bookId, page: page)),
    );
    final bytes = async.value;
    final highlightLabel = highlights.isEmpty
        ? ''
        : ', ${highlights.length} image '
              '${highlights.length == 1 ? 'highlight' : 'highlights'}';
    final label = 'Page $page$highlightLabel${selected ? ', current page' : ''}';
    return MergeSemantics(
      child: Semantics(
        button: true,
        selected: selected,
        label: label,
        onTap: onTap,
        child: PageVoiceFocusRing(
          color: palette.accent,
          borderRadius: PageVoiceRadii.sm,
          child: Material(
            color: selected
                ? palette.accent.withValues(alpha: 0.12)
                : palette.surface,
            borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              key: Key('page-thumb-$page'),
              excludeFromSemantics: true,
              borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
              onTap: onTap,
              child: ExcludeSemantics(
                child: Padding(
                  padding: const EdgeInsets.all(4),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Expanded(
                        child: Center(
                          child: AspectRatio(
                            aspectRatio: 2 / 3,
                            child: Container(
                              decoration: BoxDecoration(
                                color: palette.background,
                                borderRadius: BorderRadius.circular(6),
                                border: Border.all(
                                  color: selected
                                      ? palette.accent
                                      : palette.divider,
                                  width: selected ? 2.5 : 1,
                                ),
                              ),
                              clipBehavior: Clip.antiAlias,
                              child: LayoutBuilder(
                                builder: (context, constraints) {
                                  return Stack(
                                    fit: StackFit.expand,
                                    children: [
                                      _thumbnail(bytes, async.isLoading),
                                      for (final highlight in highlights)
                                        Positioned(
                                          left: highlight.left *
                                              constraints.maxWidth,
                                          top: highlight.top *
                                              constraints.maxHeight,
                                          width: highlight.width *
                                              constraints.maxWidth,
                                          height: highlight.height *
                                              constraints.maxHeight,
                                          child: DecoratedBox(
                                            decoration: BoxDecoration(
                                              color: palette.accent.withValues(
                                                alpha: 0.14,
                                              ),
                                              border: Border.all(
                                                color: palette.accent,
                                                width: 2,
                                              ),
                                            ),
                                          ),
                                        ),
                                      if (selected)
                                        PositionedDirectional(
                                          top: 2,
                                          end: 2,
                                          child: Container(
                                            decoration: BoxDecoration(
                                              color: palette.surface,
                                              shape: BoxShape.circle,
                                            ),
                                            child: Icon(
                                              Icons.check_circle_rounded,
                                              size: 16,
                                              color: palette.accent,
                                            ),
                                          ),
                                        ),
                                    ],
                                  );
                                },
                              ),
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        'Page $page',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        textAlign: TextAlign.center,
                        style: PageVoiceType.ui(
                          size: PageVoiceType.labelSmall,
                          weight: selected ? FontWeight.w600 : FontWeight.w500,
                          color: selected ? palette.accent : palette.ink,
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
    );
  }

  Widget _thumbnail(Uint8List? bytes, bool loading) {
    if (bytes != null && bytes.isNotEmpty) {
      return Image.memory(
        bytes,
        fit: BoxFit.cover,
        gaplessPlayback: true,
        errorBuilder: (_, _, _) => _placeholder(loading: false),
      );
    }
    return _placeholder(loading: loading);
  }

    Widget _placeholder({required bool loading}) {
      return Container(
        alignment: Alignment.center,
        color: palette.background,
        child: Icon(
          loading
              ? Icons.hourglass_empty_rounded
              : Icons.picture_as_pdf_outlined,
          size: 20,
          color: palette.mutedInk,
        ),
      );
    }
}
