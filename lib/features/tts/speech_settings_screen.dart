import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../config/platform_info.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'speech_settings_controller.dart';
import 'tts_providers.dart';
import 'tts_settings.dart';

const _openRouterKeysUrl = 'https://openrouter.ai/keys';
const _elevenLabsKeysUrl = 'https://elevenlabs.io/app/settings/api-keys';

String formatCacheBytes(int bytes) {
  if (bytes < 1024) return '$bytes B';
  final kb = bytes / 1024;
  if (kb < 1024) return '${kb.toStringAsFixed(1)} KB';
  final mb = kb / 1024;
  return '${mb.toStringAsFixed(2)} MB';
}

class SpeechSettingsScreen extends ConsumerStatefulWidget {
  const SpeechSettingsScreen({super.key});

  @override
  ConsumerState<SpeechSettingsScreen> createState() =>
      _SpeechSettingsScreenState();
}

class _SpeechSettingsScreenState extends ConsumerState<SpeechSettingsScreen> {
  final TextEditingController _keyController = TextEditingController();

  @override
  void initState() {
    super.initState();
    Future<void>.microtask(
      () =>
          ref.read(speechSettingsControllerProvider.notifier).load(force: true),
    );
  }

  @override
  void dispose() {
    _keyController.dispose();
    super.dispose();
  }

