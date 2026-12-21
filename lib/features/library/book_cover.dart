import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/data_providers.dart';
import '../../ui/theme.dart';

/// 2:3 cover with soft rounded corners and a subtle shadow. Loads rendered
/// page-1 cover bytes from the device-local store when available, otherwise
/// falls back to a deterministic typographic [BookplateCover].
class BookCover extends ConsumerWidget {
  const BookCover({
    super.key,
    required this.bookId,
    required this.title,
    this.author = '',
    this.borderRadius = PageVoiceRadii.sm,
  });

  final String bookId;
  final String title;
  final String author;
  final double borderRadius;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final bytes = ref.watch(bookCoverBytesProvider(bookId)).value;
    final placeholder = BookplateCover(
      bookId: bookId,
      title: title,
      author: author,
    );
    Widget image = placeholder;
    if (bytes != null && bytes.isNotEmpty) {
      image = Image.memory(
        bytes,
        fit: BoxFit.cover,
        gaplessPlayback: true,
        errorBuilder: (_, _, _) => placeholder,
      );
    }

    return ExcludeSemantics(
      child: DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(borderRadius),
          boxShadow: [
            BoxShadow(
              color: theme.colorScheme.shadow.withValues(
                alpha: theme.brightness == Brightness.dark ? 0.32 : 0.12,
              ),
              blurRadius: 10,
              offset: const Offset(0, 3),
            ),
          ],
        ),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(borderRadius),
          child: AspectRatio(aspectRatio: 2 / 3, child: image),
        ),
      ),
    );
  }
}

/// Deterministic typographic bookplate used when a book has no rendered cover.
/// Seeded by [bookId] into one of two readable palettes (chalk or ink) and
/// composed from a monogram + title + author, with the Margin voice ribbon on
/// the outer edge (end-side, RTL-ready).
class BookplateCover extends StatelessWidget {
  const BookplateCover({
    super.key,
    required this.bookId,
    required this.title,
    this.author = '',
  });

  final String bookId;
  final String title;
  final String author;

  static String _monogram(String title) {
    final words = title
        .trim()
        .split(RegExp(r'\s+'))
        .where((w) => w.isNotEmpty)
        .map((w) => w.replaceAll(RegExp(r'[^A-Za-z0-9]'), ''))
        .where((w) => w.isNotEmpty)
        .toList(growable: false);
    if (words.isEmpty) return 'PV';
    if (words.length == 1) {
      final word = words.first;
      return word.substring(0, word.length >= 2 ? 2 : 1).toUpperCase();
    }
    return (words[0][0] + words[1][0]).toUpperCase();
  }

  @override
  Widget build(BuildContext context) {
    final palette = PageVoiceBookplates.forBook(bookId);
    final seed = PageVoiceBookplates.seedFor(bookId);
    final cleanTitle = title.trim().isEmpty ? 'Untitled' : title.trim();
    final cleanAuthor = author.trim();
    final monogram = _monogram(cleanTitle);
    // Small deterministic variation so plates feel like a set, not a clone.
    final ruleWidth = 0.18 + ((seed >> 8) & 0x03) * 0.03;

    return ExcludeSemantics(
      child: LayoutBuilder(
        builder: (context, constraints) {
          final w = constraints.maxWidth;
          final pad = w * 0.14;
          final titleSize = (w * 0.086).clamp(12.0, 17.0).toDouble();
          final authorSize = (w * 0.07).clamp(12.0, 13.0).toDouble();
          final monoSize = (w * 0.32).clamp(22.0, 46.0).toDouble();
          final ribbonWidth = (w * 0.075).clamp(3.0, 12.0).toDouble();
          final ribbonHeight = w * 0.5;
          final innerWidth = (w - pad * 2).clamp(1.0, w).toDouble();
          return DecoratedBox(
            decoration: BoxDecoration(color: palette.background),
            child: Stack(
              fit: StackFit.expand,
              children: [
                PositionedDirectional(
                  end: w * 0.10,
                  top: 0,
                  child: CustomPaint(
                    size: Size(ribbonWidth, ribbonHeight),
                    painter: _BookplateRibbonPainter(palette.ribbon),
                  ),
                ),
                Padding(
                  padding: EdgeInsets.all(pad),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        monogram,
                        textScaler: TextScaler.noScaling,
                        maxLines: 1,
                        style: PageVoiceType.displayStyle(
                          size: monoSize,
                          weight: FontWeight.w600,
                          color: palette.ink,
                          height: 1.0,
                          letterSpacing: -0.5,
                        ),
                      ),
                      const Spacer(),
                      Container(
                        width: innerWidth * ruleWidth,
                        height: 2.5,
                        color: palette.accent,
                      ),
                      SizedBox(height: w * 0.045),
                      Text(
                        cleanTitle,
                        textScaler: TextScaler.noScaling,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: PageVoiceType.displayStyle(
                          size: titleSize,
                          weight: FontWeight.w500,
                          color: palette.ink,
                          height: 1.18,
                        ),
                      ),
                      SizedBox(height: w * 0.035),
                      Text(
                        cleanAuthor.isEmpty ? 'Goosh' : cleanAuthor,
                        textScaler: TextScaler.noScaling,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: PageVoiceType.ui(
                          size: authorSize,
                          weight: FontWeight.w500,
                          color: palette.ink,
                          height: 1.2,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );
  }
}

class _BookplateRibbonPainter extends CustomPainter {
  const _BookplateRibbonPainter(this.color);

  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final path = Path()
      ..moveTo(0, 0)
      ..lineTo(size.width, 0)
      ..lineTo(size.width, size.height)
      ..lineTo(size.width / 2, size.height * 0.86)
      ..lineTo(0, size.height)
      ..close();
    canvas.drawPath(path, Paint()..color = color);
  }

  @override
  bool shouldRepaint(covariant _BookplateRibbonPainter oldDelegate) =>
      oldDelegate.color != color;
}
