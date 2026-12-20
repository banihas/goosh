import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../config/platform_info.dart';
import '../../data/pdf_source.dart';

/// Thin wrapper around the system file picker so widget tests can substitute
/// a deterministic picker.
abstract interface class PdfFilePicker {
  Future<PickedPdfFile?> pickPdf();
}

class SystemPdfFilePicker implements PdfFilePicker {
  const SystemPdfFilePicker();

  @override
  Future<PickedPdfFile?> pickPdf() async {
    final file = await FilePicker.pickFile(
      type: FileType.custom,
      allowedExtensions: const ['pdf'],
    );
    if (file == null) return null;
    if (isWebTarget) {
      // The browser picker returns in-memory bytes on demand.
      return PickedPdfFile(name: file.name, bytes: await file.readAsBytes());
    }
    // Android's SAF picker copies the chosen document into the app cache and
    // reports a local file path so hashing/copying can stream from disk.
    return PickedPdfFile(name: file.name, path: file.path);
  }
}

final pdfFilePickerProvider = Provider<PdfFilePicker>(
  (ref) => const SystemPdfFilePicker(),
);

/// Picks a replacement cover image for a library book. Kept behind an
/// interface so widget tests can inject deterministic bytes.
abstract interface class CoverImagePicker {
  Future<Uint8List?> pickImage();
}

class SystemCoverImagePicker implements CoverImagePicker {
  const SystemCoverImagePicker();

  @override
  Future<Uint8List?> pickImage() async {
    final file = await FilePicker.pickFile(type: FileType.image);
    if (file == null) return null;
    return file.readAsBytes();
  }
}

final coverImagePickerProvider = Provider<CoverImagePicker>(
  (ref) => const SystemCoverImagePicker(),
);
