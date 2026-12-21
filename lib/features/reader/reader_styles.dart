import 'package:flutter/painting.dart';

import '../../ui/theme.dart';
import 'pagination/paginator.dart';
import 'reader_settings.dart';

PaginationStyle paginationStyleFor(
  ReaderSettings settings,
  ReaderPalette palette,
) {
  final body = TextStyle(
    fontFamily: settings.fontFamily,
    fontFamilyFallback: pageVoiceFontFallback(settings.fontFamily),
    fontSize: settings.fontSize,
    height: settings.lineHeight,
    color: palette.ink,
    fontWeight: FontWeight.w400,
    letterSpacing: settings.letterSpacing * settings.fontSize,
    wordSpacing: settings.wordSpacing * settings.fontSize,
  );
  final heading = body.copyWith(
    fontSize: settings.fontSize * 1.45,
    fontWeight: FontWeight.w600,
    height: (settings.lineHeight * 0.9).clamp(1.15, 1.45).toDouble(),
  );
  final quote = body.copyWith(
    fontStyle: FontStyle.italic,
    color: palette.ink.withValues(alpha: 0.9),
  );
  final code = body.copyWith(
    fontFamily: kCodeFontFamily,
    fontFamilyFallback: const [kUiFontFamily, kDisplayFontFamily],
    fontSize: settings.fontSize * 0.9,
    height: (settings.lineHeight * 0.95).clamp(1.3, 1.6).toDouble(),
    letterSpacing: 0,
  );
  return PaginationStyle(
    bodyStyle: body,
    headingStyle: heading,
    quoteStyle: quote,
    codeStyle: code,
    inlineCodeStyle: inlineCodeTextStyle(body),
    paragraphSpacing: settings.fontSize * settings.paragraphSpacing,
    headingSpacing: settings.fontSize * (settings.paragraphSpacing + 0.35),
  );
}
