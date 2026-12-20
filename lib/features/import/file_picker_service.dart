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
