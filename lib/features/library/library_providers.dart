import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/book_repository.dart';
import '../../data/data_providers.dart';
import '../../data/database.dart';
import 'library_prefs.dart';

/// Device-local library sort/filter preferences backed by AppSettings.
class LibraryPrefsController extends Notifier<LibraryPrefs> {
  @override
  LibraryPrefs build() {
    Future<void>.microtask(_load);
    return LibraryPrefs.defaults;
  }

  Future<void> _load() async {
    try {
      final prefs = await ref.read(bookRepositoryProvider).getLibraryPrefs();
      if (prefs != state) state = prefs;
    } catch (_) {
      // Keep defaults if the local preference row is unavailable.
    }
  }

  Future<void> setSort(LibrarySort sort) async {
    if (state.sort == sort) return;
    state = state.copyWith(sort: sort);
    await ref.read(bookRepositoryProvider).saveLibraryPrefs(state);
  }

  Future<void> setFilter(LibraryFilter filter) async {
    if (state.filter == filter) return;
    state = state.copyWith(filter: filter);
    await ref.read(bookRepositoryProvider).saveLibraryPrefs(state);
  }
}

final libraryPrefsProvider =
    NotifierProvider<LibraryPrefsController, LibraryPrefs>(
      LibraryPrefsController.new,
    );

/// Transient library search query shared by Home's shelf and Library's grid.
class LibraryQueryController extends Notifier<String> {
  @override
  String build() => '';

  void setQuery(String value) {
    if (state != value) state = value;
  }

  void clear() {
    if (state.isNotEmpty) state = '';
  }
}

final libraryQueryProvider = NotifierProvider<LibraryQueryController, String>(
  LibraryQueryController.new,
);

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
