import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import 'features/commands/command_palette_host.dart';
import 'features/library/library_screens.dart';
import 'features/reader/reader_screen.dart';
import 'features/settings/reading_defaults_controller.dart';
import 'features/settings/reading_settings_screen.dart';
import 'features/settings/settings_screen.dart';
import 'features/settings/storage_settings_screen.dart';
import 'features/sync/sync_lifecycle.dart';
import 'features/sync/sync_screen.dart';
import 'features/tts/speech_settings_screen.dart';
import 'features/update/update_lifecycle.dart';
import 'ui/a11y.dart';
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
        path: '/settings/reading',
        builder: (context, state) => const ReadingSettingsScreen(),
      ),
      GoRoute(
        path: '/settings/storage',
        builder: (context, state) => const StorageSettingsScreen(),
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
  const PageVoiceApp({super.key, this.routerConfig, this.forcedTextDirection});

  final GoRouter? routerConfig;

  /// Test hook for forced RTL layout verification. Production resolves
  /// directionality from the platform locale normally.
  final TextDirection? forcedTextDirection;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final router = routerConfig ?? appRouter;
    final readerTheme = ref.watch(readingDefaultsProvider).theme;
    return UpdateLifecycleObserver(
      child: SyncLifecycleObserver(
        child: MaterialApp.router(
          title: 'Goosh',
          debugShowCheckedModeBanner: false,
          // The selected Rosé Pine theme styles both the reading surface and
          // the app chrome: Rosé Pine / Moon are dark, Dawn is light.
          theme: PageVoiceTheme.rosePineDawn(),
          darkTheme: readerTheme == ReaderThemeKind.rosePineMoon
              ? PageVoiceTheme.rosePineMoon()
              : PageVoiceTheme.rosePine(),
          themeMode: readerTheme.usesDarkChrome
              ? ThemeMode.dark
              : ThemeMode.light,
          routerConfig: router,
          builder: (context, child) {
            final direction = forcedTextDirection ?? Directionality.of(context);
            return Directionality(
              textDirection: direction,
              child: CommandPaletteHost(
                navigatorKey: router.routerDelegate.navigatorKey,
                child: Stack(
                  children: [
                    ?child,
                    const PositionedDirectional(
                      start: 0,
                      top: 0,
                      child: NarrationStatusAnnouncer(),
                    ),
                  ],
                ),
              ),
            );
          },
        ),
      ),
    );
  }
}
