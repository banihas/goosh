import 'dart:async';
import 'dart:typed_data';

import 'package:image/image.dart' as img;
import 'package:path/path.dart' as p;
import 'package:pdfrx/pdfrx.dart';

import '../../data/pdf_source.dart';
import 'extraction_types.dart';
import 'pdf_metadata.dart';
import 'pdf_metadata_loader_io.dart'
    if (dart.library.js_interop) 'pdf_metadata_loader_web.dart'
    as metadata_loader;
import 'text_layout.dart';

typedef PdfDocumentOpener = Future<PdfDocument> Function(PickedPdfFile source);

Future<PdfDocument> _defaultOpen(PickedPdfFile source) {
  final bytes = source.bytes;
  if (bytes != null) {
    return PdfDocument.openData(bytes, sourceName: source.name);
  }
  final path = source.path;
  if (path != null) {
    return PdfDocument.openFile(path);
  }
  throw ArgumentError('PickedPdfFile has neither bytes nor path');
}

class _OutlineNode {
  const _OutlineNode({
    required this.title,
    required this.page,
    required this.children,
  });

  final String title;
  final int page;
  final List<_OutlineNode> children;
}

class _FlatBlock {
  const _FlatBlock({
    required this.pageNumber,
    required this.kind,
    required this.text,
  });

  final int pageNumber;
  final ParagraphKind kind;
  final String text;
}

class _ChapterSpec {
  const _ChapterSpec({
    required this.title,
    required this.start,
    required this.end,
    required this.startPage,
  });

  final String title;
  final int start;
  final int end;
  final int startPage;
}

/// Extracts a text-based PDF into deterministic chapters, paragraphs, nested
/// TOC entries, and an optional page-1 cover. Pure layout is delegated to
/// [TextLayout]; this class handles PDF I/O, rejection rules, outline mapping
/// and deterministic ID assignment.
class PdfExtractor {
  PdfExtractor({
    PdfDocumentOpener? openDocument,
    PdfMetadataReader? metadataReader,
    this.renderCovers = true,
  }) : _openDocument = openDocument ?? _defaultOpen,
       _metadataReader = metadataReader ?? const PdfMetadataReader();

  final PdfDocumentOpener _openDocument;
  final PdfMetadataReader _metadataReader;
  final bool renderCovers;

  /// Convenience for local-file callers (Android/tests).
  Future<ExtractionResult> extract(
    String path, {
    required String sourceFileName,
    void Function(ExtractionProgress progress)? onProgress,
  }) {
    return extractSource(
      PickedPdfFile(name: sourceFileName, path: path),
      sourceFileName: sourceFileName,
      onProgress: onProgress,
    );
  }

