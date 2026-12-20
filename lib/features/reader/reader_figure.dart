import 'dart:math' as math;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/data_providers.dart';
import '../../ui/theme.dart';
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
  });

  final FlowFigure figure;
  final double height;
  final double spacingBefore;
  final ReaderPalette palette;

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
    return Padding(
      padding: EdgeInsets.only(top: spacingBefore),
      child: Semantics(
        label: figure.label,
        image: true,
        container: true,
        child: SizedBox(
          height: reservedHeight,
          width: double.infinity,
          child: content,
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
