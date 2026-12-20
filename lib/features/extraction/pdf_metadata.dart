import 'dart:convert';
import 'dart:typed_data';

class PdfMetadata {
  const PdfMetadata({this.title, this.author});

  final String? title;
  final String? author;
}

/// Reads the document information dictionary (`/Title`, `/Author`) from PDF
/// bytes. PDFium's Dart API does not expose metadata; returning nulls is
/// acceptable and callers fall back to the filename.
class PdfMetadataReader {
  const PdfMetadataReader();

  Future<PdfMetadata> readBytes(Uint8List bytes) async => parseBytes(bytes);

  PdfMetadata parseBytes(Uint8List bytes) {
    if (bytes.isEmpty) return const PdfMetadata();
    final text = latin1.decode(bytes, allowInvalid: true);
    return PdfMetadata(
      title: _extractInfoString(text, 'Title'),
      author: _extractInfoString(text, 'Author'),
    );
  }

  static String? _extractInfoString(String text, String key) {
    final pattern = RegExp('/$key\\s*');
    for (final match in pattern.allMatches(text)) {
      var i = match.end;
      while (i < text.length && _isWhitespace(text.codeUnitAt(i))) {
        i++;
      }
      if (i >= text.length) continue;
      final c = text.codeUnitAt(i);
      List<int>? bytes;
      if (c == 0x28 /* ( */) {
        bytes = _parseLiteralString(text, i);
      } else if (c == 0x3C /* < */) {
        if (i + 1 < text.length && text.codeUnitAt(i + 1) == 0x3C) continue;
        bytes = _parseHexString(text, i + 1);
      }
      if (bytes == null) continue;
      final value = _decodePdfText(bytes).trim();
      if (value.isNotEmpty) return value;
    }
    return null;
  }

  static bool _isWhitespace(int c) =>
      c == 0x00 ||
      c == 0x09 ||
      c == 0x0A ||
      c == 0x0C ||
      c == 0x0D ||
      c == 0x20;

  static List<int>? _parseLiteralString(String text, int openIndex) {
    final out = <int>[];
    var depth = 1;
    var i = openIndex + 1;
    while (i < text.length) {
      final c = text.codeUnitAt(i);
      if (c == 0x5C /* \ */) {
        i++;
        if (i >= text.length) break;
        final e = text.codeUnitAt(i);
        switch (e) {
          case 0x6E: // n
            out.add(0x0A);
            i++;
          case 0x72: // r
            out.add(0x0D);
            i++;
          case 0x74: // t
            out.add(0x09);
            i++;
          case 0x62: // b
            out.add(0x08);
            i++;
          case 0x66: // f
            out.add(0x0C);
            i++;
          case 0x28:
          case 0x29:
          case 0x5C:
            out.add(e);
            i++;
          case 0x0D:
            i++;
            if (i < text.length && text.codeUnitAt(i) == 0x0A) i++;
          case 0x0A:
            i++;
          default:
            if (e >= 0x30 && e <= 0x37) {
              var value = 0;
              var digits = 0;
              while (i < text.length && digits < 3) {
                final d = text.codeUnitAt(i);
                if (d < 0x30 || d > 0x37) break;
                value = value * 8 + (d - 0x30);
                i++;
                digits++;
              }
              out.add(value & 0xFF);
            } else {
              out.add(e & 0xFF);
              i++;
            }
        }
        continue;
      }
      if (c == 0x28) {
        depth++;
        out.add(c);
        i++;
        continue;
      }
      if (c == 0x29) {
        depth--;
        if (depth == 0) break;
        out.add(c);
        i++;
        continue;
      }
      out.add(c & 0xFF);
      i++;
    }
    return depth == 0 ? out : null;
  }

  static List<int>? _parseHexString(String text, int start) {
    final hex = StringBuffer();
    var i = start;
    while (i < text.length) {
      final c = text.codeUnitAt(i);
      if (c == 0x3E /* > */) break;
      if (!_isWhitespace(c)) hex.writeCharCode(c);
      i++;
    }
    var digits = hex.toString();
    if (digits.length.isOdd) digits = '${digits}0';
    final out = <int>[];
    for (var j = 0; j + 1 < digits.length; j += 2) {
      final value = int.tryParse(digits.substring(j, j + 2), radix: 16);
      if (value == null) return null;
      out.add(value);
    }
    return out;
  }

  static String _decodePdfText(List<int> bytes) {
    if (bytes.length >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF) {
      return _decodeUtf16Be(bytes.sublist(2));
    }
    if (bytes.length >= 3 &&
        bytes[0] == 0xEF &&
        bytes[1] == 0xBB &&
        bytes[2] == 0xBF) {
      return utf8.decode(bytes.sublist(3), allowMalformed: true);
    }
    if (bytes.length.isEven && bytes.isNotEmpty) {
      var nulCount = 0;
      for (var i = 0; i < bytes.length; i += 2) {
        if (bytes[i] == 0) nulCount++;
      }
      if (nulCount > bytes.length ~/ 4) return _decodeUtf16Be(bytes);
    }
    return latin1.decode(bytes);
  }

  static String _decodeUtf16Be(List<int> bytes) {
    final units = <int>[];
    for (var i = 0; i + 1 < bytes.length; i += 2) {
      units.add((bytes[i] << 8) | bytes[i + 1]);
    }
    final filtered = units.where((u) => u != 0).toList();
    return String.fromCharCodes(filtered);
  }
}
