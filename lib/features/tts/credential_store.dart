import 'package:flutter_secure_storage/flutter_secure_storage.dart';

const String kOpenRouterKeyStorageKey = 'pagevoice.tts.openrouter.apiKey';
const String kElevenLabsKeyStorageKey = 'pagevoice.tts.elevenlabs.apiKey';

String ttsCredentialKeyFor(String providerId) =>
    providerId == 'elevenlabs'
    ? kElevenLabsKeyStorageKey
    : kOpenRouterKeyStorageKey;

/// Per-device TTS API key storage. Keys never enter SQLite, sync payloads, or
/// logs — only this secure store (Keychain/Keystore on Android, secure web
/// storage on browsers).
abstract interface class TtsCredentialStore {
  Future<String?> readKey(String providerId);
  Future<void> saveKey(String providerId, String apiKey);
  Future<void> removeKey(String providerId);
}

class SecureTtsCredentialStore implements TtsCredentialStore {
  const SecureTtsCredentialStore({FlutterSecureStorage? storage})
    : _storage = storage ?? const FlutterSecureStorage();

  final FlutterSecureStorage _storage;

  @override
  Future<String?> readKey(String providerId) =>
      _storage.read(key: ttsCredentialKeyFor(providerId));

  @override
  Future<void> saveKey(String providerId, String apiKey) =>
      _storage.write(key: ttsCredentialKeyFor(providerId), value: apiKey);

  @override
  Future<void> removeKey(String providerId) =>
      _storage.delete(key: ttsCredentialKeyFor(providerId));
}

/// In-memory store for tests.
class MemoryTtsCredentialStore implements TtsCredentialStore {
  final Map<String, String> keys = <String, String>{};

  @override
  Future<String?> readKey(String providerId) async =>
      keys[ttsCredentialKeyFor(providerId)];

  @override
  Future<void> saveKey(String providerId, String apiKey) async {
    keys[ttsCredentialKeyFor(providerId)] = apiKey;
  }

  @override
  Future<void> removeKey(String providerId) async {
    keys.remove(ttsCredentialKeyFor(providerId));
  }
}
