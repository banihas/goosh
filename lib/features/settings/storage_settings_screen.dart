import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/storage_summary.dart';
import '../../ui/theme.dart';
import '../reader/export_delivery.dart';
import 'data_controls.dart';

class StorageSettingsScreen extends ConsumerStatefulWidget {
  const StorageSettingsScreen({super.key});

  @override
  ConsumerState<StorageSettingsScreen> createState() =>
      _StorageSettingsScreenState();
}

class _StorageSettingsScreenState extends ConsumerState<StorageSettingsScreen> {
  String? _status;

  void _setStatus(String message) {
    if (!mounted) return;
    setState(() => _status = message);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final summaryAsync = ref.watch(storageSummaryProvider);
    final summary = summaryAsync.value ?? StorageSummary.empty;
    return Scaffold(
      backgroundColor: theme.scaffoldBackgroundColor,
      appBar: AppBar(
        leading: IconButton(
          key: const Key('storage-settings-back'),
          tooltip: 'Back',
          onPressed: () {
            if (context.canPop()) {
              context.pop();
            } else {
              context.go('/settings');
            }
          },
          icon: const Icon(Icons.arrow_back_rounded),
        ),
        title: Semantics(
          header: true,
          child: Text(
            'Storage & data',
            style: PageVoiceType.displayStyle(
              size: PageVoiceType.titleLarge,
              weight: FontWeight.w600,
              color: theme.colorScheme.onSurface,
            ),
          ),
        ),
      ),
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 720),
          child: ListView(
            padding: const EdgeInsets.fromLTRB(24, 12, 24, 40),
            children: [
              Text(
                'Goosh stores everything on this device. Files, extracted text, '
                'annotations, collections, queue, and caches stay local unless '
                'you explicitly sync metadata, progress, highlights, covers, '
                'and preferences with your own account.',
                style: PageVoiceType.ui(
                  size: PageVoiceType.body,
                  color: tokens.mutedText,
                  height: 1.45,
                ),
              ),
              const SizedBox(height: PageVoiceSpace.lg),
              _Card(
                children: [
                  Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Semantics(
                          header: true,
                          child: Text(
                            'Storage on this device',
                            style: theme.textTheme.titleSmall?.copyWith(
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                        const SizedBox(height: PageVoiceSpace.sm),
                        _SummaryRow(
                          label: 'Books in library',
                          value: '${summary.booksCount}',
                          valueKey: const Key('storage-books-count'),
                        ),
                        _SummaryRow(
                          label: 'PDFs stored on this device',
                          value:
                              '${summary.localBooksCount} · ${formatStorageBytes(summary.booksBytes)}',
                          valueKey: const Key('storage-pdfs-size'),
                        ),
                        _SummaryRow(
                          label: 'Library database',
                          value: formatStorageBytes(summary.dbBytes),
                          valueKey: const Key('storage-db-size'),
                        ),
                        _SummaryRow(
                          label: 'Covers & figures',
                          value: formatStorageBytes(
                            summary.coversBytes + summary.figuresBytes,
                          ),
                        ),
                        _SummaryRow(
                          label:
                              'Narration cache (${summary.ttsEntries} ${summary.ttsEntries == 1 ? 'clip' : 'clips'})',
                          value: formatStorageBytes(summary.ttsBytes),
                          valueKey: const Key('storage-tts-size'),
                        ),
                        _SummaryRow(
                          label: 'Page thumbnails',
                          value: formatStorageBytes(summary.thumbnailsBytes),
                        ),
                        Divider(height: 24, color: tokens.hairline),
                        _SummaryRow(
                          label: 'Estimated local data',
                          value: formatStorageBytes(summary.totalBytes),
                          valueKey: const Key('storage-total-size'),
                          emphasize: true,
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              if (_status != null) ...[
                const SizedBox(height: PageVoiceSpace.md),
                Semantics(
                  liveRegion: true,
                  child: Container(
                    key: const Key('storage-status'),
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: tokens.selectedBackground,
                      borderRadius: BorderRadius.circular(PageVoiceRadii.md),
                    ),
                    child: Text(
                      _status!,
                      style: PageVoiceType.ui(
                        size: PageVoiceType.label,
                        color: theme.colorScheme.onSurface,
                        height: 1.4,
                      ),
                    ),
                  ),
                ),
              ],
              const SizedBox(height: PageVoiceSpace.lg),
              _Card(
                children: [
                  Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Semantics(
                          header: true,
                          child: Text(
                            'Backup & restore',
                            style: theme.textTheme.titleSmall?.copyWith(
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                        const SizedBox(height: PageVoiceSpace.xs),
                        Text(
                          'Backups are versioned JSON files with book metadata, '
                          'reading/listening positions, highlights, bookmarks, '
                          'notes, image highlights, collections, reading queue, '
                          'and settings. PDFs, caches, and API keys are never '
                          'included.',
                          style: PageVoiceType.ui(
                            size: PageVoiceType.label,
                            color: tokens.mutedText,
                            height: 1.45,
                          ),
                        ),
                        const SizedBox(height: PageVoiceSpace.md),
                        Wrap(
                          spacing: PageVoiceSpace.sm,
                          runSpacing: PageVoiceSpace.sm,
                          children: [
                            FilledButton.icon(
                              key: const Key('storage-backup-export'),
                              onPressed: () => exportBackupFlow(
                                context,
                                ref,
                                onStatus: _setStatus,
                              ),
                              icon: const Icon(
                                Icons.download_rounded,
                                size: 18,
                              ),
                              label: const Text('Back up library'),
                            ),
                            if (supportsExportShare)
                              OutlinedButton.icon(
                                key: const Key('storage-backup-share'),
                                onPressed: () => shareBackupFlow(
                                  context,
                                  ref,
                                  onStatus: _setStatus,
                                ),
                                icon: const Icon(
                                  Icons.share_rounded,
                                  size: 18,
                                ),
                                label: const Text('Share backup'),
                              ),
                            OutlinedButton.icon(
                              key: const Key('storage-backup-import'),
                              onPressed: () => importBackupFlow(
                                context,
                                ref,
                                onStatus: _setStatus,
                              ),
                              icon: const Icon(
                                Icons.upload_file_rounded,
                                size: 18,
                              ),
                              label: const Text('Restore from backup'),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: PageVoiceSpace.lg),
              _Card(
                children: [
                  Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Semantics(
                          header: true,
                          child: Text(
                            'Caches',
                            style: theme.textTheme.titleSmall?.copyWith(
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                        const SizedBox(height: PageVoiceSpace.sm),
                        Wrap(
                          spacing: PageVoiceSpace.sm,
                          runSpacing: PageVoiceSpace.sm,
                          children: [
                            OutlinedButton.icon(
                              key: const Key('storage-clear-tts'),
                              onPressed: () => clearNarrationCacheFlow(
                                context,
                                ref,
                                onStatus: _setStatus,
                              ),
                              icon: const Icon(
                                Icons.volume_off_outlined,
                                size: 18,
                              ),
                              label: const Text('Clear narration cache'),
                            ),
                            OutlinedButton.icon(
                              key: const Key('storage-clear-thumbnails'),
                              onPressed: () => clearThumbnailsFlow(
                                context,
                                ref,
                                onStatus: _setStatus,
                              ),
                              icon: const Icon(
                                Icons.image_not_supported_outlined,
                                size: 18,
                              ),
                              label: const Text('Clear page thumbnails'),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: PageVoiceSpace.lg),
              _Card(
                children: [
                  Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Semantics(
                          header: true,
                          child: Text(
                            'Remove all local data',
                            style: theme.textTheme.titleSmall?.copyWith(
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                        const SizedBox(height: PageVoiceSpace.xs),
                        Text(
                          'Deletes PDFs, extracted text, annotations, '
                          'collections, queue, settings, caches, and stored API '
                          'keys from this device, and signs out. Synced cloud '
                          'account data is not deleted.',
                          style: PageVoiceType.ui(
                            size: PageVoiceType.label,
                            color: tokens.mutedText,
                            height: 1.45,
                          ),
                        ),
                        const SizedBox(height: PageVoiceSpace.md),
                        Align(
                          alignment: AlignmentDirectional.centerStart,
                          child: FilledButton.icon(
                            key: const Key('storage-remove-all'),
                            style: FilledButton.styleFrom(
                              backgroundColor: theme.colorScheme.error,
                              foregroundColor: theme.colorScheme.onError,
                            ),
                            onPressed: () => removeAllLocalDataFlow(
                              context,
                              ref,
                              onStatus: _setStatus,
                            ),
                            icon: const Icon(
                              Icons.delete_forever_outlined,
                              size: 18,
                            ),
                            label: const Text('Remove all local data'),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SummaryRow extends StatelessWidget {
  const _SummaryRow({
    required this.label,
    required this.value,
    this.valueKey,
    this.emphasize = false,
  });

  final String label;
  final String value;
  final Key? valueKey;
  final bool emphasize;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Text(
              label,
              style: PageVoiceType.ui(
                size: PageVoiceType.body,
                weight: emphasize ? FontWeight.w600 : FontWeight.w400,
                color: emphasize ? theme.colorScheme.onSurface : tokens.mutedText,
                height: 1.35,
              ),
            ),
          ),
          const SizedBox(width: PageVoiceSpace.sm),
          Text(
            value,
            key: valueKey,
            style: PageVoiceType.ui(
              size: PageVoiceType.body,
              weight: FontWeight.w600,
              color: theme.colorScheme.onSurface,
            ),
          ),
        ],
      ),
    );
  }
}

class _Card extends StatelessWidget {
  const _Card({required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Material(
      color: theme.colorScheme.surface,
      borderRadius: BorderRadius.circular(PageVoiceRadii.lg),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: children,
      ),
    );
  }
}
