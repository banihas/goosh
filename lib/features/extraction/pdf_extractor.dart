import 'dart:async';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:image/image.dart' as img;
import 'package:path/path.dart' as p;
import 'package:pdfrx/pdfrx.dart';

import '../../data/pdf_source.dart';
import 'code_detection.dart';
import 'extraction_types.dart';
import 'pdf_metadata.dart';
import 'pdf_metadata_loader_io.dart'
    if (dart.library.js_interop) 'pdf_metadata_loader_web.dart'
    as metadata_loader;
import 'paragraph_layout.dart';
import 'structural_analysis.dart';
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
    this.layoutBlock,
    this.pageWidth = 0,
    this.pageHeight = 0,
  });

  final int pageNumber;
  final ParagraphKind kind;
  final String text;
  final LayoutBlock? layoutBlock;
  final double pageWidth;
  final double pageHeight;
}

class _PageExtractInfo {
  _PageExtractInfo({
    required this.page,
    required this.pageNumber,
    required this.uprightWidth,
    required this.uprightHeight,
    required this.rotation,
    required this.unrotatedWidth,
    required this.unrotatedHeight,
  });

  final PdfPage page;
  final int pageNumber;
  final double uprightWidth;
  final double uprightHeight;
  final int rotation;
  final double unrotatedWidth;
  final double unrotatedHeight;
}

class _RawImagePlacement {
  _RawImagePlacement({
    required this.pageNumber,
    required this.left,
    required this.top,
    required this.right,
    required this.bottom,
    required this.intrinsicWidth,
    required this.intrinsicHeight,
    required this.object,
    required this.order,
  });

  final int pageNumber;
  double left;
  double top;
  double right;
  double bottom;
  int intrinsicWidth;
  int intrinsicHeight;
  PdfPageImageObject object;
  final int order;
  int componentCount = 1;

  double get width => right - left;
  double get height => bottom - top;
}

class _PendingFigure {
  _PendingFigure({
    required this.insertionIndex,
    required this.captionIndex,
    required this.sourcePage,
    required this.left,
    required this.top,
    required this.width,
    required this.height,
    required this.intrinsicWidth,
    required this.intrinsicHeight,
    required this.kind,
    required this.label,
    required this.imageBytes,
    required this.structural,
    required this.sortTop,
    required this.sortLeft,
  });

  final int insertionIndex;
  final int? captionIndex;
  final int sourcePage;
  final double left;
  final double top;
  final double width;
  final double height;
  final int intrinsicWidth;
  final int intrinsicHeight;
  final String kind;
  final String label;
  final Uint8List imageBytes;
  final Set<StructuralCategory> structural;
  final double sortTop;
  final double sortLeft;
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
      final pageInfos = <_PageExtractInfo>[];
      final rawImages = <_RawImagePlacement>[];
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

        // pdfrx exposes page.width/height already rotated. TextLayout expects
        // unrotated dimensions alongside quarter-turn rotation so its output
        // ends up in upright, rotated-page coordinates.
        final uprightWidth = page.width;
        final uprightHeight = page.height;
        final quarterTurns = page.rotation.index;
        final oddRotation = quarterTurns.isOdd;
        final unrotatedWidth = oddRotation ? uprightHeight : uprightWidth;
        final unrotatedHeight = oddRotation ? uprightWidth : uprightHeight;
        final pageInfo = _PageExtractInfo(
          page: page,
          pageNumber: i + 1,
          uprightWidth: uprightWidth,
          uprightHeight: uprightHeight,
          rotation: quarterTurns,
          unrotatedWidth: unrotatedWidth,
          unrotatedHeight: unrotatedHeight,
        );
        pageInfos.add(pageInfo);

        final fragments = <LayoutFragment>[];
        for (final fragment in structured.fragments) {
          final text = fragment.text;
          if (text.trim().isEmpty) continue;
          final bounds = fragment.bounds;
          final isVertical =
              fragment.direction == PdfTextDirection.vrtl ||
              (bounds.height > bounds.width * 2 &&
                  text.trim().length >= 2);
          fragments.add(
            TextLayout.normalizeRect(
              text: text,
              left: bounds.left,
              pdfTop: bounds.top,
              right: bounds.right,
              pdfBottom: bounds.bottom,
              pageWidth: unrotatedWidth,
              pageHeight: unrotatedHeight,
              quarterTurnsClockwise: quarterTurns,
            ).copyWith(vertical: isVertical),
          );
        }
        inputs.add(
          PageLayoutInput(
            pageNumber: i + 1,
            width: uprightWidth,
            height: uprightHeight,
            fragments: fragments,
          ),
        );

