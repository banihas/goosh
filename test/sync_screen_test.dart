import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/config/app_config.dart';
import 'package:pagevoice/features/sync/sync_controller.dart';
import 'package:pagevoice/features/sync/sync_gateway.dart';
import 'package:pagevoice/features/sync/sync_auth.dart';

import 'support/fake_sync.dart';
import 'support/test_harness.dart';

const _configured = AppConfig(
  supabaseUrl: 'http://127.0.0.1:54321',
  supabaseAnonKey: 'test-anon-key',
);

const _userA = SyncUser(id: 'user-a', email: 'a@example.com');
const _userB = SyncUser(id: 'user-b', email: 'b@example.com');

Future<void> _settle(WidgetTester tester) async {
  await tester.pump(const Duration(milliseconds: 30));
  await tester.pump(const Duration(milliseconds: 30));
  await tester.pumpAndSettle();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(loadTestFonts);

  late TestHarness harness;
  late FakeSyncGateway gateway;
  late FakeSyncAuthGateway auth;

  setUp(() async {
    harness = await TestHarness.create();
    gateway = FakeSyncGateway();
    auth = FakeSyncAuthGateway();
  });

  tearDown(() async {
    await auth.dispose();
    await harness.dispose();
  });

  List<Override> syncOverrides() => [
    syncAuthGatewayProvider.overrideWithValue(auth),
    syncGatewayProvider.overrideWithValue(gateway),
    syncDebounceDurationProvider.overrideWithValue(
      const Duration(milliseconds: 120),
    ),
  ];

  testWidgets('unconfigured sync screen explains local-only operation', (
    tester,
  ) async {
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/settings/sync',
      size: const Size(420, 820),
      platform: TargetPlatform.android,
    );
    expect(find.text('Sync & Account'), findsOneWidget);
    expect(find.byKey(const Key('sync-unconfigured')), findsOneWidget);
    expect(find.textContaining('Sync isn’t configured'), findsOneWidget);
    expect(find.byKey(const Key('sync-email-field')), findsNothing);
    expect(auth.sentCodeEmails, isEmpty);
    expect(gateway.callLog, isEmpty);

    await tester.tap(find.byKey(const Key('sync-back-button')));
    await tester.pumpAndSettle();
    expect(find.text('Settings'), findsWidgets);
    expect(find.byKey(const Key('settings-sync-tile')), findsOneWidget);
    await unmountPageVoiceApp(tester);
  });

  testWidgets(
    'email OTP sign-in, resend, error mapping, sync now, and sign out',
    (tester) async {
      final book = simpleBook(
        title: 'Local Book',
        chaptersToParagraphs: {
          'One': ['Body text.'],
        },
      );
      await seedSimpleBook(harness, hash: 'local-hash', book: book);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/settings/sync',
        size: const Size(520, 900),
        platform: TargetPlatform.android,
        config: _configured,
        extraOverrides: syncOverrides(),
      );
      await _settle(tester);
      expect(find.byKey(const Key('sync-email-field')), findsOneWidget);
      expect(find.byKey(const Key('sync-send-code')), findsOneWidget);
      expect(find.textContaining('stays on this device'), findsNothing);

      // Invalid email validation.
      await tester.enterText(find.byKey(const Key('sync-email-field')), 'bad');
      await tester.tap(find.byKey(const Key('sync-send-code')));
      await _settle(tester);
      expect(find.text('Enter a valid email address.'), findsOneWidget);
      expect(auth.sentCodeEmails, isEmpty);

      // Send code.
      await tester.enterText(
        find.byKey(const Key('sync-email-field')),
        'a@example.com',
      );
      await tester.tap(find.byKey(const Key('sync-send-code')));
      await _settle(tester);
      expect(auth.sentCodeEmails, ['a@example.com']);
      expect(find.byKey(const Key('sync-code-field')), findsOneWidget);
      expect(find.text('Code sent to a@example.com'), findsOneWidget);
      expect(
        find.text('We sent a sign-in code to a@example.com.'),
        findsOneWidget,
      );

      // Resend code.
      await tester.tap(find.byKey(const Key('sync-resend-code')));
      await _settle(tester);
      expect(auth.sentCodeEmails, ['a@example.com', 'a@example.com']);
      expect(
        find.text('We sent a new sign-in code to a@example.com.'),
        findsOneWidget,
      );

      // Change email returns to the email step.
      await tester.tap(find.byKey(const Key('sync-change-email')));
      await _settle(tester);
      expect(find.byKey(const Key('sync-email-field')), findsOneWidget);
      expect(find.byKey(const Key('sync-code-field')), findsNothing);
      await tester.enterText(
        find.byKey(const Key('sync-email-field')),
        'a@example.com',
      );
      await tester.tap(find.byKey(const Key('sync-send-code')));
      await _settle(tester);
      expect(find.byKey(const Key('sync-code-field')), findsOneWidget);

      // Empty code validation.
      await tester.tap(find.byKey(const Key('sync-verify-code')));
      await _settle(tester);
      expect(
        find.text('Enter the sign-in code from your email.'),
        findsOneWidget,
      );
      expect(auth.verifyCalls, 0);

      // Invalid/expired code error stays actionable.
      auth.verifyError = const SyncAuthException(
        'That sign-in code is invalid or has expired. Request a new code and '
        'try again.',
      );
      await tester.enterText(
        find.byKey(const Key('sync-code-field')),
        '000000',
      );
      await tester.tap(find.byKey(const Key('sync-verify-code')));
      await _settle(tester);
      expect(auth.verifyCalls, 1);
      expect(
        find.text(
          'That sign-in code is invalid or has expired. Request a new code and '
          'try again.',
        ),
        findsOneWidget,
      );
      expect(find.byKey(const Key('sync-code-field')), findsOneWidget);

      // Verify succeeds and triggers sync on sign-in.
      auth.verifyError = null;
      await tester.enterText(
        find.byKey(const Key('sync-code-field')),
        '123456',
      );
      await tester.tap(find.byKey(const Key('sync-verify-code')));
      await _settle(tester);
      expect(auth.verifyCalls, 2);
      expect(find.byKey(const Key('sync-account-email')), findsOneWidget);
      expect(
        tester.widget<Text>(find.byKey(const Key('sync-account-email'))).data,
        'a@example.com',
      );
      expect(
        tester.widget<Text>(find.byKey(const Key('sync-linked-account'))).data,
        'This device is linked to a@example.com.',
      );
      expect(find.textContaining('Last synced: Never'), findsNothing);
      expect(find.byKey(const Key('sync-now-button')), findsOneWidget);
      expect(find.byKey(const Key('sync-sign-out-button')), findsOneWidget);
      expect(
        gateway.callLog.where((entry) => entry == 'pullBooks').length,
        greaterThanOrEqualTo(1),
      );
      expect(find.text('Sync complete.'), findsOneWidget);
      final syncStateAfterSignIn = await tester.runAsync(
        () => harness.repository.getSyncState(),
      );
      expect(syncStateAfterSignIn!.userId, _userA.id);
      expect(syncStateAfterSignIn.boundEmail, _userA.email);

      // Sync now runs a fresh sync.
      gateway.callLog.clear();
      await tester.tap(find.byKey(const Key('sync-now-button')));
      await _settle(tester);
      expect(gateway.callLog, contains('pullBooks'));

      // Sign out keeps local data and the device binding.
      await tester.tap(find.byKey(const Key('sync-sign-out-button')));
      await _settle(tester);
      expect(auth.signOutCalls, greaterThanOrEqualTo(1));
      expect(find.byKey(const Key('sync-email-field')), findsOneWidget);
      expect(find.textContaining('Signed out.'), findsOneWidget);
      final localBook = await tester.runAsync(
        () => harness.repository.getBook('local-hash'),
      );
      expect(localBook, isNotNull);
      final hasPdf = await tester.runAsync(
        () => harness.store.hasPdf('local-hash'),
      );
      expect(hasPdf, isTrue);
      final syncState = await tester.runAsync(
        () => harness.repository.getSyncState(),
      );
      expect(syncState!.userId, _userA.id);
      expect(syncState.boundEmail, _userA.email);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'different verified account is refused with linked-account message',
    (tester) async {
      final book = simpleBook(
        title: 'Local Book',
        chaptersToParagraphs: {
          'One': ['Body text.'],
        },
      );
      await seedSimpleBook(harness, hash: 'local-hash', book: book);
      await harness.repository.bindSyncUser(
        _userA.id,
        email: 'linked@example.com',
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/settings/sync',
        size: const Size(520, 900),
        platform: TargetPlatform.android,
        config: _configured,
        extraOverrides: syncOverrides(),
      );
      await _settle(tester);
      await tester.enterText(
        find.byKey(const Key('sync-email-field')),
        'b@example.com',
      );
      await tester.tap(find.byKey(const Key('sync-send-code')));
      await _settle(tester);
      auth.nextVerifyUser = _userB;
      await tester.enterText(
        find.byKey(const Key('sync-code-field')),
        '123456',
      );
      await tester.tap(find.byKey(const Key('sync-verify-code')));
      await _settle(tester);

      const message =
          'PageVoice is linked to linked@example.com. Remove local app data to '
          'use another account.';
      expect(find.text(message), findsOneWidget);
      expect(find.byKey(const Key('sync-email-field')), findsOneWidget);
      expect(find.byKey(const Key('sync-account-email')), findsNothing);
      expect(auth.signOutCalls, 1);
      expect(gateway.callLog, isEmpty);
      final localBook = await tester.runAsync(
        () => harness.repository.getBook('local-hash'),
      );
      expect(localBook, isNotNull);
      expect(localBook!.dirty, isTrue);
      final syncState = await tester.runAsync(
        () => harness.repository.getSyncState(),
      );
      expect(syncState!.userId, _userA.id);
      expect(syncState.boundEmail, 'linked@example.com');
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets('restored session opens signed in and lifecycle triggers sync', (
    tester,
  ) async {
    auth.currentUser = _userA;
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/settings/sync',
      size: const Size(520, 900),
      platform: TargetPlatform.android,
      config: _configured,
      extraOverrides: syncOverrides(),
    );
    await _settle(tester);
    expect(
      tester.widget<Text>(find.byKey(const Key('sync-account-email'))).data,
      _userA.email,
    );
    expect(
      gateway.callLog.where((entry) => entry == 'pullBooks').length,
      greaterThanOrEqualTo(1),
    );

    gateway.callLog.clear();
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await _settle(tester);
    expect(gateway.callLog, contains('pullBooks'));

    gateway.callLog.clear();
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await _settle(tester);
    expect(gateway.callLog, contains('pullBooks'));
    await unmountPageVoiceApp(tester);
  });
}
