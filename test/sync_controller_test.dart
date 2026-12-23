import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/config/app_config.dart';
import 'package:pagevoice/features/reader/reader_settings.dart';
import 'package:pagevoice/features/sync/sync_auth.dart';
import 'package:pagevoice/features/sync/sync_controller.dart';
import 'package:pagevoice/ui/theme.dart';

import 'support/fake_sync.dart';
import 'support/test_harness.dart';

const _configured = AppConfig(
  supabaseUrl: 'http://127.0.0.1:54321',
  supabaseAnonKey: 'test-anon-key',
);

const _userA = SyncUser(id: 'user-a', email: 'a@example.com');
const _userB = SyncUser(id: 'user-b', email: 'b@example.com');

Future<void> waitFor(
  bool Function() condition, {
  Duration timeout = const Duration(seconds: 4),
  String reason = 'condition',
}) async {
  final deadline = DateTime.now().add(timeout);
  while (!condition()) {
    if (DateTime.now().isAfter(deadline)) {
      fail('Timed out waiting for $reason');
    }
    await Future<void>.delayed(const Duration(milliseconds: 2));
  }
}

int _pullCount(FakeSyncGateway gateway) =>
    gateway.callLog.where((entry) => entry == 'pullBooks').length;

void main() {
  late TestHarness harness;
  late FakeSyncGateway gateway;
  late FakeSyncAuthGateway auth;

  setUp(() async {
    harness = await TestHarness.create();
    gateway = FakeSyncGateway();
    auth = FakeSyncAuthGateway();
    addTearDown(auth.dispose);
  });

  tearDown(() async {
    await harness.dispose();
  });

  ProviderContainer containerWith({
    Duration debounce = const Duration(milliseconds: 120),
    AppConfig config = _configured,
  }) {
    final container = ProviderContainer(
      overrides: harness.overrides(
        config: config,
        extra: [
          syncAuthGatewayProvider.overrideWithValue(auth),
          syncGatewayProvider.overrideWithValue(gateway),
          syncDebounceDurationProvider.overrideWithValue(debounce),
        ],
      ),
    );
    addTearDown(container.dispose);
    return container;
  }

  test('default local mutation debounce is three seconds', () {
    final container = ProviderContainer();
    addTearDown(container.dispose);
    expect(
      container.read(syncDebounceDurationProvider),
      const Duration(seconds: 3),
    );
  });

  test('unconfigured controller is inert', () async {
    final container = containerWith(config: const AppConfig());
    final controller = container.read(syncControllerProvider.notifier);
    await controller.initialize();
    final state = container.read(syncControllerProvider);
    expect(state.configured, isFalse);
    expect(state.loading, isFalse);
    await controller.sendCode('a@example.com');
    await controller.verifyCode('123456');
    await controller.syncNow();
    controller.onAppResume();
    controller.onAppPause();
    await controller.signOut();
    expect(container.read(syncControllerProvider).configured, isFalse);
    expect(auth.sentCodeEmails, isEmpty);
    expect(gateway.callLog, isEmpty);
  });

  test('email OTP sign-in binds account, triggers sync, and sign-out keeps local data', () async {
    final book = simpleBook(
      title: 'Local Book',
      chaptersToParagraphs: {
        'One': ['Body text.'],
      },
    );
    await seedSimpleBook(harness, hash: 'local-hash', book: book);
    final container = containerWith();
    final controller = container.read(syncControllerProvider.notifier);
    await controller.initialize();
    var state = container.read(syncControllerProvider);
    expect(state.configured, isTrue);
    expect(state.loading, isFalse);
    expect(state.signedIn, isFalse);
    expect(state.error, isNull);
    expect(state.boundEmail, isNull);
    expect(_pullCount(gateway), 0);

    await controller.sendCode('not-an-email');
    state = container.read(syncControllerProvider);
    expect(state.error, 'Enter a valid email address.');
    expect(auth.sentCodeEmails, isEmpty);

    await controller.sendCode('  A@Example.com  ');
    state = container.read(syncControllerProvider);
    expect(auth.sentCodeEmails, ['a@example.com']);
    expect(state.sendingCode, isFalse);
    expect(state.codeSent, isTrue);
    expect(state.pendingEmail, 'a@example.com');
    expect(state.message, contains('a@example.com'));
    expect(state.error, isNull);

    await controller.resendCode();
    expect(auth.sentCodeEmails, ['a@example.com', 'a@example.com']);
    state = container.read(syncControllerProvider);
    expect(state.message, 'We sent a new sign-in code to a@example.com.');

    await controller.verifyCode('   ');
    state = container.read(syncControllerProvider);
    expect(state.error, 'Enter the sign-in code from your email.');
    expect(auth.verifyCalls, 0);

    await controller.verifyCode('123456');
    state = container.read(syncControllerProvider);
    expect(auth.verifyCalls, 1);
    expect(auth.verifiedEmails, ['a@example.com']);
    expect(state.verifying, isFalse);
    expect(state.signedIn, isTrue);
    expect(state.email, 'a@example.com');
    expect(state.boundEmail, 'a@example.com');
    expect(state.codeSent, isFalse);
    expect(state.pendingEmail, isNull);
    expect(state.error, isNull);
    await waitFor(
      () =>
          _pullCount(gateway) >= 1 &&
          !container.read(syncControllerProvider).syncing,
      reason: 'sign-in sync completed',
    );
    expect(await harness.repository.getDirtyBooks(), isEmpty);
    state = container.read(syncControllerProvider);
    expect(state.lastSyncedAt, isNotNull);
    expect(state.message, 'Sync complete.');
    final syncState = await harness.repository.getSyncState();
    expect(syncState.userId, _userA.id);
    expect(syncState.boundEmail, _userA.email);
    expect(gateway.remoteBooks.containsKey('local-hash'), isTrue);

    final pullsBeforeSignOut = _pullCount(gateway);
    await controller.signOut();
    state = container.read(syncControllerProvider);
    expect(auth.signOutCalls, 1);
    expect(state.signedIn, isFalse);
    expect(state.email, isNull);
    expect(state.codeSent, isFalse);
    expect(state.error, isNull);
    expect(state.message, contains('Local books and progress stay'));
    expect(_pullCount(gateway), pullsBeforeSignOut);
    final localBook = await harness.repository.getBook('local-hash');
    expect(localBook, isNotNull);
    expect(await harness.store.hasPdf('local-hash'), isTrue);
    final persisted = await harness.repository.getSyncState();
    expect(persisted.userId, _userA.id);
    expect(persisted.boundEmail, _userA.email);

    // Signing in again with the same account is accepted.
    await controller.sendCode('a@example.com');
    await controller.verifyCode('654321');
    await waitFor(() => !container.read(syncControllerProvider).syncing);
    state = container.read(syncControllerProvider);
    expect(state.signedIn, isTrue);
    expect(auth.verifyCalls, 2);
  });

  test('a different account is refused with the linked-account message', () async {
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
    final container = containerWith();
    final controller = container.read(syncControllerProvider.notifier);
    await controller.initialize();
    await controller.sendCode('b@example.com');
    auth.nextVerifyUser = _userB;
    await controller.verifyCode('123456');
    await Future<void>.delayed(const Duration(milliseconds: 20));
    final state = container.read(syncControllerProvider);
    expect(
      state.error,
      'Goosh is linked to linked@example.com. Remove local app data to use '
      'another account.',
    );
    expect(state.signedIn, isFalse);
    expect(state.email, isNull);
    expect(state.codeSent, isFalse);
    expect(state.pendingEmail, isNull);
    expect(auth.signOutCalls, 1);
    expect(gateway.callLog, isEmpty);
    final syncState = await harness.repository.getSyncState();
    expect(syncState.userId, _userA.id);
    expect(syncState.boundEmail, 'linked@example.com');
    final localBook = await harness.repository.getBook('local-hash');
    expect(localBook, isNotNull);
    expect(localBook!.dirty, isTrue);
    expect(await harness.repository.getDirtyBooks(), hasLength(1));
  });

  test(
    'restored session for a mismatched account is signed out and refused',
    () async {
      await harness.repository.bindSyncUser(
        _userA.id,
        email: 'linked@example.com',
      );
      auth.currentUser = _userB;
      final container = containerWith();
      final controller = container.read(syncControllerProvider.notifier);
      await controller.initialize();
      await Future<void>.delayed(const Duration(milliseconds: 20));
      final state = container.read(syncControllerProvider);
      expect(state.signedIn, isFalse);
      expect(state.error, contains('linked@example.com'));
      expect(auth.signOutCalls, 1);
      expect(gateway.callLog, isEmpty);
    },
  );

  test('restored session binds on first use and triggers sync', () async {
    auth.currentUser = _userA;
    final container = containerWith();
    final controller = container.read(syncControllerProvider.notifier);
    await controller.initialize();
    await waitFor(
      () =>
          _pullCount(gateway) >= 1 &&
          !container.read(syncControllerProvider).syncing,
      reason: 'restored sign-in sync completed',
    );
    final state = container.read(syncControllerProvider);
    expect(state.signedIn, isTrue);
    expect(state.email, _userA.email);
    expect(state.boundEmail, _userA.email);
    final syncState = await harness.repository.getSyncState();
    expect(syncState.userId, _userA.id);
    expect(syncState.boundEmail, _userA.email);
    expect(syncState.lastSyncedAt, isNotNull);
  });

  test('signed-out local edits stay dirty and push after the same account signs in', () async {
    final container = containerWith();
    final controller = container.read(syncControllerProvider.notifier);
    await controller.initialize();
    await harness.repository.saveReaderSettingsJson(
      const ReaderSettings().copyWith(theme: ReaderThemeKind.rosePineDawn).encode(),
    );
    await Future<void>.delayed(const Duration(milliseconds: 180));
    expect(gateway.callLog, isEmpty);
    expect((await harness.repository.getSettings()).dirty, isTrue);
    expect(_pullCount(gateway), 0);

    await controller.sendCode('a@example.com');
    await controller.verifyCode('123456');
    await waitFor(
      () =>
          _pullCount(gateway) >= 1 &&
          !container.read(syncControllerProvider).syncing,
      reason: 'sign-in push/pull completed',
    );
    expect((await harness.repository.getSettings()).dirty, isFalse);
    expect(
      gateway.pushedSettingsRows.single.readerJson,
      const ReaderSettings().copyWith(theme: ReaderThemeKind.rosePineDawn).encode(),
    );
  });

  test('debounces signed-in local edits, flushes on pause, and syncs on resume/manual', () async {
    auth.currentUser = _userA;
    final container = containerWith(
      debounce: const Duration(milliseconds: 180),
    );
    final controller = container.read(syncControllerProvider.notifier);
    await controller.initialize();
    await waitFor(
      () =>
          _pullCount(gateway) >= 1 &&
          !container.read(syncControllerProvider).syncing,
      reason: 'initial sync',
    );
    final baseline = _pullCount(gateway);

    await controller.syncNow();
    expect(_pullCount(gateway), baseline + 1);
    final state = container.read(syncControllerProvider);
    expect(state.syncing, isFalse);
    expect(state.message, 'Sync complete.');
    expect(state.lastSyncedAt, isNotNull);
    final afterManual = _pullCount(gateway);

    // Two quick mutations collapse into one debounced sync.
    await harness.repository.saveReaderSettingsJson(
      const ReaderSettings().copyWith(theme: ReaderThemeKind.rosePine).encode(),
    );
    await Future<void>.delayed(const Duration(milliseconds: 60));
    await harness.repository.saveReaderSettingsJson(
      const ReaderSettings().copyWith(fontSize: 20).encode(),
    );
    expect(_pullCount(gateway), afterManual);
    await Future<void>.delayed(const Duration(milliseconds: 80));
    expect(_pullCount(gateway), afterManual);
    await waitFor(
      () => _pullCount(gateway) == afterManual + 1,
      reason: 'debounced mutation sync',
    );
    await waitFor(
      () => !container.read(syncControllerProvider).syncing,
      reason: 'debounced sync finished',
    );
    expect((await harness.repository.getSettings()).dirty, isFalse);

    // Pause flushes pending changes immediately and cancels the debounce timer.
    await harness.repository.saveReaderSettingsJson(
      const ReaderSettings().copyWith(fontSize: 21).encode(),
    );
    final beforePause = _pullCount(gateway);
    controller.onAppPause();
    await waitFor(
      () => _pullCount(gateway) == beforePause + 1,
      reason: 'pause flush',
    );
    await waitFor(
      () => !container.read(syncControllerProvider).syncing,
      reason: 'pause sync finished',
    );
    await Future<void>.delayed(const Duration(milliseconds: 240));
    expect(_pullCount(gateway), beforePause + 1);
    expect((await harness.repository.getSettings()).dirty, isFalse);

    // Resume triggers another sync when signed in.
    final beforeResume = _pullCount(gateway);
    controller.onAppResume();
    await waitFor(
      () => _pullCount(gateway) == beforeResume + 1,
      reason: 'resume sync',
    );
    await waitFor(
      () => !container.read(syncControllerProvider).syncing,
      reason: 'resume sync finished',
    );
  });

  test('failed sync keeps local changes dirty and retry succeeds', () async {
    auth.currentUser = _userA;
    final container = containerWith();
    final controller = container.read(syncControllerProvider.notifier);
    await controller.initialize();
    await waitFor(
      () =>
          _pullCount(gateway) >= 1 &&
          !container.read(syncControllerProvider).syncing,
      reason: 'initial sync',
    );
    await harness.repository.saveReaderSettingsJson(
      const ReaderSettings().copyWith(fontSize: 23).encode(),
    );
    gateway.failPushSettings = true;
    await controller.syncNow();
    var state = container.read(syncControllerProvider);
    expect(state.syncing, isFalse);
    expect(state.error, 'Sync failed. Check your connection and try again.');
    expect(state.message, isNull);
    expect((await harness.repository.getSettings()).dirty, isTrue);
    expect(gateway.pushedSettingsRows, isEmpty);
    final failedLastSynced = state.lastSyncedAt;

    gateway.failPushSettings = false;
    await controller.syncNow();
    state = container.read(syncControllerProvider);
    expect(state.error, isNull);
    expect(state.syncing, isFalse);
    expect(state.message, 'Sync complete.');
    expect((await harness.repository.getSettings()).dirty, isFalse);
    expect(gateway.pushedSettingsRows, hasLength(1));
    expect(
      gateway.pushedSettingsRows.single.readerJson,
      const ReaderSettings().copyWith(fontSize: 23).encode(),
    );
    expect(state.lastSyncedAt, isNotNull);
    expect(state.lastSyncedAt!.isBefore(failedLastSynced!), isFalse);
  });

  test('server-side sign-out detection clears session UI', () async {
    auth.currentUser = _userA;
    final container = containerWith();
    final controller = container.read(syncControllerProvider.notifier);
    await controller.initialize();
    await waitFor(() => !container.read(syncControllerProvider).syncing);
    auth.setUser(null);
    await waitFor(
      () => !container.read(syncControllerProvider).signedIn,
      reason: 'signed out state',
    );
    final state = container.read(syncControllerProvider);
    expect(state.signedIn, isFalse);
    expect(state.email, isNull);
  });
}
