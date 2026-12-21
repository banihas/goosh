import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/book_repository.dart';
import '../../data/data_providers.dart';
import '../../data/storage_summary.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import '../backup/backup_file_picker.dart';
import '../backup/backup_service.dart';
import '../library/library_providers.dart';
import '../reader/export_delivery.dart';
import '../reader/export_sheet.dart';
import '../sync/sync_controller.dart';
import '../tts/speech_settings_controller.dart';
import '../tts/tts_providers.dart';

final storageSummaryProvider = FutureProvider.autoDispose<StorageSummary>((ref) {
  return ref.watch(bookRepositoryProvider).getStorageSummary();
});

const String _openRouterProviderId = 'openrouter';
const String _elevenLabsProviderId = 'elevenlabs';

void _report(
  BuildContext context,
  void Function(String message)? onStatus,
  String message,
) {
  if (onStatus != null) {
    onStatus(message);
    return;
  }
  if (!context.mounted) return;
  final messenger = ScaffoldMessenger.maybeOf(context);
  if (messenger == null) return;
  messenger.clearSnackBars();
  messenger.showSnackBar(SnackBar(content: Text(message)));
}

void invalidateLibraryDataProviders(WidgetRef ref) {
  ref.invalidate(storageSummaryProvider);
  ref.invalidate(libraryPrefsProvider);
  ref.invalidate(collectionsProvider);
  ref.invalidate(collectionBooksProvider);
  ref.invalidate(readingQueueProvider);
  ref.invalidate(bookCoverBytesProvider);
  ref.invalidate(imageHighlightsProvider);
  ref.invalidate(pdfSourceForBookProvider);
}

Future<void> clearNarrationCacheFlow(
  BuildContext context,
  WidgetRef ref, {
  void Function(String message)? onStatus,
}) async {
  final summary = await ref.read(bookRepositoryProvider).getStorageSummary();
  if (!context.mounted) return;
  final confirmed = await showDialog<bool>(
    context: context,
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (dialogContext) => AlertDialog(
      key: const Key('clear-tts-dialog'),
      title: const Text('Clear narration cache?'),
      content: Text(
        'This deletes ${summary.ttsEntries} cached narration '
        '${summary.ttsEntries == 1 ? 'clip' : 'clips'} '
        '(${formatStorageBytes(summary.ttsBytes)}) from this device. '
        'Books, highlights, annotations, and sync are unchanged. Clips are '
        'generated again the next time you listen.',
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(dialogContext).pop(false),
          child: const Text('Cancel'),
        ),
        FilledButton(
          key: const Key('clear-tts-confirm'),
          onPressed: () => Navigator.of(dialogContext).pop(true),
          child: const Text('Clear cache'),
        ),
      ],
    ),
  );
  if (confirmed != true) return;
  try {
    await ref.read(bookRepositoryProvider).clearNarrationCache();
    ref.invalidate(storageSummaryProvider);
    try {
      await ref
          .read(speechSettingsControllerProvider.notifier)
          .load(force: true);
    } catch (_) {}
    final message = 'Narration cache cleared.';
    if (context.mounted) _report(context, onStatus, message);
  } catch (_) {
    if (context.mounted) {
      _report(context, onStatus, 'Could not clear the narration cache.');
    }
  }
}

Future<void> clearThumbnailsFlow(
  BuildContext context,
  WidgetRef ref, {
  void Function(String message)? onStatus,
}) async {
  final summary = await ref.read(bookRepositoryProvider).getStorageSummary();
  if (!context.mounted) return;
  final confirmed = await showDialog<bool>(
    context: context,
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (dialogContext) => AlertDialog(
      key: const Key('clear-thumbnails-dialog'),
      title: const Text('Clear page thumbnails?'),
      content: Text(
        'This deletes ${formatStorageBytes(summary.thumbnailsBytes)} of cached '
        'page thumbnails from this device. Thumbnails regenerate as you browse '
        'pages again. Books and annotations are unchanged.',
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(dialogContext).pop(false),
          child: const Text('Cancel'),
        ),
        FilledButton(
          key: const Key('clear-thumbnails-confirm'),
          onPressed: () => Navigator.of(dialogContext).pop(true),
          child: const Text('Clear thumbnails'),
        ),
      ],
    ),
  );
  if (confirmed != true) return;
  try {
    await ref.read(bookRepositoryProvider).clearPageThumbnails();
    ref.invalidate(storageSummaryProvider);
    if (context.mounted) {
      _report(context, onStatus, 'Page thumbnails cleared.');
    }
  } catch (_) {
    if (context.mounted) {
      _report(context, onStatus, 'Could not clear page thumbnails.');
    }
  }
}

