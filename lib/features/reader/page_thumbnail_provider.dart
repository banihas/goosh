import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/data_providers.dart';
import 'page_rasterizer.dart';

/// Lazily generates and caches a page thumbnail in the device-local blob store.
/// Memory stays bounded because the provider is autoDispose per visible page
/// tile; the on-disk cache can be cleared from Settings > Storage & data.
final pageThumbnailProvider = FutureProvider.autoDispose
    .family<Uint8List?, ({String bookId, int page})>((ref, args) async {
      final repository = ref.watch(bookRepositoryProvider);
      final cached = await repository.readPageThumbnail(
        args.bookId,
        args.page,
      );
      if (cached != null && cached.isNotEmpty) return cached;
      final book = await repository.getBook(args.bookId);
      if (book == null || book.localPdfPath == null) return null;
      final source = await ref.watch(
        pdfSourceForBookProvider(args.bookId).future,
      );
      if (source == null) return null;
      final rasterizer = ref.watch(pageRasterizerProvider);
      final page = await rasterizer.renderPage(
        source,
        args.page,
        maxWidth: 160,
      );
      if (page == null) return null;
      await repository.storePageThumbnail(
        page.jpegBytes,
        args.bookId,
        args.page,
      );
      return page.jpegBytes;
    });

/// Higher-resolution rendered page used by the image-region highlight dialog.
final renderedPageImageProvider = FutureProvider.autoDispose
    .family<RasterizedPage?, ({String bookId, int page, int maxWidth})>((
      ref,
      args,
    ) async {
      final repository = ref.watch(bookRepositoryProvider);
      final book = await repository.getBook(args.bookId);
      if (book == null || book.localPdfPath == null) return null;
      final source = await ref.watch(
        pdfSourceForBookProvider(args.bookId).future,
      );
      if (source == null) return null;
      final rasterizer = ref.watch(pageRasterizerProvider);
      return rasterizer.renderPage(source, args.page, maxWidth: args.maxWidth);
    });
