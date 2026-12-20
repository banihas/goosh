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
    final result = await FilePicker.platform.pickFiles(
      type: FileType.custom,
      allowedExtensions: const ['pdf'],
      allowMultiple: false,
      // The browser picker returns in-memory bytes; Android returns a path so
      // hashing and copying can stream from disk.
      withData: isWebTarget,
    );
    if (result == null || result.files.isEmpty) return null;
    final file = result.files.single;
    if (isWebTarget) {
      return PickedPdfFile(name: file.name, bytes: file.bytes);
    }
    return PickedPdfFile(name: file.name, path: file.path);
  }
}

final pdfFilePickerProvider = Provider<PdfFilePicker>(
  (ref) => const SystemPdfFilePicker(),
);
