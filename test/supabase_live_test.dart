import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:pagevoice/features/reader/reader_settings.dart';
import 'package:pagevoice/features/sync/supabase_auth_gateway.dart';
import 'package:pagevoice/features/sync/supabase_sync_gateway.dart';
import 'package:pagevoice/features/sync/sync_engine.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';
import 'package:pagevoice/ui/theme.dart';
import 'package:pdfrx/pdfrx.dart';
import 'package:supabase_flutter/supabase_flutter.dart'
    show AuthClientOptions, AuthFlowType, SupabaseClient;

import 'fixtures/pdf_fixtures.dart';
import 'support/test_harness.dart';

const bool _live = bool.fromEnvironment('LIVE_SUPABASE');

/// Live verification against the local Supabase stack (`supabase start`) and
/// its Inbucket/Mailpit email capture. Opt in with:
///   flutter test --dart-define=LIVE_SUPABASE=true test/supabase_live_test.dart
///
/// Requires a gitignored env/local.json generated from `supabase status`
/// (SUPABASE_URL + SUPABASE_ANON_KEY). The default test suite skips this file.
Future<Map<String, String>> _loadLocalEnv() async {
  final file = File('env/local.json');
  if (!await file.exists()) {
    throw StateError('env/local.json is required for LIVE_SUPABASE tests.');
  }
  final decoded = jsonDecode(await file.readAsString()) as Map<String, dynamic>;
  final url = decoded['SUPABASE_URL'] as String?;
  final key = decoded['SUPABASE_ANON_KEY'] as String?;
  if (url == null || key == null || url.isEmpty || key.isEmpty) {
    throw StateError(
      'env/local.json must define SUPABASE_URL and SUPABASE_ANON_KEY.',
    );
  }
  return {'url': url, 'key': key};
}

Future<String> _fetchOtpCode({required String email}) async {
  const mailpitBase = String.fromEnvironment(
    'MAILPIT_URL',
    defaultValue: 'http://127.0.0.1:54324',
  );
  final client = http.Client();
  try {
    final deadline = DateTime.now().add(const Duration(seconds: 12));
    while (DateTime.now().isBefore(deadline)) {
      final listResponse = await client.get(
        Uri.parse('$mailpitBase/api/v1/messages'),
      );
      if (listResponse.statusCode == 200) {
        final listing = jsonDecode(listResponse.body) as Map<String, dynamic>;
        final messages = listing['messages'] as List<dynamic>? ?? const [];
        for (final raw in messages) {
          if (raw is! Map) continue;
          final to = raw['To'];
          final recipients = to is List
              ? to
                    .whereType<Map>()
                    .map((entry) => entry['Address']?.toString())
                    .whereType<String>()
              : const <String>[];
          if (!recipients.contains(email)) continue;
          final id = raw['ID']?.toString();
          if (id == null || id.isEmpty) continue;
          final messageResponse = await client.get(
            Uri.parse('$mailpitBase/api/v1/message/$id'),
          );
          if (messageResponse.statusCode != 200) continue;
          final message =
              jsonDecode(messageResponse.body) as Map<String, dynamic>;
          final text = '${message['Text'] ?? ''}\n${message['HTML'] ?? ''}';
          final match = RegExp(r'\b(\d{6})\b').firstMatch(text);
          if (match != null) return match.group(1)!;
        }
      }
      await Future<void>.delayed(const Duration(milliseconds: 250));
    }
    fail('Timed out waiting for an OTP email to $email in Mailpit.');
  } finally {
    client.close();
  }
}