  /// Extracts from a path (Android) or in-memory bytes (web/test picker).
  Future<ExtractionResult> extractSource(
    PickedPdfFile source, {
    required String sourceFileName,
    void Function(ExtractionProgress progress)? onProgress,
  }) async {
    final PdfDocument document;
    try {
      document = await _openDocument(source);
    } on PdfPasswordException {
      throw const PasswordProtectedPdfException();
    } catch (_) {
      throw const PdfExtractionFailedException();
    }

    try {
      if (document.isEncrypted) {
        throw const PasswordProtectedPdfException();
      }
      final pages = document.pages;
      final pageCount = pages.length;
      if (pageCount == 0) {
        throw const PdfExtractionFailedException();
      }

      final PdfMetadata metadata;
      final sourceBytes = source.bytes;
      if (sourceBytes != null) {
        metadata = await _metadataReader.readBytes(sourceBytes);
      } else if (source.path != null) {
        metadata = await metadata_loader.readPdfMetadataFromPath(source.path!);
      } else {
        metadata = const PdfMetadata();
      }

      // 1. Extract text page by page and normalise to upright fragments.
      final inputs = <PageLayoutInput>[];
      var totalNonWhitespace = 0;
      var blankPages = 0;
      for (var i = 0; i < pageCount; i++) {
        onProgress?.call(
          ExtractionProgress(
            stage: 'Reading pages',
            page: i + 1,
            pageCount: pageCount,
          ),
        );
        final page = pages[i];
        PdfPageText structured;
        try {
          structured = await page.loadStructuredText(ensureLoaded: true);
        } catch (_) {
          structured = const PdfPageText(
            pageNumber: 0,
            fullText: '',
            charRects: [],
            fragments: [],
          );
        }
        final nonWhitespace = structured.fullText
            .replaceAll(RegExp(r'\s+'), '')
            .length;
        totalNonWhitespace += nonWhitespace;
        if (nonWhitespace == 0) blankPages++;

        final pageWidth = page.width;
        final pageHeight = page.height;
        final quarterTurns = page.rotation.index;
        final fragments = <LayoutFragment>[];
        for (final fragment in structured.fragments) {
          final text = fragment.text;
          if (text.trim().isEmpty) continue;
          final bounds = fragment.bounds;
          fragments.add(
            TextLayout.normalizeRect(
              text: text,
              left: bounds.left,
              pdfTop: bounds.top,
              right: bounds.right,
              pdfBottom: bounds.bottom,
              pageWidth: pageWidth,
              pageHeight: pageHeight,
              quarterTurnsClockwise: quarterTurns,
            ),
          );
        }
        inputs.add(
          PageLayoutInput(
            pageNumber: i + 1,
            width: pageWidth,
            height: pageHeight,
            fragments: fragments,
          ),
        );
        // Yield so the import dialog remains responsive.
        await Future<void>.delayed(Duration.zero);
      }

      // 2. Reject unsupported documents.
      final blankRatio = blankPages / pageCount;
      if (blankRatio >= 0.8) {
        throw const ScannedPdfException();
      }
      if (totalNonWhitespace < 500) {
        throw const InsufficientTextPdfException();
      }

      onProgress?.call(
        ExtractionProgress(
          stage: 'Building chapters',
          page: pageCount,
          pageCount: pageCount,
        ),
      );

      // 3. Pure reading-order layout.
      final layout = TextLayout.layoutDocument(inputs);
      final flatBlocks = <_FlatBlock>[];
      final pageBlockIndices = <int, List<int>>{};
      for (final page in layout.pages) {
        final indices = <int>[];
        if (page.blocks.isEmpty) {
          indices.add(flatBlocks.length);
          flatBlocks.add(
            _FlatBlock(
              pageNumber: page.pageNumber,
              kind: ParagraphKind.pagePlaceholder,
              text: 'Page ${page.pageNumber}',
            ),
          );
        } else {
          for (final block in page.blocks) {
            indices.add(flatBlocks.length);
            flatBlocks.add(
              _FlatBlock(
                pageNumber: page.pageNumber,
                kind: block.kind,
                text: block.text,
              ),
            );
          }
        }
        pageBlockIndices[page.pageNumber] = indices;
      }

      // 4. Outline (with unresolved destinations omitted and children promoted).
      List<PdfOutlineNode> rawOutline = const [];
      try {
        rawOutline = await document.loadOutline();
      } catch (_) {
        rawOutline = const [];
      }
      final outline = _flattenOutline(rawOutline, pageCount);

      // 5. Build chapters, TOC entries and flat -> chapter mapping.
      final structure = _buildStructure(
        outline: outline,
        flatBlocks: flatBlocks,
        pageBlockIndices: pageBlockIndices,
      );

      // 6. Deterministic IDs in reading order.
      final chapters = <ExtractedChapter>[];
      for (var i = 0; i < structure.specs.length; i++) {
        final spec = structure.specs[i];
        chapters.add(
          ExtractedChapter(
            id: structure.chapterIds[i],
            title: spec.title,
            orderIndex: i,
            startPage: spec.startPage,
          ),
        );
      }
      final paragraphs = <ExtractedParagraph>[];
      for (var i = 0; i < flatBlocks.length; i++) {
        final block = flatBlocks[i];
        final chapterIndex = _chapterIndexForFlat(structure.specs, i);
        paragraphs.add(
          ExtractedParagraph(
            id: _paragraphId(i),
            chapterId: structure.chapterIds[chapterIndex],
            orderIndex: i,
            kind: block.kind,
            text: block.text,
            sourcePage: block.pageNumber,
          ),
        );
      }

      // 7. Render page 1 to a 600px-tall JPEG cover; failure is non-fatal.
      Uint8List? coverJpeg;
      if (renderCovers) {
        coverJpeg = await _renderCover(pages.first);
      }

      final rawTitle = metadata.title?.trim();
      final rawAuthor = metadata.author?.trim();
      final fallbackTitle = p.basenameWithoutExtension(sourceFileName).trim();
      return ExtractionResult(
        title: (rawTitle != null && rawTitle.isNotEmpty)
            ? rawTitle
            : (fallbackTitle.isNotEmpty ? fallbackTitle : 'Untitled'),
        author: (rawAuthor != null && rawAuthor.isNotEmpty)
            ? rawAuthor
            : 'Unknown author',
        pageCount: pageCount,
        chapters: chapters,
        paragraphs: paragraphs,
        tocEntries: structure.tocEntries,
        coverJpeg: coverJpeg,
      );
    } on ExtractionException {
      rethrow;
    } catch (_) {
      throw const PdfExtractionFailedException();
    } finally {
      try {
        await document.dispose();
      } catch (_) {
        // Ignore disposal failures; the document is no longer used.
      }
    }
  }