  Future<void> _openKeyPage(String providerId) async {
    final url = providerId == 'elevenlabs'
        ? _elevenLabsKeysUrl
        : _openRouterKeysUrl;
    try {
      await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
    } catch (_) {
      // The link simply fails to open if no browser is available.
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(speechSettingsControllerProvider);
    final controller = ref.read(speechSettingsControllerProvider.notifier);
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final providerId = state.settings.providerId;
    final providerLabel = ttsProviderLabel(providerId);
    final isSystem = isSystemTtsProvider(providerId);
    final selectedModel = state.models
        .where((m) => m.id == state.settings.modelId)
        .firstOrNull;
    final selectedVoiceId =
        state.voices.any((v) => v.id == state.settings.voiceId)
        ? state.settings.voiceId
        : (state.voices.isNotEmpty ? state.voices.first.id : null);

    return Scaffold(
      backgroundColor: theme.scaffoldBackgroundColor,
      appBar: AppBar(
        leading: IconButton(
          key: const Key('speech-back-button'),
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
            'Speech',
            style: PageVoiceType.displayStyle(
              size: PageVoiceType.titleLarge,
              weight: FontWeight.w600,
              color: theme.colorScheme.onSurface,
            ),
          ),
        ),
      ),
      body: state.loading
          ? const _SpeechSettingsSkeleton()
          : Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 760),
                child: ListView(
                  padding: const EdgeInsets.fromLTRB(24, 12, 24, 40),
                  children: [
                    Text(
                      isSystem
                          ? 'Device speech reads your book using speech built '
                                'into this ${isWebTarget ? 'browser' : 'device'}. '
                                'No API key or account is required.'
                          : 'Cloud narration uses OpenRouter or ElevenLabs with '
                                'an API key you provide. Device speech works '
                                'offline with no key.',
                      style: theme.textTheme.bodyMedium?.copyWith(
                        color: tokens.mutedText,
                        height: 1.45,
                      ),
                    ),
                    const SizedBox(height: 18),
                    _SectionCard(
                      children: [
                        Padding(
                          padding: const EdgeInsets.all(16),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                'Provider',
                                style: theme.textTheme.titleSmall?.copyWith(
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                              const SizedBox(height: 10),
                              PageVoiceSegmented<String>(
                                key: const Key('speech-provider-segmented'),
                                selected: providerId,
                                onSelected: (selection) {
                                  _keyController.clear();
                                  controller.setProvider(selection);
                                },
                                options: const [
                                  PageVoiceSegmentOption(
                                    value: 'openrouter',
                                    label: 'OpenRouter',
                                  ),
                                  PageVoiceSegmentOption(
                                    value: 'elevenlabs',
                                    label: 'ElevenLabs',
                                  ),
                                  PageVoiceSegmentOption(
                                    value: kSystemTtsProviderId,
                                    label: 'Device',
                                  ),
                                ],
                              ),
                              const SizedBox(height: 10),
                              Text(
                                providerId == 'openrouter'
                                    ? 'Catalog-driven speech models including '
                                          'per-model voices and MP3 output.'
                                    : providerId == 'elevenlabs'
                                    ? 'Direct ElevenLabs speech models with '
                                          'per-character timestamps for '
                                          'sentence highlighting.'
                                    : isWebTarget
                                    ? 'Uses browser speech voices with no API '
                                          'key. Depending on the voice, text '
                                          'may be sent to the browser’s '
                                          'speech service.'
                                    : 'Uses Android’s built-in text-to-speech '
                                          'engine and installed voice data. '
                                          'No API key or account required.',
                                style: theme.textTheme.bodySmall?.copyWith(
                                  color: tokens.mutedText,
                                  height: 1.4,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    if (isSystem) ...[
                      const SizedBox(height: 16),
                      _SectionCard(
                        children: [
                          Padding(
                            padding: const EdgeInsets.all(16),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                LayoutBuilder(
                                  builder: (context, constraints) {
                                    final stacked =
                                        constraints.maxWidth < 360 ||
                                        MediaQuery.textScalerOf(context)
                                                .scale(1.0) >
                                            1.4;
                                    final title = Text(
                                      'Device speech',
                                      style: theme.textTheme.titleSmall
                                          ?.copyWith(
                                            fontWeight: FontWeight.w600,
                                          ),
                                    );
                                    final badge = Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 10,
                                        vertical: 4,
                                      ),
                                      decoration: BoxDecoration(
                                        color:
                                            (state.systemSpeechAvailable
                                                    ? tokens.success
                                                    : theme.colorScheme.error)
                                                .withValues(alpha: 0.12),
                                        borderRadius: BorderRadius.circular(
                                          PageVoiceRadii.pill,
                                        ),
                                      ),
                                      child: Text(
                                        state.systemSpeechAvailable
                                            ? 'Available'
                                            : 'Unavailable',
                                        key: const Key('speech-system-badge'),
                                        style: theme.textTheme.labelSmall
                                            ?.copyWith(
                                              color: state.systemSpeechAvailable
                                                  ? tokens.success
                                                  : theme.colorScheme.error,
                                              fontWeight: FontWeight.w600,
                                            ),
                                      ),
                                    );
                                    if (stacked) {
                                      return Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: [
                                          title,
                                          const SizedBox(height: 6),
                                          badge,
                                        ],
                                      );
                                    }
                                    return Row(
                                      children: [
                                        Expanded(child: title),
                                        badge,
                                      ],
                                    );
                                  },
                                ),
                                const SizedBox(height: 8),
                                Semantics(
                                  liveRegion: true,
                                  child: Text(
                                    state.systemSpeechAvailable
                                        ? (isWebTarget
                                              ? 'Browser speech is available. '
                                                    'Choose a device voice below, '
                                                    'or keep the system default.'
                                              : 'Android text-to-speech is '
                                                    'available. Choose a device '
                                                    'voice below, or keep the '
                                                    'system default.')
                                        : (isWebTarget
                                              ? "Device speech isn't available "
                                                    'in this browser. Choose '
                                                    'OpenRouter or ElevenLabs, '
                                                    'or use a browser with '
                                                    'speech voices enabled.'
                                              : "Device speech isn't available "
                                                    'on this device. Install a '
                                                    'speech engine and voice '
                                                    'data, or choose OpenRouter '
                                                    'or ElevenLabs.'),
                                    key: const Key('speech-system-status'),
                                    style: theme.textTheme.bodySmall?.copyWith(
                                      color: state.systemSpeechAvailable
                                          ? tokens.mutedText
                                          : theme.colorScheme.error,
                                      height: 1.4,
                                    ),
                                  ),
                                ),
                                if (state.systemSpeechAvailable) ...[
                                  const SizedBox(height: 14),
                                  DropdownButtonFormField<String>(
                                    key: const Key('speech-voice-dropdown'),
                                    initialValue: selectedVoiceId,
                                    isExpanded: true,
                                    decoration: const InputDecoration(
                                      labelText: 'Voice',
                                    ),
                                    items: [
                                      for (final voice in state.voices)
                                        DropdownMenuItem(
                                          value: voice.id,
                                          child: Text(
                                            voice.name,
                                            overflow: TextOverflow.ellipsis,
                                          ),
                                        ),
                                    ],
                                    onChanged:
                                        state.voices.isEmpty ||
                                            selectedVoiceId == null
                                        ? null
                                        : (value) {
                                            if (value != null) {
                                              controller.selectVoice(value);
                                            }
                                          },
                                  ),
                                ],
                              ],
                            ),
                          ),
                        ],
                      ),
                    ],
                    if (!isSystem) ...[
                      const SizedBox(height: 16),
                      _SectionCard(
                        children: [
                          Padding(
                            padding: const EdgeInsets.all(16),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                LayoutBuilder(
                                  builder: (context, constraints) {
                                    final stacked =
                                        constraints.maxWidth < 360 ||
                                        MediaQuery.textScalerOf(context)
                                                .scale(1.0) >
                                            1.4;
                                    final title = Text(
                                      '$providerLabel API key',
                                      style: theme.textTheme.titleSmall
                                          ?.copyWith(
                                            fontWeight: FontWeight.w600,
                                          ),
                                    );
                                    final badge = Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 10,
                                        vertical: 4,
                                      ),
                                      decoration: BoxDecoration(
                                        color: state.hasKey
                                            ? tokens.success.withValues(
                                                alpha: 0.12,
                                              )
                                            : theme
                                                  .colorScheme
                                                  .surfaceContainerHigh,
                                        borderRadius: BorderRadius.circular(
                                          PageVoiceRadii.pill,
                                        ),
                                      ),
                                      child: Text(
                                        state.hasKey
                                            ? 'Key saved'
                                            : 'No key saved',
                                        style: theme.textTheme.labelSmall
                                            ?.copyWith(
                                              color: state.hasKey
                                                  ? tokens.success
                                                  : tokens.mutedText,
                                              fontWeight: FontWeight.w600,
                                            ),
                                      ),
                                    );
                                    if (stacked) {
                                      return Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: [
                                          title,
                                          const SizedBox(height: 6),
                                          badge,
                                        ],
                                      );
                                    }
                                    return Row(
                                      children: [
                                        Expanded(child: title),
                                        badge,
                                      ],
                                    );
                                  },
                                ),
                                const SizedBox(height: 6),
                                Text(
                                  'Stored only in this device’s secure storage. '
                                  'Keys never enter the database, sync payloads, '
                                  'or logs.',
                                  style: theme.textTheme.bodySmall?.copyWith(
                                    color: tokens.mutedText,
                                    height: 1.4,
                                  ),
                                ),
                                const SizedBox(height: 12),
                                TextField(
                                  key: const Key('speech-key-field'),
                                  controller: _keyController,
                                  obscureText: true,
                                  autocorrect: false,
                                  enableSuggestions: false,
                                  decoration: InputDecoration(
                                    labelText: state.hasKey
                                        ? 'Replace API key'
                                        : 'Paste API key',
                                    hintText: providerId == 'openrouter'
                                        ? 'sk-or-…'
                                        : 'xi-…',
                                  ),
                                ),
                                const SizedBox(height: 12),
                                Wrap(
                                  spacing: 10,
                                  runSpacing: 10,
                                  crossAxisAlignment: WrapCrossAlignment.center,
                                  children: [
                                    FilledButton(
                                      key: const Key('speech-save-key'),
                                      onPressed: state.testing
                                          ? null
                                          : () async {
                                              final ok = await controller
                                                  .saveKey(_keyController.text);
                                              if (ok && mounted) {
                                                _keyController.clear();
                                              }
                                            },
                                      child: const Text('Save key'),
                                    ),
                                    OutlinedButton(
                                      key: const Key('speech-remove-key'),
                                      onPressed: state.hasKey
                                          ? () async {
                                              _keyController.clear();
                                              await controller.removeKey();
                                            }
                                          : null,
                                      child: const Text('Remove key'),
                                    ),
                                    FilledButton.tonal(
                                      key: const Key('speech-test-connection'),
                                      onPressed: state.testing
                                          ? null
                                          : () => controller.testConnection(
                                              _keyController.text,
                                            ),
                                      child: state.testing
                                          ? const Row(
                                              mainAxisSize: MainAxisSize.min,
                                              children: [
                                                SizedBox(
                                                  width: 16,
                                                  height: 16,
                                                  child:
                                                      CircularProgressIndicator(
                                                        strokeWidth: 2,
                                                      ),
                                                ),
                                                SizedBox(width: 8),
                                                Flexible(
                                                  child: Text('Testing…'),
                                                ),
                                              ],
                                            )
                                          : const Text('Test connection'),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 8),
                                TextButton.icon(
                                  key: const Key('speech-key-link'),
                                  onPressed: () => _openKeyPage(providerId),
                                  icon: const Icon(
                                    Icons.open_in_new_rounded,
                                    size: 16,
                                  ),
                                  label: Text(
                                    providerId == 'openrouter'
                                        ? 'Get an OpenRouter key'
                                        : 'Get an ElevenLabs key',
                                  ),
                                ),
                                if (state.error != null) ...[
                                  const SizedBox(height: 6),
                                  Semantics(
                                    liveRegion: true,
                                    child: Text(
                                      state.error!,
                                      key: const Key('speech-error'),
                                      style: theme.textTheme.bodySmall
                                          ?.copyWith(
                                            color: theme.colorScheme.error,
                                            height: 1.4,
                                          ),
                                    ),
                                  ),
                                ],
                                if (state.message != null) ...[
                                  const SizedBox(height: 6),
                                  Semantics(
                                    liveRegion: true,
                                    child: Text(
                                      state.message!,
                                      key: const Key('speech-message'),
                                      style: theme.textTheme.bodySmall
                                          ?.copyWith(
                                            color: tokens.mutedText,
                                            height: 1.4,
                                          ),
                                    ),
                                  ),
                                ],
                              ],
                            ),
                          ),
                        ],
                      ),
                    ],
                    if (!isSystem) ...[
                      const SizedBox(height: 16),
                      _SectionCard(
                        children: [
                          Padding(
                            padding: const EdgeInsets.all(16),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  'Model & voice',
                                  style: theme.textTheme.titleSmall?.copyWith(
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                                const SizedBox(height: 12),
                                if (state.models.isEmpty) ...[
                                  Text(
                                    state.settings.modelId.isEmpty
                                        ? 'Run Test connection to load available '
                                              'models for $providerLabel.'
                                        : 'Current model: ${state.settings.modelId}. '
                                              'Run Test connection to refresh the catalog.',
                                    style: theme.textTheme.bodySmall?.copyWith(
                                      color: tokens.mutedText,
                                      height: 1.4,
                                    ),
                                  ),
                                  const SizedBox(height: 10),
                                ],
                                DropdownButtonFormField<String>(
                                  key: const Key('speech-model-dropdown'),
                                  initialValue: selectedModel?.id,
                                  isExpanded: true,
                                  decoration: const InputDecoration(
                                    labelText: 'Model',
                                  ),
                                  items: [
                                    for (final model in state.models)
                                      DropdownMenuItem(
                                        value: model.id,
                                        child: Text(
                                          model.name,
                                          overflow: TextOverflow.ellipsis,
                                        ),
                                      ),
                                  ],
                                  onChanged: state.models.isEmpty
                                      ? null
                                      : (value) {
                                          if (value != null) {
                                            controller.selectModel(value);
                                          }
                                        },
                                ),
                                const SizedBox(height: 12),
                                DropdownButtonFormField<String>(
                                  key: const Key('speech-voice-dropdown'),
                                  initialValue: selectedVoiceId,
                                  isExpanded: true,
                                  decoration: InputDecoration(
                                    labelText: 'Voice',
                                    helperText: state.loadingVoices
                                        ? 'Loading voices…'
                                        : null,
                                  ),
                                  items: [
                                    for (final voice in state.voices)
                                      DropdownMenuItem(
                                        value: voice.id,
                                        child: Text(
                                          voice.name,
                                          overflow: TextOverflow.ellipsis,
                                        ),
                                      ),
                                  ],
                                  onChanged:
                                      state.voices.isEmpty ||
                                          state.loadingVoices ||
                                          selectedVoiceId == null
                                      ? null
                                      : (value) {
                                          if (value != null) {
                                            controller.selectVoice(value);
                                          }
                                        },
                                ),
                                if (state.loadingVoices) ...[
                                  const SizedBox(height: 10),
                                  const LinearProgressIndicator(minHeight: 2),
                                ],
                              ],
                            ),
                          ),
                        ],
                      ),
                    ],
                    if (!isSystem) ...[
                      const SizedBox(height: 16),
                      _SectionCard(
                        children: [
                          Padding(
                            padding: const EdgeInsets.all(16),
                            child: LayoutBuilder(
                              builder: (context, constraints) {
                                final stacked =
                                    constraints.maxWidth < 360 ||
                                    MediaQuery.textScalerOf(context)
                                            .scale(1.0) >
                                        1.4;
                                final copy = Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      'Narration cache',
                                      style: theme.textTheme.titleSmall
                                          ?.copyWith(
                                            fontWeight: FontWeight.w600,
                                          ),
                                    ),
                                    const SizedBox(height: 4),
                                    Text(
                                      '${formatCacheBytes(state.cacheBytes)} '
                                      'cached on this device',
                                      key: const Key('speech-cache-size'),
                                      style: theme.textTheme.bodySmall
                                          ?.copyWith(color: tokens.mutedText),
                                    ),
                                  ],
                                );
                                final button = OutlinedButton(
                                  key: const Key('speech-clear-cache'),
                                  onPressed: controller.clearNarrationCache,
                                  child: const Text('Clear narration cache'),
                                );
                                if (stacked) {
                                  return Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      copy,
                                      const SizedBox(height: PageVoiceSpace.sm),
                                      button,
                                    ],
                                  );
                                }
                                return Row(
                                  children: [
                                    Expanded(child: copy),
                                    const SizedBox(width: PageVoiceSpace.sm),
                                    button,
                                  ],
                                );
                              },
                            ),
                          ),
                        ],
                      ),
                    ],
                  ],
                ),
              ),
            ),
    );
  }
}

class _SpeechSettingsSkeleton extends StatelessWidget {
  const _SpeechSettingsSkeleton();

  @override
  Widget build(BuildContext context) {
    final fill = Theme.of(context).colorScheme.surfaceContainerHigh;
    Widget box({double height = 96, Key? key}) => Container(
      key: key,
      width: double.infinity,
      height: height,
      decoration: BoxDecoration(
        color: fill,
        borderRadius: BorderRadius.circular(PageVoiceRadii.lg),
      ),
    );
    return Semantics(
      label: 'Loading speech settings',
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 760),
          child: ListView(
            padding: const EdgeInsets.fromLTRB(24, 12, 24, 40),
            children: [
              box(height: 48),
              const SizedBox(height: PageVoiceSpace.lg),
              box(),
              const SizedBox(height: PageVoiceSpace.lg),
              box(),
              const SizedBox(height: PageVoiceSpace.lg),
              box(height: 150),
            ],
          ),
        ),
      ),
    );
  }
}

class _SectionCard extends StatelessWidget {
  const _SectionCard({required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Material(
      color: theme.colorScheme.surface,
      borderRadius: BorderRadius.circular(16),
      clipBehavior: Clip.antiAlias,
      child: Column(children: children),
    );
  }
}
