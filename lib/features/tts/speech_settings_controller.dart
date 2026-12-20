import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/book_repository.dart';
import '../../data/data_providers.dart';
import 'credential_store.dart';
import 'tts_models.dart';
import 'tts_provider.dart';
import 'tts_providers.dart';
import 'tts_settings.dart';

const Object _unset = Object();

@immutable
class SpeechSettingsState {
  const SpeechSettingsState({
    this.loading = true,
    this.settings = const TtsSettings(),
    this.hasKey = false,
    this.models = const [],
    this.voices = const [],
    this.testing = false,
    this.loadingVoices = false,
    this.error,
    this.message,
    this.cacheBytes = 0,
    this.systemSpeechAvailable = false,
  });

  final bool loading;
  final TtsSettings settings;
  final bool hasKey;
  final List<TtsModel> models;
  final List<TtsVoice> voices;
  final bool testing;
  final bool loadingVoices;
  final String? error;
  final String? message;
  final int cacheBytes;

  /// True when the device/browser system speech backend is usable.
  final bool systemSpeechAvailable;

  SpeechSettingsState copyWith({
    bool? loading,
    TtsSettings? settings,
    bool? hasKey,
    List<TtsModel>? models,
    List<TtsVoice>? voices,
    bool? testing,
    bool? loadingVoices,
    Object? error = _unset,
    Object? message = _unset,
    int? cacheBytes,
    bool? systemSpeechAvailable,
  }) {
    return SpeechSettingsState(
      loading: loading ?? this.loading,
      settings: settings ?? this.settings,
      hasKey: hasKey ?? this.hasKey,
      models: models ?? this.models,
      voices: voices ?? this.voices,
      testing: testing ?? this.testing,
      loadingVoices: loadingVoices ?? this.loadingVoices,
      error: error == _unset ? this.error : error as String?,
      message: message == _unset ? this.message : message as String?,
      cacheBytes: cacheBytes ?? this.cacheBytes,
      systemSpeechAvailable:
          systemSpeechAvailable ?? this.systemSpeechAvailable,
    );
  }
}

final speechSettingsControllerProvider =
    NotifierProvider<SpeechSettingsController, SpeechSettingsState>(
      SpeechSettingsController.new,
    );

class SpeechSettingsController extends Notifier<SpeechSettingsState> {
  /// Key used during this settings session for catalog/voice calls; kept only
  /// in memory and never copied into state, SQLite, sync payloads, or logs.
  String? _sessionKey;
  bool _loadedOnce = false;

  BookRepository get _repository => ref.read(bookRepositoryProvider);
  TtsCredentialStore get _credentials => ref.read(ttsCredentialStoreProvider);
  TtsCatalogCache get _catalog => ref.read(ttsCatalogCacheProvider);
  TtsProvider? _provider(String providerId) =>
      ref.read(ttsProvidersProvider)[providerId];

  @override
  SpeechSettingsState build() {
    ref.onDispose(() => _sessionKey = null);
    return const SpeechSettingsState();
  }

  Future<void> load({bool force = false}) async {
    if (_loadedOnce && !force) return;
    _loadedOnce = true;
    try {
      final row = await _repository.getSettings();
      final prefs = TtsSettings.decode(row.ttsJson);
      final cacheBytes = await _repository.totalTtsCacheBytes();
      if (isSystemTtsProvider(prefs.providerId)) {
        final info = await _loadSystemSpeechInfo();
        if (_sessionKey != null) _sessionKey = null;
        state = state.copyWith(
          loading: false,
          settings: prefs,
          hasKey: false,
          models: const [],
          voices: info.voices,
          cacheBytes: cacheBytes,
          error: null,
          message: null,
          loadingVoices: false,
          systemSpeechAvailable: info.available,
        );
        return;
      }
      final storedKey = await _credentials.readKey(prefs.providerId);
      final hasStoredKey = storedKey != null && storedKey.trim().isNotEmpty;
      if (hasStoredKey) _sessionKey = storedKey.trim();
      final cachedModels =
          _catalog.modelsFor(prefs.providerId) ?? const <TtsModel>[];
      final voices = _initialVoices(prefs, cachedModels);
      state = state.copyWith(
        loading: false,
        settings: prefs,
        hasKey: hasStoredKey,
        models: cachedModels,
        voices: voices,
        cacheBytes: cacheBytes,
        error: null,
        message: null,
        loadingVoices: false,
      );
      if (hasStoredKey &&
          prefs.providerId == 'elevenlabs' &&
          prefs.modelId.isNotEmpty) {
        final model = _findModel(cachedModels, prefs.modelId);
        if (model != null) {
          unawaited(_loadVoicesFor(model, prefs, key: storedKey.trim()));
        }
      }
    } catch (_) {
      state = state.copyWith(
        loading: false,
        error: 'Could not load speech settings.',
        message: null,
      );
    }
  }