        // Load placed image objects (raster XObjects) with normalized bounds.
        try {
          final images = await page.loadImages();
          var imageOrder = 0;
          for (final image in images) {
            final bounds = image.bounds;
            if (bounds.width <= 0 || bounds.height <= 0) continue;
            final normalized = TextLayout.normalizeRect(
              text: '',
              left: bounds.left,
              pdfTop: bounds.top,
              right: bounds.right,
              pdfBottom: bounds.bottom,
              pageWidth: unrotatedWidth,
              pageHeight: unrotatedHeight,
              quarterTurnsClockwise: quarterTurns,
            );
            if (uprightWidth <= 0 || uprightHeight <= 0) continue;
            final left = (normalized.left / uprightWidth).clamp(0.0, 1.0);
            final top = (normalized.top / uprightHeight).clamp(0.0, 1.0);
            final right = (normalized.right / uprightWidth).clamp(0.0, 1.0);
            final bottom = (normalized.bottom / uprightHeight)
                .clamp(0.0, 1.0);
            if (right <= left || bottom <= top) continue;
            rawImages.add(
              _RawImagePlacement(
                pageNumber: i + 1,
                left: left,
                top: top,
                right: right,
                bottom: bottom,
                intrinsicWidth: image.width,
                intrinsicHeight: image.height,
                object: image,
                order: imageOrder++,
              ),
            );
          }
        } catch (_) {
          // Image loading is best-effort; text extraction continues.
        }
        // Yield so the import dialog remains responsive.
        await Future<void>.delayed(Duration.zero);
      }

      // 2. Reject unsupported documents.
      final blankRatio = blankPages / pageCount;
      if (blankRatio >= 0.8) {
        throw ScannedPdfException(pageCount: pageCount);
      }
      if (totalNonWhitespace < 500) {
        throw InsufficientTextPdfException(pageCount: pageCount);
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
              pageWidth: page.width,
              pageHeight: page.height,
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
                layoutBlock: block,
                pageWidth: page.width,
                pageHeight: page.height,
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

      // 5b. Inline figures (raster XObjects + clipped vector regions) and
      // deterministic per-paragraph layout/classification metadata.
      final pendingFigures = await _extractPendingFigures(
        pageInfos: pageInfos,
        layout: layout,
        flatBlocks: flatBlocks,
        pageBlockIndices: pageBlockIndices,
        rawImages: rawImages,
      );
      // Merge code blocks that clearly continue across a page break, then
      // rebuild page indices and remap pending figure insertion points.
      final merged = _mergeCrossPageCodeBlocks(
        flatBlocks: flatBlocks,
        pageBlockIndices: pageBlockIndices,
      );
      flatBlocks
        ..clear()
        ..addAll(merged.blocks);
      pageBlockIndices
        ..clear()
        ..addAll(merged.pageBlockIndices);
      final remappedFigures = _remapPendingFigures(
        pending: pendingFigures,
        oldToNew: merged.oldToNew,
        oldCount: merged.oldCount,
        newCount: flatBlocks.length,
      );
      final paragraphLayouts = _buildParagraphLayouts(
        flatBlocks: flatBlocks,
        pendingFigures: remappedFigures,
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

      final figures = <ExtractedFigure>[];
      var figureOrder = 0;
      for (final pending in remappedFigures) {
        final insertionIndex = pending.insertionIndex.clamp(
          0,
          flatBlocks.length,
        );
        final hasBefore = insertionIndex < flatBlocks.length;
        final beforeParagraphId = hasBefore
            ? _paragraphId(insertionIndex)
            : null;
        final chapterBase = flatBlocks.isEmpty
            ? 0
            : insertionIndex.clamp(0, flatBlocks.length - 1);
        final chapterIndex = flatBlocks.isEmpty
            ? 0
            : _chapterIndexForFlat(structure.specs, chapterBase);
        final captionIndex = pending.captionIndex;
        final captionParagraphId =
            captionIndex != null && captionIndex >= 0 &&
                captionIndex < flatBlocks.length
            ? _paragraphId(captionIndex)
            : null;
        final label = captionIndex != null &&
                captionIndex >= 0 &&
                captionIndex < flatBlocks.length
            ? flatBlocks[captionIndex].text.trim()
            : pending.label;
        figures.add(
          ExtractedFigure(
            id: 'f${(figureOrder + 1).toString().padLeft(6, '0')}',
            chapterId: structure.chapterIds[chapterIndex],
            orderIndex: figureOrder,
            beforeParagraphId: beforeParagraphId,
            sourcePage: pending.sourcePage,
            left: pending.left,
            top: pending.top,
            width: pending.width,
            height: pending.height,
            intrinsicWidth: pending.intrinsicWidth,
            intrinsicHeight: pending.intrinsicHeight,
            kind: pending.kind,
            label: label.isEmpty ? pending.label : label,
            captionParagraphId: captionParagraphId,
            imageBytes: pending.imageBytes,
            structural: pending.structural,
          ),
        );
        figureOrder++;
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
        paragraphLayouts: paragraphLayouts,
        figures: figures,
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

  static final RegExp _anyCaptionRegex = RegExp(
    r'^(?:figure|fig\.?|table|chart|graph)\s*(?:[0-9]+(?:\.[0-9]+)?[a-z]?|[ivxlcdm]+)\b',
    caseSensitive: false,
  );
  static final RegExp _tableCaptionRegex = RegExp(
    r'^(?:table|chart|graph)\s*(?:[0-9]+(?:\.[0-9]+)?[a-z]?|[ivxlcdm]+)\b',
    caseSensitive: false,
  );

  static List<_RawImagePlacement> _mergeImagePlacements(
    List<_RawImagePlacement> placements,
  ) {
    final sorted = [...placements]
      ..sort((a, b) {
        final byTop = a.top.compareTo(b.top);
        if (byTop != 0) return byTop;
        final byLeft = a.left.compareTo(b.left);
        if (byLeft != 0) return byLeft;
        return a.order.compareTo(b.order);
      });
    final merged = <_RawImagePlacement>[];
    for (final placement in sorted) {
      _RawImagePlacement? target;
      for (final existing in merged) {
        final horizontalGap =
            math.max(existing.left, placement.left) -
            math.min(existing.right, placement.right);
        final verticalGap =
            math.max(existing.top, placement.top) -
            math.min(existing.bottom, placement.bottom);
        final overlaps = horizontalGap < 0 && verticalGap < 0;
        final adjacent =
            horizontalGap <= 0.015 && verticalGap <= 0.015;
        if (overlaps || adjacent) {
          target = existing;
          break;
        }
      }
      if (target == null) {
        merged.add(
          _RawImagePlacement(
            pageNumber: placement.pageNumber,
            left: placement.left,
            top: placement.top,
            right: placement.right,
            bottom: placement.bottom,
            intrinsicWidth: placement.intrinsicWidth,
            intrinsicHeight: placement.intrinsicHeight,
            object: placement.object,
            order: placement.order,
          ),
        );
      } else {
        target.left = math.min(target.left, placement.left);
        target.top = math.min(target.top, placement.top);
        target.right = math.max(target.right, placement.right);
        target.bottom = math.max(target.bottom, placement.bottom);
        final existingPixels =
            target.intrinsicWidth * target.intrinsicHeight;
        final newPixels =
            placement.intrinsicWidth * placement.intrinsicHeight;
        target.componentCount += placement.componentCount;
        if (newPixels > existingPixels) {
          target.object = placement.object;
          target.intrinsicWidth = placement.intrinsicWidth;
          target.intrinsicHeight = placement.intrinsicHeight;
        }
      }
    }
    return merged;
  }

  static bool _passesPreMergeFilter(_RawImagePlacement placement) {
    final width = placement.width;
    final height = placement.height;
    if (width <= 0 || height <= 0) return false;
    // Page backgrounds and full-page scans must not swallow real figures when
    // merged; drop them before component merging.
    if (width > 0.90 && height > 0.88) return false;
    if (width * height > 0.82) return false;
    // Tiny icons/bullets.
    if (width < 0.04 || height < 0.04) return false;
    if (width * height < 0.004) return false;
    // Thin rules/bars.
    if (width < 0.015 || height < 0.015) return false;
    final aspect = width > height ? width / height : height / width;
    if (aspect > 14) return false;
    if (placement.intrinsicWidth < 8 || placement.intrinsicHeight < 8) {
      return false;
    }
    return true;
  }

  static bool _passesRasterFilter(_RawImagePlacement placement) {
    if (!_passesPreMergeFilter(placement)) return false;
    // A merged figure may cover the whole page; treat that as a background.
    if (placement.width * placement.height > 0.82) return false;
    if (placement.width > 0.90 && placement.height > 0.88) return false;
    return true;
  }

  static int _bin(double value) => (value * 20).round();

  static String _placementKey(_RawImagePlacement placement) =>
      '${_bin(placement.left)},${_bin(placement.top)},'
      '${_bin(placement.width)},${_bin(placement.height)}';

  static Future<Uint8List?> _encodeImageObject(
    PdfPageImageObject object,
  ) async {
    PdfRawImage? raw;
    try {
      raw = await object.loadImage();
      if (raw == null || raw.width <= 0 || raw.height <= 0) return null;
      return _encodeBgraPixels(
        raw.pixels,
        raw.width,
        raw.height,
        maxDimension: 1400,
        quality: 86,
      );
    } catch (_) {
      return null;
    } finally {
      raw?.dispose();
    }
  }

  static Uint8List? _encodeBgraPixels(
    Uint8List pixels,
    int width,
    int height, {
    required int maxDimension,
    required int quality,
  }) {
    if (width <= 0 || height <= 0) return null;
    var image = img.Image.fromBytes(
      width: width,
      height: height,
      bytes: pixels.buffer,
      bytesOffset: pixels.offsetInBytes,
      numChannels: 4,
      order: img.ChannelOrder.bgra,
    );
    final longest = math.max(width, height);
    if (longest > maxDimension) {
      final scale = maxDimension / longest;
      final newWidth = math.max(1, (width * scale).round());
      final newHeight = math.max(1, (height * scale).round());
      image = img.copyResize(image, width: newWidth, height: newHeight);
    }
    return img.encodeJpg(image, quality: quality);
  }

  static bool _isBlankPdfImage(PdfImage image) {
    final pixels = image.pixels;
    final totalPixels = image.width * image.height;
    if (totalPixels <= 0 || pixels.length < totalPixels * 4) return true;
    final step = math.max(1, totalPixels ~/ 4000);
    var sampled = 0;
    var nonWhite = 0;
    for (var index = 0; index < totalPixels; index += step) {
      final offset = index * 4;
      final b = pixels[offset];
      final g = pixels[offset + 1];
      final r = pixels[offset + 2];
      sampled++;
      if (r < 242 || g < 242 || b < 242) nonWhite++;
    }
    return sampled == 0 || nonWhite < sampled * 0.01;
  }

  static Future<({Uint8List bytes, int width, int height})?>
  _renderNormalizedRegion(
    _PageExtractInfo info,
    NormalizedRect region,
  ) async {
    final pageWidth = info.uprightWidth;
    final pageHeight = info.uprightHeight;
    if (pageWidth <= 0 ||
        pageHeight <= 0 ||
        region.width <= 0 ||
        region.height <= 0) {
      return null;
    }
    final scale = math.min(
      2.0,
      math.min(1600 / pageWidth, 1800 / pageHeight),
    );
    final fullWidth = math.max(1, (pageWidth * scale).round());
    final fullHeight = math.max(1, (pageHeight * scale).round());
    final x = (region.left * fullWidth).floor().clamp(0, fullWidth - 1);
    final y = (region.top * fullHeight).floor().clamp(0, fullHeight - 1);
    final width = ((region.right * fullWidth).ceil() - x).clamp(
      1,
      fullWidth - x,
    );
    final height = ((region.bottom * fullHeight).ceil() - y).clamp(
      1,
      fullHeight - y,
    );
    PdfImage? rendered;
    try {
      rendered = await info.page.render(
        x: x,
        y: y,
        width: width,
        height: height,
        fullWidth: fullWidth.toDouble(),
        fullHeight: fullHeight.toDouble(),
      );
      if (rendered == null ||
          rendered.width < 20 ||
          rendered.height < 20 ||
          _isBlankPdfImage(rendered)) {
        return null;
      }
      final bytes = _encodeBgraPixels(
        rendered.pixels,
        rendered.width,
        rendered.height,
        maxDimension: 1400,
        quality: 86,
      );
      if (bytes == null) return null;
      return (bytes: bytes, width: rendered.width, height: rendered.height);
    } catch (_) {
      return null;
    } finally {
      rendered?.dispose();
    }
  }

  Future<List<_PendingFigure>> _extractPendingFigures({
    required List<_PageExtractInfo> pageInfos,
    required LayoutDocument layout,
    required List<_FlatBlock> flatBlocks,
    required Map<int, List<int>> pageBlockIndices,
    required List<_RawImagePlacement> rawImages,
  }) async {
    if (pageInfos.isEmpty) return const [];
    final pageLayouts = {
      for (final page in layout.pages) page.pageNumber: page,
    };
    final pageCount = pageInfos.length;
    final pending = <_PendingFigure>[];
    final survivingRasterByPage = <int, List<NormalizedRect>>{};

    // ---- Raster image objects -------------------------------------------
    final mergedByPage = <int, List<_RawImagePlacement>>{};
    for (final info in pageInfos) {
      final onPage = [
        for (final placement in rawImages)
          if (placement.pageNumber == info.pageNumber &&
              _passesPreMergeFilter(placement))
            placement,
      ];
      final merged = _mergeImagePlacements(onPage)
          .where(_passesRasterFilter)
          .toList();
      mergedByPage[info.pageNumber] = merged;
    }

    // Repeated logos/decorations: same placement on at least half the pages,
    // in the margins or small.
    final repeatThreshold = pageCount >= 2
        ? math.max(2, (pageCount * 0.5).ceil())
        : 2;
    final keyPages = <String, Set<int>>{};
    for (final entry in mergedByPage.entries) {
      for (final placement in entry.value) {
        keyPages
            .putIfAbsent(_placementKey(placement), () => <int>{})
            .add(entry.key);
      }
    }
    final repeatedKeys = <String>{};
    for (final entry in keyPages.entries) {
      if (entry.value.length < repeatThreshold) continue;
      for (final pageNumber in entry.value) {
        for (final placement in mergedByPage[pageNumber] ?? const []) {
          if (_placementKey(placement) != entry.key) continue;
          final area = placement.width * placement.height;
          if (placement.top < 0.20 ||
              placement.bottom > 0.80 ||
              area < 0.06) {
            repeatedKeys.add(entry.key);
          }
          break;
        }
      }
    }

    for (final info in pageInfos) {
      final pageNumber = info.pageNumber;
      final pageLayout = pageLayouts[pageNumber];
      final blocks = pageLayout?.blocks ?? const <LayoutBlock>[];
      final indices = pageBlockIndices[pageNumber] ?? const <int>[];
      final pageWidth = info.uprightWidth;
      final pageHeight = info.uprightHeight;
      if (pageWidth <= 0 || pageHeight <= 0) continue;

      for (final placement in mergedByPage[pageNumber] ?? const []) {
        if (repeatedKeys.contains(_placementKey(placement))) continue;

        int? captionIndex;
        var captionDistance = double.infinity;
        for (var bi = 0; bi < blocks.length && bi < indices.length; bi++) {
          final block = blocks[bi];
          if (!_anyCaptionRegex.hasMatch(block.text.trim())) continue;
          final top = block.top / pageHeight;
          if (top < placement.bottom - 0.04 ||
              top > placement.bottom + 0.30) {
            continue;
          }
          final distance = (top - placement.bottom).abs();
          if (distance < captionDistance) {
            captionDistance = distance;
            captionIndex = indices[bi];
          }
        }

        final hasTwoColumns = blocks.any((block) => block.column == 1);
        final figureColumn =
            hasTwoColumns && ((placement.left + placement.right) / 2 > 0.5)
            ? 1
            : 0;
        final insertionIndex = _insertionIndexForRect(
          pageNumber: pageNumber,
          rectBottom: placement.bottom,
          figureColumn: figureColumn,
          captionIndex: captionIndex,
          blocks: blocks,
          indices: indices,
          pageHeight: pageHeight,
          flatCount: flatBlocks.length,
        );

        Uint8List? bytes;
        var intrinsicWidth = placement.intrinsicWidth;
        var intrinsicHeight = placement.intrinsicHeight;
        if (placement.componentCount > 1) {
          // Adjacent fragments belong to one figure: compose the page region
          // so every fragment is preserved in the inline image.
          final composed = await _renderNormalizedRegion(
            info,
            NormalizedRect(
              left: placement.left,
              top: placement.top,
              right: placement.right,
              bottom: placement.bottom,
            ),
          );
          if (composed != null) {
            bytes = composed.bytes;
            intrinsicWidth = composed.width;
            intrinsicHeight = composed.height;
          }
        }
        bytes ??= await _encodeImageObject(placement.object);
        if (bytes == null) continue;
        final label = captionIndex != null && captionIndex < flatBlocks.length
            ? flatBlocks[captionIndex].text.trim()
            : 'Figure on page $pageNumber';
        pending.add(
          _PendingFigure(
            insertionIndex: insertionIndex,
            captionIndex: captionIndex,
            sourcePage: pageNumber,
            left: placement.left,
            top: placement.top,
            width: placement.width,
            height: placement.height,
            intrinsicWidth: intrinsicWidth,
            intrinsicHeight: intrinsicHeight,
            kind: 'raster',
            label: label.isEmpty ? 'Figure on page $pageNumber' : label,
            imageBytes: bytes,
            structural: const {},
            sortTop: placement.top,
            sortLeft: placement.left,
          ),
        );
        survivingRasterByPage
            .putIfAbsent(pageNumber, () => <NormalizedRect>[])
            .add(
              NormalizedRect(
                left: placement.left,
                top: placement.top,
                right: placement.right,
                bottom: placement.bottom,
              ),
            );
      }
    }

    // ---- Vector-drawn figures/charts/tables with caption anchors --------
    // A caption anchor beside a significant empty/graphic region with no
    // embedded raster triggers a clipped page render. If the heuristic is not
    // confident, the region is skipped gracefully.
    for (final info in pageInfos) {
      final pageNumber = info.pageNumber;
      final pageLayout = pageLayouts[pageNumber];
      final blocks = pageLayout?.blocks ?? const <LayoutBlock>[];
      final indices = pageBlockIndices[pageNumber] ?? const <int>[];
      final pageWidth = info.uprightWidth;
      final pageHeight = info.uprightHeight;
      if (pageWidth <= 0 || pageHeight <= 0) continue;
      for (var bi = 0; bi < blocks.length && bi < indices.length; bi++) {
        final captionBlock = blocks[bi];
        final captionText = captionBlock.text.trim();
        if (!_anyCaptionRegex.hasMatch(captionText)) continue;
        final capTop = captionBlock.top / pageHeight;
        final capBottom = captionBlock.bottom / pageHeight;
        final capLeft = captionBlock.left / pageWidth;
        final capRight = captionBlock.right / pageWidth;
        final hasTwoColumns = blocks.any((block) => block.column == 1);
        bool sameColumn(LayoutBlock other) {
          if (!hasTwoColumns || captionBlock.column != 1) return true;
          return other.column == 1;
        }

        double? previousBottom;
        for (var j = 0; j < bi; j++) {
          final other = blocks[j];
          if (!sameColumn(other)) continue;
          final otherBottom = other.bottom / pageHeight;
          if (otherBottom <= capTop + 0.02) {
            previousBottom = previousBottom == null
                ? otherBottom
                : math.max(previousBottom, otherBottom);
          }
        }
        double? nextTop;
        for (var j = bi + 1; j < blocks.length; j++) {
          final other = blocks[j];
          if (!sameColumn(other)) continue;
          final otherTop = other.top / pageHeight;
          if (otherTop >= capBottom - 0.01) {
            nextTop = nextTop == null
                ? otherTop
                : math.min(nextTop, otherTop);
          }
        }

        final double regionLeft;
        final double regionRightBase;
        if (capLeft > 0.42) {
          regionLeft = math.max(0.04, capLeft - 0.03);
          regionRightBase = math.min(0.96, regionLeft + 0.46);
        } else {
          regionLeft = 0.08;
          regionRightBase = 0.92;
        }
        if (regionRightBase - regionLeft < 0.25) continue;
        final regionRight = math.max(
          regionLeft,
          math.min(regionRightBase, capRight + 0.08),
        );

        final candidateRegions = <NormalizedRect>[];
        // Caption below the graphic (most figures/charts).
        final aboveTop = previousBottom != null
            ? math.max(0.04, previousBottom + 0.015)
            : 0.05;
        final aboveBottom = capTop - 0.012;
        if (aboveBottom - aboveTop >= 0.10) {
          candidateRegions.add(
            NormalizedRect(
              left: regionLeft,
              top: aboveTop,
              right: regionRight,
              bottom: aboveBottom,
            ),
          );
        }
        // Caption above the graphic (common for tables).
        final belowTop = capBottom + 0.015;
        final belowBottom = nextTop != null
            ? math.min(0.95, nextTop - 0.015)
            : 0.95;
        if (belowBottom - belowTop >= 0.10) {
          candidateRegions.add(
            NormalizedRect(
              left: regionLeft,
              top: belowTop,
              right: regionRight,
              bottom: belowBottom,
            ),
          );
        }

        var addedForCaption = false;
        for (final region in candidateRegions) {
          if (addedForCaption) break;
          if (region.area < 0.05) continue;

          // Skip if another text block occupies the region.
          var hasText = false;
          for (final other in blocks) {
            final rect = NormalizedRect(
              left: other.left / pageWidth,
              top: other.top / pageHeight,
              right: other.right / pageWidth,
              bottom: other.bottom / pageHeight,
            );
            if (rect.area <= 0) continue;
            final overlap = rect.overlapArea(region);
            if (overlap >= rect.area * 0.2 ||
                (rect.centerX >= region.left &&
                    rect.centerX <= region.right &&
                    rect.centerY >= region.top &&
                    rect.centerY <= region.bottom)) {
              hasText = true;
              break;
            }
          }
          if (hasText) continue;

          // Skip if a raster figure already covers this region.
          var coveredByRaster = false;
          for (final raster in survivingRasterByPage[pageNumber] ?? const []) {
            if (raster.overlapArea(region) >= region.area * 0.25) {
              coveredByRaster = true;
              break;
            }
          }
          if (coveredByRaster) continue;
          // Avoid duplicate vector candidates covering the same region.
          var duplicate = false;
          for (final existing in pending) {
            if (existing.sourcePage != pageNumber) continue;
            final existingRect = NormalizedRect(
              left: existing.left,
              top: existing.top,
              right: existing.left + existing.width,
              bottom: existing.top + existing.height,
            );
            if (existingRect.overlapArea(region) >= region.area * 0.5) {
              duplicate = true;
              break;
            }
          }
          if (duplicate) continue;

          final composed = await _renderNormalizedRegion(info, region);
          if (composed == null) continue;
          final isTableCaption = _tableCaptionRegex.hasMatch(captionText);
          final insertionIndex = indices[bi];
          pending.add(
            _PendingFigure(
              insertionIndex: insertionIndex,
              captionIndex: insertionIndex,
              sourcePage: pageNumber,
              left: region.left,
              top: region.top,
              width: region.width,
              height: region.height,
              intrinsicWidth: composed.width,
              intrinsicHeight: composed.height,
              kind: 'vector',
              label: captionText,
              imageBytes: composed.bytes,
              structural: isTableCaption
                  ? const {StructuralCategory.tableChartGraph}
                  : const {},
              sortTop: region.top,
              sortLeft: region.left,
            ),
          );
          addedForCaption = true;
        }
      }
    }

    pending.sort((a, b) {
      final byInsertion = a.insertionIndex.compareTo(b.insertionIndex);
      if (byInsertion != 0) return byInsertion;
      final byTop = a.sortTop.compareTo(b.sortTop);
      if (byTop != 0) return byTop;
      return a.sortLeft.compareTo(b.sortLeft);
    });
    return pending;
  }

  static int _insertionIndexForRect({
    required int pageNumber,
    required double rectBottom,
    required int figureColumn,
    required int? captionIndex,
    required List<LayoutBlock> blocks,
    required List<int> indices,
    required double pageHeight,
    required int flatCount,
  }) {
    if (captionIndex != null) return captionIndex;
    if (blocks.isEmpty) return indices.isEmpty ? flatCount : indices.first;
    final hasTwoColumns = blocks.any((block) => block.column == 1);
    if (hasTwoColumns) {
      // Figures in the left column stay before the right column.
      for (var bi = 0; bi < blocks.length && bi < indices.length; bi++) {
        final block = blocks[bi];
        if (block.column != figureColumn) continue;
        final top = block.top / pageHeight;
        if (top >= rectBottom - 0.03) return indices[bi];
      }
      if (figureColumn == 0) {
        for (var bi = 0; bi < blocks.length && bi < indices.length; bi++) {
          if (blocks[bi].column == 1) return indices[bi];
        }
      }
      return indices.isEmpty ? flatCount : indices.last + 1;
    }
    for (var bi = 0; bi < blocks.length && bi < indices.length; bi++) {
      final top = blocks[bi].top / pageHeight;
      if (top >= rectBottom - 0.03) return indices[bi];
    }
    return indices.isEmpty ? flatCount : indices.last + 1;
  }

  static ({
    List<_FlatBlock> blocks,
    Map<int, int> oldToNew,
    int oldCount,
    Map<int, List<int>> pageBlockIndices,
  })
  _mergeCrossPageCodeBlocks({
    required List<_FlatBlock> flatBlocks,
    required Map<int, List<int>> pageBlockIndices,
  }) {
    final oldCount = flatBlocks.length;
    final posByFlat = <int, int>{
      for (final entry in pageBlockIndices.entries)
        for (final index in entry.value) index: entry.key,
    };
    final lastByPage = <int, int>{
      for (final entry in pageBlockIndices.entries)
        if (entry.value.isNotEmpty) entry.key: entry.value.last,
    };
    final firstByPage = <int, int>{
      for (final entry in pageBlockIndices.entries)
        if (entry.value.isNotEmpty) entry.key: entry.value.first,
    };
    final blocks = <_FlatBlock>[];
    final oldToNew = <int, int>{};
    var i = 0;
    while (i < oldCount) {
      final first = flatBlocks[i];
      if (first.kind != ParagraphKind.code) {
        oldToNew[i] = blocks.length;
        blocks.add(first);
        i++;
        continue;
      }
      var combinedText = first.text;
      var mergedBlock = first.layoutBlock;
      var consumed = 1;
      var currentOld = i;
      var lastLayoutBlock = first.layoutBlock;
      var lineCount = first.layoutBlock?.lineCount ?? 1;
      while (currentOld + 1 < oldCount) {
        final next = flatBlocks[currentOld + 1];
        if (next.kind != ParagraphKind.code) break;
        final currentPage = posByFlat[currentOld];
        final nextPage = posByFlat[currentOld + 1];
        if (currentPage == null || nextPage == null) break;
        if (lastByPage[currentPage] != currentOld) break;
        if (firstByPage[nextPage] != currentOld + 1) break;
        if (nextPage != currentPage + 1) break;
        if (!_canMergeCodeAcrossPages(previous: flatBlocks[currentOld], next: next)) {
          break;
        }
        final nextBlock = next.layoutBlock;
        if (mergedBlock != null && nextBlock != null) {
          mergedBlock = LayoutBlock(
            text: '$combinedText\n${next.text}',
            kind: ParagraphKind.code,
            top: mergedBlock.top,
            bottom: mergedBlock.bottom,
            left: mergedBlock.left,
            right: mergedBlock.right,
            spans: mergedBlock.spans,
            superSubRuns: mergedBlock.superSubRuns,
            verticalRuns: mergedBlock.verticalRuns,
            fontSize: mergedBlock.fontSize,
            wideGapLines: 0,
            lineCount: lineCount + nextBlock.lineCount,
            column: mergedBlock.column,
            vertical: false,
          );
        } else {
          mergedBlock = null;
        }
        lastLayoutBlock = nextBlock;
        lineCount += nextBlock?.lineCount ?? 1;
        combinedText = '$combinedText\n${next.text}';
        consumed++;
        currentOld++;
      }
      final newIndex = blocks.length;
      for (var k = 0; k < consumed; k++) {
        oldToNew[i + k] = newIndex;
      }
      if (consumed == 1) {
        blocks.add(first);
      } else {
        blocks.add(
          _FlatBlock(
            pageNumber: first.pageNumber,
            kind: ParagraphKind.code,
            text: combinedText,
            layoutBlock: mergedBlock ?? lastLayoutBlock,
            pageWidth: first.pageWidth,
            pageHeight: first.pageHeight,
          ),
        );
      }
      i += consumed;
    }
    final mergedPageIndices = <int, List<int>>{};
    for (final entry in pageBlockIndices.entries) {
      final mapped = <int>[];
      for (final oldIndex in entry.value) {
        final newIndex = oldToNew[oldIndex] ?? oldIndex;
        if (mapped.isEmpty || mapped.last != newIndex) mapped.add(newIndex);
      }
      mergedPageIndices[entry.key] = mapped;
    }
    return (
      blocks: blocks,
      oldToNew: oldToNew,
      oldCount: oldCount,
      pageBlockIndices: mergedPageIndices,
    );
  }

  static bool _canMergeCodeAcrossPages({
    required _FlatBlock previous,
    required _FlatBlock next,
  }) {
    final prevBlock = previous.layoutBlock;
    final nextBlock = next.layoutBlock;
    final prevLastLine = previous.text.split('\n').last;
    final nextFirstLine = next.text.split('\n').first;
    final indentationContinuation =
        RegExp(r'^\s+').hasMatch(prevLastLine) ||
        RegExp(r'^\s+').hasMatch(nextFirstLine);
    if (!indentationContinuation &&
        prevBlock != null &&
        nextBlock != null &&
        previous.pageWidth > 0 &&
        next.pageWidth > 0) {
      final prevLeft = prevBlock.left / previous.pageWidth;
      final nextLeft = nextBlock.left / next.pageWidth;
      if ((prevLeft - nextLeft).abs() > 0.05) return false;
      if (prevBlock.column != nextBlock.column) return false;
    }
    if (previous.pageHeight > 0) {
      final prevBottom =
          (prevBlock?.bottom ?? previous.pageHeight) / previous.pageHeight;
      if (prevBottom < 0.70) return false;
    }
    if (next.pageHeight > 0) {
      final nextTop = (nextBlock?.top ?? 0) / next.pageHeight;
      if (nextTop > 0.30) return false;
    }
    if (next.pageNumber != previous.pageNumber + 1) return false;
    return CodeDetection.codeBlocksContinueAcrossPages(
      previousText: previous.text,
      nextText: next.text,
      alignedLeft: true,
    );
  }

  static List<_PendingFigure> _remapPendingFigures({
    required List<_PendingFigure> pending,
    required Map<int, int> oldToNew,
    required int oldCount,
    required int newCount,
  }) {
    if (pending.isEmpty) return pending;
    int remap(int index) {
      if (index < 0) return index;
      if (index >= oldCount) return newCount;
      return oldToNew[index] ?? index.clamp(0, newCount);
    }

    return [
      for (final figure in pending)
        _PendingFigure(
          insertionIndex: remap(figure.insertionIndex),
          captionIndex: figure.captionIndex == null
              ? null
              : remap(figure.captionIndex!),
          sourcePage: figure.sourcePage,
          left: figure.left,
          top: figure.top,
          width: figure.width,
          height: figure.height,
          intrinsicWidth: figure.intrinsicWidth,
          intrinsicHeight: figure.intrinsicHeight,
          kind: figure.kind,
          label: figure.label,
          imageBytes: figure.imageBytes,
          structural: figure.structural,
          sortTop: figure.sortTop,
          sortLeft: figure.sortLeft,
        ),
    ];
  }

  static List<ExtractedParagraphLayout> _buildParagraphLayouts({
    required List<_FlatBlock> flatBlocks,
    required List<_PendingFigure> pendingFigures,
  }) {
    final figureRectsByPage = <int, List<NormalizedRect>>{};
    for (final figure in pendingFigures) {
      figureRectsByPage
          .putIfAbsent(figure.sourcePage, () => <NormalizedRect>[])
          .add(
            NormalizedRect(
              left: figure.left,
              top: figure.top,
              right: figure.left + figure.width,
              bottom: figure.top + figure.height,
            ),
          );
    }
    final inputs = <StructuralBlockInput>[];
    final inputByFlat = <int, int>{};
    for (var i = 0; i < flatBlocks.length; i++) {
      final flat = flatBlocks[i];
      final block = flat.layoutBlock;
      if (block == null || flat.pageWidth <= 0 || flat.pageHeight <= 0) {
        continue;
      }
      double nl = (block.left / flat.pageWidth).clamp(0.0, 1.0);
      double nr = (block.right / flat.pageWidth).clamp(0.0, 1.0);
      double nt = (block.top / flat.pageHeight).clamp(0.0, 1.0);
      double nb = (block.bottom / flat.pageHeight).clamp(0.0, 1.0);
      if (block.spans.isNotEmpty) {
        nl = block.spans
            .map((s) => s.left / flat.pageWidth)
            .reduce(math.min)
            .clamp(0.0, 1.0);
        nr = block.spans
            .map((s) => s.right / flat.pageWidth)
            .reduce(math.max)
            .clamp(0.0, 1.0);
        nt = block.spans
            .map((s) => s.top / flat.pageHeight)
            .reduce(math.min)
            .clamp(0.0, 1.0);
        nb = block.spans
            .map((s) => s.bottom / flat.pageHeight)
            .reduce(math.max)
            .clamp(0.0, 1.0);
      }
      inputByFlat[i] = inputs.length;
      inputs.add(
        StructuralBlockInput(
          pageNumber: flat.pageNumber,
          text: flat.text,
          kind: flat.kind.wireName,
          left: nl,
          top: nt,
          right: nr,
          bottom: nb,
          fontSize: block.fontSize,
          wideGapLines: block.wideGapLines,
          lineCount: math.max(1, block.lineCount),
          leadingSuperSub: block.superSubRuns.any((run) => run.start == 0),
        ),
      );
    }
    final classifications = StructuralClassifier.classify(
      inputs,
      figureRectsByPage: figureRectsByPage,
    );
    final layouts = <ExtractedParagraphLayout>[];
    for (var i = 0; i < flatBlocks.length; i++) {
      final flat = flatBlocks[i];
      final block = flat.layoutBlock;
      final inputIndex = inputByFlat[i];
      if (block == null ||
          inputIndex == null ||
          flat.pageWidth <= 0 ||
          flat.pageHeight <= 0) {
        continue;
      }
      final textLength = flat.text.length;
      final spans = <LayoutSpan>[];
      for (final span in block.spans) {
        final start = span.start.clamp(0, textLength);
        final end = span.end.clamp(0, textLength);
        if (end <= start) continue;
        spans.add(
          LayoutSpan(
            start: start,
            end: end,
            left: (span.left / flat.pageWidth).clamp(0.0, 1.0),
            top: (span.top / flat.pageHeight).clamp(0.0, 1.0),
            right: (span.right / flat.pageWidth).clamp(0.0, 1.0),
            bottom: (span.bottom / flat.pageHeight).clamp(0.0, 1.0),
          ),
        );
      }
      List<LayoutRunFlag> clipRuns(List<LayoutRunFlag> runs) {
        final clipped = <LayoutRunFlag>[];
        for (final run in runs) {
          final start = run.start.clamp(0, textLength);
          final end = run.end.clamp(0, textLength);
          if (end <= start) continue;
          clipped.add(LayoutRunFlag(start: start, end: end, kind: run.kind));
        }
        return clipped;
      }

      final superSubRuns = clipRuns(block.superSubRuns);
      final verticalRuns = clipRuns(block.verticalRuns);
      final inlineCodeRuns = <LayoutRunFlag>[];
      if (flat.kind != ParagraphKind.code &&
          flat.kind != ParagraphKind.pagePlaceholder) {
        for (final run in CodeDetection.findInlineCodeRuns(flat.text)) {
          final start = run.start.clamp(0, textLength);
          final end = run.end.clamp(0, textLength);
          if (end > start) {
            inlineCodeRuns.add(LayoutRunFlag(start: start, end: end));
          }
        }
      }
      double nl = (block.left / flat.pageWidth).clamp(0.0, 1.0);
      double nr = (block.right / flat.pageWidth).clamp(0.0, 1.0);
      double nt = (block.top / flat.pageHeight).clamp(0.0, 1.0);
      double nb = (block.bottom / flat.pageHeight).clamp(0.0, 1.0);
      if (spans.isNotEmpty) {
        nl = spans.map((s) => s.left).reduce(math.min);
        nr = spans.map((s) => s.right).reduce(math.max);
        nt = spans.map((s) => s.top).reduce(math.min);
        nb = spans.map((s) => s.bottom).reduce(math.max);
      }
      layouts.add(
        ExtractedParagraphLayout(
          paragraphId: _paragraphId(i),
          layout: ParagraphLayout(
            bounds: [nl, nt, nr, nb],
            spans: spans,
            superSubRuns: superSubRuns,
            verticalRuns: verticalRuns,
            inlineCodeRuns: inlineCodeRuns,
            structural: classifications[inputIndex],
            fontSize: block.fontSize,
            wideGapLines: block.wideGapLines,
            lineCount: block.lineCount,
            vertical: block.vertical,
          ),
        ),
      );
    }
    return layouts;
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
