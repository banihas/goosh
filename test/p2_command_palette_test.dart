import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/commands/shortcuts.dart';

import 'support/test_harness.dart';

Future<void> _sendCtrlK(WidgetTester tester) async {
  await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
  await tester.pump();
  await tester.sendKeyEvent(LogicalKeyboardKey.keyK);
  await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
  await tester.pumpAndSettle();
}

Future<void> _seedBooks(TestHarness harness) async {
  await seedSimpleBook(
    harness,
    hash: 'palette-one',
    book: simpleBook(
      title: 'Palette Book One',
      author: 'Ada Author',
      chaptersToParagraphs: {
        'Chapter One': ['First sentence here. Second sentence follows.'],
      },
    ),
  );
  await seedSimpleBook(
    harness,
    hash: 'palette-two',
    book: simpleBook(
      title: 'Palette Book Two',
      author: 'Grace Writer',
      chaptersToParagraphs: {
        'Chapter One': ['Another book body sentence.'],
      },
    ),
  );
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

  testWidgets(
    'palette opens from visible buttons, searches, runs navigation, shows empty state, and closes with Escape',
    (tester) async {
      await _seedBooks(harness);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/',
        size: const Size(1280, 860),
        platform: TargetPlatform.macOS,
      );
      expect(find.byKey(const Key('sidebar-command-palette')), findsOneWidget);
      await tester.tap(find.byKey(const Key('sidebar-command-palette')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('command-palette-overlay')), findsOneWidget);
      expect(find.byKey(const Key('command-palette-field')), findsOneWidget);
      expect(find.text('GO TO'), findsOneWidget);
      expect(find.text('BOOKS'), findsOneWidget);
      expect(find.text('Open Palette Book One'), findsOneWidget);
      expect(
        find.byKey(const Key('command-result-book-palette-one')),
        findsOneWidget,
      );

      // Search filters commands and books.
      await tester.enterText(
        find.byKey(const Key('command-palette-field')),
        'palette book two',
      );
      await tester.pumpAndSettle();
      expect(
        find.byKey(const Key('command-result-book-palette-two')),
        findsOneWidget,
      );
      expect(
        find.byKey(const Key('command-result-book-palette-one')),
        findsNothing,
      );

      // No-match state.
      await tester.enterText(
        find.byKey(const Key('command-palette-field')),
        'zzzz no such command',
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('command-palette-empty')), findsOneWidget);
      expect(find.textContaining('No commands match'), findsOneWidget);

      // Escape closes and restores usable state.
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('command-palette-overlay')), findsNothing);

      // Run a navigation command with keyboard selection + Enter.
      await tester.tap(find.byKey(const Key('sidebar-command-palette')));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const Key('command-palette-field')),
        'go to library',
      );
      await tester.pumpAndSettle();
      expect(
        find.byKey(const Key('command-result-go-library')),
        findsOneWidget,
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('command-palette-overlay')), findsNothing);
      expect(find.text('2 books'), findsOneWidget);

      // Arrow selection moves between results; Escape closes.
      await tester.tap(find.byKey(const Key('sidebar-command-palette')));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const Key('command-palette-field')),
        'library',
      );
      await tester.pumpAndSettle();
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowUp);
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('command-palette-overlay')), findsNothing);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets('Ctrl/Cmd+K works globally and does not capture typing in a field', (
    tester,
  ) async {
    await _seedBooks(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/library',
      size: const Size(1280, 860),
      platform: TargetPlatform.macOS,
    );
    // Focus the library search field and type; Ctrl+K must not open palette.
    await tester.tap(find.byKey(const Key('library-search-field')));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const Key('library-search-field')),
      'palette',
    );
    await _sendCtrlK(tester);
    expect(find.byKey(const Key('command-palette-overlay')), findsNothing);

    // Blur the editable field; global shortcut opens the palette.
    FocusManager.instance.primaryFocus?.unfocus();
    await tester.pumpAndSettle();
    await _sendCtrlK(tester);
    expect(find.byKey(const Key('command-palette-overlay')), findsOneWidget);
    expect(find.byKey(const Key('command-palette-field')), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('command-palette-overlay')), findsNothing);
    await unmountPageVoiceApp(tester);
  });

  testWidgets('shortcuts overlay lists implemented shortcuts from palette and About', (
    tester,
  ) async {
    await _seedBooks(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/settings',
      size: const Size(1280, 1000),
      platform: TargetPlatform.macOS,
    );
    await tester.ensureVisible(find.byKey(const Key('settings-shortcuts-tile')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('settings-shortcuts-tile')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('shortcuts-dialog')), findsOneWidget);
    expect(find.text('Keyboard shortcuts'), findsWidgets);
    expect(find.text('Ctrl/Cmd'), findsWidgets);
    expect(find.text('Space'), findsWidgets);
    expect(find.text('Play or pause narration'), findsOneWidget);
    expect(find.text('Move narration to the previous sentence'), findsOneWidget);
    expect(find.text('Move narration to the next sentence'), findsOneWidget);
    expect(find.text('Toggle Clear desk (hide reader chrome)'), findsOneWidget);
    expect(find.text('Open or close Contents'), findsOneWidget);
    expect(find.text('Open Appearance settings'), findsOneWidget);
    expect(find.text('Search in this book'), findsOneWidget);
    expect(find.textContaining('hardware keyboard'), findsOneWidget);
    await tester.tap(find.byKey(const Key('shortcuts-close-button')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('shortcuts-dialog')), findsNothing);

    // Also reachable from the command palette.
    await tester.tap(find.byKey(const Key('sidebar-command-palette')));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const Key('command-palette-field')),
      'keyboard shortcuts',
    );
    await tester.pumpAndSettle();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('shortcuts-dialog')), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('shortcuts-dialog')), findsNothing);
    await unmountPageVoiceApp(tester);
  });

  testWidgets(
    'reader commands run from palette, keyboard shortcuts work, and overlay fits 320px at 200%',
    (tester) async {
      await seedSimpleBook(
        harness,
        hash: 'palette-reader',
        book: simpleBook(
          title: 'Reader Commands Book',
          author: 'Ada Author',
          chaptersToParagraphs: {
            'Chapter One': [longParagraph('Alpha', lines: 5)],
            'Chapter Two': [longParagraph('Beta', lines: 3)],
          },
        ),
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/palette-reader',
        size: const Size(430, 860),
        platform: TargetPlatform.android,
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('reader-palette-button')), findsOneWidget);

      // Global Ctrl+K opens the palette while the reader is open.
      await _sendCtrlK(tester);
      expect(find.byKey(const Key('command-palette-overlay')), findsOneWidget);
      await tester.enterText(
        find.byKey(const Key('command-palette-field')),
        'open contents',
      );
      await tester.pumpAndSettle();
      expect(
        find.byKey(const Key('command-result-reader-contents')),
        findsOneWidget,
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('contents-segment')), findsOneWidget);
      await tester.tap(find.byTooltip('Close contents'));
      await tester.pumpAndSettle();

      // T and A reader shortcuts open Contents / Appearance.
      await tester.tap(find.byKey(const Key('reader-book-title')));
      await tester.pumpAndSettle();
      await tester.sendKeyEvent(LogicalKeyboardKey.keyT);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('contents-segment')), findsOneWidget);
      await tester.tap(find.byTooltip('Close contents'));
      await tester.pumpAndSettle();
      await tester.sendKeyEvent(LogicalKeyboardKey.keyA);
      await tester.pumpAndSettle();
      expect(find.text('Appearance'), findsWidgets);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();

      // / opens in-book search.
      await tester.sendKeyEvent(LogicalKeyboardKey.slash);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('in-book-search-field')), findsOneWidget);
      await tester.tap(find.byKey(const Key('reader-search-close')));
      await tester.pumpAndSettle();

      // F toggles Clear desk.
      await tester.sendKeyEvent(LogicalKeyboardKey.keyF);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('clear-desk-running-head')), findsOneWidget);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyF);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('clear-desk-running-head')), findsNothing);

      // + and - adjust text size persisted in reader settings.
      final before = await harness.repository.getSettings();
      final beforeSize = before.readerJson.contains('"fontSize"')
          ? RegExp(r'"fontSize":([0-9.]+)')
                .firstMatch(before.readerJson)!
                .group(1)!
          : '18';
      await tester.sendKeyEvent(LogicalKeyboardKey.equal);
      await tester.pumpAndSettle();
      final after = await harness.repository.getSettings();
      expect(after.readerJson, isNot(equals(before.readerJson)));
      expect(after.readerJson, isNot(contains('"fontSize":$beforeSize,')));
      await tester.sendKeyEvent(LogicalKeyboardKey.minus);
      await tester.pumpAndSettle();

      // Palette overlay is narrow/200% safe.
      await unmountPageVoiceApp(tester);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/palette-reader',
        size: const Size(320, 640),
        platform: TargetPlatform.android,
        textScale: 2.0,
      );
      await tester.tap(find.byKey(const Key('reader-palette-button')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.enterText(
        find.byKey(const Key('command-palette-field')),
        'export',
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.tap(find.byKey(const Key('command-palette-close')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('command-palette-overlay')), findsNothing);
      await unmountPageVoiceApp(tester);
    },
  );

  test('shortcut help data is complete and unique', () {
    final actions = kShortcutHelpEntries.map((e) => e.action).toList();
    expect(actions.toSet(), hasLength(actions.length));
    expect(
      kShortcutHelpEntries.any((e) => e.keys.contains('Ctrl/Cmd')),
      isTrue,
    );
  });
}
