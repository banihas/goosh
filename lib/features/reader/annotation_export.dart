import 'dart:convert';

import 'package:flutter/foundation.dart';

enum AnnotationExportFormat {
  markdown('Markdown', 'md', 'text/markdown'),
  json('JSON', 'json', 'application/json');

  const AnnotationExportFormat(this.label, this.extension, this.mimeType);
  final String label;
  final String extension;
  final String mimeType;
}

@immutable
class ExportHighlight {
  const ExportHighlight({
    required this.id,
    required this.chapterTitle,
    required this.paragraphId,
    required this.startOffset,
    required this.endOffset,
    required this.text,
    required this.createdAt,
  });

  final String id;
  final String chapterTitle;
  final String paragraphId;
  final int startOffset;
  final int endOffset;
  final String text;
  final DateTime createdAt;

  Map<String, dynamic> toJson() => {
    'id': id,
    'chapter': chapterTitle,
    'paragraphId': paragraphId,
    'startOffset': startOffset,
    'endOffset': endOffset,
    'text': text,
    'createdAt': createdAt.toUtc().toIso8601String(),
  };
}

@immutable
class ExportNote {
  const ExportNote({
    required this.id,
    required this.chapterTitle,
    required this.paragraphId,
    required this.startOffset,
    required this.endOffset,
    required this.context,
    required this.text,
    required this.createdAt,
    required this.updatedAt,
  });

  final String id;
  final String chapterTitle;
  final String paragraphId;
  final int startOffset;
  final int endOffset;
  final String context;
  final String text;
  final DateTime createdAt;
  final DateTime updatedAt;

  Map<String, dynamic> toJson() => {
    'id': id,
    'chapter': chapterTitle,
    'paragraphId': paragraphId,
    'startOffset': startOffset,
    'endOffset': endOffset,
    'context': context,
    'text': text,
    'createdAt': createdAt.toUtc().toIso8601String(),
    'updatedAt': updatedAt.toUtc().toIso8601String(),
  };
}

@immutable
class ExportBookmark {
  const ExportBookmark({
    required this.id,
    required this.chapterTitle,
    required this.paragraphId,
    required this.charOffset,
    required this.snippet,
    required this.createdAt,
  });

  final String id;
  final String chapterTitle;
  final String paragraphId;
  final int charOffset;
  final String snippet;
  final DateTime createdAt;

  Map<String, dynamic> toJson() => {
    'id': id,
    'chapter': chapterTitle,
    'paragraphId': paragraphId,
    'charOffset': charOffset,
    'snippet': snippet,
    'createdAt': createdAt.toUtc().toIso8601String(),
  };
}

@immutable
class ExportPosition {
  const ExportPosition({
    required this.chapterTitle,
    required this.paragraphId,
    required this.charOffset,
    required this.percent,
    this.finished = false,
  });

  final String chapterTitle;
  final String paragraphId;
  final int charOffset;
  final double percent;
  final bool finished;

  Map<String, dynamic> toJson() => {
    'chapter': chapterTitle,
    'paragraphId': paragraphId,
    'charOffset': charOffset,
    'percent': double.parse(percent.toStringAsFixed(4)),
    if (finished) 'finished': true,
  };
}

@immutable
class AnnotationExportData {
  const AnnotationExportData({
    required this.bookTitle,
    required this.bookAuthor,
    required this.exportedAt,
    this.highlights = const [],
    this.notes = const [],
    this.bookmarks = const [],
    this.readingPosition,
    this.listeningPosition,
  });

  final String bookTitle;
  final String bookAuthor;
  final DateTime exportedAt;
  final List<ExportHighlight> highlights;
  final List<ExportNote> notes;
  final List<ExportBookmark> bookmarks;
  final ExportPosition? readingPosition;
  final ExportPosition? listeningPosition;
}

/// Escapes raw HTML and Markdown inline syntax so user content cannot inject
/// markup or break document structure.
String escapeMarkdownInline(String input, {bool singleLine = false}) {
  var text = input;
  if (singleLine) {
    text = text.replaceAll(RegExp(r'\s+'), ' ').trim();
  }
  text = text.replaceAll('\\', r'\\');
  text = text.replaceAll('&', '&amp;');
  text = text.replaceAll('<', '&lt;');
  text = text.replaceAll('>', '&gt;');
  const specials = ['`', '*', '_', '[', ']', '#', '|'];
  for (final char in specials) {
    text = text.replaceAll(char, '\\$char');
  }
  return text;
}

/// Escapes multi-line Markdown body content while preserving paragraph breaks
/// and neutralizing line-leading list/quote markers.
String escapeMarkdownBody(String input) {
  final normalized = input.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  final lines = normalized.split('\n');
  return [
    for (final line in lines)
      escapeMarkdownInline(line).replaceFirstMapped(
        RegExp(r'^(\s*)([-+]|\d+[.)])(\s)'),
        (match) => '${match[1]}\\${match[2]}${match[3]}',
      ),
  ].join('\n');
}

/// Safe file stem derived from a book title.
String exportFileBaseName(String title) {
  final cleaned = title
      .trim()
      .toLowerCase()
      .replaceAll(RegExp(r'[^a-z0-9]+'), '-')
      .replaceAll(RegExp(r'^-+|-+$'), '');
  return cleaned.isEmpty ? 'goosh-annotations' : cleaned;
}