  List<TtsVoice> _initialVoices(TtsSettings prefs, List<TtsModel> models) {
    if (prefs.providerId == 'elevenlabs') return const [];
    final model = _findModel(models, prefs.modelId);
    return model?.supportedVoices ?? const [];
  }

  Future<({bool available, List<TtsVoice> voices})>
  _loadSystemSpeechInfo() async {
    final backend = ref.read(systemSpeechBackendProvider);
    try {
      final available = await backend.isAvailable();
      if (!available) return (available: false, voices: const <TtsVoice>[]);
      final raw = await backend.voices();
      return (
        available: true,
        voices: [
          const TtsVoice(id: '', name: 'System default'),
          ...raw.where((voice) => voice.id.isNotEmpty),
        ],
      );
    } catch (_) {
      return (available: false, voices: const <TtsVoice>[]);
    }
  }

  TtsModel? _findModel(List<TtsModel> models, String modelId) {
    if (modelId.isEmpty) return null;
    for (final model in models) {
      if (model.id == modelId) return model;
    }
    return null;
  }

  Future<void> _persist(TtsSettings next) async {
    await _repository.saveTtsSettingsJson(next.encode());
  }

  Future<void> setProvider(String providerId) async {
    if (providerId == state.settings.providerId) return;
    _sessionKey = null;
    final next = state.settings.copyWith(
      providerId: providerId,
      modelId: '',
      voiceId: '',
    );
    await _persist(next);
    if (isSystemTtsProvider(providerId)) {
      final info = await _loadSystemSpeechInfo();
      state = state.copyWith(
        settings: next,
        models: const [],
        voices: info.voices,
        hasKey: false,
        error: null,
        message: null,
        loadingVoices: false,
        systemSpeechAvailable: info.available,
      );
      return;
    }
    final models = _catalog.modelsFor(providerId) ?? const <TtsModel>[];
    final storedKey = await _credentials.readKey(providerId);
    final hasKey = storedKey != null && storedKey.trim().isNotEmpty;
    if (hasKey) _sessionKey = storedKey.trim();
    state = state.copyWith(
      settings: next,
      models: models,
      voices: _initialVoices(next, models),
      hasKey: hasKey,
      error: null,
      message: null,
      loadingVoices: false,
      systemSpeechAvailable: false,
    );
  }

  Future<bool> saveKey(String rawKey) async {
    if (isSystemTtsProvider(state.settings.providerId)) return false;
    final key = rawKey.trim();
    if (key.isEmpty) {
      state = state.copyWith(
        error: 'Enter an API key to save.',
        message: null,
      );
      return false;
    }
    try {
      final providerId = state.settings.providerId;
      await _credentials.saveKey(providerId, key);
      _sessionKey = key;
      state = state.copyWith(
        hasKey: true,
        error: null,
        message:
            'API key saved on this device for ${ttsProviderLabel(providerId)}.',
      );
      return true;
    } catch (_) {
      state = state.copyWith(
        error: 'Could not save the API key in secure storage.',
        message: null,
      );
      return false;
    }
  }

  Future<void> removeKey() async {
    if (isSystemTtsProvider(state.settings.providerId)) return;
    try {
      await _credentials.removeKey(state.settings.providerId);
      _sessionKey = null;
      state = state.copyWith(
        hasKey: false,
        error: null,
        message: 'API key removed from this device.',
      );
    } catch (_) {
      state = state.copyWith(
        error: 'Could not remove the API key from secure storage.',
        message: null,
      );
    }
  }

  Future<String?> _resolveKey(String typed) async {
    final trimmed = typed.trim();
    if (trimmed.isNotEmpty) return trimmed;
    final stored = await _credentials.readKey(state.settings.providerId);
    if (stored != null && stored.trim().isNotEmpty) return stored.trim();
    final session = _sessionKey;
    if (session != null && session.isNotEmpty) return session;
    return null;
  }

