import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/data_providers.dart';
import '../reader/reader_settings.dart';

/// App-wide reader appearance defaults stored in `AppSettings.readerJson`.
/// The reader loads the same row, so edits here apply to newly opened books and
/// to any open reader after it reloads its settings.
class ReadingDefaultsController extends Notifier<ReaderSettings> {
  bool _loaded = false;
  bool _edited = false;

  @override
  ReaderSettings build() {
    Future<void>.microtask(_load);
    return ReaderSettings.defaults;
  }

  Future<void> _load() async {
    if (_loaded) return;
    _loaded = true;
    try {
      final row = await ref.read(bookRepositoryProvider).getSettings();
      final decoded = ReaderSettings.decode(row.readerJson);
      if (!_edited) state = decoded;
    } catch (_) {
      // Keep defaults when the local settings row is unavailable.
    }
  }

  Future<void> update(ReaderSettings next) async {
    final normalized = next.normalized();
    if (normalized == state) return;
    _edited = true;
    state = normalized;
    try {
      await ref
          .read(bookRepositoryProvider)
          .saveReaderSettingsJson(normalized.encode());
    } catch (_) {
      // Keep the optimistic value; the next save persists it.
    }
  }

  /// Keeps app chrome (which follows [ReaderSettings.theme]) in step when a
  /// reader updates the shared settings row directly.
  void syncFromReader(ReaderSettings next) {
    final normalized = next.normalized();
    if (normalized == state) return;
    _edited = true;
    state = normalized;
  }
}

final readingDefaultsProvider =
    NotifierProvider<ReadingDefaultsController, ReaderSettings>(
      ReadingDefaultsController.new,
    );
