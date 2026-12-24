import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../../ui/theme.dart';

/// Page layout mode for the reflowed reader.
enum ReaderPageLayout {
  auto('Auto'),
  single('Single page'),
  twoPage('Two-page spread');

  const ReaderPageLayout(this.label);
  final String label;
}

/// Reading presentation: paginated spreads or one continuous vertical column.
enum ReaderLayoutMode {
  paginated('Paginated'),
  continuous('Continuous scroll');

  const ReaderLayoutMode(this.label);
  final String label;
}

/// Page turn progression axis.
enum ReaderOrientation {
  horizontal('Horizontal'),
  vertical('Vertical');

  const ReaderOrientation(this.label);
  final String label;
}

/// Keys in `AppSettings.readerJson` that are device-local layout preferences
/// and must not be pushed to or overwritten by Supabase sync.
const Set<String> kLocalOnlyReaderSettingKeys = {
  'pageLayout',
  'orientation',
  'fixedToc',
  'pageNavButtons',
  'paragraphSpacing',
  'letterSpacing',
  'wordSpacing',
  'measureChars',
  'readingMode',
  'readingRuler',
};

/// Persisted reader appearance preferences (`AppSettings.readerJson`).
@immutable
class ReaderSettings {
  const ReaderSettings({
    this.fontFamily = 'Literata',
    this.fontSize = 18,
    this.lineHeight = 1.55,
    this.theme = ReaderThemeKind.rosePineMoon,
    this.pageLayout = ReaderPageLayout.auto,
    this.orientation = ReaderOrientation.horizontal,
    this.fixedToc = false,
    this.pageNavButtons = true,
    this.paragraphSpacing = 0.75,
    this.letterSpacing = 0,
    this.wordSpacing = 0,
    this.measureChars = 70,
    this.layoutMode = ReaderLayoutMode.paginated,
    this.readingRuler = false,
  });

  static const allowedFontFamilies = ['Literata', kUiFontFamily];

  /// Legacy persisted/synced UI face from before the Margin typography
  /// migration. Decodes to the bundled Atkinson Hyperlegible UI face so old
  /// local data and synced settings keep working.
  static const legacyUiFontFamily = 'Inter';
  static const minFontSize = 14.0;
  static const maxFontSize = 24.0;
  static const minLineHeight = 1.3;
  static const maxLineHeight = 1.8;

  /// Paragraph gap in em (default matches the original 0.75em look; max 2em
  /// supports WCAG 1.4.12 paragraph spacing).
  static const minParagraphSpacing = 0.25;
  static const maxParagraphSpacing = 2.0;

  /// Additional letter spacing in em (WCAG 1.4.12 asks for >= 0.12em).
  static const minLetterSpacing = 0.0;
  static const maxLetterSpacing = 0.2;

  /// Additional word spacing in em (WCAG 1.4.12 asks for >= 0.16em).
  static const minWordSpacing = 0.0;
  static const maxWordSpacing = 0.24;

  /// Maximum reading measure in characters (~60-72 is the comfortable band).
  static const minMeasureChars = 40;
  static const maxMeasureChars = 90;

  static const defaults = ReaderSettings();

  final String fontFamily;
  final double fontSize;
  final double lineHeight;
  final ReaderThemeKind theme;
  final ReaderPageLayout pageLayout;
  final ReaderOrientation orientation;
  final bool fixedToc;
  final bool pageNavButtons;

  /// Extra paragraph gap, letter spacing and word spacing (em multipliers).
  final double paragraphSpacing;
  final double letterSpacing;
  final double wordSpacing;

  /// Reading column measure cap in characters.
  final int measureChars;

  /// Paginated vs continuous vertical scroll reading presentation.
  final ReaderLayoutMode layoutMode;

  /// Opt-in reading ruler / line focus aid (default off).
  final bool readingRuler;