  Future<void> testConnection(String typedKey) async {
    if (state.testing || state.loading) return;
    final providerId = state.settings.providerId;
    if (isSystemTtsProvider(providerId)) return;
    final provider = _provider(providerId);
    if (provider == null) {
      state = state.copyWith(
        error: '${ttsProviderLabel(providerId)} is not available.',
        message: null,
      );
      return;
    }
    final key = await _resolveKey(typedKey);
    if (key == null || key.isEmpty) {
      state = state.copyWith(
        error: 'Enter an API key first.',
        message: null,
      );
      return;
    }
    state = state.copyWith(
      testing: true,
      error: null,
      message: 'Testing connection…',
    );
    try {
      final models = await provider.models(key);
      _sessionKey = key;
      _catalog.setModels(providerId, models);
      var settings = state.settings;
      var voices = <TtsVoice>[];
      if (models.isNotEmpty) {
        final selected = models.firstWhere(
          (m) => m.id == settings.modelId,
          orElse: () => models.first,
        );
        if (selected.id != settings.modelId) {
          settings = settings.copyWith(modelId: selected.id, voiceId: '');
        }
        voices = providerId == 'elevenlabs'
            ? await provider.voices(key, selected)
            : selected.supportedVoices;
        if (voices.isNotEmpty &&
            !voices.any((voice) => voice.id == settings.voiceId)) {
          settings = settings.copyWith(voiceId: voices.first.id);
        }
      }
      if (settings != state.settings) {
        await _persist(settings);
      }
      final storedKey = await _credentials.readKey(providerId);
      state = state.copyWith(
        testing: false,
        settings: settings,
        models: models,
        voices: voices,
        hasKey: storedKey != null && storedKey.trim().isNotEmpty,
        error: null,
        message: models.isEmpty
            ? 'Connected, but no speech models with MP3 support were returned.'
            : 'Connected to ${ttsProviderLabel(providerId)}. '
                  '${models.length} model${models.length == 1 ? '' : 's'} available.',
      );
    } on TtsException catch (error) {
      state = state.copyWith(
        testing: false,
        error: error.message,
        message: null,
      );
    } catch (_) {
      state = state.copyWith(
        testing: false,
        error:
            'Could not connect to ${ttsProviderLabel(providerId)}. Check your '
            'connection and API key.',
        message: null,
      );
    }
  }

  Future<void> selectModel(String modelId) async {
    final model = _findModel(state.models, modelId);
    if (model == null) return;
    final next = state.settings.copyWith(modelId: model.id, voiceId: '');
    state = state.copyWith(
      settings: next,
      voices: const [],
      loadingVoices: true,
      error: null,
      message: null,
    );
    await _persist(next);
    await _loadVoicesFor(model, next);
  }

  Future<void> _loadVoicesFor(
    TtsModel model,
    TtsSettings prefs, {
    String? key,
  }) async {
    final providerId = prefs.providerId;
    try {
      List<TtsVoice> voices;
      if (providerId == 'elevenlabs') {
        final effectiveKey = key ?? await _resolveKey('');
        if (effectiveKey == null || effectiveKey.isEmpty) {
          state = state.copyWith(
            loadingVoices: false,
            voices: const [],
            error: 'Enter an API key and test the connection to load voices.',
            message: null,
          );
          return;
        }
        final provider = _provider(providerId);
        if (provider == null) {
          state = state.copyWith(loadingVoices: false);
          return;
        }
        voices = await provider.voices(effectiveKey, model);
        _sessionKey = effectiveKey;
      } else {
        voices = model.supportedVoices;
      }
      var settings = state.settings.modelId == model.id
          ? state.settings
          : prefs.copyWith(modelId: model.id);
      if (voices.isNotEmpty &&
          !voices.any((voice) => voice.id == settings.voiceId)) {
        settings = settings.copyWith(voiceId: voices.first.id);
        await _persist(settings);
      }
      state = state.copyWith(
        loadingVoices: false,
        settings: settings,
        voices: voices,
        error: null,
      );
    } on TtsException catch (error) {
      state = state.copyWith(
        loadingVoices: false,
        voices: const [],
        error: error.message,
      );
    } catch (_) {
      state = state.copyWith(
        loadingVoices: false,
        voices: const [],
        error: 'Could not load voices for ${ttsProviderLabel(providerId)}.',
      );
    }
  }

  Future<void> selectVoice(String voiceId) async {
    final next = state.settings.copyWith(voiceId: voiceId);
    state = state.copyWith(settings: next, error: null, message: null);
    await _persist(next);
  }

  /// Re-checks device speech availability and refreshes the voice list.
  Future<void> refreshSystemSpeech() async {
    final info = await _loadSystemSpeechInfo();
    state = state.copyWith(
      systemSpeechAvailable: info.available,
      voices: info.available ? info.voices : const [],
    );
  }

  Future<void> clearNarrationCache() async {
    try {
      await _repository.clearAllTtsCache();
      state = state.copyWith(
        cacheBytes: 0,
        error: null,
        message: 'Narration cache cleared.',
      );
    } catch (_) {
      state = state.copyWith(
        error: 'Could not clear the narration cache.',
        message: null,
      );
    }
  }
}
