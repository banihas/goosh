import 'package:material_ui/material_ui.dart';

import 'theme.dart';

/// Margin brand mark: a chalk/ink bookplate page with a vermilion voice
/// ribbon (notched bookmark end). Rendered in vector so the wordmark, welcome
/// bookplate, and app chrome share the same mark as the launcher/PWA icons.
class PageVoiceMark extends StatelessWidget {
  const PageVoiceMark({
    super.key,
    this.size = 24,
    this.ink,
    this.chalk,
    this.ribbon,
  });

  final double size;
  final Color? ink;
  final Color? chalk;
  final Color? ribbon;

  @override
  Widget build(BuildContext context) {
    final tokens = PageVoiceTokens.of(context);
    final isDark = tokens.brightness == Brightness.dark;
    return ExcludeSemantics(
      child: SizedBox(
        width: size,
        height: size,
        child: CustomPaint(
          painter: _MarkPainter(
            background: ink ?? tokens.ink,
            page: chalk ?? tokens.chalk,
            ribbon: ribbon ?? tokens.accentBright,
            outline: isDark ? tokens.chalk.withValues(alpha: 0.14) : null,
          ),
        ),
      ),
    );
  }
}

class _MarkPainter extends CustomPainter {
  const _MarkPainter({
    required this.background,
    required this.page,
    required this.ribbon,
    this.outline,
  });

  final Color background;
  final Color page;
  final Color ribbon;
  final Color? outline;

  @override
  void paint(Canvas canvas, Size size) {
    final w = size.width;
    final h = size.height;
    final radius = w * 0.2;
    final bgRect = Rect.fromLTWH(0, 0, w, h);
    final bgPaint = Paint()..color = background;
    canvas.drawRRect(
      RRect.fromRectAndRadius(bgRect, Radius.circular(radius)),
      bgPaint,
    );
    if (outline != null) {
      canvas.drawRRect(
        RRect.fromRectAndRadius(
          bgRect.deflate(0.5),
          Radius.circular(radius),
        ),
        Paint()
          ..color = outline!
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1,
      );
    }
    // Page / bookplate.
    final pageRect = Rect.fromLTRB(w * 0.25, h * 0.21, w * 0.75, h * 0.79);
    canvas.drawRect(pageRect, Paint()..color = page);
    // Voice ribbon, 3 px equivalent at small sizes, with notched end.
    final ribbonWidth = (w * 0.11).clamp(3.0, 18.0);
    final right = w * 0.665;
    final left = right - ribbonWidth;
    final path = Path()
      ..moveTo(left, h * 0.115)
      ..lineTo(right, h * 0.115)
      ..lineTo(right, h * 0.70)
      ..lineTo((left + right) / 2, h * 0.64)
      ..lineTo(left, h * 0.70)
      ..close();
    canvas.drawPath(path, Paint()..color = ribbon);
  }

  @override
  bool shouldRepaint(covariant _MarkPainter oldDelegate) {
    return oldDelegate.background != background ||
        oldDelegate.page != page ||
        oldDelegate.ribbon != ribbon ||
        oldDelegate.outline != outline;
  }
}

/// Wordmark: bookplate mark + Literata product name. Uses the current theme's
/// ink/chalk tokens so it reads on the spine, app bar, and welcome surface.
class PageVoiceWordmark extends StatelessWidget {
  const PageVoiceWordmark({super.key, this.compact = false});

  final bool compact;

  @override
  Widget build(BuildContext context) {
    final tokens = PageVoiceTokens.of(context);
    final color = Theme.of(context).brightness == Brightness.dark
        ? tokens.chalk
        : tokens.ink;
    return Semantics(
      label: 'PageVoice',
      header: true,
      excludeSemantics: true,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          PageVoiceMark(size: compact ? 26 : 30),
          SizedBox(width: compact ? 8 : 10),
          Flexible(
            child: Text(
              'PageVoice',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: PageVoiceType.displayStyle(
                size: compact ? PageVoiceType.titleLarge : PageVoiceType.titleLarge,
                weight: FontWeight.w600,
                color: color,
                letterSpacing: -0.2,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
