import 'pdf_metadata.dart';

/// Web extraction always passes in-memory bytes to the pure byte parser.
Future<PdfMetadata> readPdfMetadataFromPath(String path) async =>
    const PdfMetadata();
