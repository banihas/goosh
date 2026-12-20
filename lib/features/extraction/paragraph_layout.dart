import 'dart:convert';

import 'package:flutter/foundation.dart';

/// Deterministic on-device structural categories used by the AI Filter (PDF)
/// narration toggles. Classifications are stored at extraction time and can be
/// toggled dynamically without re-extracting the PDF.
enum StructuralCategory {
  headerFooterFootnote('headerFooterFootnote'),
  figureImage('figureImage'),
  figureCaption('figureCaption'),
  tableChartGraph('tableChartGraph'),
  tableChartGraphCaption('tableChartGraphCaption'),
  mathFormula('mathFormula');

  const StructuralCategory(this.wireName);
  final String wireName;

  static StructuralCategory? fromWire(String value) {
    for (final category in StructuralCategory.values) {
      if (category.wireName == value) return category;
    }
    return null;
  }
}

@immutable
class LayoutSpan {
  const LayoutSpan({
    required this.start,
    required this.end,
    required this.left,
    required this.top,
    required this.right,
    required this.bottom,
  });

  final int start;
  final int end;

  /// Normalized upright page coordinates (0..1, origin top-left).
  final double left;
  final double top;
  final double right;
  final double bottom;

  double get width => right - left;
  double get height => bottom - top;
  double get centerX => (left + right) / 2;
  double get centerY => (top + bottom) / 2;

  bool containsNormalized(double x, double y) =>
      x >= left && x <= right && y >= top && y <= bottom;

  List<dynamic> toJson() => [start, end, left, top, right, bottom];

  @override
  bool operator ==(Object other) =>
      other is LayoutSpan &&
      other.start == start &&
      other.end == end &&
      other.left == left &&
      other.top == top &&
      other.right == right &&
      other.bottom == bottom;

  @override
  int get hashCode => Object.hash(start, end, left, top, right, bottom);

  static LayoutSpan? fromJson(Object? raw) {
    if (raw is! List || raw.length < 6) return null;
    final nums = raw.map((e) => e is num ? e.toDouble() : null).toList();
    if (nums.any((e) => e == null)) return null;
    final start = raw[0] is num ? (raw[0] as num).toInt() : null;
    final end = raw[1] is num ? (raw[1] as num).toInt() : null;
    if (start == null || end == null) return null;
    return LayoutSpan(
      start: start,
      end: end,
      left: nums[2]!,
      top: nums[3]!,
      right: nums[4]!,
      bottom: nums[5]!,
    );
  }
}

@immutable
class LayoutRunFlag {
  const LayoutRunFlag({
    required this.start,
    required this.end,
    this.kind = 1,
  });

  final int start;
  final int end;

  /// 1 for superscript/vertical, -1 for subscript.
  final int kind;

  bool get isSuperscript => kind > 0;
  bool get isSubscript => kind < 0;

  List<dynamic> toJson() => [start, end, kind];

  @override
  bool operator ==(Object other) =>
      other is LayoutRunFlag &&
      other.start == start &&
      other.end == end &&
      other.kind == kind;

  @override
  int get hashCode => Object.hash(start, end, kind);

  static LayoutRunFlag? fromJson(Object? raw) {
    if (raw is! List || raw.length < 2) return null;
    if (raw[0] is! num || raw[1] is! num) return null;
    return LayoutRunFlag(
      start: (raw[0] as num).toInt(),
      end: (raw[1] as num).toInt(),
      kind: raw.length > 2 && raw[2] is num ? (raw[2] as num).toInt() : 1,
    );
  }
}

/// Persisted per-paragraph layout metadata (stored in `ParagraphLayouts`).
/// Holds normalized geometry, superscript/subscript and vertical spans, and
/// deterministic structural classifications.
@immutable
class ParagraphLayout {
  const ParagraphLayout({
    this.bounds,
    this.spans = const [],
    this.superSubRuns = const [],
    this.verticalRuns = const [],
    this.inlineCodeRuns = const [],
    this.structural = const {},
    this.fontSize = 0,
    this.wideGapLines = 0,
    this.lineCount = 0,
    this.vertical = false,
  });

  static const empty = ParagraphLayout();

  /// Normalized upright paragraph bounds [left, top, right, bottom].
  final List<double>? bounds;
  final List<LayoutSpan> spans;
  final List<LayoutRunFlag> superSubRuns;
  final List<LayoutRunFlag> verticalRuns;

  /// Paragraph-relative ranges detected as inline code (display-only).
  final List<LayoutRunFlag> inlineCodeRuns;
  final Set<StructuralCategory> structural;
  final double fontSize;
  final int wideGapLines;
  final int lineCount;
  final bool vertical;

  bool hasCategory(StructuralCategory category) => structural.contains(category);

  double? get left => bounds == null ? null : bounds![0];
  double? get top => bounds == null ? null : bounds![1];
  double? get right => bounds == null ? null : bounds![2];
  double? get bottom => bounds == null ? null : bounds![3];

