import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pdfrx/pdfrx.dart';

import '../../config/platform_info.dart';
import '../../data/data_providers.dart';
import '../../data/pdf_source.dart';
import '../../ui/theme.dart';

typedef OriginalPageContentBuilder = Widget Function(
  BuildContext context,
  String bookId,
  int targetPage,
  ReaderPalette palette,
);

/// Original-page content: a swipeable [PdfViewer] that jumps to [targetPage]
/// whenever the current paragraph/narration source page changes. Loads from a
/// file on Android or in-memory bytes on web.
class DefaultOriginalPageContent extends StatefulWidget {
  const DefaultOriginalPageContent({
    super.key,
    required this.source,
    required this.targetPage,
    required this.palette,
  });

  final PickedPdfFile source;
  final int targetPage;
  final ReaderPalette palette;

  @override
  State<DefaultOriginalPageContent> createState() =>
      _DefaultOriginalPageContentState();
}

class _DefaultOriginalPageContentState
    extends State<DefaultOriginalPageContent> {
  final PdfViewerController _controller = PdfViewerController();

  @override
  void didUpdateWidget(covariant DefaultOriginalPageContent oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.targetPage != widget.targetPage ||
        oldWidget.source != widget.source) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        final controller = _controller;
        if (controller.pageNumber != widget.targetPage) {
          controller.goToPage(pageNumber: widget.targetPage);
        }
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final source = widget.source;
    final params = PdfViewerParams(backgroundColor: widget.palette.surface);
    if (!isWebTarget && source.path != null) {
      return PdfViewer.file(
        source.path!,
        controller: _controller,
        initialPageNumber: widget.targetPage,
        params: params,
      );
    }
    final bytes = source.bytes;
    if (bytes == null) {
      return Center(
        child: Text(
          'Original page is unavailable on this device.',
          style: PageVoiceType.ui(
            size: PageVoiceType.label,
            color: widget.palette.mutedInk,
          ),
        ),
      );
    }
    return PdfViewer.data(
      bytes,
      sourceName: source.name,
      controller: _controller,
      initialPageNumber: widget.targetPage,
      params: params,
    );
  }
}

class _DefaultOriginalPageLoader extends ConsumerWidget {
  const _DefaultOriginalPageLoader({
    required this.bookId,
    required this.targetPage,
    required this.palette,
  });

  final String bookId;
  final int targetPage;
  final ReaderPalette palette;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(pdfSourceForBookProvider(bookId));
    return async.when(
      loading: () => Semantics(
        label: 'Loading original page',
        child: Center(
          child: Container(
            width: 180,
            height: 260,
            decoration: BoxDecoration(
              color: palette.surface,
              borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
              border: Border.all(color: palette.mutedInk),
            ),
          ),
        ),
      ),
      error: (_, _) => Center(
        child: Text(
          'Original page is unavailable on this device.',
          style: PageVoiceType.ui(
            size: PageVoiceType.label,
            color: palette.mutedInk,
          ),
        ),
      ),
      data: (source) {
        if (source == null) {
          return Center(
            child: Text(
              'Original page is unavailable on this device.',
              style: PageVoiceType.ui(
                size: PageVoiceType.label,
                color: palette.mutedInk,
              ),
            ),
          );
        }
        return DefaultOriginalPageContent(
          source: source,
          targetPage: targetPage,
          palette: palette,
        );
      },
    );
  }
}

Widget _defaultBuilder(
  BuildContext context,
  String bookId,
  int targetPage,
  ReaderPalette palette,
) {
  return _DefaultOriginalPageLoader(
    bookId: bookId,
    targetPage: targetPage,
    palette: palette,
  );
}

/// Overridable in widget tests so original-page layout can be verified without
/// loading native PDFium or browser WASM PDFium.
final originalPageContentBuilderProvider = Provider<OriginalPageContentBuilder>(
  (ref) => _defaultBuilder,
);

/// Original-page companion pane. On wide browser viewports it sits in a 45%
/// split beside the reflowed view; on narrow browsers and Android it replaces
/// the reading pane and shows a `Reading view` button.
class OriginalPagePane extends ConsumerWidget {
  const OriginalPagePane({
    super.key,
    required this.bookId,
    required this.targetPage,
    required this.palette,
    this.showReadingViewButton = false,
    this.onReadingView,
  });

  final String bookId;
  final int targetPage;
  final ReaderPalette palette;
  final bool showReadingViewButton;
  final VoidCallback? onReadingView;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final builder = ref.watch(originalPageContentBuilderProvider);
    return Stack(
      fit: StackFit.expand,
      children: [
        ColoredBox(
          color: palette.surface,
          child: builder(context, bookId, targetPage, palette),
        ),
        if (showReadingViewButton)
          PositionedDirectional(
            top: 12,
            end: 12,
            child: FilledButton.tonalIcon(
              key: const Key('reading-view-button'),
              onPressed: onReadingView,
              icon: const Icon(Icons.auto_stories_rounded, size: 18),
              label: const Text('Reading view'),
            ),
          ),
      ],
    );
  }
}