Future<void> exportBackupFlow(
  BuildContext context,
  WidgetRef ref, {
  void Function(String message)? onStatus,
}) async {
  try {
    final json = await exportBackupJson(
      ref.read(bookRepositoryProvider),
      now: DateTime.now(),
    );
    final fileName = backupFileName(DateTime.now());
    final writer = ref.read(exportFileWriterProvider);
    final location = await writer.save(
      fileName: fileName,
      bytes: backupJsonBytes(json),
      mimeType: 'application/json',
    );
    if (context.mounted) {
      _report(
        context,
        onStatus,
        'Backup saved as $fileName ($location). It contains no PDFs or API keys.',
      );
    }
  } on ExportSaveCancelled {
    if (context.mounted) {
      _report(context, onStatus, 'Backup cancelled. Nothing changed.');
    }
  } catch (_) {
    if (context.mounted) {
      _report(
        context,
        onStatus,
        'Could not save the backup. Try again, or use Copy instead.',
      );
    }
  }
}

Future<void> shareBackupFlow(
  BuildContext context,
  WidgetRef ref, {
  void Function(String message)? onStatus,
}) async {
  try {
    final now = DateTime.now();
    final json = await exportBackupJson(
      ref.read(bookRepositoryProvider),
      now: now,
    );
    final fileName = backupFileName(now);
    await ref
        .read(exportShareServiceProvider)
        .shareText(subject: 'Goosh backup $fileName', text: json);
    if (context.mounted) {
      _report(
        context,
        onStatus,
        'Share sheet opened for $fileName. It contains no PDFs or API keys.',
      );
    }
  } catch (_) {
    if (context.mounted) {
      _report(
        context,
        onStatus,
        'Could not open the share sheet. Try Back up library instead.',
      );
    }
  }
}