  ParagraphLayout copyWith({
    List<double>? bounds,
    List<LayoutSpan>? spans,
    List<LayoutRunFlag>? superSubRuns,
    List<LayoutRunFlag>? verticalRuns,
    List<LayoutRunFlag>? inlineCodeRuns,
    Set<StructuralCategory>? structural,
    double? fontSize,
    int? wideGapLines,
    int? lineCount,
    bool? vertical,
  }) {
    return ParagraphLayout(
      bounds: bounds ?? this.bounds,
      spans: spans ?? this.spans,
      superSubRuns: superSubRuns ?? this.superSubRuns,
      verticalRuns: verticalRuns ?? this.verticalRuns,
      inlineCodeRuns: inlineCodeRuns ?? this.inlineCodeRuns,
      structural: structural ?? this.structural,
      fontSize: fontSize ?? this.fontSize,
      wideGapLines: wideGapLines ?? this.wideGapLines,
      lineCount: lineCount ?? this.lineCount,
      vertical: vertical ?? this.vertical,
    );
  }

  Map<String, dynamic> toJson() => {
    if (bounds != null) 'bounds': bounds,
    if (spans.isNotEmpty) 'spans': [for (final span in spans) span.toJson()],
    if (superSubRuns.isNotEmpty)
      'superSub': [for (final run in superSubRuns) run.toJson()],
    if (verticalRuns.isNotEmpty)
      'vertical': [for (final run in verticalRuns) run.toJson()],
    if (inlineCodeRuns.isNotEmpty)
      'inlineCode': [
        for (final run in inlineCodeRuns) [run.start, run.end],
      ],
    if (structural.isNotEmpty)
      'structural': [for (final c in structural) c.wireName],
    if (fontSize > 0) 'fontSize': fontSize,
    if (wideGapLines > 0) 'wideGapLines': wideGapLines,
    if (lineCount > 0) 'lineCount': lineCount,
    if (vertical) 'verticalBlock': true,
  };

  String encode() => jsonEncode(toJson());

  factory ParagraphLayout.fromJson(Map<String, dynamic> json) {
    List<double>? bounds;
    final rawBounds = json['bounds'];
    if (rawBounds is List && rawBounds.length >= 4) {
      final values = rawBounds.map((e) => e is num ? e.toDouble() : null);
      if (!values.any((e) => e == null)) {
        bounds = values.cast<double>().take(4).toList();
      }
    }
    List<LayoutSpan> parseSpans(Object? raw) {
      if (raw is! List) return const [];
      return [for (final item in raw) ?LayoutSpan.fromJson(item)];
    }

    List<LayoutRunFlag> parseRuns(Object? raw) {
      if (raw is! List) return const [];
      return [for (final item in raw) ?LayoutRunFlag.fromJson(item)];
    }

    final structural = <StructuralCategory>{};
    final rawStructural = json['structural'];
    if (rawStructural is List) {
      for (final item in rawStructural) {
        final category = StructuralCategory.fromWire(item.toString());
        if (category != null) structural.add(category);
      }
    }
    return ParagraphLayout(
      bounds: bounds,
      spans: parseSpans(json['spans']),
      superSubRuns: parseRuns(json['superSub']),
      verticalRuns: parseRuns(json['vertical']),
      inlineCodeRuns: parseRuns(json['inlineCode']),
      structural: structural,
      fontSize: json['fontSize'] is num
          ? (json['fontSize'] as num).toDouble()
          : 0,
      wideGapLines: json['wideGapLines'] is num
          ? (json['wideGapLines'] as num).toInt()
          : 0,
      lineCount: json['lineCount'] is num
          ? (json['lineCount'] as num).toInt()
          : 0,
      vertical: json['verticalBlock'] == true,
    );
  }

  static ParagraphLayout decode(String? jsonString) {
    if (jsonString == null || jsonString.trim().isEmpty) return empty;
    try {
      final decoded = jsonDecode(jsonString);
      if (decoded is Map<String, dynamic>) {
        return ParagraphLayout.fromJson(decoded);
      }
    } catch (_) {
      // Ignore malformed metadata.
    }
    return empty;
  }

  @override
  bool operator ==(Object other) =>
      other is ParagraphLayout &&
      listEquals(other.bounds, bounds) &&
      listEquals(other.spans, spans) &&
      listEquals(other.superSubRuns, superSubRuns) &&
      listEquals(other.verticalRuns, verticalRuns) &&
      listEquals(other.inlineCodeRuns, inlineCodeRuns) &&
      setEquals(other.structural, structural) &&
      other.fontSize == fontSize &&
      other.wideGapLines == wideGapLines &&
      other.lineCount == lineCount &&
      other.vertical == vertical;

  @override
  int get hashCode => Object.hash(
    bounds == null ? null : Object.hashAll(bounds!),
    Object.hashAll(spans),
    Object.hashAll(superSubRuns),
    Object.hashAll(verticalRuns),
    Object.hashAll(inlineCodeRuns),
    Object.hashAll(structural),
    fontSize,
    wideGapLines,
    lineCount,
    vertical,
  );
}
