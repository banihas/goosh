import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import 'features/library/library_screens.dart';
import 'features/reader/reader_screen.dart';
import 'features/settings/settings_screen.dart';
import 'features/sync/sync_lifecycle.dart';
import 'features/sync/sync_screen.dart';
import 'features/tts/speech_settings_screen.dart';
import 'ui/shell.dart';
import 'ui/theme.dart';

GoRouter createAppRouter({String initialLocation = '/'}) {
  return GoRouter(
    initialLocation: initialLocation,
    routes: [
      ShellRoute(
        builder: (context, state, child) =>
            AppShell(location: state.uri.path, child: child),
        routes: [
          GoRoute(
            path: '/',
            pageBuilder: (context, state) => NoTransitionPage<void>(
              key: state.pageKey,
              child: const HomeScreen(),
            ),
          ),
          GoRoute(
            path: '/library',
            pageBuilder: (context, state) => NoTransitionPage<void>(
              key: state.pageKey,
              child: const LibraryScreen(),
            ),
          ),
          GoRoute(
            path: '/settings',
            pageBuilder: (context, state) => NoTransitionPage<void>(
              key: state.pageKey,
              child: const SettingsScreen(),
            ),
          ),
        ],
      ),
      GoRoute(
        path: '/settings/speech',
        builder: (context, state) => const SpeechSettingsScreen(),
      ),
      GoRoute(
        path: '/settings/sync',
        builder: (context, state) => const SyncScreen(),
      ),
      GoRoute(
        path: '/reader/:bookId',
        builder: (context, state) => ReaderScreen(
          bookId: state.pathParameters['bookId']!,
          autoListen: state.uri.queryParameters['listen'] == '1',
        ),
      ),
    ],
  );
}

final GoRouter appRouter = createAppRouter();

class PageVoiceApp extends ConsumerWidget {
  const PageVoiceApp({super.key, this.routerConfig});

  final GoRouter? routerConfig;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return SyncLifecycleObserver(
      child: MaterialApp.router(
        title: 'Goosh',
        debugShowCheckedModeBanner: false,
        theme: PageVoiceTheme.libraryLight(),
        darkTheme: PageVoiceTheme.libraryDark(),
        themeMode: ThemeMode.system,
        routerConfig: routerConfig ?? appRouter,
      ),
    );
  }
}
