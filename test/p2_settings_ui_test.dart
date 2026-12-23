import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/config/app_info.dart';
import 'package:pagevoice/features/backup/backup_file_picker.dart';
import 'package:pagevoice/features/reader/export_delivery.dart';
import 'package:pagevoice/features/reader/reader_settings.dart';
import 'package:pagevoice/ui/theme.dart';

import 'support/test_harness.dart';

class _FakeWriter implements ExportFileWriter {
  String? fileName;
  Uint8List? bytes;
  String? mimeType;

  @override
  Future<String> save({
    required String fileName,
    required Uint8List bytes,
    required String mimeType,
  }) async {
    this.fileName = fileName;
    this.bytes = bytes;
    this.mimeType = mimeType;
    return 'saved://$fileName';
  }
}

class _FakeShare implements ExportShareService {
  String? subject;
  String? text;

  @override
  Future<void> shareText({
    required String subject,
    required String text,
  }) async {
    this.subject = subject;
    this.text = text;
  }
}

class _FakeBackupPicker implements BackupFilePicker {
  PickedBackupFile? file;
  Object? error;

  @override
  Future<PickedBackupFile?> pickBackup() async {
    if (error != null) throw error!;
    return file;
  }
}

Future<void> _tapVisible(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.pumpAndSettle();
  await tester.tap(finder);
  await tester.pumpAndSettle();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(loadTestFonts);

  late TestHarness harness;
  setUp(() async {
    harness = await TestHarness.create();
  });
  tearDown(() async {
    await harness.dispose();
  });

  Future<void> seedBook() async {
    final book = simpleBook(
      title: 'Settings Book',
      author: 'Ada Author',
      chaptersToParagraphs: {
        'Chapter One': ['First sentence here. Second sentence follows.'],
      },
    );
    await seedSimpleBook(harness, hash: 'settings-book', book: book);
    final paragraphs = await harness.repository.getParagraphs('settings-book');
    await harness.repository.saveReadingPosition(
      bookId: 'settings-book',
      chapterId: 'c0001',
      paragraphId: paragraphs[1].id,
      charOffset: 3,
      percent: 0.4,
      finished: false,
    );
    await harness.repository.addHighlight(
      bookId: 'settings-book',
      chapterId: 'c0001',
      paragraphId: paragraphs[1].id,
      startOffset: 0,
      endOffset: 5,
    );
    await harness.repository.addNote(
      bookId: 'settings-book',
      chapterId: 'c0001',
      paragraphId: paragraphs[1].id,
      startOffset: 0,
      endOffset: 5,
      content: 'Settings note',
    );
  }

  testWidgets('settings sections, reading defaults, and narration cache clear', (
    tester,
  ) async {
    await seedBook();
    await harness.store.storeTtsAudioBytes(
      'openrouter',
      'cache-key',
      Uint8List(1024),
    );
    await harness.repository.putTtsCacheEntry(
      cacheKey: 'cache-key',
      bookId: 'settings-book',
      providerId: 'openrouter',
      modelId: 'm',
      voiceId: 'v',
      relativeAudioPath: harness.store.relativeTtsAudioPath(
        'openrouter',
        'cache-key',
      ),
      bytes: 1024,
    );
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/settings',
      size: const Size(900, 1000),
      platform: TargetPlatform.macOS,
    );
    expect(find.text('READING & NARRATION'), findsOneWidget);
    expect(find.text('LIBRARY & ACCOUNT'), findsOneWidget);
    expect(find.text('ABOUT'), findsOneWidget);
    for (final key in const [
      'settings-reading-tile',
      'settings-speech-tile',
      'settings-narration-cache-tile',
      'settings-sync-tile',
      'settings-storage-tile',
      'settings-collections-tile',
      'settings-queue-tile',
      'settings-export-tile',
      'settings-shortcuts-tile',
      'settings-licenses-tile',
    ]) {
      expect(find.byKey(Key(key)), findsOneWidget, reason: key);
    }
    expect(find.byKey(const Key('settings-version')), findsOneWidget);
    expect(find.text(kAppVersionLabel), findsOneWidget);
    expect(find.byKey(const Key('settings-privacy-copy')), findsOneWidget);
    expect(find.byKey(const Key('settings-ocr-note')), findsOneWidget);

    // Reading defaults update the persisted reader settings row.
    await _tapVisible(tester, find.byKey(const Key('settings-reading-tile')));
    expect(find.text('Reading defaults'), findsWidgets);
    expect(find.byKey(const Key('reading-defaults-hint')), findsOneWidget);
    await tester.tap(find.byKey(const Key('theme-rosePineMoon')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('font-family-segment')));
    await tester.pumpAndSettle();
    final row = await harness.repository.getSettings();
    expect(
      ReaderSettings.decode(row.readerJson).theme,
      ReaderThemeKind.rosePineMoon,
    );
    await tester.tap(find.byKey(const Key('reading-settings-back')));
    await tester.pumpAndSettle();

    // Clear narration cache requires explicit confirmation.
    await _tapVisible(tester, find.byKey(const Key('settings-clear-tts-cache')));
    expect(find.byKey(const Key('clear-tts-dialog')), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(await harness.repository.totalTtsCacheBytes(), 1024);
    await _tapVisible(tester, find.byKey(const Key('settings-clear-tts-cache')));
    await tester.tap(find.byKey(const Key('clear-tts-confirm')));
    await tester.pumpAndSettle();
    expect(await harness.repository.totalTtsCacheBytes(), 0);
    expect(find.byKey(const Key('settings-reading-tile')), findsOneWidget);
    await unmountPageVoiceApp(tester);
  });

  testWidgets(
    'storage summary, cache clear confirmations, backup export/restore, invalid file, and remove all',
    (tester) async {
      await seedBook();
      await harness.store.storeTtsAudioBytes(
        'openrouter',
        'cache-key',
        Uint8List(2048),
      );
      await harness.repository.putTtsCacheEntry(
        cacheKey: 'cache-key',
        bookId: 'settings-book',
        providerId: 'openrouter',
        modelId: 'm',
        voiceId: 'v',
        relativeAudioPath: harness.store.relativeTtsAudioPath(
          'openrouter',
          'cache-key',
        ),
        bytes: 2048,
      );
      await harness.repository.storePageThumbnail(
        Uint8List(600),
        'settings-book',
        1,
      );
      final collection = await harness.repository.createCollection('Research');
      await harness.repository.addBookToCollection(
        collection.id,
        'settings-book',
      );
      await harness.repository.addToReadingQueue('settings-book');
      await harness.repository.saveTtsSettingsJson(
        '{"providerId":"openrouter","modelId":"m","voiceId":"v","speed":1.0}',
      );
      await harness.credentials.saveKey('openrouter', 'sk-local-secret');

      final writer = _FakeWriter();
      final picker = _FakeBackupPicker();
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/settings/storage',
        size: const Size(900, 1100),
        platform: TargetPlatform.macOS,
        extraOverrides: [
          exportFileWriterProvider.overrideWithValue(writer),
          backupFilePickerProvider.overrideWithValue(picker),
        ],
      );
      expect(
        tester.widget<Text>(find.byKey(const Key('storage-books-count'))).data,
        '1',
      );
      expect(
        tester.widget<Text>(find.byKey(const Key('storage-tts-size'))).data,
        '2.0 KB',
      );
      expect(
        tester.widget<Text>(find.byKey(const Key('storage-total-size'))).data,
        isNot('0 B'),
      );

      // Clear narration cache cancel keeps data; confirm clears it.
      await _tapVisible(tester, find.byKey(const Key('storage-clear-tts')));
      expect(find.byKey(const Key('clear-tts-dialog')), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(await harness.repository.totalTtsCacheBytes(), 2048);
      await _tapVisible(tester, find.byKey(const Key('storage-clear-tts')));
      await tester.tap(find.byKey(const Key('clear-tts-confirm')));
      await tester.pumpAndSettle();
      expect(await harness.repository.totalTtsCacheBytes(), 0);
      expect(
        tester.widget<Text>(find.byKey(const Key('storage-tts-size'))).data,
        '0 B',
      );

      await _tapVisible(tester, find.byKey(const Key('storage-clear-thumbnails')));
      expect(find.byKey(const Key('clear-thumbnails-dialog')), findsOneWidget);
      await tester.tap(find.byKey(const Key('clear-thumbnails-confirm')));
      await tester.pumpAndSettle();
      expect(
        (await harness.repository.getStorageSummary()).thumbnailsBytes,
        0,
      );

      // Export a versioned backup without PDFs or API keys.
      await _tapVisible(tester, find.byKey(const Key('storage-backup-export')));
      expect(writer.fileName, startsWith('goosh-backup-'));
      expect(writer.mimeType, 'application/json');
      final exportedText = utf8.decode(writer.bytes!);
      final exported = jsonDecode(exportedText) as Map<String, dynamic>;
      expect(exported['format'], 'goosh.backup');
      expect(exported['version'], 1);
      expect(exportedText, isNot(contains('sk-local-secret')));
      expect(exportedText, isNot(contains('localPdfPath')));
      expect(find.byKey(const Key('storage-status')), findsOneWidget);

      // Invalid backup file shows an error and leaves local data intact.
      picker.file = const PickedBackupFile(
        name: 'broken.json',
        text: '{"format":"goosh.backup","version":1,"data":{"books":[{"id":""}]}}',
      );
      await _tapVisible(tester, find.byKey(const Key('storage-backup-import')));
      expect(find.byKey(const Key('backup-import-error')), findsOneWidget);
      await tester.tap(find.text('Close'));
      await tester.pumpAndSettle();
      expect(await harness.repository.getBook('settings-book'), isNotNull);
      expect(await harness.repository.getCollections(), hasLength(1));

      // Remove all local data: cancel leaves data; confirm clears rows, blobs,
      // linked account state, and stored API keys.
      await _tapVisible(tester, find.byKey(const Key('storage-remove-all')));
      expect(find.byKey(const Key('remove-all-dialog')), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(await harness.repository.getBook('settings-book'), isNotNull);
      await _tapVisible(tester, find.byKey(const Key('storage-remove-all')));
      await tester.tap(find.byKey(const Key('remove-all-confirm')));
      await tester.pumpAndSettle();
      expect(await harness.repository.getAllBooks(includeDeleted: true), isEmpty);
      expect(harness.store.blobs, isEmpty);
      expect(await harness.credentials.readKey('openrouter'), isNull);
      expect(
        tester.widget<Text>(find.byKey(const Key('storage-books-count'))).data,
        '0',
      );

      // Restore the exported backup (metadata-only book, no PDF included).
      picker.file = PickedBackupFile(
        name: 'goosh-backup.json',
        text: exportedText,
      );
      await _tapVisible(tester, find.byKey(const Key('storage-backup-import')));
      expect(find.byKey(const Key('backup-restore-dialog')), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(await harness.repository.getBook('settings-book'), isNull);
      await _tapVisible(tester, find.byKey(const Key('storage-backup-import')));
      await tester.tap(find.byKey(const Key('backup-restore-confirm')));
      await tester.pumpAndSettle();
      final restored = await harness.repository.getBook('settings-book');
      expect(restored, isNotNull);
      expect(restored!.localPdfPath, isNull);
      expect(restored.title, 'Settings Book');
      expect(
        await harness.repository.getImageHighlights('settings-book'),
        isEmpty,
      );
      expect(await harness.repository.getNotes('settings-book'), hasLength(1));
      expect(await harness.repository.getCollections(), hasLength(1));
      expect(await harness.repository.getReadingQueueBookIds(), [
        'settings-book',
      ]);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets('Android backup share sends versioned JSON without paths or keys', (
    tester,
  ) async {
    await seedBook();
    await harness.repository.saveTtsSettingsJson(
      '{"providerId":"openrouter","modelId":"m","voiceId":"v","speed":1.0}',
    );
    await harness.credentials.saveKey('openrouter', 'sk-share-secret');
    final share = _FakeShare();
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/settings/storage',
      size: const Size(900, 1100),
      platform: TargetPlatform.android,
      extraOverrides: [exportShareServiceProvider.overrideWithValue(share)],
    );
    await _tapVisible(
      tester,
      find.byKey(const Key('storage-backup-share')),
    );
    expect(share.subject, startsWith('Goosh backup goosh-backup-'));
    expect(share.text, isNot(contains('sk-share-secret')));
    expect(share.text, isNot(contains('localPdfPath')));
    final parsed = jsonDecode(share.text!) as Map<String, dynamic>;
    expect(parsed['format'], 'goosh.backup');
    expect(parsed['version'], 1);
    expect(find.textContaining('Share sheet opened for'), findsOneWidget);
    await unmountPageVoiceApp(tester);
  });
}
