import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/features/backup/backup_service.dart';

import 'support/test_harness.dart';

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

  test('backup export excludes secrets/paths and validates versioned payload', () async {
    final book = simpleBook(
      title: 'Backup Harbor',
      author: 'Ada Writer',
      chaptersToParagraphs: {
        'Chapter One': ['The harbor bell rings at dawn.'],
      },
    );
    await seedSimpleBook(harness, hash: 'backup-book', book: book);
    final paragraphs = await harness.repository.getParagraphs('backup-book');
    await harness.repository.addHighlight(
      bookId: 'backup-book',
      chapterId: 'c0001',
      paragraphId: paragraphs[1].id,
      startOffset: 0,
      endOffset: 9,
    );
    await harness.repository.addNote(
      bookId: 'backup-book',
      chapterId: 'c0001',
      paragraphId: paragraphs[1].id,
      startOffset: 0,
      endOffset: 9,
      content: 'Backup note text',
    );
    await harness.repository.addImageHighlight(
      bookId: 'backup-book',
      targetKind: 'page',
      pageNumber: 1,
      left: 0.1,
      top: 0.2,
      width: 0.3,
      height: 0.4,
      note: 'Backup region',
    );
    final collection = await harness.repository.createCollection('Research');
    await harness.repository.addBookToCollection(
      collection.id,
      'backup-book',
    );
    await harness.repository.addToReadingQueue('backup-book');
    await harness.repository.saveTtsSettingsJson(
      '{"providerId":"openrouter","modelId":"m","voiceId":"v",'
      '"speed":1.0,"apiKey":"sk-secret-value","token":"tok-secret"}',
    );

    final exported = await exportBackupJson(
      harness.repository,
      now: DateTime.utc(2026, 12, 20),
    );
    expect(exported, isNot(contains('sk-secret-value')));
    expect(exported, isNot(contains('tok-secret')));
    expect(exported, isNot(contains('localPdfPath')));
    final map = jsonDecode(exported) as Map<String, dynamic>;
    expect(map['format'], kBackupFormat);
    expect(map['version'], kBackupVersion);
    final data = (map['data'] as Map<String, dynamic>);
    expect(data['notes'], hasLength(1));
    expect(data['imageHighlights'], hasLength(1));
    expect(data['readingQueue'], hasLength(1));
    expect(data['collections'], hasLength(1));

    final parsed = parseBackupJson(exported);
    expect(parsed.isValid, isTrue, reason: parsed.errors.join('\n'));
    expect(parsed.data!.imageHighlights.single.note, 'Backup region');
    expect(parsed.data!.ttsJson, isNot(contains('secret')));

    // Restore updates an existing book's metadata and annotation in place.
    final updatedMap = jsonDecode(exported) as Map<String, dynamic>;
    final updatedData = updatedMap['data'] as Map<String, dynamic>;
    (updatedData['books'] as List).first['title'] = 'Backup Harbor Revised';
    (updatedData['notes'] as List).first['content'] = 'Restored note text';
    final updated = parseBackupJson(jsonEncode(updatedMap));
    expect(updated.isValid, isTrue, reason: updated.errors.join('\n'));
    final summary = await restoreBackup(harness.repository, updated.data!);
    expect(summary.booksUpdated, 1);
    expect(summary.notes, 1);
    expect(summary.imageHighlights, 1);
    expect(summary.collections, 1);
    expect(summary.readingQueue, 1);
    expect((await harness.repository.getBook('backup-book'))!.title,
        'Backup Harbor Revised');
    final notes = await harness.repository.getNotes('backup-book');
    expect(notes.single.content, 'Restored note text');
    expect(
      (await harness.repository.getImageHighlights('backup-book')).single.note,
      'Backup region',
    );
    expect(await harness.repository.getReadingQueueBookIds(), ['backup-book']);
  });

  test('backup validation rejects malformed JSON, wrong format, and newer versions', () {
    expect(parseBackupJson('not json').isValid, isFalse);
    expect(parseBackupJson('[]').isValid, isFalse);
    expect(parseBackupJson('{"format":"other","version":1}').isValid, isFalse);
    final newer = parseBackupJson(
      '{"format":"$kBackupFormat","version":${kBackupVersion + 1},"data":{}}',
    );
    expect(newer.isValid, isFalse);
    expect(newer.errors.single, contains('supports backup version'));
    final invalidNote = parseBackupJson(
      '{"format":"$kBackupFormat","version":1,"data":{'
      '"books":[],"readingPositions":[],"listeningPositions":[],'
      '"highlights":[],"bookmarks":[],"notes":[{"id":"n1","bookId":"b1",'
      '"chapterId":"c1","paragraphId":"p1","startOffset":0,"endOffset":1,'
      '"content":"","createdAt":"bad","updatedAt":"2026-01-01T00:00:00Z"}],'
      '"imageHighlights":[],"collections":[],"collectionBooks":[],'
      '"readingQueue":[],"settings":{}}}',
    );
    expect(invalidNote.isValid, isFalse);
    expect(invalidNote.errors, isNotEmpty);
  });
}
