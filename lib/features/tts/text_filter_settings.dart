import 'dart:convert';

import 'package:flutter/foundation.dart';

/// App-wide narration text filtering settings, persisted in
/// `AppSettings.textFilterJson`. Every toggle defaults to off and every margin
/// defaults to 0%, so default narration is identical to unfiltered narration.
@immutable
class TextFilterSettings {
  const TextFilterSettings({
    this.skipRoundBrackets = false,
    this.skipSquareBrackets = false,
    this.skipCurlyBrackets = false,
    this.skipUrls = false,
    this.skipSuperscriptsSubscripts = false,
    this.skipVerticalText = false,
    this.skipHeadersFootersFootnotes = false,
    this.skipFiguresImages = false,
    this.skipFigureCaptions = false,
    this.skipTablesChartsGraphs = false,
    this.skipTableChartGraphCaptions = false,
    this.skipMathFormulas = false,
    this.marginTop = 0,
    this.marginBottom = 0,
    this.marginLeft = 0,
    this.marginRight = 0,
  });

  static const defaults = TextFilterSettings();
  static const double maxMarginPercent = 45;

  // Skip Text
  final bool skipRoundBrackets;
  final bool skipSquareBrackets;
  final bool skipCurlyBrackets;
  final bool skipUrls;
  final bool skipSuperscriptsSubscripts;
  final bool skipVerticalText;

  // AI Filter (PDF)
  final bool skipHeadersFootersFootnotes;
  final bool skipFiguresImages;
  final bool skipFigureCaptions;
  final bool skipTablesChartsGraphs;
  final bool skipTableChartGraphCaptions;
  final bool skipMathFormulas;

  // Margins (PDF), percentages of the page dimension (0-45).
  final double marginTop;
  final double marginBottom;
  final double marginLeft;
  final double marginRight;

  bool get hasSkipTextFilters =>
      skipRoundBrackets ||
      skipSquareBrackets ||
      skipCurlyBrackets ||
      skipUrls ||
      skipSuperscriptsSubscripts ||
      skipVerticalText;

  bool get hasAiFilters =>
      skipHeadersFootersFootnotes ||
      skipFiguresImages ||
      skipFigureCaptions ||
      skipTablesChartsGraphs ||
      skipTableChartGraphCaptions ||
      skipMathFormulas;

  bool get hasMargins =>
      marginTop > 0 || marginBottom > 0 || marginLeft > 0 || marginRight > 0;

  bool get isDefault =>
      !hasSkipTextFilters && !hasAiFilters && !hasMargins;

  TextFilterSettings copyWith({
    bool? skipRoundBrackets,
    bool? skipSquareBrackets,
    bool? skipCurlyBrackets,
    bool? skipUrls,
    bool? skipSuperscriptsSubscripts,
    bool? skipVerticalText,
    bool? skipHeadersFootersFootnotes,
    bool? skipFiguresImages,
    bool? skipFigureCaptions,
    bool? skipTablesChartsGraphs,
    bool? skipTableChartGraphCaptions,
    bool? skipMathFormulas,
    double? marginTop,
    double? marginBottom,
    double? marginLeft,
    double? marginRight,
  }) {
    return TextFilterSettings(
      skipRoundBrackets: skipRoundBrackets ?? this.skipRoundBrackets,
      skipSquareBrackets: skipSquareBrackets ?? this.skipSquareBrackets,
      skipCurlyBrackets: skipCurlyBrackets ?? this.skipCurlyBrackets,
      skipUrls: skipUrls ?? this.skipUrls,
      skipSuperscriptsSubscripts:
          skipSuperscriptsSubscripts ?? this.skipSuperscriptsSubscripts,
      skipVerticalText: skipVerticalText ?? this.skipVerticalText,
      skipHeadersFootersFootnotes:
          skipHeadersFootersFootnotes ?? this.skipHeadersFootersFootnotes,
      skipFiguresImages: skipFiguresImages ?? this.skipFiguresImages,
      skipFigureCaptions: skipFigureCaptions ?? this.skipFigureCaptions,
      skipTablesChartsGraphs:
          skipTablesChartsGraphs ?? this.skipTablesChartsGraphs,
      skipTableChartGraphCaptions:
          skipTableChartGraphCaptions ?? this.skipTableChartGraphCaptions,
      skipMathFormulas: skipMathFormulas ?? this.skipMathFormulas,
      marginTop: marginTop ?? this.marginTop,
      marginBottom: marginBottom ?? this.marginBottom,
      marginLeft: marginLeft ?? this.marginLeft,
      marginRight: marginRight ?? this.marginRight,
    );
  }

