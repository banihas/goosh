import 'dart:async';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';

class _DigestCollector implements Sink<Digest> {
  Digest? value;

  @override
  void add(Digest data) {
    value = data;
  }

  @override
  void close() {}
}

/// Streams [stream] through SHA-256 without buffering the whole input.
Future<String> hashByteStream(
  Stream<List<int>> stream, {
  int? totalBytes,
  void Function(int processedBytes, int totalBytes)? onProgress,
}) async {
  final collector = _DigestCollector();
  final input = sha256.startChunkedConversion(collector);
  var processed = 0;
  await for (final chunk in stream) {
    input.add(chunk);
    processed += chunk.length;
    onProgress?.call(processed, totalBytes ?? 0);
  }
  input.close();
  final digest = collector.value;
  if (digest == null) {
    throw StateError('SHA-256 digest was not produced');
  }
  return digest.toString();
}

/// Hashes in-memory bytes in chunks, yielding between chunks so large files
/// do not block the UI isolate.
Future<String> hashBytes(
  Uint8List bytes, {
  void Function(int processedBytes, int totalBytes)? onProgress,
  int chunkSize = 64 * 1024,
}) async {
  final collector = _DigestCollector();
  final input = sha256.startChunkedConversion(collector);
  final total = bytes.length;
  var offset = 0;
  while (offset < total) {
    final end = (offset + chunkSize < total) ? offset + chunkSize : total;
    input.add(Uint8List.sublistView(bytes, offset, end));
    offset = end;
    onProgress?.call(offset, total);
    await Future<void>.delayed(Duration.zero);
  }
  input.close();
  final digest = collector.value;
  if (digest == null) {
    throw StateError('SHA-256 digest was not produced');
  }
  return digest.toString();
}
