import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../config/platform_info.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import '../settings/data_controls.dart' show storageSummaryProvider;
import 'offline_download_dialog.dart';
import 'offline_downloads.dart';
import 'pronunciation.dart';
import 'speech_settings_controller.dart';
import 'tts_models.dart';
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
  final TextEditingController _pronunciationSearchController =
      TextEditingController();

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
    _pronunciationSearchController.dispose();
    super.dispose();
  }

  static String _pitchLabel(double pitch) {
    final text = pitch.toStringAsFixed(1);
    if ((pitch - 1.0).abs() < 0.001) return '$text · neutral';
    return text;
  }

  static String _primaryVoiceName(SpeechSettingsState state, String? id) {
    for (final voice in state.voices) {
      if (voice.id == id) return voice.name;
    }
    return id == null || id.isEmpty ? 'the primary voice' : id;
  }

  String _castSummary(
    SpeechSettingsState state,
    String? selectedVoiceId,
    List<TtsVoice> distinctSecondary,
  ) {
    final mode = state.settings.voiceCastMode;
    if (mode == VoiceCastMode.off) {
      return 'Single voice is used for the whole book.';
    }
    final secondaryId = state.settings.secondaryVoiceId.trim();
    if (secondaryId.isEmpty) {
      return 'Choose a second voice to alternate; the primary voice is used '
          'until then.';
    }
    if (state.voices.isEmpty) {
      return 'Voices are not loaded yet; the primary voice is used if the '
          'second voice is unavailable.';
    }
    if (secondaryId == selectedVoiceId ||
        !distinctSecondary.any((voice) => voice.id == secondaryId)) {
      return 'Selected second voice is unavailable; the primary voice will be '
          'used.';
    }
    final secondary = distinctSecondary.firstWhere(
      (voice) => voice.id == secondaryId,
    );
    final rule = mode == VoiceCastMode.paragraph
        ? 'by paragraph'
        : 'by chapter';
    return 'Alternates $rule between ${_primaryVoiceName(state, selectedVoiceId)} '
        'and ${secondary.name}.';
  }

  Future<void> _openPronunciationDialog(
    SpeechSettingsController controller, {
    PronunciationEntry? entry,
  }) {
    return showDialog<void>(
      context: context,
      animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
      builder: (_) => _PronunciationEntryDialog(
        entry: entry,
        onSave: (source, replacement) {
          if (entry == null) {
            return controller.addPronunciation(
              source: source,
              replacement: replacement,
            );
          }
          return controller.updatePronunciation(
            entry.id,
            source: source,
            replacement: replacement,
          );
        },
      ),
    );
  }

  Future<void> _confirmClearCache(
    SpeechSettingsController controller,
    SpeechSettingsState state,
  ) async {
    final confirmed = await showDialog<bool>(
      context: context,
      animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
      builder: (dialogContext) => AlertDialog(
        key: const Key('speech-clear-cache-dialog'),
        title: const Text('Clear narration cache?'),
        content: Text(
          'This deletes ${formatCacheBytes(state.cacheBytes)} of cached '
          'narration audio (including downloaded offline clips) from this '
          'device. Books, highlights, annotations, and sync are unchanged. '
          'Clips are generated again the next time you listen.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            key: const Key('speech-clear-cache-confirm'),
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('Clear cache'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    await controller.clearNarrationCache();
    ref.invalidate(storageSummaryProvider);
  }

  Future<void> _confirmRemoveBookCache(
    SpeechSettingsController controller, {
    required String bookId,
    required String bookTitle,
    required int bytes,
  }) async {
    final confirmed = await showDialog<bool>(
      context: context,
      animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
      builder: (dialogContext) => AlertDialog(
        key: const Key('remove-book-cache-dialog'),
        title: const Text('Remove downloaded audio?'),
        content: Text(
          'This deletes ${formatCacheBytes(bytes)} of cached narration audio '
          'for “$bookTitle” from this device. Your book and annotations stay '
          'unchanged; clips are downloaded again if you listen later.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            key: const Key('remove-book-cache-confirm'),
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('Remove audio'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    await controller.removeBookNarrationCache(bookId);
    ref.invalidate(storageSummaryProvider);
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
    final downloads = ref.watch(offlineDownloadControllerProvider);
    final downloadJob = downloads.job;
    ref.listen<OfflineDownloadsState>(offlineDownloadControllerProvider, (
      previous,
      next,
    ) {
      final job = next.job;
      if (job == null) return;
      final previousJob = previous?.job;
      if (previousJob?.status != job.status && !job.isRunning) {
        unawaited(controller.refreshCacheSummary());
        ref.invalidate(storageSummaryProvider);
      }
    });
    final distinctSecondaryVoices = [
      for (final voice in state.voices)
        if (voice.id.isNotEmpty && voice.id != selectedVoiceId) voice,
    ];
    final secondaryId = state.settings.secondaryVoiceId.trim();
    final secondaryIsValid =
        secondaryId.isNotEmpty &&
        distinctSecondaryVoices.any((voice) => voice.id == secondaryId);
    final canCast = distinctSecondaryVoices.isNotEmpty;
    final pronunciationQuery = _pronunciationSearchController.text
        .trim()
        .toLowerCase();
    final pronunciations = [
      for (final entry in state.settings.pronunciations)
        if (pronunciationQuery.isEmpty ||
            entry.source.toLowerCase().contains(pronunciationQuery) ||
            entry.replacement.toLowerCase().contains(pronunciationQuery))
          entry,
    ];
    final canDownloadOffline =
        !isSystem && state.hasKey && state.settings.modelId.trim().isNotEmpty;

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
                                      style: PageVoiceTheme.tonalButtonStyle(
                                        context,
                                      ),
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
                    const SizedBox(height: 16),
                    _SectionCard(
                      children: [
                        Padding(
                          padding: const EdgeInsets.all(16),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                'Voice cast',
                                style: theme.textTheme.titleSmall?.copyWith(
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                              const SizedBox(height: 6),
                              Text(
                                'Add a second voice for the current provider '
                                'and alternate by paragraph or chapter. '
                                'Single-voice playback is the default.',
                                style: theme.textTheme.bodySmall?.copyWith(
                                  color: tokens.mutedText,
                                  height: 1.4,
                                ),
                              ),
                              const SizedBox(height: 12),
                              PageVoiceSegmented<VoiceCastMode>(
                                key: const Key('speech-cast-segmented'),
                                selected: state.settings.voiceCastMode,
                                onSelected: controller.setVoiceCastMode,
                                options: [
                                  const PageVoiceSegmentOption(
                                    value: VoiceCastMode.off,
                                    label: 'Off',
                                    controlKey: Key('speech-cast-off'),
                                    semanticLabel: 'Off: single voice',
                                  ),
                                  PageVoiceSegmentOption(
                                    value: VoiceCastMode.paragraph,
                                    label: 'By paragraph',
                                    enabled: canCast,
                                    controlKey: const Key(
                                      'speech-cast-paragraph',
                                    ),
                                    semanticLabel:
                                        'Alternate voices by paragraph',
                                  ),
                                  PageVoiceSegmentOption(
                                    value: VoiceCastMode.chapter,
                                    label: 'By chapter',
                                    enabled: canCast,
                                    controlKey: const Key(
                                      'speech-cast-chapter',
                                    ),
                                    semanticLabel:
                                        'Alternate voices by chapter',
                                  ),
                                ],
                              ),
                              const SizedBox(height: 12),
                              KeyedSubtree(
                                key: const Key(
                                  'speech-secondary-voice-dropdown',
                                ),
                                child: DropdownButtonFormField<String>(
                                  key: ValueKey(
                                    'speech-secondary-${state.settings.providerId}-'
                                    '${state.settings.modelId}-$selectedVoiceId-'
                                    '$secondaryId',
                                  ),
                                  initialValue: secondaryIsValid
                                      ? secondaryId
                                      : '',
                                  isExpanded: true,
                                  decoration: const InputDecoration(
                                    labelText: 'Second voice',
                                  ),
                                  items: [
                                    const DropdownMenuItem<String>(
                                      value: '',
                                      child: Text('None'),
                                    ),
                                    for (final voice in distinctSecondaryVoices)
                                      DropdownMenuItem<String>(
                                        value: voice.id,
                                        child: Text(
                                          voice.name,
                                          overflow: TextOverflow.ellipsis,
                                        ),
                                      ),
                                  ],
                                  onChanged: !canCast
                                      ? null
                                      : (value) => controller
                                            .selectSecondaryVoice(value ?? ''),
                                ),
                              ),
                              const SizedBox(height: 8),
                              Text(
                                state.settings.voiceCastMode !=
                                        VoiceCastMode.off
                                    ? _castSummary(
                                        state,
                                        selectedVoiceId,
                                        distinctSecondaryVoices,
                                      )
                                    : canCast
                                    ? _castSummary(
                                        state,
                                        selectedVoiceId,
                                        distinctSecondaryVoices,
                                      )
                                    : state.voices.isEmpty
                                    ? 'Voices are not loaded yet. Load a model '
                                          'and voices first to configure a '
                                          'second voice.'
                                    : 'This provider offers only one voice; '
                                          'add another voice to alternate.',
                                key: const Key('speech-cast-summary'),
                                style: theme.textTheme.bodySmall?.copyWith(
                                  color: tokens.mutedText,
                                  height: 1.4,
                                ),
                              ),
                              if (state.settings.voiceCastMode !=
                                  VoiceCastMode.off) ...[
                                const SizedBox(height: 6),
                                Text(
                                  'The transport shows which voice is '
                                  'speaking. Cast clips are cached separately '
                                  'from single-voice clips.',
                                  style: theme.textTheme.bodySmall?.copyWith(
                                    color: tokens.mutedText,
                                    height: 1.35,
                                  ),
                                ),
                              ],
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 16),
                    _SectionCard(
                      children: [
                        Padding(
                          padding: const EdgeInsets.all(16),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                'Pitch & pauses',
                                style: theme.textTheme.titleSmall?.copyWith(
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                              const SizedBox(height: 6),
                              Text(
                                'Adjust speech pitch where the active engine '
                                'supports it and add a pause between sentences '
                                'and paragraphs.',
                                style: theme.textTheme.bodySmall?.copyWith(
                                  color: tokens.mutedText,
                                  height: 1.4,
                                ),
                              ),
                              const SizedBox(height: 14),
                              Row(
                                children: [
                                  Expanded(
                                    child: Text(
                                      'Pitch',
                                      style: theme.textTheme.bodyMedium
                                          ?.copyWith(
                                            fontWeight: FontWeight.w600,
                                          ),
                                    ),
                                  ),
                                  Text(
                                    _pitchLabel(state.settings.pitch),
                                    key: const Key('speech-pitch-value'),
                                    style: theme.textTheme.labelSmall
                                        ?.copyWith(
                                          color: theme.colorScheme.onSurface,
                                          fontWeight: FontWeight.w600,
                                        ),
                                  ),
                                ],
                              ),
                              MergeSemantics(
                                child: Semantics(
                                  label: 'Speech pitch',
                                  child: PageVoiceFocusRing(
                                    color: tokens.accentText,
                                    borderRadius: PageVoiceRadii.pill,
                                    child: SliderTheme(
                                      data: SliderThemeData(
                                        activeTrackColor: tokens.accentText,
                                        inactiveTrackColor: tokens.mutedText,
                                        thumbColor: tokens.accentText,
                                        overlayColor: tokens.accentText
                                            .withValues(alpha: 0.14),
                                        valueIndicatorColor:
                                            tokens.accentText,
                                        valueIndicatorTextStyle:
                                            PageVoiceType.ui(
                                              size: PageVoiceType.labelSmall,
                                              color: tokens.onAccentFill,
                                            ),
                                      ),
                                      child: Slider(
                                        key: const Key('speech-pitch-slider'),
                                        value: state.settings.pitch,
                                        min: TtsSettings.minPitch,
                                        max: TtsSettings.maxPitch,
                                        divisions: 15,
                                        label: _pitchLabel(
                                          state.settings.pitch,
                                        ),
                                        semanticFormatterCallback: (value) =>
                                            'Speech pitch ${_pitchLabel(value)}',
                                        onChanged: isSystem
                                            ? controller.setPitch
                                            : null,
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                              const SizedBox(height: 4),
                              Text(
                                isSystem
                                    ? 'Applies to ${isWebTarget ? 'Chrome' : 'device'} '
                                          'speech. 1.0 is neutral.'
                                    : 'Pitch applies to Device and Chrome '
                                          'voices; $providerLabel cloud voices '
                                          'keep their natural pitch.',
                                key: const Key('speech-pitch-note'),
                                style: theme.textTheme.bodySmall?.copyWith(
                                  color: tokens.mutedText,
                                  height: 1.4,
                                ),
                              ),
                              const SizedBox(height: 14),
                              Text(
                                'Pause between sentences',
                                style: theme.textTheme.bodyMedium?.copyWith(
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                              const SizedBox(height: 8),
                              PageVoiceSegmented<NarrationPauseMode>(
                                key: const Key('speech-pause-segmented'),
                                selected: state.settings.pauseMode,
                                onSelected: controller.setPauseMode,
                                options: [
                                  for (final mode in NarrationPauseMode.values)
                                    PageVoiceSegmentOption(
                                      value: mode,
                                      label: mode.label,
                                      controlKey: Key(
                                        'speech-pause-${mode.name}',
                                      ),
                                      semanticLabel: mode.detailLabel,
                                    ),
                                ],
                              ),
                              const SizedBox(height: 6),
                              Text(
                                'Current pause: '
                                '${state.settings.pauseMode.detailLabel}. '
                                'Applied at playback time between sentences '
                                'and paragraphs so cached audio is reused.',
                                key: const Key('speech-pause-value'),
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
                                  final title = Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        'Pronunciation dictionary',
                                        style: theme.textTheme.titleSmall
                                            ?.copyWith(
                                              fontWeight: FontWeight.w600,
                                            ),
                                      ),
                                      const SizedBox(height: 2),
                                      Text(
                                        '${state.settings.pronunciations.length} '
                                        '${state.settings.pronunciations.length == 1 ? 'entry' : 'entries'} '
                                        '· spoken audio only',
                                        style: theme.textTheme.bodySmall
                                            ?.copyWith(
                                              color: tokens.mutedText,
                                            ),
                                      ),
                                    ],
                                  );
                                  final addButton = OutlinedButton.icon(
                                    key: const Key('pronunciation-add'),
                                    onPressed: () =>
                                        _openPronunciationDialog(controller),
                                    icon: const Icon(
                                      Icons.add_rounded,
                                      size: 16,
                                    ),
                                    label: const Text('Add entry'),
                                  );
                                  if (stacked) {
                                    return Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        title,
                                        const SizedBox(
                                          height: PageVoiceSpace.sm,
                                        ),
                                        addButton,
                                      ],
                                    );
                                  }
                                  return Row(
                                    children: [
                                      Expanded(child: title),
                                      const SizedBox(width: PageVoiceSpace.sm),
                                      addButton,
                                    ],
                                  );
                                },
                              ),
                              const SizedBox(height: 8),
                              Text(
                                'Entries match whole words case-insensitively. '
                                'Multi-word phrases match words separated by '
                                'spaces; punctuation around a match is kept. '
                                'Changes affect spoken audio only — displayed '
                                'text, highlights, bookmarks, notes, and '
                                'positions stay unchanged — and take effect the '
                                'next time narration starts.',
                                style: theme.textTheme.bodySmall?.copyWith(
                                  color: tokens.mutedText,
                                  height: 1.4,
                                ),
                              ),
                              const SizedBox(height: 10),
                              TextField(
                                key: const Key('pronunciation-search'),
                                controller: _pronunciationSearchController,
                                onChanged: (_) => setState(() {}),
                                textInputAction: TextInputAction.search,
                                decoration: const InputDecoration(
                                  labelText: 'Search pronunciations',
                                  prefixIcon: Icon(
                                    Icons.search_rounded,
                                    size: 18,
                                  ),
                                  isDense: true,
                                ),
                              ),
                              const SizedBox(height: 6),
                              if (state.settings.pronunciations.isEmpty)
                                Padding(
                                  padding: const EdgeInsets.symmetric(
                                    vertical: PageVoiceSpace.sm,
                                  ),
                                  child: Text(
                                    'No pronunciation entries yet. Add a word '
                                    'or phrase, then write how it should sound '
                                    'when spoken.',
                                    key: const Key('pronunciation-empty'),
                                    style: theme.textTheme.bodySmall?.copyWith(
                                      color: tokens.mutedText,
                                      height: 1.4,
                                    ),
                                  ),
                                )
                              else if (pronunciations.isEmpty)
                                Padding(
                                  padding: const EdgeInsets.symmetric(
                                    vertical: PageVoiceSpace.sm,
                                  ),
                                  child: Text(
                                    'No entries match your search.',
                                    key: const Key(
                                      'pronunciation-no-results',
                                    ),
                                    style: theme.textTheme.bodySmall?.copyWith(
                                      color: tokens.mutedText,
                                      height: 1.4,
                                    ),
                                  ),
                                )
                              else
                                for (final entry in pronunciations)
                                  _buildPronunciationRow(
                                    context,
                                    state,
                                    controller,
                                    entry,
                                  ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 16),
                    _SectionCard(
                      children: [
                        Padding(
                          padding: const EdgeInsets.all(16),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                'Offline audio',
                                style: theme.textTheme.titleSmall?.copyWith(
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                              const SizedBox(height: 6),
                              Text(
                                'Pre-synthesize cloud narration for a book or '
                                'chapter so it can play without a connection. '
                                'Requires network and your provider key; '
                                'provider charges may apply. Downloaded clips '
                                'are stored in the narration cache on this '
                                'device, never with your key.',
                                style: theme.textTheme.bodySmall?.copyWith(
                                  color: tokens.mutedText,
                                  height: 1.4,
                                ),
                              ),
                              const SizedBox(height: 10),
                              FilledButton.tonalIcon(
                                key: const Key('speech-offline-download'),
                                onPressed: canDownloadOffline
                                    ? () => showOfflineDownloadDialog(context)
                                    : null,
                                icon: const Icon(
                                  Icons.download_for_offline_outlined,
                                  size: 18,
                                ),
                                label: const Text('Download audio offline'),
                              ),
                              const SizedBox(height: 6),
                              Text(
                                isSystem
                                    ? 'Device and Chrome voices already work '
                                          'offline; no download is needed.'
                                    : !state.hasKey
                                    ? 'Add your $providerLabel API key to '
                                          'download cloud audio for offline '
                                          'listening.'
                                    : state.settings.modelId.trim().isEmpty
                                    ? 'Choose a model and voice in Speech '
                                          'settings to download audio.'
                                    : 'Choose a book or chapter, review the '
                                          'clip and character estimate, then '
                                          'confirm network and provider cost '
                                          'before starting. Offline playback '
                                          'uses downloaded clips; uncached '
                                          'passages offer a device voice '
                                          'fallback.',
                                key: const Key('speech-offline-note'),
                                style: theme.textTheme.bodySmall?.copyWith(
                                  color: tokens.mutedText,
                                  height: 1.4,
                                ),
                              ),
                              if (downloadJob != null) ...[
                                const SizedBox(height: 12),
                                Container(
                                  key: const Key('speech-offline-job'),
                                  padding: const EdgeInsets.all(
                                    PageVoiceSpace.md,
                                  ),
                                  decoration: BoxDecoration(
                                    color: theme
                                        .colorScheme
                                        .surfaceContainerHigh,
                                    borderRadius: BorderRadius.circular(
                                      PageVoiceRadii.md,
                                    ),
                                  ),
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        '${downloadJob.bookTitle} · '
                                        '${downloadJob.scopeLabel}',
                                        maxLines: 2,
                                        overflow: TextOverflow.ellipsis,
                                        style: theme.textTheme.titleSmall
                                            ?.copyWith(
                                              fontWeight: FontWeight.w600,
                                            ),
                                      ),
                                      const SizedBox(height: 4),
                                      Text(
                                        '${downloadJob.providerLabel} · '
                                        '${downloadJob.totalClips} '
                                        '${downloadJob.totalClips == 1 ? 'clip' : 'clips'}'
                                        ' · ${formatCharacterCount(downloadJob.totalCharacters)} '
                                        'characters',
                                        style: theme.textTheme.bodySmall
                                            ?.copyWith(
                                              color: tokens.mutedText,
                                              height: 1.35,
                                            ),
                                      ),
                                      const SizedBox(height: 8),
                                      Semantics(
                                        label: 'Offline download progress',
                                        value:
                                            '${downloadJob.processedClips} of '
                                            '${downloadJob.totalClips} clips',
                                        child: ExcludeSemantics(
                                          child: LinearProgressIndicator(
                                            value: downloadJob.totalClips == 0
                                                ? 1
                                                : downloadJob.progress,
                                            minHeight: 4,
                                          ),
                                        ),
                                      ),
                                      const SizedBox(height: 4),
                                      Text(
                                        switch (downloadJob.status) {
                                          OfflineDownloadStatus.running =>
                                            '${downloadJob.processedClips} of '
                                                '${downloadJob.totalClips} clips '
                                                'prepared',
                                          OfflineDownloadStatus.completed =>
                                            'Downloaded '
                                                '${downloadJob.totalClips} '
                                                '${downloadJob.totalClips == 1 ? 'clip' : 'clips'} '
                                                'for offline listening.',
                                          OfflineDownloadStatus.cancelled =>
                                            'Cancelled after '
                                                '${downloadJob.processedClips} '
                                                'of ${downloadJob.totalClips} '
                                                'clips. Already prepared '
                                                'clips stay cached.',
                                          OfflineDownloadStatus.failed =>
                                            downloadJob.errorMessage ??
                                                'Download failed. Check your '
                                                    'connection and try again.',
                                        },
                                        key: const Key(
                                          'speech-offline-job-progress',
                                        ),
                                        style: theme.textTheme.bodySmall
                                            ?.copyWith(
                                              color:
                                                  downloadJob.status ==
                                                      OfflineDownloadStatus
                                                          .failed
                                                  ? theme.colorScheme.error
                                                  : tokens.mutedText,
                                              height: 1.35,
                                            ),
                                      ),
                                      const SizedBox(height: 4),
                                      Wrap(
                                        spacing: PageVoiceSpace.sm,
                                        runSpacing: PageVoiceSpace.sm,
                                        children: [
                                          if (downloadJob.isRunning)
                                            OutlinedButton(
                                              key: const Key(
                                                'speech-offline-cancel',
                                              ),
                                              onPressed: () => ref
                                                  .read(
                                                    offlineDownloadControllerProvider
                                                        .notifier,
                                                  )
                                                  .cancel(),
                                              child: const Text(
                                                'Cancel download',
                                              ),
                                            ),
                                          if (downloadJob.status ==
                                                  OfflineDownloadStatus.failed ||
                                              downloadJob.status ==
                                                  OfflineDownloadStatus
                                                      .cancelled)
                                            FilledButton(
                                              key: const Key(
                                                'speech-offline-retry',
                                              ),
                                              onPressed: () => unawaited(
                                                ref
                                                    .read(
                                                      offlineDownloadControllerProvider
                                                          .notifier,
                                                    )
                                                    .retry(),
                                              ),
                                              child: const Text('Retry'),
                                            ),
                                          if (!downloadJob.isRunning)
                                            TextButton(
                                              key: const Key(
                                                'speech-offline-dismiss',
                                              ),
                                              onPressed: () => ref
                                                  .read(
                                                    offlineDownloadControllerProvider
                                                        .notifier,
                                                  )
                                                  .dismiss(),
                                              child: const Text('Dismiss'),
                                            ),
                                        ],
                                      ),
                                    ],
                                  ),
                                ),
                              ],
                            ],
                          ),
                        ),
                      ],
                    ),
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
                                  final copy = Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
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
                                            ?.copyWith(
                                              color: tokens.mutedText,
                                            ),
                                      ),
                                    ],
                                  );
                                  final button = OutlinedButton(
                                    key: const Key('speech-clear-cache'),
                                    onPressed: () =>
                                        _confirmClearCache(controller, state),
                                    child: const Text('Clear narration cache'),
                                  );
                                  if (stacked) {
                                    return Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        copy,
                                        const SizedBox(
                                          height: PageVoiceSpace.sm,
                                        ),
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
                              if (state.cacheByBook.isNotEmpty) ...[
                                const SizedBox(height: PageVoiceSpace.md),
                                Text(
                                  'Cached audio by book',
                                  style: theme.textTheme.labelSmall?.copyWith(
                                    color: tokens.mutedText,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                                for (final usage in state.cacheByBook)
                                  Padding(
                                    padding: const EdgeInsets.only(
                                      top: PageVoiceSpace.xs,
                                    ),
                                    child: Row(
                                      children: [
                                        Expanded(
                                          child: Column(
                                            crossAxisAlignment:
                                                CrossAxisAlignment.start,
                                            children: [
                                              Text(
                                                usage.bookTitle,
                                                maxLines: 2,
                                                overflow: TextOverflow.ellipsis,
                                                style: theme
                                                    .textTheme
                                                    .bodyMedium
                                                    ?.copyWith(
                                                      fontWeight:
                                                          FontWeight.w600,
                                                    ),
                                              ),
                                              Text(
                                                '${usage.clipCount} '
                                                '${usage.clipCount == 1 ? 'clip' : 'clips'} · '
                                                '${formatCacheBytes(usage.bytes)}',
                                                style: theme
                                                    .textTheme
                                                    .bodySmall
                                                    ?.copyWith(
                                                      color: tokens.mutedText,
                                                    ),
                                              ),
                                            ],
                                          ),
                                        ),
                                        TextButton(
                                          key: Key(
                                            'speech-remove-book-cache-'
                                            '${usage.bookId}',
                                          ),
                                          onPressed: () =>
                                              _confirmRemoveBookCache(
                                                controller,
                                                bookId: usage.bookId,
                                                bookTitle: usage.bookTitle,
                                                bytes: usage.bytes,
                                              ),
                                          style: TextButton.styleFrom(
                                            minimumSize: Size(
                                              48,
                                              PageVoiceTargets.min(context),
                                            ),
                                          ),
                                          child: const Text('Remove'),
                                        ),
                                      ],
                                    ),
                                  ),
                              ],
                              const SizedBox(height: PageVoiceSpace.xs),
                              TextButton(
                                key: const Key('speech-prune-cache'),
                                onPressed: controller.pruneNarrationCache,
                                child: const Text('Clean up orphaned clips'),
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

  Widget _buildPronunciationRow(
    BuildContext context,
    SpeechSettingsState state,
    SpeechSettingsController controller,
    PronunciationEntry entry,
  ) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final target = PageVoiceTargets.min(context);
    final ink = entry.enabled
        ? theme.colorScheme.onSurface
        : tokens.mutedText;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: PageVoiceSpace.xs),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          MergeSemantics(
            child: Semantics(
              label: 'Pronunciation for ${entry.source}',
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Switch(
                    key: Key('pronunciation-toggle-${entry.id}'),
                    value: entry.enabled,
                    onChanged: (value) =>
                        controller.togglePronunciation(entry.id, value),
                  ),
                  const SizedBox(width: PageVoiceSpace.xs),
                  Expanded(
                    child: Padding(
                      padding: const EdgeInsets.only(top: 10),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            entry.source,
                            style: theme.textTheme.bodyMedium?.copyWith(
                              fontWeight: FontWeight.w600,
                              color: ink,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            'Spoken as: ${entry.replacement}',
                            style: theme.textTheme.bodySmall?.copyWith(
                              color: tokens.mutedText,
                              height: 1.35,
                            ),
                          ),
                          Text(
                            entry.enabled ? 'Enabled' : 'Disabled',
                            style: theme.textTheme.labelSmall?.copyWith(
                              color: tokens.mutedText,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsetsDirectional.only(start: 52),
            child: Wrap(
              spacing: PageVoiceSpace.xs,
              children: [
                TextButton(
                  key: Key('pronunciation-edit-${entry.id}'),
                  onPressed: () =>
                      _openPronunciationDialog(controller, entry: entry),
                  style: TextButton.styleFrom(
                    minimumSize: Size(48, target),
                  ),
                  child: const Text('Edit'),
                ),
                TextButton(
                  key: Key('pronunciation-delete-${entry.id}'),
                  onPressed: () => controller.deletePronunciation(entry.id),
                  style: TextButton.styleFrom(
                    minimumSize: Size(48, target),
                  ),
                  child: const Text('Delete'),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _PronunciationEntryDialog extends StatefulWidget {
  const _PronunciationEntryDialog({required this.onSave, this.entry});

  final PronunciationEntry? entry;
  final Future<String?> Function(String source, String replacement) onSave;

  @override
  State<_PronunciationEntryDialog> createState() =>
      _PronunciationEntryDialogState();
}

class _PronunciationEntryDialogState
    extends State<_PronunciationEntryDialog> {
  late final TextEditingController _sourceController;
  late final TextEditingController _replacementController;
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _sourceController = TextEditingController(text: widget.entry?.source ?? '');
    _replacementController = TextEditingController(
      text: widget.entry?.replacement ?? '',
    );
  }

  @override
  void dispose() {
    _sourceController.dispose();
    _replacementController.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (_saving) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    final error = await widget.onSave(
      _sourceController.text,
      _replacementController.text,
    );
    if (!mounted) return;
    if (error != null) {
      setState(() {
        _saving = false;
        _error = error;
      });
      return;
    }
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    return AlertDialog(
      key: const Key('pronunciation-dialog'),
      title: Text(
        widget.entry == null ? 'Add pronunciation' : 'Edit pronunciation',
      ),
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Matching is whole-word and case-insensitive. Multi-word '
                'phrases match words separated by spaces, and punctuation '
                'around a match is kept. Only the spoken audio changes.',
                style: theme.textTheme.bodySmall?.copyWith(
                  color: tokens.mutedText,
                  height: 1.4,
                ),
              ),
              const SizedBox(height: PageVoiceSpace.md),
              TextField(
                key: const Key('pronunciation-source-field'),
                controller: _sourceController,
                autofocus: true,
                textInputAction: TextInputAction.next,
                decoration: const InputDecoration(
                  labelText: 'Word or phrase',
                  hintText: 'e.g. quay or New York',
                ),
              ),
              const SizedBox(height: PageVoiceSpace.sm),
              TextField(
                key: const Key('pronunciation-replacement-field'),
                controller: _replacementController,
                textInputAction: TextInputAction.done,
                onSubmitted: (_) => _save(),
                decoration: const InputDecoration(
                  labelText: 'Spoken as',
                  helperText: 'Write it the way it should sound.',
                ),
              ),
              if (_error != null) ...[
                const SizedBox(height: PageVoiceSpace.sm),
                Semantics(
                  liveRegion: true,
                  child: Text(
                    _error!,
                    key: const Key('pronunciation-dialog-error'),
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.error,
                      height: 1.35,
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          key: const Key('pronunciation-cancel'),
          onPressed: _saving ? null : () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(
          key: const Key('pronunciation-save'),
          onPressed: _saving ? null : _save,
          child: Text(_saving ? 'Saving…' : 'Save'),
        ),
      ],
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
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: children,
      ),
    );
  }
}
