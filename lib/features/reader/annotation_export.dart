import 'dart:convert';

import 'package:flutter/foundation.dart';

enum AnnotationExportFormat {
  markdown('Markdown', 'md', 'text/markdown'),
  plainText('Plain text', 'txt', 'text/plain'),
  html('HTML', 'html', 'text/html'),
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
class ExportImageHighlight {
  const ExportImageHighlight({
    required this.id,
    required this.targetKind,
    required this.pageNumber,
    required this.left,
    required this.top,
    required this.width,
    required this.height,
    this.figureId,
    this.label = '',
    this.note,
    required this.createdAt,
    required this.updatedAt,
  });

  final String id;

  /// `figure` or `page`.
  final String targetKind;
  final String? figureId;
  final int pageNumber;

  /// Normalized 0..1 rectangle within the figure or page.
  final double left;
  final double top;
  final double width;
  final double height;
  final String label;
  final String? note;
  final DateTime createdAt;
  final DateTime updatedAt;

  String get targetDescription {
    if (targetKind == 'page') return 'Page $pageNumber';
    final clean = label.trim();
    return clean.isEmpty ? 'Figure (page $pageNumber)' : '$clean (page $pageNumber)';
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'targetKind': targetKind,
    if (figureId != null) 'figureId': figureId,
    'pageNumber': pageNumber,
    'rect': {
      'left': double.parse(left.toStringAsFixed(4)),
      'top': double.parse(top.toStringAsFixed(4)),
      'width': double.parse(width.toStringAsFixed(4)),
      'height': double.parse(height.toStringAsFixed(4)),
    },
    if (label.trim().isNotEmpty) 'label': label,
    if (note != null && note!.trim().isNotEmpty) 'note': note,
    'createdAt': createdAt.toUtc().toIso8601String(),
    'updatedAt': updatedAt.toUtc().toIso8601String(),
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
    this.imageHighlights = const [],
    this.readingPosition,
    this.listeningPosition,
  });

  final String bookTitle;
  final String bookAuthor;
  final DateTime exportedAt;
  final List<ExportHighlight> highlights;
  final List<ExportNote> notes;
  final List<ExportBookmark> bookmarks;
  final List<ExportImageHighlight> imageHighlights;
  final ExportPosition? readingPosition;
  final ExportPosition? listeningPosition;
}

