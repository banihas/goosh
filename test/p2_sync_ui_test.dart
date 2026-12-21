import 'dart:async';

import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/config/app_config.dart';
import 'package:pagevoice/features/sync/network_status.dart';
import 'package:pagevoice/features/sync/sync_auth.dart';
import 'package:pagevoice/features/sync/sync_controller.dart';
import 'package:pagevoice/features/sync/sync_gateway.dart';

import 'support/fake_sync.dart';
import 'support/test_harness.dart';

const _configured = AppConfig(
  supabaseUrl: 'http://127.0.0.1:54321',
  supabaseAnonKey: 'test-anon-key',
);
const _userA = SyncUser(id: 'user-a', email: 'a@example.com');

class _FakeNetworkStatus implements NetworkStatus {
  _FakeNetworkStatus({required this.isOnline});

  @override
  bool isOnline;
  final StreamController<bool> _changes = StreamController<bool>.broadcast();

  @override
  Stream<bool> get changes => _changes.stream;

  void setOnline(bool value) {
    isOnline = value;
    _changes.add(value);
  }

  @override
  void dispose() {
    _changes.close();
  }
}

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
  late _FakeNetworkStatus network;

  setUp(() async {
    harness = await TestHarness.create();
    gateway = FakeSyncGateway();
    auth = FakeSyncAuthGateway(currentUser: _userA);
    network = _FakeNetworkStatus(isOnline: false);
  });
  tearDown(() async {
    await auth.dispose();
    network.dispose();
    await harness.dispose();
  });

  List<Override> overrides() => [
    networkStatusProvider.overrideWithValue(network),
    syncAuthGatewayProvider.overrideWithValue(auth),
    syncGatewayProvider.overrideWithValue(gateway),
    syncDebounceDurationProvider.overrideWithValue(
      const Duration(milliseconds: 120),
    ),
  ];

  Future<void> seedDirtyBook() async {
    final book = simpleBook(
      title: 'Sync Status Book',
      chaptersToParagraphs: {
        'Chapter One': ['Body for sync status.'],
      },
    );
    await seedSimpleBook(harness, hash: 'sync-status-book', book: book);
  }

  testWidgets(
    'sync screen shows offline, pending, online, up to date, and last synced states',
    (tester) async {
      await seedDirtyBook();
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/settings/sync',
        size: const Size(520, 980),
        platform: TargetPlatform.android,
        config: _configured,
        extraOverrides: overrides(),
      );
      await _settle(tester);
      expect(find.byKey(const Key('sync-offline-banner')), findsOneWidget);
      expect(
        tester.widget<Text>(find.byKey(const Key('sync-connection-state'))).data,
        'Offline',
      );
      expect(
        tester.widget<Text>(find.byKey(const Key('sync-pending-state'))).data,
        '1 pending change',
      );
      expect(
        tester.widget<Text>(find.byKey(const Key('sync-last-synced'))).data,
        'Last synced: Never',
      );
      expect(gateway.remoteBooks, isEmpty);

      network.setOnline(true);
      await _settle(tester);
      await _settle(tester);
      expect(find.byKey(const Key('sync-offline-banner')), findsNothing);
      expect(
        tester.widget<Text>(find.byKey(const Key('sync-connection-state'))).data,
        'Online',
      );
      expect(
        tester.widget<Text>(find.byKey(const Key('sync-pending-state'))).data,
        'Up to date',
      );
      expect(
        tester.widget<Text>(find.byKey(const Key('sync-last-synced'))).data,
        isNot('Last synced: Never'),
      );
      expect(gateway.remoteBooks.keys, contains('sync-status-book'));
      expect(find.byKey(const Key('sync-conflict-summary')), findsNothing);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets('sync screen error summary retries and clears', (tester) async {
    await seedDirtyBook();
    network.setOnline(true);
    gateway.failPushBooks = true;
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/settings/sync',
      size: const Size(520, 980),
      platform: TargetPlatform.android,
      config: _configured,
      extraOverrides: overrides(),
    );
    await _settle(tester);
    await _settle(tester);
    expect(find.byKey(const Key('sync-error')), findsOneWidget);
    expect(find.byKey(const Key('sync-retry-button')), findsOneWidget);

    gateway.failPushBooks = false;
    await tester.tap(find.byKey(const Key('sync-retry-button')));
    await _settle(tester);
    await _settle(tester);
    expect(find.byKey(const Key('sync-error')), findsNothing);
    expect(
      tester.widget<Text>(find.byKey(const Key('sync-pending-state'))).data,
      'Up to date',
    );
    expect(gateway.remoteBooks.keys, contains('sync-status-book'));
    await unmountPageVoiceApp(tester);
  });
}
