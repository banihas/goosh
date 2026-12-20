import 'dart:typed_data';

/// A picked or dropped PDF, represented either by a local file path (Android,
/// hardware IO) or by in-memory bytes (browser picker/drop, tests).
class PickedPdfFile {
  const PickedPdfFile({required this.name, this.path, this.bytes});

  /// Original file name with `.pdf` extension.
  final String name;

  /// Local filesystem path when available (Android).
  final String? path;

  /// File contents when available (web picker/drop, tests).
  final Uint8List? bytes;

  PickedPdfFile withPath(String path) =>
      PickedPdfFile(name: name, path: path, bytes: bytes);
}