  ReaderSettings copyWith({
    String? fontFamily,
    double? fontSize,
    double? lineHeight,
    ReaderThemeKind? theme,
    ReaderPageLayout? pageLayout,
    ReaderOrientation? orientation,
    bool? fixedToc,
    bool? pageNavButtons,
    double? paragraphSpacing,
    double? letterSpacing,
    double? wordSpacing,
    int? measureChars,
    ReaderLayoutMode? layoutMode,
    bool? readingRuler,
  }) {
    return ReaderSettings(
      fontFamily: fontFamily ?? this.fontFamily,
      fontSize: fontSize ?? this.fontSize,
      lineHeight: lineHeight ?? this.lineHeight,
      theme: theme ?? this.theme,
      pageLayout: pageLayout ?? this.pageLayout,
      orientation: orientation ?? this.orientation,
      fixedToc: fixedToc ?? this.fixedToc,
      pageNavButtons: pageNavButtons ?? this.pageNavButtons,
      paragraphSpacing: paragraphSpacing ?? this.paragraphSpacing,
      letterSpacing: letterSpacing ?? this.letterSpacing,
      wordSpacing: wordSpacing ?? this.wordSpacing,
      measureChars: measureChars ?? this.measureChars,
      layoutMode: layoutMode ?? this.layoutMode,
      readingRuler: readingRuler ?? this.readingRuler,
    );
  }

  ReaderSettings normalized() {
    return ReaderSettings(
      fontFamily: allowedFontFamilies.contains(fontFamily)
          ? fontFamily
          : (fontFamily == legacyUiFontFamily
                ? kUiFontFamily
                : defaults.fontFamily),
      fontSize: fontSize.clamp(minFontSize, maxFontSize).toDouble(),
      lineHeight: lineHeight.clamp(minLineHeight, maxLineHeight).toDouble(),
      theme: theme,
      pageLayout: pageLayout,
      orientation: orientation,
      fixedToc: fixedToc,
      pageNavButtons: pageNavButtons,
      paragraphSpacing: paragraphSpacing
          .clamp(minParagraphSpacing, maxParagraphSpacing)
          .toDouble(),
      letterSpacing: letterSpacing
          .clamp(minLetterSpacing, maxLetterSpacing)
          .toDouble(),
      wordSpacing: wordSpacing.clamp(minWordSpacing, maxWordSpacing).toDouble(),
      measureChars: measureChars.clamp(minMeasureChars, maxMeasureChars),
      layoutMode: layoutMode,
      readingRuler: readingRuler,
    );
  }

  Map<String, dynamic> toJson() => {
    'fontFamily': fontFamily,
    'fontSize': fontSize,
    'lineHeight': lineHeight,
    // Canonical hyphenated key is shared with the web backup/sync format.
    'theme': theme.storageKey,
    // Device-local layout preferences are omitted at their defaults so the
    // synced readerJson shape stays unchanged for existing installs.
    if (pageLayout != defaults.pageLayout) 'pageLayout': pageLayout.name,
    if (orientation != defaults.orientation) 'orientation': orientation.name,
    if (fixedToc != defaults.fixedToc) 'fixedToc': fixedToc,
    if (pageNavButtons != defaults.pageNavButtons)
      'pageNavButtons': pageNavButtons,
    if (paragraphSpacing != defaults.paragraphSpacing)
      'paragraphSpacing': paragraphSpacing,
    if (letterSpacing != defaults.letterSpacing) 'letterSpacing': letterSpacing,
    if (wordSpacing != defaults.wordSpacing) 'wordSpacing': wordSpacing,
    if (measureChars != defaults.measureChars) 'measureChars': measureChars,
    if (layoutMode != defaults.layoutMode) 'readingMode': layoutMode.name,
    if (readingRuler != defaults.readingRuler) 'readingRuler': readingRuler,
  };