void main() {
  test(
    'live local Supabase OTP auth and two-device sync over production gateways',
    () async {
      final env = await _loadLocalEnv();
      // The raw Dart client has no browser/flutter PKCE storage; the live test
      // uses the implicit flow, while the Flutter app's Supabase.initialize
      // supplies secure local storage for its default flow.
      final client = SupabaseClient(
        env['url']!,
        env['key']!,
        authOptions: const AuthClientOptions(
          authFlowType: AuthFlowType.implicit,
        ),
      );
      final auth = SupabaseAuthGateway(client);
      final gatewayA = SupabaseSyncGateway(client);
      final gatewayB = SupabaseSyncGateway(client);

      TestHarness? deviceA;
      TestHarness? deviceB;
      Directory? tempRoot;
      try {
        tempRoot = await Directory.systemTemp.createTemp('pagevoice_live_');
        final pdfium = await Directory('${tempRoot.path}/pdfium')
            .create(recursive: true);
        await pdfrxInitialize(tmpPath: pdfium.path);
        final stamp = DateTime.now().microsecondsSinceEpoch;
        final email = 'pv-live-$stamp@example.com';

        // Email one-time-code sign-in through the real local Auth + Mailpit.
        await auth.sendOtp(email);
        final code = await _fetchOtpCode(email: email);
        expect(RegExp(r'^\d{6}$').hasMatch(code), isTrue);
        final user = await auth.verifyOtp(email: email, code: code);
        expect(user.email, email);
        expect(auth.currentUser?.id, user.id);
        expect(client.auth.currentUser?.id, user.id);

        // Device A imports a real fixture PDF (extracted on-device), renders a
        // cover, highlights a passage, reads, and picks preferences. API keys
        // never enter repository/settings/sync payloads.
        final fixtureBytes = outlineThreeChaptersFixture().build();
        final bookHash = sha256.convert(fixtureBytes).toString();
        deviceA = await TestHarness.create();
        deviceB = await TestHarness.create();
        final importA = await deviceA.importService.importBytes(
          fixtureBytes,
          sourceFileName: 'live_fixture.pdf',
        );
        expect(importA.bookId, bookHash);
        expect(importA.duplicate, isFalse);
        expect(importA.title, 'Fixture Outline Book');
        final coverBytes = Uint8List.fromList([
          0xFF,
          0xD8,
          0xFF,
          0xE0,
          0x00,
          0x10,
          0x4A,
          0x46,
          0x49,
          0x46,
        ]);
        await deviceA.store.storeCoverBytes(coverBytes, bookHash);
        await deviceA.repository.setBookCoverPath(
          bookHash,
          deviceA.store.coverPathFor(bookHash),
        );
        final paragraphsA = await deviceA.repository.getParagraphs(bookHash);
        expect(paragraphsA.length, greaterThan(2));
        final firstParagraph = paragraphsA.first;
        await deviceA.repository.saveReadingPosition(
          bookId: bookHash,
          chapterId: 'c0001',
          paragraphId: firstParagraph.id,
          charOffset: 5,
          percent: 0.25,
          finished: false,
        );
        final highlightA = await deviceA.repository.addHighlight(
          bookId: bookHash,
          chapterId: 'c0001',
          paragraphId: firstParagraph.id,
          startOffset: 0,
          endOffset: 6,
        );
        final readerJsonA = const ReaderSettings()
            .copyWith(theme: ReaderThemeKind.rosePineDawn)
            .encode();
        final ttsJsonA = const TtsSettings(
          providerId: 'openrouter',
          modelId: 'model-a',
          voiceId: 'alloy',
          speed: 1.25,
        ).encode();
        await deviceA.repository.saveReaderSettingsJson(readerJsonA);
        await deviceA.repository.saveTtsSettingsJson(ttsJsonA);

        final engineA = SyncEngine(
          repository: deviceA.repository,
          store: deviceA.store,
          gateway: gatewayA,
          auth: auth,
        );
        final resultA = await engineA.syncNow();
        expect(resultA.outcome, SyncOutcome.synced);
        expect(resultA.pushedBooks, 1);
        expect(resultA.pushedReadingPositions, 1);
        expect(resultA.pushedHighlights, 1);
        expect(resultA.pushedSettings, 1);
        expect(await deviceA.repository.getDirtyBooks(), isEmpty);

        // Device B pulls the metadata/progress/highlights/settings and cover.
        final engineB = SyncEngine(
          repository: deviceB.repository,
          store: deviceB.store,
          gateway: gatewayB,
          auth: auth,
        );
        final resultB = await engineB.syncNow();
        expect(resultB.outcome, SyncOutcome.synced);
        expect(resultB.pulledBooks, 1);
        expect(resultB.downloadedCovers, 1);
        final bookB = await deviceB.repository.getBook(bookHash);
        expect(bookB, isNotNull);
        expect(bookB!.title, 'Fixture Outline Book');
        expect(bookB.author, 'Fixture Author');
        expect(bookB.localPdfPath, isNull);
        expect(bookB.coverPath, isNotNull);
        expect(await deviceB.store.readCoverBytes(bookHash), coverBytes);
        final positionB = await deviceB.repository.getReadingPosition(bookHash);
        expect(positionB, isNotNull);
        expect(positionB!.paragraphId, firstParagraph.id);
        expect(positionB.charOffset, 5);
        expect(positionB.percent, 0.25);
        expect(await deviceB.repository.getHighlight(highlightA.id), isNotNull);
        final settingsB = await deviceB.repository.getSettings();
        expect(settingsB.readerJson, readerJsonA);
        expect(settingsB.ttsJson, ttsJsonA);
        expect(settingsB.dirty, isFalse);

        // Device B imports the identical PDF: content hash attaches the local
        // file and extraction to the metadata-only cloud book while preserving
        // the synced reading position.
        final importB = await deviceB.importService.importBytes(
          fixtureBytes,
          sourceFileName: 'live_fixture.pdf',
        );
        expect(importB.bookId, bookHash);
        expect(importB.duplicate, isFalse);
        final attachedB = await deviceB.repository.getBook(bookHash);
        expect(attachedB, isNotNull);
        expect(attachedB!.localPdfPath, isNotNull);
        expect(await deviceB.store.hasPdf(bookHash), isTrue);
        final paragraphsB = await deviceB.repository.getParagraphs(bookHash);
        expect(paragraphsB.length, greaterThan(2));
        final attachedPositionB = await deviceB.repository.getReadingPosition(
          bookHash,
        );
        expect(attachedPositionB, isNotNull);
        expect(attachedPositionB!.paragraphId, firstParagraph.id);
        expect(attachedPositionB.charOffset, 5);
        expect(attachedPositionB.percent, 0.25);

        // Device B makes local reading/annotation/preference edits and pushes;
        // device A pulls them. Last successful push wins without per-field
        // merges or pushing API keys.
        final secondParagraph = paragraphsB[1];
        await deviceB.repository.saveReadingPosition(
          bookId: bookHash,
          chapterId: secondParagraph.chapterId,
          paragraphId: secondParagraph.id,
          charOffset: 11,
          percent: 0.75,
          finished: true,
        );
        final readerJsonB = const ReaderSettings()
            .copyWith(theme: ReaderThemeKind.rosePine)
            .encode();
        final ttsJsonB = const TtsSettings(
          providerId: 'elevenlabs',
          modelId: 'el-model',
          voiceId: 'voice-1',
          speed: 1.5,
        ).encode();
        await deviceB.repository.saveReaderSettingsJson(readerJsonB);
        await deviceB.repository.saveTtsSettingsJson(ttsJsonB);
        final highlightB = await deviceB.repository.addHighlight(
          bookId: bookHash,
          chapterId: secondParagraph.chapterId,
          paragraphId: secondParagraph.id,
          startOffset: 0,
          endOffset: 5,
        );
        final resultB2 = await engineB.syncNow();
        expect(resultB2.outcome, SyncOutcome.synced);
        expect(resultB2.pushedBooks, 1);
        expect(resultB2.pushedReadingPositions, 1);
        expect(resultB2.pushedHighlights, 1);
        expect(resultB2.pushedSettings, 1);

        final resultA2 = await engineA.syncNow();
        expect(resultA2.outcome, SyncOutcome.synced);
        final positionA = await deviceA.repository.getReadingPosition(bookHash);
        expect(positionA, isNotNull);
        expect(positionA!.paragraphId, secondParagraph.id);
        expect(positionA.charOffset, 11);
        expect(positionA.percent, 0.75);
        expect(positionA.finished, isTrue);
        final settingsA = await deviceA.repository.getSettings();
        expect(settingsA.readerJson, readerJsonB);
        expect(settingsA.ttsJson, ttsJsonB);
        expect(await deviceA.repository.getHighlight(highlightA.id), isNotNull);
        expect(await deviceA.repository.getHighlight(highlightB.id), isNotNull);

        // Cloud settings row contains preferences only, no API key fields.
        final settingsRows = await client
            .from('user_settings')
            .select()
            .eq('user_id', user.id);
        expect(settingsRows, hasLength(1));
        final cloudSettings = jsonEncode(settingsRows.single).toLowerCase();
        expect(cloudSettings.contains('apikey'), isFalse);
        expect(cloudSettings.contains('api_key'), isFalse);
        expect(cloudSettings.contains('sk-'), isFalse);
        expect(cloudSettings.contains('token'), isFalse);
        expect(cloudSettings.contains('secret'), isFalse);

        // Delete everywhere pushes a tombstone, purges cloud progress and
        // highlights (and best-effort cover), then the other device pulls the
        // tombstone and removes its local artifacts.
        await deviceA.repository.deleteEverywhere(bookHash);
        final resultA3 = await engineA.syncNow();
        expect(resultA3.outcome, SyncOutcome.synced);
        expect(await deviceA.repository.getBook(bookHash), isNull);

        final cloudProgress = await client
            .from('reading_progress')
            .select()
            .eq('user_id', user.id)
            .eq('book_hash', bookHash);
        expect(cloudProgress, isEmpty);
        final cloudHighlights = await client
            .from('highlights')
            .select()
            .eq('user_id', user.id)
            .eq('book_hash', bookHash);
        expect(cloudHighlights, isEmpty);
        final tombstoneRows = await client
            .from('books')
            .select()
            .eq('user_id', user.id)
            .eq('book_hash', bookHash);
        expect(tombstoneRows, hasLength(1));
        expect(tombstoneRows.single['deleted_at'], isNotNull);
        expect(await gatewayA.downloadCover(bookHash), isNull);

        final resultB3 = await engineB.syncNow();
        expect(resultB3.outcome, SyncOutcome.synced);
        expect(await deviceB.repository.getBook(bookHash), isNull);
        expect(await deviceB.store.hasCover(bookHash), isFalse);
        expect(await deviceB.store.hasPdf(bookHash), isFalse);
        final positionBAfter = await deviceB.repository.getReadingPosition(
          bookHash,
        );
        expect(positionBAfter, isNull);
        expect(await deviceB.repository.getHighlight(highlightB.id), isNull);
      } finally {
        await deviceA?.dispose();
        await deviceB?.dispose();
        try {
          await auth.signOut();
        } catch (_) {}
        await client.dispose();
        if (tempRoot != null) {
          try {
            await tempRoot.delete(recursive: true);
          } catch (_) {}
        }
      }
    },
    skip: _live ? false : 'Set --dart-define=LIVE_SUPABASE=true to run live.',
    timeout: const Timeout(Duration(minutes: 2)),
  );
}
