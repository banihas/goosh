import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Callbacks registered by the mounted ReaderScreen so the global command
/// palette and shortcuts can open reader UI (Contents, Appearance, sheets)
/// without owning reader state.
@immutable
class ReaderUiActions {
  const ReaderUiActions({
    required this.bookId,
    required this.openContents,
    required this.openBookmarks,
    required this.openNotes,
    required this.openSearch,
    required this.openAppearance,
    required this.openTextFilter,
    required this.togglePlayPause,
    required this.toggleClearDesk,
    required this.openExport,
    required this.toggleOriginalPage,
    required this.nextPage,
    required this.previousPage,
    required this.addBookmark,
  });

  final String bookId;
  final VoidCallback openContents;
  final VoidCallback openBookmarks;
  final VoidCallback openNotes;
  final VoidCallback openSearch;
  final VoidCallback openAppearance;
  final VoidCallback openTextFilter;
  final VoidCallback togglePlayPause;
  final VoidCallback toggleClearDesk;
  final VoidCallback openExport;
  final VoidCallback toggleOriginalPage;
  final VoidCallback nextPage;
  final VoidCallback previousPage;
  final VoidCallback addBookmark;
}

class ReaderUiActionsController extends Notifier<ReaderUiActions?> {
  @override
  ReaderUiActions? build() => null;

  void register(ReaderUiActions actions) {
    if (!ref.mounted) return;
    state = actions;
  }

  void clear(String bookId) {
    if (!ref.mounted) return;
    if (state?.bookId == bookId) state = null;
  }
}

final readerUiActionsProvider =
    NotifierProvider<ReaderUiActionsController, ReaderUiActions?>(
      ReaderUiActionsController.new,
    );
