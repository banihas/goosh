import 'package:flutter/foundation.dart';

/// Best-available local storage footprint across the SQLite database and
/// device-local blobs. Every value is a local estimate and never leaves the
/// device.
@immutable
class StorageSummary {
  const StorageSummary({
    required this.booksCount,
    required this.localBooksCount,
    required this.dbBytes,
    required this.booksBytes,
    required this.coversBytes,
    required this.figuresBytes,
    required this.ttsBytes,
    required this.ttsEntries,
    required this.thumbnailsBytes,
  });

  static const empty = StorageSummary(
    booksCount: 0,
    localBooksCount: 0,
    dbBytes: 0,
    booksBytes: 0,
    coversBytes: 0,
    figuresBytes: 0,
    ttsBytes: 0,
    ttsEntries: 0,
    thumbnailsBytes: 0,
  );

  /// Active (non-deleted) books in the library.
  final int booksCount;

  /// Books whose PDF bytes are present on this device.
  final int localBooksCount;
  final int dbBytes;

  /// Stored PDF bytes.
  final int booksBytes;
  final int coversBytes;
  final int figuresBytes;

  /// Cached narration audio/alignment bytes and entry count.
  final int ttsBytes;
  final int ttsEntries;
  final int thumbnailsBytes;

  int get totalBytes =>
      dbBytes +
      booksBytes +
      coversBytes +
      figuresBytes +
      ttsBytes +
      thumbnailsBytes;

  StorageSummary copyWith({
    int? booksCount,
    int? localBooksCount,
    int? dbBytes,
    int? booksBytes,
    int? coversBytes,
    int? figuresBytes,
    int? ttsBytes,
    int? ttsEntries,
    int? thumbnailsBytes,
  }) {
    return StorageSummary(
      booksCount: booksCount ?? this.booksCount,
      localBooksCount: localBooksCount ?? this.localBooksCount,
      dbBytes: dbBytes ?? this.dbBytes,
      booksBytes: booksBytes ?? this.booksBytes,
      coversBytes: coversBytes ?? this.coversBytes,
      figuresBytes: figuresBytes ?? this.figuresBytes,
      ttsBytes: ttsBytes ?? this.ttsBytes,
      ttsEntries: ttsEntries ?? this.ttsEntries,
      thumbnailsBytes: thumbnailsBytes ?? this.thumbnailsBytes,
    );
  }
}

/// Human-readable byte size used across Settings storage summaries.
String formatStorageBytes(int bytes) {
  if (bytes < 1024) return '$bytes B';
  final kb = bytes / 1024;
  if (kb < 1024) return '${kb.toStringAsFixed(1)} KB';
  final mb = kb / 1024;
  if (mb < 1024) return '${mb.toStringAsFixed(2)} MB';
  return '${(mb / 1024).toStringAsFixed(2)} GB';
}
