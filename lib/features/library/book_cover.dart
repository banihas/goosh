import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/data_providers.dart';

/// 2:3 cover image with soft rounded corners and a subtle shadow. Loads cover
/// bytes from the device-local store (file on Android, IndexedDB on web) and
/// falls back to a neutral gradient tile when no rendered cover is available.
class BookCover extends ConsumerWidget {
  const BookCover({
    super.key,
    required this.bookId,
    required this.title,
    this.borderRadius = 8,
  });

  final String bookId;
  final String title;
  final double borderRadius;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final bytes = ref.watch(bookCoverBytesProvider(bookId)).value;
    final isDark = theme.brightness == Brightness.dark;
    final gradientColors = isDark
        ? const [Color(0xFF2A2D33), Color(0xFF1B1D21)]
        : const [Color(0xFFE9E3D8), Color(0xFFD2C7B5)];
    final placeholder = DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: gradientColors,
        ),
      ),
      child: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              Icons.menu_book_rounded,
              size: 28,
              color: isDark
                  ? const Color(0xFF8A8E96)
                  : const Color(0xFF9A8E79),
            ),
            if (title.trim().isNotEmpty) ...[
              const SizedBox(height: 8),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 10),
                child: Text(
                  title.trim().characters.first.toUpperCase(),
                  style: TextStyle(
                    fontFamily: 'Literata',
                    fontSize: 20,
                    fontWeight: FontWeight.w600,
                    color: isDark
                        ? const Color(0xFFB7BABF)
                        : const Color(0xFF7A6D57),
                  ),
                ),
              ),
            ],
          ],
        ),
      ),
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

    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(borderRadius),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: isDark ? 0.35 : 0.12),
            blurRadius: 12,
            offset: const Offset(0, 4),
          ),
        ],
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(borderRadius),
        child: AspectRatio(aspectRatio: 2 / 3, child: image),
      ),
    );
  }
}