  TextFilterSettings resetMargins() => copyWith(
    marginTop: 0,
    marginBottom: 0,
    marginLeft: 0,
    marginRight: 0,
  );

  static double _margin(double value) =>
      value.clamp(0, maxMarginPercent).toDouble();

  TextFilterSettings normalized() {
    return copyWith(
      marginTop: _margin(marginTop),
      marginBottom: _margin(marginBottom),
      marginLeft: _margin(marginLeft),
      marginRight: _margin(marginRight),
    );
  }

  Map<String, dynamic> toJson() => {
    'skipRoundBrackets': skipRoundBrackets,
    'skipSquareBrackets': skipSquareBrackets,
    'skipCurlyBrackets': skipCurlyBrackets,
    'skipUrls': skipUrls,
    'skipSuperscriptsSubscripts': skipSuperscriptsSubscripts,
    'skipVerticalText': skipVerticalText,
    'skipHeadersFootersFootnotes': skipHeadersFootersFootnotes,
    'skipFiguresImages': skipFiguresImages,
    'skipFigureCaptions': skipFigureCaptions,
    'skipTablesChartsGraphs': skipTablesChartsGraphs,
    'skipTableChartGraphCaptions': skipTableChartGraphCaptions,
    'skipMathFormulas': skipMathFormulas,
    'marginTop': marginTop,
    'marginBottom': marginBottom,
    'marginLeft': marginLeft,
    'marginRight': marginRight,
  };

  factory TextFilterSettings.fromJson(Map<String, dynamic> json) {
    bool flag(String key) => json[key] == true;
    double margin(String key) =>
        json[key] is num ? (json[key] as num).toDouble() : 0;
    return TextFilterSettings(
      skipRoundBrackets: flag('skipRoundBrackets'),
      skipSquareBrackets: flag('skipSquareBrackets'),
      skipCurlyBrackets: flag('skipCurlyBrackets'),
      skipUrls: flag('skipUrls'),
      skipSuperscriptsSubscripts: flag('skipSuperscriptsSubscripts'),
      skipVerticalText: flag('skipVerticalText'),
      skipHeadersFootersFootnotes: flag('skipHeadersFootersFootnotes'),
      skipFiguresImages: flag('skipFiguresImages'),
      skipFigureCaptions: flag('skipFigureCaptions'),
      skipTablesChartsGraphs: flag('skipTablesChartsGraphs'),
      skipTableChartGraphCaptions: flag('skipTableChartGraphCaptions'),
      skipMathFormulas: flag('skipMathFormulas'),
      marginTop: margin('marginTop'),
      marginBottom: margin('marginBottom'),
      marginLeft: margin('marginLeft'),
      marginRight: margin('marginRight'),
    ).normalized();
  }

  static TextFilterSettings decode(String? jsonString) {
    if (jsonString == null || jsonString.trim().isEmpty) return defaults;
    try {
      final decoded = jsonDecode(jsonString);
      if (decoded is Map<String, dynamic>) {
        return TextFilterSettings.fromJson(decoded);
      }
    } catch (_) {
      // Fall through to defaults for malformed input.
    }
    return defaults;
  }

  String encode() => jsonEncode(toJson());

  @override
  bool operator ==(Object other) =>
      other is TextFilterSettings &&
      other.skipRoundBrackets == skipRoundBrackets &&
      other.skipSquareBrackets == skipSquareBrackets &&
      other.skipCurlyBrackets == skipCurlyBrackets &&
      other.skipUrls == skipUrls &&
      other.skipSuperscriptsSubscripts == skipSuperscriptsSubscripts &&
      other.skipVerticalText == skipVerticalText &&
      other.skipHeadersFootersFootnotes == skipHeadersFootersFootnotes &&
      other.skipFiguresImages == skipFiguresImages &&
      other.skipFigureCaptions == skipFigureCaptions &&
      other.skipTablesChartsGraphs == skipTablesChartsGraphs &&
      other.skipTableChartGraphCaptions == skipTableChartGraphCaptions &&
      other.skipMathFormulas == skipMathFormulas &&
      other.marginTop == marginTop &&
      other.marginBottom == marginBottom &&
      other.marginLeft == marginLeft &&
      other.marginRight == marginRight;

  @override
  int get hashCode => Object.hash(
    skipRoundBrackets,
    skipSquareBrackets,
    skipCurlyBrackets,
    skipUrls,
    skipSuperscriptsSubscripts,
    skipVerticalText,
    skipHeadersFootersFootnotes,
    skipFiguresImages,
    skipFigureCaptions,
    skipTablesChartsGraphs,
    skipTableChartGraphCaptions,
    skipMathFormulas,
    marginTop,
    marginBottom,
    marginLeft,
    marginRight,
  );
}
