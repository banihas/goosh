import 'package:flutter/foundation.dart';

/// Build-time configuration supplied through `--dart-define` or
/// `--dart-define-from-file=env/local.json`.
///
/// Provider base URL overrides exist for debug-only mock servers and are
/// ignored in release builds.
@immutable
class AppConfig {
  const AppConfig({
    this.supabaseUrl,
    this.supabaseAnonKey,
    this.openRouterBaseUrl,
    this.elevenLabsBaseUrl,
  });

  factory AppConfig.fromEnvironment({
    String supabaseUrl = const String.fromEnvironment('SUPABASE_URL'),
    String supabaseAnonKey = const String.fromEnvironment('SUPABASE_ANON_KEY'),
    String openRouterBaseUrl = const String.fromEnvironment(
      'OPENROUTER_BASE_URL',
    ),
    String elevenLabsBaseUrl = const String.fromEnvironment(
      'ELEVENLABS_BASE_URL',
    ),
    bool allowDebugOverrides = kDebugMode,
  }) {
    final url = supabaseUrl.trim();
    final key = supabaseAnonKey.trim();
    final openRouter = openRouterBaseUrl.trim();
    final elevenLabs = elevenLabsBaseUrl.trim();
    return AppConfig(
      supabaseUrl: url.isEmpty ? null : url,
      supabaseAnonKey: key.isEmpty ? null : key,
      openRouterBaseUrl: allowDebugOverrides && openRouter.isNotEmpty
          ? openRouter
          : null,
      elevenLabsBaseUrl: allowDebugOverrides && elevenLabs.isNotEmpty
          ? elevenLabs
          : null,
    );
  }

  final String? supabaseUrl;
  final String? supabaseAnonKey;
  final String? openRouterBaseUrl;
  final String? elevenLabsBaseUrl;

  bool get supabaseConfigured =>
      supabaseUrl != null &&
      supabaseAnonKey != null &&
      supabaseUrl!.isNotEmpty &&
      supabaseAnonKey!.isNotEmpty;

  static const openRouterDefaultBaseUrl = 'https://openrouter.ai/api/v1';
  static const elevenLabsDefaultBaseUrl = 'https://api.elevenlabs.io';

  String get effectiveOpenRouterBaseUrl =>
      openRouterBaseUrl ?? openRouterDefaultBaseUrl;

  String get effectiveElevenLabsBaseUrl =>
      elevenLabsBaseUrl ?? elevenLabsDefaultBaseUrl;
}
