import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart'
    show WidgetsFlutterBinding, runApp;
import 'package:pdfrx/pdfrx.dart' show pdfrxFlutterInitialize;

import 'app.dart';
import 'config/app_config.dart';
import 'data/book_store.dart';
import 'data/data_providers.dart';
import 'data/database.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final config = AppConfig.fromEnvironment();
  await pdfrxFlutterInitialize();
  final database = AppDatabase.open();
  final store = await BookStore.forApp();

  runApp(
    ProviderScope(
      overrides: [
        appConfigProvider.overrideWithValue(config),
        databaseProvider.overrideWithValue(database),
        bookStoreProvider.overrideWithValue(store),
      ],
      child: const PageVoiceApp(),
    ),
  );
}
