import 'dart:math' as math;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/data_providers.dart';
import '../../data/database.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'image_highlight_dialog.dart';
import 'pagination/paginator.dart';

/// Inline figure rendered inside reflowed chapters. Its box height is the exact
/// height measured by pagination; the image itself preserves its intrinsic
/// aspect ratio and loads lazily from the device-local store. Missing/failed
/// images degrade to a small non-crashing placeholder.
class ReaderFigureBlock extends ConsumerWidget {
  const ReaderFigureBlock({
    super.key,
    required this.figure,
    required this.height,
    required this.spacingBefore,
    required this.palette,
    this.imageHighlights = const [],
    this.onHighlightFigure,
    this.onDeleteImageHighlight,
  });

  final FlowFigure figure;
  final double height;
  final double spacingBefore;
  final ReaderPalette palette;
  final List<ImageHighlight> imageHighlights;
  final VoidCallback? onHighlightFigure;
  final ValueChanged<ImageHighlight>? onDeleteImageHighlight;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final imagePath = figure.imagePath;
    final bytes = imagePath == null
        ? null
        : ref.watch(figureImageBytesProvider(imagePath));
    final aspect = figure.aspectRatio > 0 ? figure.aspectRatio : 1.0;
    final reservedHeight = math.max(40.0, height);
    Widget content;
    if (imagePath == null || bytes == null) {
      content = _placeholder('figure-placeholder-${figure.id}');
    } else {
      content = bytes.when(
        loading: () => _placeholder('figure-placeholder-${figure.id}'),
        error: (_, _) => _placeholder('figure-placeholder-${figure.id}'),
        data: (data) {
          if (data == null || data.isEmpty) {
            return _placeholder('figure-placeholder-${figure.id}');
          }
          return Center(
            child: ConstrainedBox(
              constraints: BoxConstraints(maxHeight: reservedHeight),
              child: AspectRatio(
                aspectRatio: aspect,
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(10),
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      color: palette.surface,
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: palette.divider),
                    ),
                    child: ExcludeSemantics(
                      child: Image.memory(
                        data,
                        key: Key('figure-image-${figure.id}'),
                        fit: BoxFit.contain,
                        semanticLabel: figure.label,
                        gaplessPlayback: true,
                        errorBuilder: (context, error, stackTrace) =>
                            _placeholder('figure-placeholder-${figure.id}'),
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
    final highlight = imageHighlights.isEmpty ? null : imageHighlights.first;
    return Padding(
      padding: EdgeInsets.only(top: spacingBefore),
      child: SizedBox(
        height: reservedHeight,
        width: double.infinity,
        child: Stack(
          clipBehavior: Clip.none,
          fit: StackFit.expand,
          children: [
            Semantics(
              label: figure.label,
              image: true,
              container: true,
              child: content,
            ),
            if (highlight != null)
              ImageHighlightOverlay(
                key: Key('figure-highlight-overlay-${figure.id}'),
                rect: Rect.fromLTWH(
                  highlight.left,
                  highlight.top,
                  highlight.width,
                  highlight.height,
                ),
                color: palette.accent,
                onColor: palette.onAccent,
              ),
            if (onHighlightFigure != null && highlight == null)
              PositionedDirectional(
                top: 6,
                end: 6,
                child: PageVoiceFocusRing(
                  color: palette.accent,
                  borderRadius: PageVoiceRadii.pill,
                  child: Material(
                    color: palette.surface,
                    borderRadius: BorderRadius.circular(PageVoiceRadii.pill),
                    child: InkWell(
                      key: Key('figure-highlight-${figure.id}'),
                      borderRadius: BorderRadius.circular(PageVoiceRadii.pill),
                      onTap: onHighlightFigure,
                      child: ConstrainedBox(
                        constraints: BoxConstraints(
                          minHeight: PageVoiceTargets.min(context),
                        ),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 12),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(
                                Icons.highlight_alt_rounded,
                                size: 18,
                                color: palette.accent,
                              ),
                              const SizedBox(width: PageVoiceSpace.sm),
                              Text(
                                'Highlight figure',
                                style: PageVoiceType.ui(
                                  size: PageVoiceType.label,
                                  weight: FontWeight.w600,
                                  color: palette.ink,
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
            if (highlight != null && onDeleteImageHighlight != null)
              PositionedDirectional(
                top: 6,
                end: 6,
                child: PageVoiceFocusRing(
                  color: palette.accent,
                  borderRadius: PageVoiceRadii.pill,
                  child: Material(
                    color: palette.surface,
                    shape: const CircleBorder(),
                    child: IconButton(
                      key: Key('figure-unhighlight-${figure.id}'),
                      tooltip: 'Remove image highlight',
                      onPressed: () => onDeleteImageHighlight!(highlight),
                      icon: Icon(
                        Icons.highlight_off_rounded,
                        size: 20,
                        color: palette.accent,
                      ),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _placeholder(String key) {
    return Center(
      child: Container(
        key: Key(key),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        decoration: BoxDecoration(
          color: palette.surface,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: palette.divider),
        ),
        child: Icon(
          Icons.image_outlined,
          size: 22,
          color: palette.mutedInk,
        ),
      ),
    );
  }
}