  static List<_OutlineNode> _flattenOutline(
    List<PdfOutlineNode> nodes,
    int pageCount,
  ) {
    final out = <_OutlineNode>[];
    for (final node in nodes) {
      final page = node.dest?.pageNumber;
      final children = _flattenOutline(node.children, pageCount);
      if (page != null && page >= 1 && page <= pageCount) {
        final title = node.title.trim();
        out.add(
          _OutlineNode(
            title: title.isEmpty ? 'Untitled' : title,
            page: page,
            children: children,
          ),
        );
      } else {
        // Unresolved destination: omit the node and promote its children.
        out.addAll(children);
      }
    }
    return out;
  }

  static String _normalizeTitle(String text) =>
      text.toLowerCase().replaceAll(RegExp(r'\s+'), ' ').trim();

  static int _resolveTarget(
    _OutlineNode node,
    List<_FlatBlock> blocks,
    Map<int, List<int>> pageBlockIndices,
  ) {
    final indices = pageBlockIndices[node.page];
    if (indices == null || indices.isEmpty) {
      return blocks.isEmpty ? 0 : blocks.length - 1;
    }
    final normalizedTitle = _normalizeTitle(node.title);
    for (final index in indices) {
      final block = blocks[index];
      if (block.kind == ParagraphKind.heading &&
          _normalizeTitle(block.text) == normalizedTitle) {
        return index;
      }
    }
    return indices.first;
  }

  static int _chapterIndexForFlat(List<_ChapterSpec> specs, int flatIndex) {
    for (var i = 0; i < specs.length; i++) {
      if (flatIndex >= specs[i].start && flatIndex < specs[i].end) return i;
    }
    var best = 0;
    for (var i = 0; i < specs.length; i++) {
      if (specs[i].start <= flatIndex) best = i;
    }
    return best;
  }

  static String _chapterId(int index) =>
      'c${(index + 1).toString().padLeft(4, '0')}';

  static String _paragraphId(int flatIndex) =>
      'p${(flatIndex + 1).toString().padLeft(6, '0')}';

  static String _tocId(int index) =>
      't${(index + 1).toString().padLeft(4, '0')}';