Future<void> importBackupFlow(
  BuildContext context,
  WidgetRef ref, {
  void Function(String message)? onStatus,
}) async {
  PickedBackupFile? picked;
  try {
    picked = await ref.read(backupFilePickerProvider).pickBackup();
  } on BackupFileReadException catch (error) {
    if (!context.mounted) return;
    await _showBackupError(context, error.message);
    return;
  } catch (_) {
    if (!context.mounted) return;
    await _showBackupError(
      context,
      'Could not read that file. Choose a Goosh backup JSON file.',
    );
    return;
  }
  if (picked == null || !context.mounted) return;

  final parsed = parseBackupJson(picked.text);
  if (!parsed.isValid) {
    final summary = parsed.errors.take(5).join('\n');
    await _showBackupError(
      context,
      'This backup could not be imported. Your local data was not changed.'
      '${summary.isEmpty ? '' : '\n\n$summary'}',
    );
    return;
  }
  final data = parsed.data!;
  final confirmed = await showDialog<bool>(
    context: context,
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (dialogContext) => AlertDialog(
      key: const Key('backup-restore-dialog'),
      title: const Text('Restore from backup?'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              '${picked!.name} contains:',
              style: PageVoiceType.ui(weight: FontWeight.w600),
            ),
            const SizedBox(height: PageVoiceSpace.sm),
            Text(
              '• ${data.books.length} ${data.books.length == 1 ? 'book' : 'books'} '
              '(PDF files are not included)\n'
              '• ${data.readingPositions.length} reading and '
              '${data.listeningPositions.length} listening '
              '${data.listeningPositions.length == 1 ? 'position' : 'positions'}\n'
              '• ${data.highlights.length} highlights, ${data.notes.length} '
              'notes, ${data.bookmarks.length} bookmarks\n'
              '• ${data.imageHighlights.length} image highlights\n'
              '• ${data.collections.length} collections, '
              '${data.collectionBooks.length} collection memberships\n'
              '• ${data.readingQueue.length} reading queue '
              '${data.readingQueue.length == 1 ? 'entry' : 'entries'}\n'
              '• Settings: ${data.readerJson != null || data.ttsJson != null || data.textFilterJson != null || data.libraryJson != null ? 'yes' : 'no'}',
              style: PageVoiceType.ui(
                size: PageVoiceType.label,
                height: 1.5,
              ),
            ),
            const SizedBox(height: PageVoiceSpace.md),
            Text(
              'Restoring updates matching books and annotations, adds missing '
              'ones, and replaces settings and queue order from the backup. '
              'Existing local PDFs, covers, and caches on this device are kept. '
              'No API keys are included or changed.',
              style: PageVoiceType.ui(
                size: PageVoiceType.label,
                color: Theme.of(dialogContext).colorScheme.onSurfaceVariant,
                height: 1.45,
              ),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(dialogContext).pop(false),
          child: const Text('Cancel'),
        ),
        FilledButton(
          key: const Key('backup-restore-confirm'),
          onPressed: () => Navigator.of(dialogContext).pop(true),
          child: const Text('Restore backup'),
        ),
      ],
    ),
  );
  if (confirmed != true) return;
  try {
    final summary = await restoreBackup(ref.read(bookRepositoryProvider), data);
    invalidateLibraryDataProviders(ref);
    final message =
        'Backup restored: ${summary.booksAdded} added, '
        '${summary.booksUpdated} updated, ${summary.highlights} highlights, '
        '${summary.notes} notes, ${summary.imageHighlights} image highlights.';
    if (context.mounted) _report(context, onStatus, message);
  } catch (_) {
    if (context.mounted) {
      _report(
        context,
        onStatus,
        'Could not restore the backup. Your local data was left unchanged.',
      );
    }
  }
}

Future<void> _showBackupError(BuildContext context, String message) {
  return showDialog<void>(
    context: context,
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (dialogContext) => AlertDialog(
      key: const Key('backup-import-error'),
      title: const Text('Backup not imported'),
      content: SingleChildScrollView(child: Text(message)),
      actions: [
        FilledButton(
          autofocus: true,
          onPressed: () => Navigator.of(dialogContext).pop(),
          child: const Text('Close'),
        ),
      ],
    ),
  );
}

