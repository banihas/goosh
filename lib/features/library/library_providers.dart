import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/book_repository.dart';
import '../../data/data_providers.dart';
import '../../data/database.dart';

final libraryProvider = StreamProvider<List<LibraryBook>>(
  (ref) => ref.watch(bookRepositoryProvider).watchLibrary(),
);

final bookProvider = StreamProvider.family<Book?, String>(
  (ref, id) => ref.watch(bookRepositoryProvider).watchBook(id),
);

/// Chapter list used to label Continue Reading/Listening rows with the
/// chapter title of each persisted position.
final bookChaptersProvider = FutureProvider.autoDispose
    .family<List<Chapter>, String>(
      (ref, bookId) => ref.watch(bookRepositoryProvider).getChapters(bookId),
    );
