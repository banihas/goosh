import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/data_providers.dart';

class SettingsScreen extends ConsumerWidget {
  const SettingsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final config = ref.watch(appConfigProvider);
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(28, 28, 28, 32),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
        Text(
          'Settings',
          style: theme.textTheme.headlineSmall?.copyWith(
            fontFamily: 'Literata',
            fontWeight: FontWeight.w600,
            fontSize: 28,
          ),
        ),
        const SizedBox(height: 20),
        _SettingsCard(
          children: [
            ListTile(
              key: const Key('settings-speech-tile'),
              leading: const Icon(Icons.record_voice_over_outlined),
              title: const Text('Speech'),
              subtitle: const Text(
                'Choose a TTS provider, model, and voice. API keys stay in '
                'this device’s secure storage.',
              ),
              trailing: const Icon(Icons.chevron_right_rounded),
              onTap: () => context.push('/settings/speech'),
            ),
            const Divider(height: 1),
            ListTile(
              key: const Key('settings-sync-tile'),
              leading: const Icon(Icons.cloud_sync_outlined),
              title: const Text('Sync & Account'),
              subtitle: Text(
                config.supabaseConfigured
                    ? 'Sync reading progress, highlights, and settings with '
                          'your Supabase account.'
                    : 'Sync isn’t configured in this build. PageVoice runs '
                          'fully on this device.',
              ),
              trailing: const Icon(Icons.chevron_right_rounded),
              onTap: () => context.push('/settings/sync'),
            ),
          ],
        ),
        const SizedBox(height: 20),
        _SettingsCard(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'About PageVoice',
                    style: theme.textTheme.titleSmall?.copyWith(
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    'A local-first PDF reader. Your PDFs stay on this device '
                    'and are matched across devices by content hash. Reader '
                    'preferences, highlights, and reading progress can sync '
                    'when you sign in.',
                    style: theme.textTheme.bodySmall?.copyWith(
                      height: 1.5,
                      color: theme.colorScheme.onSurface.withValues(alpha: 0.65),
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
      borderRadius: BorderRadius.circular(16),
      clipBehavior: Clip.antiAlias,
      child: DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(16),
          border: Border.all(
            color: theme.colorScheme.onSurface.withValues(alpha: 0.06),
          ),
        ),
        child: Column(children: children),
      ),
    );
  }
}
