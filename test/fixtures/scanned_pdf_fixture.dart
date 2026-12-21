import 'dart:typed_data';

import 'package:image/image.dart' as img;

import 'pdf_fixtures.dart';

const int _pagePixelWidth = 612;
const int _pagePixelHeight = 792;

/// Builds a deterministic image-only (scanned-style) PDF whose pages contain
/// rasterized text drawn with a bitmap font. It has no PDF text operators, so
/// text extraction reliably detects it as scanned and emits ScannedPdfException.
///
/// Used to test detection, OCR pipeline integration, cancel/error cleanup, and
/// rendering/search/narration on OCR output. Real local OCR reads the rendered
/// bitmap text in Chrome/Android; VM tests inject a deterministic OCR engine.
PdfFixture scannedOcrFixture() {
  return PdfFixture(
    title: 'Scanned Harbor Notes',
    author: 'OCR Fixture',
    pages: [
      FixturePage(
        images: [
          FixtureImage(
            x: 0,
            y: 0,
            width: 612,
            height: 792,
            pixelWidth: _pagePixelWidth,
            pixelHeight: _pagePixelHeight,
            rgbPixels: _renderPageText(const [
              'SCANNED HARBOR NOTES',
              'The morning light',
              'crossed the quiet',
              'harbor at dawn.',
              'Gulls circled above',
              'the old stone pier.',
            ]),
          ),
        ],
      ),
      FixturePage(
        images: [
          FixtureImage(
            x: 0,
            y: 0,
            width: 612,
            height: 792,
            pixelWidth: _pagePixelWidth,
            pixelHeight: _pagePixelHeight,
            rgbPixels: _renderPageText(const [
              'CHAPTER TWO',
              'A careful reader',
              'notices each idea.',
              'Narration follows',
              'the printed text.',
              'Highlights keep the',
              'reading place intact.',
            ]),
          ),
        ],
      ),
    ],
  );
}

Uint8List scannedOcrPdfBytes() => scannedOcrFixture().build();

List<int> _renderPageText(List<String> lines) {
  final image = img.Image(width: _pagePixelWidth, height: _pagePixelHeight);
  img.fill(image, color: img.ColorRgb8(255, 255, 255));
  var y = 64;
  for (final line in lines) {
    img.drawString(
      image,
      line,
      font: img.arial48,
      x: 32,
      y: y,
      color: img.ColorRgb8(0, 0, 0),
    );
    y += 76;
  }
  final bytes = <int>[];
  for (var py = 0; py < image.height; py++) {
    for (var px = 0; px < image.width; px++) {
      final pixel = image.getPixel(px, py);
      bytes
        ..add(pixel.r.toInt())
        ..add(pixel.g.toInt())
        ..add(pixel.b.toInt());
    }
  }
  return bytes;
}
