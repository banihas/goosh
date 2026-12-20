import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../../ui/theme.dart';

/// Persisted reader appearance preferences (`AppSettings.readerJson`).
@immutable
class ReaderSettings {
  const ReaderSettings({
    this.fontFamily = 'Literata',
    this.fontSize = 18,
    this.lineHeight = 1.55,
    this.theme = ReaderThemeKind.paper,
  });

  static const allowedFontFamilies = ['Literata', 'Inter'];
  static const minFontSize = 14.0;
  static const maxFontSize = 24.0;
  static const minLineHeight = 1.3;
  static const maxLineHeight = 1.8;

  static const defaults = ReaderSettings();

  final String fontFamily;
  final double fontSize;
  final double lineHeight;
  final ReaderThemeKind theme;

  ReaderSettings copyWith({
    String? fontFamily,
    double? fontSize,
    double? lineHeight,
    ReaderThemeKind? theme,
  }) {
    return ReaderSettings(
      fontFamily: fontFamily ?? this.fontFamily,
      fontSize: fontSize ?? this.fontSize,
      lineHeight: lineHeight ?? this.lineHeight,
      theme: theme ?? this.theme,
    );
  }

  ReaderSettings normalized() {
    return ReaderSettings(
      fontFamily: allowedFontFamilies.contains(fontFamily)
          ? fontFamily
          : defaults.fontFamily,
      fontSize: fontSize.clamp(minFontSize, maxFontSize).toDouble(),
      lineHeight: lineHeight.clamp(minLineHeight, maxLineHeight).toDouble(),
      theme: theme,
    );
  }

  Map<String, dynamic> toJson() => {
    'fontFamily': fontFamily,
    'fontSize': fontSize,
    'lineHeight': lineHeight,
    'theme': theme.name,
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
    return ReaderSettings(
      fontFamily: font is String ? font : defaults.fontFamily,
      fontSize: size is num ? size.toDouble() : defaults.fontSize,
      lineHeight: line is num ? line.toDouble() : defaults.lineHeight,
      theme: theme,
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
      other.theme == theme;

  @override
  int get hashCode => Object.hash(fontFamily, fontSize, lineHeight, theme);
}
