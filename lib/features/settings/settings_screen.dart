import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../config/app_info.dart';
import '../../data/data_providers.dart';
import '../../data/database.dart';
import '../../data/storage_summary.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import '../commands/shortcuts.dart';
import '../library/collections_queue.dart';
import '../library/library_providers.dart';
import '../sync/sync_controller.dart';
import '../update/update_settings_panel.dart';
import 'data_controls.dart';

class SettingsScreen extends ConsumerWidget {
  const SettingsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final config = ref.watch(appConfigProvider);
    final summary = ref.watch(storageSummaryProvider).value;
    final collections =
        ref.watch(collectionsProvider).value ?? const <Collection>[];
    final queue =
        ref.watch(readingQueueProvider).value ?? const <ReadingQueueItem>[];
    final syncState = ref.watch(syncControllerProvider);

    String syncSubtitle() {
      if (!config.supabaseConfigured) {
        return 'Sync isn’t configured in this build. Goosh runs fully on this '
            'device.';
      }
      if (syncState.loading) return 'Checking account…';
      if (!syncState.signedIn) {
        return 'Sign in with an email code to sync progress, highlights, '
            'metadata, covers, and preferences.';
      }
      final last = _formatSynced(syncState.lastSyncedAt);
      final stateLabel = syncState.offline ? 'Offline' : 'Online';
      final pending = syncState.pendingChanges > 0
          ? '${syncState.pendingChanges} pending'
          : 'Up to date';
      return '$stateLabel · $pending · Last synced: $last';
    }

    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(28, 28, 28, 32),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 760),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Semantics(
                header: true,
                child: Text(
                  'Settings',
                  style: PageVoiceType.displayStyle(
                    size: PageVoiceType.headline,
                    weight: FontWeight.w600,
                    color: theme.colorScheme.onSurface,
                    height: 1.15,
                  ),
                ),
              ),
              const SizedBox(height: PageVoiceSpace.xl),
              _SectionLabel('Reading & Narration'),
              _SettingsCard(
                children: [
                  PageVoiceFocusRing(
                    color: tokens.accentText,
                    child: ListTile(
                      key: const Key('settings-reading-tile'),
                      leading: const Icon(Icons.text_fields_rounded),
                      title: const Text('Reading appearance'),
                      subtitle: const Text(
                        'Default typeface, text size, theme, spacing, layout, '
                        'and reading aids for books you open.',
                      ),
                      trailing: const Icon(Icons.chevron_right_rounded),
                      onTap: () => context.push('/settings/reading'),
                    ),
                  ),
                  Divider(height: 1, color: tokens.hairline),
                  PageVoiceFocusRing(
                    color: tokens.accentText,
                    child: ListTile(
                      key: const Key('settings-speech-tile'),
                      leading: const Icon(Icons.record_voice_over_outlined),
                      title: const Text('Speech'),
                      subtitle: const Text(
                        'Choose a voice source, model, and voice. API keys stay '
                        'in this device’s secure storage.',
                      ),
                      trailing: const Icon(Icons.chevron_right_rounded),
                      onTap: () => context.push('/settings/speech'),
                    ),
                  ),
                  Divider(height: 1, color: tokens.hairline),
                  ListTile(
                    key: const Key('settings-narration-cache-tile'),
                    leading: const Icon(Icons.volume_up_outlined),
                    title: const Text('Narration cache'),
                    subtitle: Text(
                      summary == null
                          ? 'Cached narration audio on this device.'
                          : '${summary.ttsEntries} cached '
                                '${summary.ttsEntries == 1 ? 'clip' : 'clips'} · '
                                '${formatStorageBytes(summary.ttsBytes)}. '
                                'Cached audio stays on this device.',
                    ),
                    trailing: TextButton(
                      key: const Key('settings-clear-tts-cache'),
                      onPressed: () => clearNarrationCacheFlow(context, ref),
                      child: const Text('Clear'),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: PageVoiceSpace.xl),
              _SectionLabel('Library & Account'),
              _SettingsCard(
                children: [
                  PageVoiceFocusRing(
                    color: tokens.accentText,
                    child: ListTile(
                      key: const Key('settings-sync-tile'),
                      leading: const Icon(Icons.cloud_sync_outlined),
                      title: const Text('Sync & Account'),
                      subtitle: Text(syncSubtitle()),
                      trailing: const Icon(Icons.chevron_right_rounded),
                      onTap: () => context.push('/settings/sync'),
                    ),
                  ),
                  Divider(height: 1, color: tokens.hairline),
                  PageVoiceFocusRing(
                    color: tokens.accentText,
                    child: ListTile(
                      key: const Key('settings-storage-tile'),
                      leading: const Icon(Icons.storage_outlined),
                      title: const Text('Storage & data'),
                      subtitle: Text(
                        summary == null
                            ? 'Storage summary, backup & restore, caches, and '
                                  'local data controls.'
                            : '${summary.booksCount} '
                                  '${summary.booksCount == 1 ? 'book' : 'books'} · '
                                  '${formatStorageBytes(summary.totalBytes)} on '
                                  'this device. Backup, restore, caches, and '
                                  'local data controls.',
                      ),
                      trailing: const Icon(Icons.chevron_right_rounded),
                      onTap: () => context.push('/settings/storage'),
                    ),
                  ),
                  Divider(height: 1, color: tokens.hairline),
                  PageVoiceFocusRing(
                    color: tokens.accentText,
                    child: ListTile(
                      key: const Key('settings-collections-tile'),
                      leading: const Icon(Icons.collections_bookmark_outlined),
                      title: const Text('Collections'),
                      subtitle: Text(
                        collections.isEmpty
                            ? 'Organize books on this device (not synced).'
                            : '${collections.length} '
                                  '${collections.length == 1 ? 'collection' : 'collections'} on this device (not synced).',
                      ),
                      trailing: const Icon(Icons.chevron_right_rounded),
                      onTap: () => showCollectionsManagerDialog(context, ref),
                    ),
                  ),
                  Divider(height: 1, color: tokens.hairline),
                  PageVoiceFocusRing(
                    color: tokens.accentText,
                    child: ListTile(
                      key: const Key('settings-queue-tile'),
                      leading: const Icon(Icons.playlist_play_rounded),
                      title: const Text('Reading queue'),
                      subtitle: Text(
                        queue.isEmpty
                            ? 'Plan what to read next (not synced).'
                            : '${queue.length} queued · ${queue.length == 1 ? 'book' : 'books'} up next (not synced).',
                      ),
                      trailing: const Icon(Icons.chevron_right_rounded),
                      onTap: () => showReadingQueueDialog(context, ref),
                    ),
                  ),
                  Divider(height: 1, color: tokens.hairline),
                  PageVoiceFocusRing(
                    color: tokens.accentText,
                    child: ListTile(
                      key: const Key('settings-export-tile'),
                      leading: const Icon(Icons.download_outlined),
                      title: const Text('Export annotations'),
                      subtitle: const Text(
                        'Save highlights, notes, bookmarks, image highlights, '
                        'and positions as Markdown, text, HTML, or JSON.',
                      ),
                      trailing: const Icon(Icons.chevron_right_rounded),
                      onTap: () => showExportBookPickerDialog(context, ref),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: PageVoiceSpace.xl),
              _SectionLabel('Updates'),
              const _SettingsCard(children: [UpdateSettingsPanel()]),
              const SizedBox(height: PageVoiceSpace.xl),
              _SectionLabel('About'),
              _SettingsCard(
                children: [
                  Padding(
                    padding: const EdgeInsets.all(PageVoiceSpace.lg),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Semantics(
                          header: true,
                          child: Text(
                            'About Goosh',
                            style: PageVoiceType.displayStyle(
                              size: PageVoiceType.title,
                              weight: FontWeight.w600,
                              color: theme.colorScheme.onSurface,
                            ),
                          ),
                        ),
                        const SizedBox(height: PageVoiceSpace.xs),
                        Text(
                          kAppVersionLabel,
                          key: const Key('settings-version'),
                          style: PageVoiceType.ui(
                            size: PageVoiceType.label,
                            weight: FontWeight.w600,
                            color: tokens.mutedText,
                          ),
                        ),
                        const SizedBox(height: PageVoiceSpace.sm),
                        Text(
                          'A local-first PDF reading room. Your PDFs stay on '
                          'this device and are matched across devices by '
                          'content hash. Reader preferences, highlights, and '
                          'reading progress can sync when you sign in. '
                          'Bookmarks, notes, image highlights, collections, '
                          'the reading queue, layout preferences, page '
                          'thumbnails, extracted content, and exported files '
                          'stay on this device. API keys stay in secure '
                          'storage and are never synced or backed up.',
                          key: const Key('settings-privacy-copy'),
                          style: PageVoiceType.ui(
                            size: PageVoiceType.body,
                            color: tokens.mutedText,
                            height: 1.5,
                          ),
                        ),
                        const SizedBox(height: PageVoiceSpace.sm),
                        Text(
                          'Scanned PDFs: Goosh can read image-only PDFs with '
                          'optional on-device, offline OCR (Tesseract.js on '
                          'web, ML Kit on Android). OCR is optimized for '
                          'English and Latin-script text; low-resolution, '
                          'rotated, handwritten, or complex multi-column scans '
                          'may contain recognition errors and are limited to '
                          'the first 120 pages. Review OCR text before relying '
                          'on it.',
                          key: const Key('settings-ocr-note'),
                          style: PageVoiceType.ui(
                            size: PageVoiceType.label,
                            color: tokens.mutedText,
                            height: 1.45,
                          ),
                        ),
                        const SizedBox(height: PageVoiceSpace.sm),
                        Text(
                          'Narration & audio: Pronunciation entries change '
                          'only the spoken audio — displayed text, highlights, '
                          'bookmarks, notes, and positions stay unchanged — '
                          'and take effect the next time narration starts. '
                          'Pitch applies to Device and Chrome voices; cloud '
                          'voices keep their natural pitch. Pauses are applied '
                          'during playback. Offline cloud-audio downloads send '
                          'the selected book text to your chosen provider '
                          'through your own API key and may incur provider '
                          'charges; downloaded clips stay in this device’s '
                          'narration cache (never with your key) and can be '
                          'removed in Settings → Speech. Offline playback uses '
                          'downloaded clips; text that was not downloaded needs '
                          'a connection or the device voice fallback. '
                          'Pronunciation entries and speech controls are saved '
                          'with your speech preferences.',
                          key: const Key('settings-audio-depth-note'),
                          style: PageVoiceType.ui(
                            size: PageVoiceType.label,
                            color: tokens.mutedText,
                            height: 1.45,
                          ),
                        ),
                      ],
                    ),
                  ),
                  Divider(height: 1, color: tokens.hairline),
                  PageVoiceFocusRing(
                    color: tokens.accentText,
                    child: ListTile(
                      key: const Key('settings-shortcuts-tile'),
                      leading: const Icon(Icons.keyboard_outlined),
                      title: const Text('Keyboard shortcuts'),
                      subtitle: const Text(
                        'See every implemented shortcut, plus the command '
                        'palette (Ctrl/Cmd+K).',
                      ),
                      trailing: const Icon(Icons.chevron_right_rounded),
                      onTap: () => showShortcutsHelpDialog(context),
                    ),
                  ),
                  Divider(height: 1, color: tokens.hairline),
                  PageVoiceFocusRing(
                    color: tokens.accentText,
                    child: ListTile(
                      key: const Key('settings-licenses-tile'),
                      leading: const Icon(Icons.description_outlined),
                      title: const Text('Licenses'),
                      subtitle: const Text(
                        'Open-source licenses for Goosh and bundled components.',
                      ),
                      trailing: const Icon(Icons.chevron_right_rounded),
                      onTap: () => showLicensePage(
                        context: context,
                        applicationName: kAppName,
                        applicationVersion: kAppVersion,
                        applicationLegalese: 'Local-first private reading room',
                      ),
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

  static String _formatSynced(DateTime? at) {
    if (at == null) return 'Never';
    final local = at.toLocal();
    String two(int value) => value.toString().padLeft(2, '0');
    return '${local.year}-${two(local.month)}-${two(local.day)} '
        '${two(local.hour)}:${two(local.minute)}';
  }
}

class _SectionLabel extends StatelessWidget {
  const _SectionLabel(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    final tokens = PageVoiceTokens.of(context);
    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(4, 0, 4, PageVoiceSpace.sm),
      child: Semantics(
        header: true,
        child: Text(
          text.toUpperCase(),
          style: PageVoiceType.ui(
            size: PageVoiceType.labelSmall,
            weight: FontWeight.w600,
            color: tokens.accentText,
            letterSpacing: 0.8,
          ),
        ),
      ),
    );
  }
}

class _SettingsCard extends StatelessWidget {
  const _SettingsCard({required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Material(
      color: theme.colorScheme.surface,
      borderRadius: BorderRadius.circular(PageVoiceRadii.lg),
      clipBehavior: Clip.antiAlias,
      child: Column(children: children),
    );
  }
}
