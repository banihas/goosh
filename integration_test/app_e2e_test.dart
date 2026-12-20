import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/app.dart' show PageVoiceApp;
import 'package:pagevoice/data/data_providers.dart';
import 'package:pagevoice/features/import/import_service.dart';
import 'package:pagevoice/features/library/book_cover.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_slice_widget.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/tts_providers.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';
import 'package:pagevoice/main.dart' as app;

import '../test/fixtures/pdf_fixtures.dart';

const bool _externalStop = bool.fromEnvironment('PV_EXTERNAL_STOP');

Future<void> _pumpUntil(
  WidgetTester tester,
  bool Function() condition, {
  Duration timeout = const Duration(seconds: 30),
  String reason = 'condition',
}) async {
  final deadline = DateTime.now().add(timeout);
  while (!condition()) {
    if (DateTime.now().isAfter(deadline)) {
      fail('Timed out waiting for $reason');
    }
    await tester.pump(const Duration(milliseconds: 100));
  }
  await tester.pump();
}

Future<void> _pumpFor(WidgetTester tester, Duration duration) async {
  final deadline = DateTime.now().add(duration);
  while (DateTime.now().isBefore(deadline)) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

String _textOf(WidgetTester tester, String key) {
  return tester.widget<Text>(find.byKey(ValueKey(key))).data!;
}

/// A longer outline fixture so each chapter reflows across several phone
/// pages while keeping the nested TOC shape used by the end-to-end flow.
PdfFixture _longOutlineFixture() {
  const sentences = [
    'The morning light moved slowly across the quiet harbor and the boats.',
    'A careful reader notices how each paragraph carries the argument forward.',
    'PageVoice reflows the text into calm chapters with a clear reading order.',
    'Long paragraphs are paginated by line metrics rather than rough estimates.',
    'Highlights keep paragraph relative offsets so they survive repagination.',
    'Narration follows the same anchors and keeps the original page in view.',
    'The fixture text is intentionally plain so extraction tests stay stable.',
    'Every sentence ends with punctuation and the next line starts uppercase.',
  ];
  List<FixtureLine> body({double startY = 700}) => [
    for (var i = 0; i < 26; i++)
      FixtureLine(
        text: sentences[i % sentences.length],
        x: 60,
        y: startY - i * 20,
      ),
  ];
  return PdfFixture(
    title: 'Fixture Outline Book',
    author: 'Fixture Author',
    pages: [
      FixturePage(
        lines: [
          const FixtureLine(
            text: 'Chapter One',
            x: 60,
            y: 740,
            fontSize: 22,
            bold: true,
          ),
          ...body(),
        ],
      ),
      FixturePage(
        lines: [
          const FixtureLine(
            text: 'Section Alpha',
            x: 60,
            y: 740,
            fontSize: 16,
            bold: true,
          ),
          ...body(),
        ],
      ),
      FixturePage(
        lines: [
          const FixtureLine(
            text: 'Chapter Two',
            x: 60,
            y: 740,
            fontSize: 22,
            bold: true,
          ),
          ...body(),
          const FixtureLine(
            text: 'Section Beta',
            x: 60,
            y: 160,
            fontSize: 16,
            bold: true,
          ),
        ],
      ),
    ],
    outline: const [
      FixtureOutline(
        title: 'Chapter One',
        pageNumber: 1,
        children: [FixtureOutline(title: 'Section Alpha', pageNumber: 2)],
      ),
      FixtureOutline(
        title: 'Chapter Two',
        pageNumber: 3,
        children: [FixtureOutline(title: 'Section Beta', pageNumber: 3)],
      ),
    ],
  );
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets(
    'Android end-to-end: import, reader, highlights, narration, stop',
    (tester) async {
      await app.main();
      await tester.pumpAndSettle();
      expect(find.byType(PageVoiceApp), findsOneWidget);
      final container = ProviderScope.containerOf(
        tester.element(find.byType(PageVoiceApp)),
      );

      // Per-device secure key (real Android Keystore/EncryptedSharedPreferences)
      // and TTS preferences. The mock provider runs on the host; adb reverse
      // maps 127.0.0.1:8787 into the emulator.
      const apiKey = 'sk-android-mock-key';
      final credentials = container.read(ttsCredentialStoreProvider);
      await credentials.saveKey('openrouter', apiKey);
      expect(await credentials.readKey('openrouter'), apiKey);
      await container
          .read(bookRepositoryProvider)
          .saveTtsSettingsJson(
            const TtsSettings(
              providerId: 'openrouter',
              modelId: 'mock-tts',
              voiceId: 'mock-voice',
              speed: 1.0,
            ).encode(),
          );

      // Import a real fixture PDF through the integration harness (real
      // app SQLite/file store/pdfrx extraction on the Android runtime).
      final fixtureBytes = _longOutlineFixture().build();
      final imported = await container
          .read(importServiceProvider)
          .importBytes(fixtureBytes, sourceFileName: 'android_fixture.pdf');
      expect(imported.duplicate, isFalse);
      expect(imported.title, 'Fixture Outline Book');
      final bookId = imported.bookId;
      await tester.pumpAndSettle();
      expect(find.text('Fixture Outline Book'), findsWidgets);

      // Open the book from the Home cover shelf.
      await tester.tap(find.byType(BookCover).first);
      await tester.pumpAndSettle();
      await _pumpUntil(
        tester,
        () => find.byKey(const Key('reader-page-view')).evaluate().isNotEmpty,
        reason: 'reader ready',
      );
      expect(find.byKey(const Key('reader-book-title')), findsOneWidget);
      expect(_textOf(tester, 'reader-book-title'), 'Fixture Outline Book');

      // Increase type size and line spacing through the Appearance sheet so
      // the fixture chapter spans multiple virtual pages at phone width.
      await tester.tap(find.byKey(const Key('appearance-toggle')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('appearance-reset')), findsOneWidget);
      await tester.drag(
        find.byKey(const Key('font-size-slider')),
        const Offset(400, 0),
      );
      await tester.pumpAndSettle();
      await tester.drag(
        find.byKey(const Key('line-height-slider')),
        const Offset(400, 0),
      );
      await tester.pumpAndSettle();
      await tester.tapAt(const Offset(8, 8));
      await tester.pumpAndSettle();
      final readerSettings = container
          .read(readerControllerProvider(bookId))
          .settings;
      expect(readerSettings.fontSize, 24);
      expect(readerSettings.lineHeight, 1.8);

      // Touch page turn via horizontal swipe across multiple chapter pages.
      final initialFooter = _textOf(tester, 'reader-footer-page');
      expect(initialFooter, startsWith('Page 1 of '));
      final totalPages = int.parse(initialFooter.split(' of ').last);
      expect(totalPages, greaterThan(1));
      final pageSize = tester.getSize(
        find.byKey(const Key('reader-page-view')),
      );
      await tester.drag(
        find.byKey(const Key('reader-page-view')),
        Offset(-pageSize.width * 0.8, 0),
      );
      await tester.pumpAndSettle();
      expect(_textOf(tester, 'reader-footer-page'), 'Page 2 of $totalPages');

      // Nested contents sheet navigates to Chapter Two.
      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('toc-t0001')), findsOneWidget);
      expect(find.byKey(const Key('toc-t0002')), findsOneWidget);
      expect(find.byKey(const Key('toc-t0003')), findsOneWidget);
      await tester.ensureVisible(find.byKey(const Key('toc-t0004')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('toc-t0004')));
      await tester.pumpAndSettle();
      await _pumpUntil(
        tester,
        () => _textOf(tester, 'reader-chapter-title') == 'Chapter Two',
        reason: 'TOC jump to Chapter Two',
      );

      // Original-page toggle replaces the reflowed pane with the real
      // PdfViewer and offers Reading view to return.
      await tester.tap(find.byKey(const Key('original-page-toggle')));
      await tester.pumpAndSettle();
      await _pumpUntil(
        tester,
        () =>
            find.byKey(const Key('reading-view-button')).evaluate().isNotEmpty,
        reason: 'original PDF view',
      );
      expect(find.byKey(const Key('reader-page-view')), findsNothing);
      await tester.tap(find.byKey(const Key('reading-view-button')));
      await tester.pumpAndSettle();
      await _pumpUntil(
        tester,
        () => find.byKey(const Key('reader-page-view')).evaluate().isNotEmpty,
        reason: 'return to reading view',
      );

      // Text selection context menu offers Highlight; the highlight persists
      // and appears in the Contents -> Highlights segment.
      final slices = find.byType(ReaderSliceText);
      expect(slices, findsWidgets);
      await tester.longPress(slices.first);
      await tester.pumpAndSettle();
      await _pumpUntil(
        tester,
        () => find.text('Highlight').evaluate().isNotEmpty,
        timeout: const Duration(seconds: 10),
        reason: 'selection context menu Highlight action',
      );
      await tester.tap(find.text('Highlight').last);
      await tester.pumpAndSettle();
      final highlights = await container
          .read(bookRepositoryProvider)
          .getAllHighlights(bookId: bookId);
      expect(highlights, hasLength(1));
      expect(highlights.single.deletedAt, isNull);
      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Highlights'));
      await tester.pumpAndSettle();
      expect(
        find.byKey(ValueKey('highlight-row-${highlights.single.id}')),
        findsOneWidget,
      );
      await tester.tap(find.byTooltip('Close contents'));
      await tester.pumpAndSettle();

      // AI narration through the local mock OpenRouter server. The API key is
      // read from secure storage and never appears in SQLite/sync/logs.
      final engine = container.read(narrationEngineProvider);
      final startSegment = engine.state.segmentIndex ?? 0;
      await tester.tap(find.byKey(const Key('play-pause-button')));
      await _pumpUntil(
        tester,
        () =>
            engine.state.status == NarrationStatus.playing &&
            engine.state.currentSegment != null,
        timeout: const Duration(seconds: 30),
        reason: 'narration playing from mock provider',
      );
      expect(find.byKey(const Key('narration-mini-player')), findsOneWidget);
      expect(find.textContaining('Mock Voice Model'), findsWidgets);
      // ignore: avoid_print
      print('PV_ANDROID_NARRATION_PLAYING');

      // Real just_audio decodes the cached MP3 and auto-advances when the
      // first segment completes (~3.7s).
      await _pumpUntil(
        tester,
        () =>
            engine.state.completed ||
            (engine.state.segmentIndex ?? startSegment) > startSegment ||
            engine.state.status == NarrationStatus.error,
        timeout: const Duration(seconds: 25),
        reason: 'audio completion auto-advance',
      );
      expect(
        engine.state.status,
        isNot(NarrationStatus.error),
        reason: engine.state.errorMessage ?? '',
      );
      expect(
        engine.state.completed ||
            (engine.state.segmentIndex ?? startSegment) > startSegment,
        isTrue,
      );

      // keep the media session/foreground service alive while the host driver
      // inspects the notification and then sends a media STOP key event.
      // ignore: avoid_print
      print('PV_ANDROID_NARRATION_READY_TO_STOP');
      if (_externalStop) {
        await _pumpUntil(
          tester,
          () => engine.state.status == NarrationStatus.idle,
          timeout: const Duration(seconds: 30),
          reason: 'media session Stop control',
        );
      } else {
        await _pumpFor(tester, const Duration(seconds: 1));
        await engine.stop();
        await tester.pumpAndSettle();
      }
      expect(engine.state.status, NarrationStatus.idle);
      await _pumpUntil(
        tester,
        () => find.byKey(const Key('narration-mini-player')).evaluate().isEmpty,
        timeout: const Duration(seconds: 10),
        reason: 'mini-player hidden after stop',
      );
    },
    timeout: const Timeout(Duration(minutes: 5)),
  );
}
