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
};

/// Persisted reader appearance preferences (`AppSettings.readerJson`).
@immutable
class ReaderSettings {
  const ReaderSettings({
    this.fontFamily = 'Literata',
    this.fontSize = 18,
    this.lineHeight = 1.55,
    this.theme = ReaderThemeKind.paper,
    this.pageLayout = ReaderPageLayout.auto,
    this.orientation = ReaderOrientation.horizontal,
    this.fixedToc = false,
    this.pageNavButtons = true,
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

  static const defaults = ReaderSettings();

  final String fontFamily;
  final double fontSize;
  final double lineHeight;
  final ReaderThemeKind theme;
  final ReaderPageLayout pageLayout;
  final ReaderOrientation orientation;
  final bool fixedToc;
  final bool pageNavButtons;

  ReaderSettings copyWith({
    String? fontFamily,
    double? fontSize,
    double? lineHeight,
    ReaderThemeKind? theme,
    ReaderPageLayout? pageLayout,
    ReaderOrientation? orientation,
    bool? fixedToc,
    bool? pageNavButtons,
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
    );
  }

  Map<String, dynamic> toJson() => {
    'fontFamily': fontFamily,
    'fontSize': fontSize,
    'lineHeight': lineHeight,
    'theme': theme.name,
    // Device-local layout preferences are omitted at their defaults so the
    // synced readerJson shape stays unchanged for existing installs.
    if (pageLayout != defaults.pageLayout) 'pageLayout': pageLayout.name,
    if (orientation != defaults.orientation) 'orientation': orientation.name,
    if (fixedToc != defaults.fixedToc) 'fixedToc': fixedToc,
    if (pageNavButtons != defaults.pageNavButtons)
      'pageNavButtons': pageNavButtons,
  };

  factory ReaderSettings.fromJson(Map<String, dynamic> json) {
    final font = json['fontFamily'];
    final size = json['fontSize'];
    final line = json['lineHeight'];
    final themeName = json['theme'];
    final theme = ReaderThemeKind.values.firstWhere(
      (t) => t.name == themeName,
      orElse: () => defaults.theme,
    );
    final pageLayout = ReaderPageLayout.values.firstWhere(
      (layout) => layout.name == json['pageLayout'],
      orElse: () => defaults.pageLayout,
    );
    final orientation = ReaderOrientation.values.firstWhere(
      (value) => value.name == json['orientation'],
      orElse: () => defaults.orientation,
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
      other.pageNavButtons == pageNavButtons;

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
