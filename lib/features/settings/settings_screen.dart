import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/data_providers.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';

class SettingsScreen extends ConsumerWidget {
  const SettingsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final config = ref.watch(appConfigProvider);
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(28, 28, 28, 32),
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
          _SettingsCard(
            children: [
              PageVoiceFocusRing(
                color: tokens.accentText,
                child: ListTile(
                  key: const Key('settings-speech-tile'),
                  leading: const Icon(Icons.record_voice_over_outlined),
                  title: const Text('Speech'),
                  subtitle: const Text(
                    'Choose a voice source, model, and voice. API keys stay in '
                    'this device’s secure storage.',
                  ),
                  trailing: const Icon(Icons.chevron_right_rounded),
                  onTap: () => context.push('/settings/speech'),
                ),
              ),
              Divider(height: 1, color: tokens.hairline),
              PageVoiceFocusRing(
                color: tokens.accentText,
                child: ListTile(
                  key: const Key('settings-sync-tile'),
                  leading: const Icon(Icons.cloud_sync_outlined),
                  title: const Text('Sync & Account'),
                  subtitle: Text(
                    config.supabaseConfigured
                        ? 'Sync reading progress, highlights, and settings with '
                              'your Supabase account.'
                        : 'Sync isn’t configured in this build. Goosh runs '
                              'fully on this device.',
                  ),
                  trailing: const Icon(Icons.chevron_right_rounded),
                  onTap: () => context.push('/settings/sync'),
                ),
              ),
            ],
          ),
          const SizedBox(height: PageVoiceSpace.xl),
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
                    const SizedBox(height: PageVoiceSpace.sm),
                    Text(
                      'A local-first PDF reader. Your PDFs stay on this device '
                      'and are matched across devices by content hash. Reader '
                      'preferences, highlights, and reading progress can sync '
                      'when you sign in. Bookmarks, notes, layout preferences, '
                      'and exported files stay on this device.',
                      style: PageVoiceType.ui(
                        size: PageVoiceType.body,
                        color: tokens.mutedText,
                        height: 1.5,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ],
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