/// Serializes annotations as Markdown. Selection flags let the caller choose
/// which sections to include.
String buildAnnotationMarkdown(
  AnnotationExportData data, {
  bool includeHighlights = true,
  bool includeNotes = true,
  bool includeBookmarks = true,
  bool includePositions = true,
}) {
  final buffer = StringBuffer()
    ..writeln('# ${escapeMarkdownInline(data.bookTitle, singleLine: true)}');
  if (data.bookAuthor.trim().isNotEmpty) {
    buffer.writeln(
      '\n_By ${escapeMarkdownInline(data.bookAuthor, singleLine: true)}_',
    );
  }
  buffer
    ..writeln()
    ..writeln('_Exported ${data.exportedAt.toUtc().toIso8601String()}_');

  if (includeHighlights) {
    buffer.writeln('\n## Highlights\n');
    if (data.highlights.isEmpty) {
      buffer.writeln('_None._');
    } else {
      for (final highlight in data.highlights) {
        final chapter = highlight.chapterTitle.trim();
        if (chapter.isNotEmpty) {
          buffer.writeln(
            '### ${escapeMarkdownInline(chapter, singleLine: true)}\n',
          );
        }
        buffer
          ..writeln(
            '> ${escapeMarkdownInline(highlight.text, singleLine: true)}',
          )
          ..writeln(
            '- Highlighted ${highlight.createdAt.toUtc().toIso8601String()}',
          )
          ..writeln();
      }
    }
  }

  if (includeNotes) {
    buffer.writeln('\n## Notes\n');
    if (data.notes.isEmpty) {
      buffer.writeln('_None._');
    } else {
      for (final note in data.notes) {
        final chapter = note.chapterTitle.trim();
        if (chapter.isNotEmpty) {
          buffer.writeln(
            '### ${escapeMarkdownInline(chapter, singleLine: true)}\n',
          );
        }
        if (note.context.trim().isNotEmpty) {
          buffer
            ..writeln(
              '> ${escapeMarkdownInline(note.context, singleLine: true)}',
            )
            ..writeln();
        }
        buffer
          ..writeln(escapeMarkdownBody(note.text))
          ..writeln()
          ..writeln('- Written ${note.updatedAt.toUtc().toIso8601String()}')
          ..writeln();
      }
    }
  }

  if (includeBookmarks) {
    buffer.writeln('\n## Bookmarks\n');
    if (data.bookmarks.isEmpty) {
      buffer.writeln('_None._');
    } else {
      for (final bookmark in data.bookmarks) {
        final chapter = bookmark.chapterTitle.trim();
        final heading = chapter.isEmpty ? '' : '$chapter — ';
        buffer.writeln(
          '- **${escapeMarkdownInline(heading, singleLine: true)}**'
          '${escapeMarkdownInline(bookmark.snippet, singleLine: true)} '
          '(${bookmark.createdAt.toUtc().toIso8601String()})',
        );
      }
    }
  }

  if (includePositions) {
    buffer.writeln('\n## Positions\n');
    final reading = data.readingPosition;
    final listening = data.listeningPosition;
    if (reading == null && listening == null) {
      buffer.writeln('_No saved positions._');
    } else {
      if (reading != null) {
        final percent = (reading.percent.clamp(0.0, 1.0) * 100).round();
        final chapter = reading.chapterTitle.trim();
        final label = chapter.isEmpty ? 'Reading position' : chapter;
        buffer.writeln(
          '- Reading: ${escapeMarkdownInline(label, singleLine: true)} '
          '($percent%${reading.finished ? ', finished' : ''})',
        );
      }
      if (listening != null) {
        final percent = (listening.percent.clamp(0.0, 1.0) * 100).round();
        final chapter = listening.chapterTitle.trim();
        final label = chapter.isEmpty ? 'Listening position' : chapter;
        buffer.writeln(
          '- Listening: ${escapeMarkdownInline(label, singleLine: true)} '
          '($percent%)',
        );
      }
    }
  }
  return buffer.toString();
}

/// Serializes annotations as indented JSON. `jsonEncode` handles all JSON
/// escaping for quotes, newlines, and control characters.
String buildAnnotationJson(
  AnnotationExportData data, {
  bool includeHighlights = true,
  bool includeNotes = true,
  bool includeBookmarks = true,
  bool includePositions = true,
}) {
  final payload = <String, dynamic>{
    'format': 'goosh.annotations',
    'version': 1,
    'exportedAt': data.exportedAt.toUtc().toIso8601String(),
    'book': {'title': data.bookTitle, 'author': data.bookAuthor},
    if (includeHighlights)
      'highlights': [
        for (final highlight in data.highlights) highlight.toJson(),
      ],
    if (includeNotes) 'notes': [for (final note in data.notes) note.toJson()],
    if (includeBookmarks)
      'bookmarks': [for (final bookmark in data.bookmarks) bookmark.toJson()],
    if (includePositions)
      'positions': {
        if (data.readingPosition != null)
          'reading': data.readingPosition!.toJson(),
        if (data.listeningPosition != null)
          'listening': data.listeningPosition!.toJson(),
      },
  };
  return const JsonEncoder.withIndent('  ').convert(payload);
}