  _Structure _buildStructure({
    required List<_OutlineNode> outline,
    required List<_FlatBlock> flatBlocks,
    required Map<int, List<int>> pageBlockIndices,
  }) {
    if (flatBlocks.isEmpty) {
      throw const PdfExtractionFailedException();
    }
    final tocEntries = <ExtractedTocEntry>[];
    var tocCounter = 0;

    if (outline.isNotEmpty) {
      final targets = <int>[];
      for (final node in outline) {
        targets.add(_resolveTarget(node, flatBlocks, pageBlockIndices));
      }
      for (var i = 1; i < targets.length; i++) {
        if (targets[i] < targets[i - 1]) targets[i] = targets[i - 1];
      }
      final specs = <_ChapterSpec>[];
      if (targets.first > 0) {
        specs.add(
          _ChapterSpec(
            title: 'Front matter',
            start: 0,
            end: targets.first,
            startPage: flatBlocks.first.pageNumber,
          ),
        );
      }
      final baseOffset = specs.length;
      for (var i = 0; i < outline.length; i++) {
        final start = targets[i];
        final end = i + 1 < targets.length ? targets[i + 1] : flatBlocks.length;
        specs.add(
          _ChapterSpec(
            title: outline[i].title,
            start: start,
            end: end,
            startPage: outline[i].page,
          ),
        );
      }
      final chapterIds = [
        for (var i = 0; i < specs.length; i++) _chapterId(i),
      ];

      String nextId() {
        final id = _tocId(tocCounter);
        tocCounter++;
        return id;
      }

      void addEntry(
        _OutlineNode node,
        String? parentId,
        int depth, {
        int? topTarget,
        int? topChapterIndex,
      }) {
        final id = nextId();
        final targetFlat =
            topTarget ?? _resolveTarget(node, flatBlocks, pageBlockIndices);
        final chapterIndex =
            topChapterIndex ?? _chapterIndexForFlat(specs, targetFlat);
        tocEntries.add(
          ExtractedTocEntry(
            id: id,
            parentId: parentId,
            title: node.title,
            depth: depth,
            orderIndex: tocEntries.length,
            targetChapterId: chapterIds[chapterIndex],
            targetParagraphId: _paragraphId(targetFlat),
          ),
        );
        for (final child in node.children) {
          addEntry(child, id, depth + 1);
        }
      }

      for (var i = 0; i < outline.length; i++) {
        addEntry(
          outline[i],
          null,
          0,
          topTarget: targets[i],
          topChapterIndex: baseOffset + i,
        );
      }
      return _Structure(
        specs: specs,
        chapterIds: chapterIds,
        tocEntries: tocEntries,
      );
    }

    // Empty outline: detect headings (already classified by TextLayout).
    final headingIndices = <int>[];
    for (var i = 0; i < flatBlocks.length; i++) {
      if (flatBlocks[i].kind == ParagraphKind.heading) headingIndices.add(i);
    }

    if (headingIndices.isNotEmpty) {
      final specs = <_ChapterSpec>[];
      if (headingIndices.first > 0) {
        specs.add(
          _ChapterSpec(
            title: 'Front matter',
            start: 0,
            end: headingIndices.first,
            startPage: flatBlocks.first.pageNumber,
          ),
        );
      }
      final baseOffset = specs.length;
      for (var i = 0; i < headingIndices.length; i++) {
        final start = headingIndices[i];
        final end = i + 1 < headingIndices.length
            ? headingIndices[i + 1]
            : flatBlocks.length;
        specs.add(
          _ChapterSpec(
            title: flatBlocks[start].text.trim(),
            start: start,
            end: end,
            startPage: flatBlocks[start].pageNumber,
          ),
        );
      }
      final chapterIds = [
        for (var i = 0; i < specs.length; i++) _chapterId(i),
      ];
      for (var i = 0; i < headingIndices.length; i++) {
        final headingIndex = headingIndices[i];
        tocEntries.add(
          ExtractedTocEntry(
            id: _tocId(i),
            parentId: null,
            title: flatBlocks[headingIndex].text.trim(),
            depth: 0,
            orderIndex: i,
            targetChapterId: chapterIds[baseOffset + i],
            targetParagraphId: _paragraphId(headingIndex),
          ),
        );
      }
      return _Structure(
        specs: specs,
        chapterIds: chapterIds,
        tocEntries: tocEntries,
      );
    }

    // No outline and no headings: one Document chapter with a TOC entry per
    // text page.
    final specs = [
      _ChapterSpec(
        title: 'Document',
        start: 0,
        end: flatBlocks.length,
        startPage: flatBlocks.first.pageNumber,
      ),
    ];
    final chapterIds = [_chapterId(0)];
    for (final pageNumber in pageBlockIndices.keys.toList()..sort()) {
      final indices = pageBlockIndices[pageNumber]!;
      final isTextPage = indices.any(
        (i) => flatBlocks[i].kind != ParagraphKind.pagePlaceholder,
      );
      if (!isTextPage) continue;
      tocEntries.add(
        ExtractedTocEntry(
          id: _tocId(tocEntries.length),
          parentId: null,
          title: 'Page $pageNumber',
          depth: 0,
          orderIndex: tocEntries.length,
          targetChapterId: chapterIds.first,
          targetParagraphId: _paragraphId(indices.first),
        ),
      );
    }
    return _Structure(
      specs: specs,
      chapterIds: chapterIds,
      tocEntries: tocEntries,
    );
  }

  static Future<Uint8List?> _renderCover(PdfPage page) async {
    try {
      final pageWidth = page.width;
      final pageHeight = page.height;
      if (pageWidth <= 0 || pageHeight <= 0) return null;
      const targetHeight = 600;
      final targetWidth = (targetHeight * pageWidth / pageHeight)
          .round()
          .clamp(1, 2000);
      final rendered = await page.render(
        fullWidth: targetWidth.toDouble(),
        fullHeight: targetHeight.toDouble(),
        width: targetWidth,
        height: targetHeight,
      );
      if (rendered == null) return null;
      try {
        final pixels = rendered.pixels;
        final image = img.Image.fromBytes(
          width: rendered.width,
          height: rendered.height,
          bytes: pixels.buffer,
          bytesOffset: pixels.offsetInBytes,
          numChannels: 4,
          order: img.ChannelOrder.bgra,
        );
        return img.encodeJpg(image, quality: 85);
      } finally {
        rendered.dispose();
      }
    } catch (_) {
      return null;
    }
  }
}

class _Structure {
  const _Structure({
    required this.specs,
    required this.chapterIds,
    required this.tocEntries,
  });

  final List<_ChapterSpec> specs;
  final List<String> chapterIds;
  final List<ExtractedTocEntry> tocEntries;
}
