import 'package:flutter/foundation.dart';

/// Signed-in sync account identity. Device-local binding keys on [id]; the
/// email is kept for sign-in display and the linked-account refusal message.
@immutable
class SyncUser {
  const SyncUser({required this.id, required this.email});

  final String id;
  final String email;

  @override
  bool operator ==(Object other) =>
      other is SyncUser && other.id == id && other.email == email;

  @override
  int get hashCode => Object.hash(id, email);

  @override
  String toString() => 'SyncUser($id, $email)';
}

/// Actionable, key-free sync/account error shown in the UI.
class SyncException implements Exception {
  const SyncException(this.message);

  final String message;

  @override
  String toString() => 'SyncException: $message';
}

class SyncAccountMismatchException extends SyncException {
  const SyncAccountMismatchException(super.message);
}

class SyncAuthException extends SyncException {
  const SyncAuthException(super.message);
}

/// Remote `books` row. Device-local fields (`local_pdf_path`, `cover_path`,
/// `extraction_version`, `dirty`) are intentionally absent.
@immutable
class RemoteBook {
  const RemoteBook({
    required this.id,
    required this.title,
    required this.author,
    required this.pageCount,
    required this.sourceFileName,
    required this.addedAt,
    this.lastOpenedAt,
    this.deletedAt,
    this.updatedAt,
  });

  final String id;
  final String title;
  final String author;
  final int pageCount;
  final String sourceFileName;
  final DateTime addedAt;
  final DateTime? lastOpenedAt;
  final DateTime? deletedAt;
  final DateTime? updatedAt;
}

@immutable
class RemoteReadingPosition {
  const RemoteReadingPosition({
    required this.bookId,
    required this.chapterId,
    required this.paragraphId,
    required this.charOffset,
    required this.percent,
    required this.finished,
    this.updatedAt,
  });

  final String bookId;
  final String chapterId;
  final String paragraphId;
  final int charOffset;
  final double percent;
  final bool finished;
  final DateTime? updatedAt;
}

@immutable
class RemoteHighlight {
  const RemoteHighlight({
    required this.id,
    required this.bookId,
    required this.chapterId,
    required this.paragraphId,
    required this.startOffset,
    required this.endOffset,
    required this.color,
    required this.createdAt,
    this.deletedAt,
    this.updatedAt,
  });

  final String id;
  final String bookId;
  final String chapterId;
  final String paragraphId;
  final int startOffset;
  final int endOffset;
  final String color;
  final DateTime createdAt;
  final DateTime? deletedAt;
  final DateTime? updatedAt;
}

/// Synced reader/TTS preferences. Only the reader and TTS JSON bodies cross
/// the wire; API keys live in per-device secure storage and never appear here.
@immutable
class RemoteSettings {
  const RemoteSettings({
    required this.readerJson,
    required this.ttsJson,
    this.updatedAt,
  });

  final String readerJson;
  final String ttsJson;
  final DateTime? updatedAt;
}