Future<void> removeAllLocalDataFlow(
  BuildContext context,
  WidgetRef ref, {
  void Function(String message)? onStatus,
}) async {
  final signedIn = ref.read(syncControllerProvider).signedIn;
  if (!context.mounted) return;
  final confirmed = await showDialog<bool>(
    context: context,
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (dialogContext) {
      final theme = Theme.of(dialogContext);
      return AlertDialog(
        key: const Key('remove-all-dialog'),
        title: const Text('Remove all local data?'),
        content: SingleChildScrollView(
          child: Text(
            'This deletes everything Goosh stores on this device: PDFs, '
            'extracted text, covers, figures, page thumbnails, narration '
            'cache, reading and listening positions, highlights, bookmarks, '
            'notes, image highlights, collections, reading queue, local '
            'settings, and stored API keys.\n\n'
            '${signedIn ? 'You will be signed out on this device. ' : ''}'
            'Your synced account data in the cloud is not deleted. After '
            'this, the device can sign in to a different account. This cannot '
            'be undone.',
            style: PageVoiceType.ui(
              size: PageVoiceType.body,
              color: theme.colorScheme.onSurface,
              height: 1.45,
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            key: const Key('remove-all-confirm'),
            style: FilledButton.styleFrom(
              backgroundColor: theme.colorScheme.error,
              foregroundColor: theme.colorScheme.onError,
            ),
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('Remove all local data'),
          ),
        ],
      );
    },
  );
  if (confirmed != true) return;
  try {
    try {
      await ref.read(narrationEngineProvider).stop();
    } catch (_) {}
    try {
      await ref.read(syncControllerProvider.notifier).signOut();
    } catch (_) {}
    final credentials = ref.read(ttsCredentialStoreProvider);
    for (final providerId in const [
      _openRouterProviderId,
      _elevenLabsProviderId,
    ]) {
      try {
        await credentials.removeKey(providerId);
      } catch (_) {}
    }
    await ref.read(bookRepositoryProvider).removeAllLocalData();
    invalidateLibraryDataProviders(ref);
    final message =
        'All local data removed from this device. Synced cloud data was not '
        'deleted.';
    if (context.mounted) _report(context, onStatus, message);
  } catch (_) {
    if (context.mounted) {
      _report(
        context,
        onStatus,
        'Could not remove all local data. Try again from Settings.',
      );
    }
  }
}

/// Book picker that opens the shared annotation export sheet. Used by Settings
/// and the command palette so export works without opening the reader.
Future<void> showExportBookPickerDialog(
  BuildContext context,
  WidgetRef ref,
) {
  final hostContext = context;
  return showDialog<void>(
    context: context,
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (dialogContext) => Dialog(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 520, maxHeight: 560),
        child: Consumer(
          builder: (context, ref, _) {
            final theme = Theme.of(context);
            final tokens = PageVoiceTokens.of(context);
            final entries =
                ref.watch(libraryProvider).value ?? const <LibraryBook>[];
            return SafeArea(
              child: Padding(
                padding: const EdgeInsets.all(20),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Semantics(
                            header: true,
                            child: Text(
                              'Export annotations',
                              style: PageVoiceType.displayStyle(
                                size: PageVoiceType.titleLarge,
                                weight: FontWeight.w600,
                                color: theme.colorScheme.onSurface,
                              ),
                            ),
                          ),
                        ),
                        PageVoiceFocusRing(
                          color: tokens.accentText,
                          child: IconButton(
                            key: const Key('export-picker-close'),
                            tooltip: 'Close book picker',
                            onPressed: () =>
                                Navigator.of(dialogContext).pop(),
                            icon: Icon(
                              Icons.close_rounded,
                              color: theme.colorScheme.onSurface,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: PageVoiceSpace.xs),
                    Text(
                      'Choose a book. Exports are created locally as Markdown, '
                      'plain text, HTML, or JSON.',
                      style: PageVoiceType.ui(
                        size: PageVoiceType.label,
                        color: tokens.mutedText,
                      ),
                    ),
                    const SizedBox(height: PageVoiceSpace.md),
                    if (entries.isEmpty)
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 20),
                        child: Text(
                          'Your library is empty. Import a PDF first.',
                          style: PageVoiceType.ui(
                            size: PageVoiceType.body,
                            color: tokens.mutedText,
                          ),
                        ),
                      )
                    else
                      Flexible(
                        child: ListView.separated(
                          shrinkWrap: true,
                          itemCount: entries.length,
                          separatorBuilder: (_, _) => Divider(
                            height: 1,
                            color: tokens.hairline,
                          ),
                          itemBuilder: (context, index) {
                            final entry = entries[index];
                            return PageVoiceFocusRing(
                              color: tokens.accentText,
                              child: ListTile(
                                key: Key('export-picker-book-${entry.book.id}'),
                                contentPadding: EdgeInsets.zero,
                                title: Text(entry.book.title),
                                subtitle: Text(
                                  entry.book.author.trim().isEmpty
                                      ? 'Unknown author'
                                      : entry.book.author,
                                ),
                                trailing: const Icon(
                                  Icons.chevron_right_rounded,
                                ),
                                onTap: () {
                                  final bookId = entry.book.id;
                                  Navigator.of(dialogContext).pop();
                                  Future<void>.microtask(() {
                                    if (!hostContext.mounted) return;
                                    unawaited(
                                      showAnnotationExportSheet(
                                        hostContext,
                                        bookId: bookId,
                                      ),
                                    );
                                  });
                                },
                              ),
                            );
                          },
                        ),
                      ),
                  ],
                ),
              ),
            );
          },
        ),
      ),
    ),
  );
}