  factory ReaderSettings.fromJson(Map<String, dynamic> json) {
    final font = json['fontFamily'];
    final size = json['fontSize'];
    final line = json['lineHeight'];
    // Accepts current Rosé Pine keys plus legacy Paper/Sepia/Night values:
    // night -> Rosé Pine, paper/sepia -> Rosé Pine Dawn.
    final theme =
        ReaderThemeKind.fromStorage(json['theme']) ?? defaults.theme;
    final pageLayout = ReaderPageLayout.values.firstWhere(
      (layout) => layout.name == json['pageLayout'],
      orElse: () => defaults.pageLayout,
    );
    final orientation = ReaderOrientation.values.firstWhere(
      (value) => value.name == json['orientation'],
      orElse: () => defaults.orientation,
    );
    final layoutMode = ReaderLayoutMode.values.firstWhere(
      (value) => value.name == json['readingMode'],
      orElse: () => defaults.layoutMode,
    );
    return ReaderSettings(
      fontFamily: font is String ? font : defaults.fontFamily,
      fontSize: size is num ? size.toDouble() : defaults.fontSize,
      lineHeight: line is num ? line.toDouble() : defaults.lineHeight,
      theme: theme,
      pageLayout: pageLayout,
      orientation: orientation,
      fixedToc: json['fixedToc'] == true,
      pageNavButtons: json['pageNavButtons'] is bool
          ? json['pageNavButtons'] == true
          : defaults.pageNavButtons,
      paragraphSpacing: json['paragraphSpacing'] is num
          ? (json['paragraphSpacing'] as num).toDouble()
          : defaults.paragraphSpacing,
      letterSpacing: json['letterSpacing'] is num
          ? (json['letterSpacing'] as num).toDouble()
          : defaults.letterSpacing,
      wordSpacing: json['wordSpacing'] is num
          ? (json['wordSpacing'] as num).toDouble()
          : defaults.wordSpacing,
      measureChars: json['measureChars'] is num
          ? (json['measureChars'] as num).round()
          : defaults.measureChars,
      layoutMode: layoutMode,
      readingRuler: json['readingRuler'] is bool
          ? json['readingRuler'] == true
          : defaults.readingRuler,
    ).normalized();
  }

  static ReaderSettings decode(String? jsonString) {
    if (jsonString == null || jsonString.trim().isEmpty) return defaults;
    try {
      final decoded = jsonDecode(jsonString);
      if (decoded is Map<String, dynamic>) {
        return ReaderSettings.fromJson(decoded);
      }
    } catch (_) {
      // Fall through to defaults for malformed input.
    }
    return defaults;
  }

  String encode() => jsonEncode(toJson());

  @override
  bool operator ==(Object other) =>
      other is ReaderSettings &&
      other.fontFamily == fontFamily &&
      other.fontSize == fontSize &&
      other.lineHeight == lineHeight &&
      other.theme == theme &&
      other.pageLayout == pageLayout &&
      other.orientation == orientation &&
      other.fixedToc == fixedToc &&
      other.pageNavButtons == pageNavButtons &&
      other.paragraphSpacing == paragraphSpacing &&
      other.letterSpacing == letterSpacing &&
      other.wordSpacing == wordSpacing &&
      other.measureChars == measureChars &&
      other.layoutMode == layoutMode &&
      other.readingRuler == readingRuler;

  @override
  int get hashCode => Object.hash(
    fontFamily,
    fontSize,
    lineHeight,
    theme,
    pageLayout,
    orientation,
    fixedToc,
    pageNavButtons,
    paragraphSpacing,
    letterSpacing,
    wordSpacing,
    measureChars,
    layoutMode,
    readingRuler,
  );
}

Map<String, dynamic>? _decodeReaderMap(String? jsonString) {
  if (jsonString == null || jsonString.trim().isEmpty) return null;
  try {
    final decoded = jsonDecode(jsonString);
    if (decoded is Map<String, dynamic>) return decoded;
  } catch (_) {
    // Ignore malformed JSON.
  }
  return null;
}

/// Removes device-local layout preference keys before pushing `readerJson` to
/// Supabase. Returns the original string untouched when no local keys exist.
String stripLocalOnlyReaderSettings(String jsonString) {
  final decoded = _decodeReaderMap(jsonString);
  if (decoded == null) return jsonString;
  if (!decoded.keys.any(kLocalOnlyReaderSettingKeys.contains)) {
    return jsonString;
  }
  decoded.removeWhere((key, _) => kLocalOnlyReaderSettingKeys.contains(key));
  return jsonEncode(decoded);
}

/// Applies synced reader settings while preserving this device's local-only
/// layout preferences.
String mergeLocalReaderSettings({
  required String remoteJson,
  required String localJson,
}) {
  final local = _decodeReaderMap(localJson);
  if (local == null) return remoteJson;
  final localOnly = <String, dynamic>{
    for (final key in kLocalOnlyReaderSettingKeys)
      if (local.containsKey(key)) key: local[key],
  };
  if (localOnly.isEmpty) return remoteJson;
  final remote = _decodeReaderMap(remoteJson);
  if (remote == null) return remoteJson;
  remote.addAll(localOnly);
  return jsonEncode(remote);
}
