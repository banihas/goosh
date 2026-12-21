import 'package:flutter/foundation.dart';

/// Per-book narration cache footprint for Settings → Speech cache management.
@immutable
class TtsCacheBookUsage {
  const TtsCacheBookUsage({
    required this.bookId,
    required this.bookTitle,
    required this.bytes,
    required this.clipCount,
  });

  final String bookId;
  final String bookTitle;
  final int bytes;
  final int clipCount;

  @override
  bool operator ==(Object other) =>
      other is TtsCacheBookUsage &&
      other.bookId == bookId &&
      other.bookTitle == bookTitle &&
      other.bytes == bytes &&
      other.clipCount == clipCount;

  @override
  int get hashCode => Object.hash(bookId, bookTitle, bytes, clipCount);
}
