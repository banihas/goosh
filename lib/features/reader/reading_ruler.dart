import 'package:flutter/foundation.dart' show ValueListenable;
import 'package:material_ui/material_ui.dart';

import '../../config/platform_info.dart';
import '../../ui/theme.dart';

/// Opt-in reading ruler / line-focus aid.
///
/// On web the translucent focus band follows the pointer; on touch platforms a
/// tap or drag positions it (a robust line-focus alternative). The band is
/// painted behind an [IgnorePointer] layer with contrast-safe tokens so text
/// stays fully legible and selection/page turns are untouched. No decorative
/// motion is used, so Reduce Motion needs no extra branch.
class ReadingRulerHost extends StatefulWidget {
  const ReadingRulerHost({
    super.key,
    required this.palette,
    required this.lineHeightPx,
    required this.child,
  });

  final ReaderPalette palette;
  final double lineHeightPx;
  final Widget child;

  @override
  State<ReadingRulerHost> createState() => _ReadingRulerHostState();
}

class _ReadingRulerHostState extends State<ReadingRulerHost> {
  final ValueNotifier<Offset?> _pointer = ValueNotifier<Offset?>(null);

  @override
  void dispose() {
    _pointer.dispose();
    super.dispose();
  }

  void _update(Offset local) {
    _pointer.value = local;
  }

  @override
  Widget build(BuildContext context) {
    final bandHeight = (widget.lineHeightPx * 1.35).clamp(28.0, 96.0);
    final webPointer = isWebTarget;
    return MouseRegion(
      opaque: false,
      onHover: webPointer ? (event) => _update(event.localPosition) : null,
      child: Listener(
        behavior: HitTestBehavior.translucent,
        onPointerDown: webPointer
            ? null
            : (event) => _update(event.localPosition),
        onPointerMove: webPointer
            ? null
            : (event) => _update(event.localPosition),
        child: Stack(
          fit: StackFit.expand,
          children: [
            widget.child,
            Positioned.fill(
              child: IgnorePointer(
                child: Semantics(
                  label: 'Reading ruler line focus',
                  child: CustomPaint(
                    key: const Key('reading-ruler-band'),
                    painter: _ReadingRulerPainter(
                      pointer: _pointer,
                      bandHeight: bandHeight,
                      fill: widget.palette.accent.withValues(alpha: 0.10),
                      border: widget.palette.accent.withValues(alpha: 0.48),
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
}

class _ReadingRulerPainter extends CustomPainter {
  _ReadingRulerPainter({
    required this.pointer,
    required this.bandHeight,
    required this.fill,
    required this.border,
  }) : super(repaint: pointer);

  final ValueListenable<Offset?> pointer;
  final double bandHeight;
  final Color fill;
  final Color border;

  @override
  void paint(Canvas canvas, Size size) {
    if (size.width <= 0 || size.height <= 0) return;
    final y = pointer.value?.dy ?? size.height / 2;
    final top = (y - bandHeight / 2).clamp(0.0, size.height);
    final bottom = (y + bandHeight / 2).clamp(0.0, size.height);
    if (bottom <= top) return;
    final rect = Rect.fromLTRB(0, top, size.width, bottom);
    canvas.drawRect(rect, Paint()..color = fill);
    final linePaint = Paint()
      ..color = border
      ..strokeWidth = 1;
    canvas.drawLine(Offset(0, top), Offset(size.width, top), linePaint);
    canvas.drawLine(Offset(0, bottom), Offset(size.width, bottom), linePaint);
  }

  @override
  bool shouldRepaint(covariant _ReadingRulerPainter oldDelegate) {
    return oldDelegate.bandHeight != bandHeight ||
        oldDelegate.fill != fill ||
        oldDelegate.border != border ||
        oldDelegate.pointer != pointer;
  }
}