/// Escapes raw HTML and Markdown inline syntax so user content cannot inject
/// markup or break document structure.
/// Escapes raw HTML for safe inclusion in exported documents.
String escapeHtmlText(String input) {
  return input
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
}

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
  bool includeImageHighlights = true,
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

  if (includeImageHighlights) {
    buffer.writeln('\n## Image highlights\n');
    if (data.imageHighlights.isEmpty) {
      buffer.writeln('_None._');
    } else {
      for (final highlight in data.imageHighlights) {
        final region =
            'left ${(highlight.left * 100).round()}%, '
            'top ${(highlight.top * 100).round()}%, '
            'width ${(highlight.width * 100).round()}%, '
            'height ${(highlight.height * 100).round()}%';
        buffer.writeln(
          '- **${escapeMarkdownInline(highlight.targetDescription, singleLine: true)}** '
          '($region)',
        );
        final note = highlight.note?.trim();
        if (note != null && note.isNotEmpty) {
          buffer.writeln('  ${escapeMarkdownBody(note)}');
        }
        buffer.writeln(
          '  - Marked ${highlight.createdAt.toUtc().toIso8601String()}',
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
  bool includeImageHighlights = true,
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
    if (includeImageHighlights)
      'imageHighlights': [
        for (final highlight in data.imageHighlights) highlight.toJson(),
      ],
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

/// Plain-text export with headings, highlights, notes, bookmarks, image
/// highlights, and saved positions.
String buildAnnotationPlainText(
  AnnotationExportData data, {
  bool includeHighlights = true,
  bool includeNotes = true,
  bool includeBookmarks = true,
  bool includeImageHighlights = true,
  bool includePositions = true,
}) {
  final buffer = StringBuffer()
    ..writeln(data.bookTitle.trim().isEmpty ? 'Untitled' : data.bookTitle.trim());
  if (data.bookAuthor.trim().isNotEmpty) {
    buffer.writeln('By ${data.bookAuthor.trim()}');
  }
  buffer
    ..writeln('Exported ${data.exportedAt.toUtc().toIso8601String()}')
    ..writeln();

  if (includeHighlights) {
    buffer.writeln('HIGHLIGHTS');
    if (data.highlights.isEmpty) {
      buffer.writeln('None.');
    } else {
      for (final highlight in data.highlights) {
        final chapter = highlight.chapterTitle.trim();
        if (chapter.isNotEmpty) buffer.writeln('[$chapter]');
        buffer.writeln('  "${highlight.text}"');
        buffer
          ..writeln(
            '  - Highlighted ${highlight.createdAt.toUtc().toIso8601String()}',
          )
          ..writeln();
      }
    }
    buffer.writeln();
  }

  if (includeNotes) {
    buffer.writeln('NOTES');
    if (data.notes.isEmpty) {
      buffer.writeln('None.');
    } else {
      for (final note in data.notes) {
        final chapter = note.chapterTitle.trim();
        if (chapter.isNotEmpty) buffer.writeln('[$chapter]');
        if (note.context.trim().isNotEmpty) {
          buffer.writeln('  On: "${note.context.trim()}"');
        }
        for (final line in note.text.split('\n')) {
          buffer.writeln('  $line');
        }
        buffer
          ..writeln(
            '  - Written ${note.updatedAt.toUtc().toIso8601String()}',
          )
          ..writeln();
      }
    }
    buffer.writeln();
  }

  if (includeBookmarks) {
    buffer.writeln('BOOKMARKS');
    if (data.bookmarks.isEmpty) {
      buffer.writeln('None.');
    } else {
      for (final bookmark in data.bookmarks) {
        final chapter = bookmark.chapterTitle.trim();
        final prefix = chapter.isEmpty ? '' : '$chapter — ';
        buffer.writeln(
          '  - $prefix${bookmark.snippet} '
          '(${bookmark.createdAt.toUtc().toIso8601String()})',
        );
      }
    }
    buffer.writeln();
  }

  if (includeImageHighlights) {
    buffer.writeln('IMAGE HIGHLIGHTS');
    if (data.imageHighlights.isEmpty) {
      buffer.writeln('None.');
    } else {
      for (final highlight in data.imageHighlights) {
        final region =
            'left ${(highlight.left * 100).round()}%, '
            'top ${(highlight.top * 100).round()}%, '
            'width ${(highlight.width * 100).round()}%, '
            'height ${(highlight.height * 100).round()}%';
        buffer.writeln(
          '  - ${highlight.targetDescription} ($region)',
        );
        final note = highlight.note?.trim();
        if (note != null && note.isNotEmpty) {
          for (final line in note.split('\n')) {
            buffer.writeln('    $line');
          }
        }
      }
    }
    buffer.writeln();
  }

  if (includePositions) {
    buffer.writeln('POSITIONS');
    final reading = data.readingPosition;
    final listening = data.listeningPosition;
    if (reading == null && listening == null) {
      buffer.writeln('No saved positions.');
    } else {
      if (reading != null) {
        final percent = (reading.percent.clamp(0.0, 1.0) * 100).round();
        final chapter = reading.chapterTitle.trim();
        final label = chapter.isEmpty ? 'Reading position' : chapter;
        buffer.writeln(
          '  - Reading: $label ($percent%${reading.finished ? ', finished' : ''})',
        );
      }
      if (listening != null) {
        final percent = (listening.percent.clamp(0.0, 1.0) * 100).round();
        final chapter = listening.chapterTitle.trim();
        final label = chapter.isEmpty ? 'Listening position' : chapter;
        buffer.writeln('  - Listening: $label ($percent%)');
      }
    }
  }
  return buffer.toString();
}

/// Self-contained, escaped HTML export.
String buildAnnotationHtml(
  AnnotationExportData data, {
  bool includeHighlights = true,
  bool includeNotes = true,
  bool includeBookmarks = true,
  bool includeImageHighlights = true,
  bool includePositions = true,
}) {
  final title = escapeHtmlText(
    data.bookTitle.trim().isEmpty ? 'Untitled' : data.bookTitle.trim(),
  );
  final author = escapeHtmlText(data.bookAuthor.trim());
  final out = StringBuffer()
    ..writeln('<!DOCTYPE html>')
    ..writeln('<html lang="en">')
    ..writeln('<head>')
    ..writeln('<meta charset="utf-8">')
    ..writeln('<meta name="viewport" content="width=device-width, initial-scale=1">')
    ..writeln('<title>$title — Goosh annotations</title>')
    ..writeln(
      '<style>body{font-family:Georgia,serif;max-width:44rem;margin:2rem auto;'
      'padding:0 1rem;line-height:1.5;color:#1d1d1f;background:#faf8f3}'
      'h1,h2,h3{font-family:system-ui,sans-serif;line-height:1.2}'
      'blockquote{margin:.5rem 0;padding-left:1rem;border-left:3px solid #a8341c}'
      'li{margin:.35rem 0}small{color:#5a5f66}</style>',
    )
    ..writeln('</head>')
    ..writeln('<body>')
    ..writeln('<header>')
    ..writeln('<h1>$title</h1>');
  if (author.isNotEmpty) out.writeln('<p>By $author</p>');
  out
    ..writeln(
      '<p><small>Exported ${escapeHtmlText(data.exportedAt.toUtc().toIso8601String())}</small></p>',
    )
    ..writeln('</header>');

  if (includeHighlights) {
    out.writeln('<section><h2>Highlights</h2>');
    if (data.highlights.isEmpty) {
      out.writeln('<p><em>None.</em></p>');
    } else {
      for (final highlight in data.highlights) {
        final chapter = highlight.chapterTitle.trim();
        if (chapter.isNotEmpty) {
          out.writeln('<h3>${escapeHtmlText(chapter)}</h3>');
        }
        out
          ..writeln('<blockquote>${escapeHtmlText(highlight.text)}</blockquote>')
          ..writeln(
            '<p><small>Highlighted ${escapeHtmlText(highlight.createdAt.toUtc().toIso8601String())}</small></p>',
          );
      }
    }
    out.writeln('</section>');
  }

  if (includeNotes) {
    out.writeln('<section><h2>Notes</h2>');
    if (data.notes.isEmpty) {
      out.writeln('<p><em>None.</em></p>');
    } else {
      for (final note in data.notes) {
        final chapter = note.chapterTitle.trim();
        if (chapter.isNotEmpty) {
          out.writeln('<h3>${escapeHtmlText(chapter)}</h3>');
        }
        if (note.context.trim().isNotEmpty) {
          out.writeln(
            '<blockquote>${escapeHtmlText(note.context.trim())}</blockquote>',
          );
        }
        final paragraphs = note.text.split('\n');
        for (final line in paragraphs) {
          out.writeln('<p>${escapeHtmlText(line)}</p>');
        }
        out.writeln(
          '<p><small>Written ${escapeHtmlText(note.updatedAt.toUtc().toIso8601String())}</small></p>',
        );
      }
    }
    out.writeln('</section>');
  }

  if (includeBookmarks) {
    out.writeln('<section><h2>Bookmarks</h2>');
    if (data.bookmarks.isEmpty) {
      out.writeln('<p><em>None.</em></p>');
    } else {
      out.writeln('<ul>');
      for (final bookmark in data.bookmarks) {
        final chapter = bookmark.chapterTitle.trim();
        final prefix = chapter.isEmpty ? '' : '${escapeHtmlText(chapter)} — ';
        out.writeln(
          '<li>$prefix${escapeHtmlText(bookmark.snippet)} '
          '<small>(${escapeHtmlText(bookmark.createdAt.toUtc().toIso8601String())})</small></li>',
        );
      }
      out.writeln('</ul>');
    }
    out.writeln('</section>');
  }

  if (includeImageHighlights) {
    out.writeln('<section><h2>Image highlights</h2>');
    if (data.imageHighlights.isEmpty) {
      out.writeln('<p><em>None.</em></p>');
    } else {
      out.writeln('<ul>');
      for (final highlight in data.imageHighlights) {
        final region =
            'left ${(highlight.left * 100).round()}%, '
            'top ${(highlight.top * 100).round()}%, '
            'width ${(highlight.width * 100).round()}%, '
            'height ${(highlight.height * 100).round()}%';
        out.write(
          '<li><strong>${escapeHtmlText(highlight.targetDescription)}</strong> '
          '(${escapeHtmlText(region)})',
        );
        final note = highlight.note?.trim();
        if (note != null && note.isNotEmpty) {
          out.write('<p>${escapeHtmlText(note)}</p>');
        }
        out
          ..write(
            '<small>Marked ${escapeHtmlText(highlight.createdAt.toUtc().toIso8601String())}</small>',
          )
          ..writeln('</li>');
      }
      out.writeln('</ul>');
    }
    out.writeln('</section>');
  }

  if (includePositions) {
    out.writeln('<section><h2>Positions</h2>');
    final reading = data.readingPosition;
    final listening = data.listeningPosition;
    if (reading == null && listening == null) {
      out.writeln('<p><em>No saved positions.</em></p>');
    } else {
      out.writeln('<ul>');
      if (reading != null) {
        final percent = (reading.percent.clamp(0.0, 1.0) * 100).round();
        final chapter = reading.chapterTitle.trim();
        final label = chapter.isEmpty ? 'Reading position' : chapter;
        out.writeln(
          '<li>Reading: ${escapeHtmlText(label)} ($percent%${reading.finished ? ', finished' : ''})</li>',
        );
      }
      if (listening != null) {
        final percent = (listening.percent.clamp(0.0, 1.0) * 100).round();
        final chapter = listening.chapterTitle.trim();
        final label = chapter.isEmpty ? 'Listening position' : chapter;
        out.writeln(
          '<li>Listening: ${escapeHtmlText(label)} ($percent%)</li>',
        );
      }
      out.writeln('</ul>');
    }
    out.writeln('</section>');
  }
  out
    ..writeln('</body>')
    ..writeln('</html>');
  return out.toString();
}
