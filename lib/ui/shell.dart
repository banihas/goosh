import 'dart:ui' show ImageFilter;

import 'package:desktop_drop/desktop_drop.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../config/platform_info.dart';
import '../data/pdf_source.dart';
import '../features/import/import_flow.dart';
import '../features/tts/narration_mini_player.dart';

/// Disabled in widget tests where desktop_drop's native/browser host is absent.
final desktopDropEnabledProvider = Provider<bool>((ref) => true);

class AppShell extends ConsumerStatefulWidget {
  const AppShell({super.key, required this.location, required this.child});

  final String location;
  final Widget child;

  @override
  ConsumerState<AppShell> createState() => _AppShellState();
}

class _AppShellState extends ConsumerState<AppShell> {
  bool _dragging = false;

  Future<void> _handleDrop(DropDoneDetails details) async {
    if (mounted) setState(() => _dragging = false);
    DropItem? pdf;
    for (final item in details.files) {
      final name = item.name.toLowerCase();
      final local = item.path.toLowerCase();
      if (name.endsWith('.pdf') || local.endsWith('.pdf')) {
        pdf = item;
        break;
      }
    }
    if (pdf == null) return;
    final PickedPdfFile source;
    if (isWebTarget) {
      final bytes = await pdf.readAsBytes();
      source = PickedPdfFile(name: pdf.name, bytes: bytes);
    } else {
      final local = pdf.path;
      if (local.isNotEmpty) {
        source = PickedPdfFile(name: pdf.name, path: local);
      } else {
        final bytes = await pdf.readAsBytes();
        source = PickedPdfFile(name: pdf.name, bytes: bytes);
      }
    }
    if (!mounted) return;
    await runImportFlow(context, ref, source: source);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final location = widget.location;
    final windowWidth = MediaQuery.sizeOf(context).width;
    final wideBrowser = isWideBrowserWidth(windowWidth);

    Widget body;
    if (wideBrowser) {
      body = Scaffold(
        body: Column(
          children: [
            Expanded(
              child: Material(
                color: theme.scaffoldBackgroundColor,
                child: Row(
                  children: [
                    _Sidebar(location: location),
                    VerticalDivider(width: 1, color: theme.dividerColor),
                    Expanded(child: widget.child),
                  ],
                ),
              ),
            ),
            const NarrationMiniPlayer(compact: true),
          ],
        ),
      );
    } else {
      final selectedTab = location.startsWith('/library') ? 1 : 0;
      body = Scaffold(
        appBar: AppBar(
          title: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.auto_stories_rounded,
                size: 20,
                color: theme.colorScheme.primary,
              ),
              const SizedBox(width: 8),
              const Text(
                'PageVoice',
                style: TextStyle(
                  fontFamily: 'Literata',
                  fontWeight: FontWeight.w600,
                  fontSize: 20,
                ),
              ),
            ],
          ),
          actions: [
            IconButton(
              key: const Key('appbar-import-action'),
              tooltip: 'Import PDF',
              onPressed: () => runImportFlow(context, ref),
              icon: const Icon(Icons.file_upload_outlined),
            ),
            PopupMenuButton<String>(
              key: const Key('appbar-overflow'),
              tooltip: 'More',
              onSelected: (value) {
                if (value == 'settings') {
                  context.go('/settings');
                } else if (value == 'sample') {
                  runSampleImportFlow(context, ref);
                }
              },
              itemBuilder: (context) => const [
                PopupMenuItem(
                  key: Key('appbar-try-sample'),
                  value: 'sample',
                  child: Text('Try sample PDF'),
                ),
                PopupMenuItem(value: 'settings', child: Text('Settings')),
              ],
            ),
          ],
        ),
        body: Column(
          children: [
            Expanded(
              child: Material(color: Colors.transparent, child: widget.child),
            ),
            const NarrationMiniPlayer(compact: true),
          ],
        ),
        bottomNavigationBar: NavigationBar(
          selectedIndex: selectedTab,
          onDestinationSelected: (index) {
            context.go(index == 0 ? '/' : '/library');
          },
          destinations: const [
            NavigationDestination(
              icon: Icon(Icons.home_outlined),
              selectedIcon: Icon(Icons.home_rounded),
              label: 'Home',
            ),
            NavigationDestination(
              icon: Icon(Icons.library_books_outlined),
              selectedIcon: Icon(Icons.library_books_rounded),
              label: 'Library',
            ),
          ],
        ),
      );
    }

    if (!ref.watch(desktopDropEnabledProvider)) return body;

    return DropTarget(
      onDragEntered: (_) => setState(() => _dragging = true),
      onDragExited: (_) => setState(() => _dragging = false),
      onDragDone: _handleDrop,
      child: Stack(
        fit: StackFit.expand,
        children: [
          body,
          if (_dragging)
            Positioned.fill(
              child: IgnorePointer(
                child: Container(
                  decoration: BoxDecoration(
                    color: theme.colorScheme.primary.withValues(alpha: 0.08),
                    border: Border.all(
                      color: theme.colorScheme.primary,
                      width: 3,
                    ),
                  ),
                  alignment: Alignment.center,
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 28,
                      vertical: 18,
                    ),
                    decoration: BoxDecoration(
                      color: theme.colorScheme.surface,
                      borderRadius: BorderRadius.circular(16),
                      boxShadow: [
                        BoxShadow(
                          color: Colors.black.withValues(alpha: 0.16),
                          blurRadius: 24,
                        ),
                      ],
                    ),
                    child: Text(
                      'Drop PDF to import',
                      style: theme.textTheme.titleMedium?.copyWith(
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _Sidebar extends ConsumerWidget {
  const _Sidebar({required this.location});

  final String location;

  int get _selectedIndex {
    if (location.startsWith('/library')) return 1;
    if (location.startsWith('/settings')) return 2;
    return 0;
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final items = <({IconData icon, String label, String route})>[
      (icon: Icons.home_outlined, label: 'Home', route: '/'),
      (icon: Icons.library_books_outlined, label: 'Library', route: '/library'),
      (icon: Icons.settings_outlined, label: 'Settings', route: '/settings'),
    ];
    final selected = _selectedIndex;
    return ClipRect(
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 24, sigmaY: 24),
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: theme.colorScheme.surface.withValues(alpha: 0.72),
          ),
          child: SafeArea(
            child: SizedBox(
              width: 216,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(20, 22, 20, 14),
                    child: Row(
                      children: [
                        Icon(
                          Icons.auto_stories_rounded,
                          size: 22,
                          color: theme.colorScheme.primary,
                        ),
                        const SizedBox(width: 10),
                        Text(
                          'PageVoice',
                          style: theme.textTheme.titleLarge?.copyWith(
                            fontFamily: 'Literata',
                            fontWeight: FontWeight.w600,
                            fontSize: 21,
                          ),
                        ),
                      ],
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(14, 0, 14, 12),
                    child: FilledButton.tonalIcon(
                      key: const Key('sidebar-import-action'),
                      onPressed: () => runImportFlow(context, ref),
                      icon: const Icon(Icons.file_upload_outlined, size: 18),
                      label: const Text('Import PDF'),
                    ),
                  ),
                  const SizedBox(height: 6),
                  for (var i = 0; i < items.length; i++)
                    Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 2,
                      ),
                      child: _SidebarDestination(
                        icon: items[i].icon,
                        label: items[i].label,
                        selected: i == selected,
                        onTap: () => context.go(items[i].route),
                      ),
                    ),
                  const Spacer(),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(14, 8, 14, 4),
                    child: TextButton.icon(
                      key: const Key('sidebar-try-sample'),
                      onPressed: () => runSampleImportFlow(context, ref),
                      icon: const Icon(Icons.menu_book_outlined, size: 17),
                      label: const Text('Try sample PDF'),
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(20, 4, 20, 18),
                    child: Text(
                      'Local-first reading',
                      style: theme.textTheme.labelSmall?.copyWith(
                        color: theme.colorScheme.onSurface.withValues(
                          alpha: 0.45,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _SidebarDestination extends StatelessWidget {
  const _SidebarDestination({
    required this.icon,
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final IconData icon;
  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final accent = theme.colorScheme.primary;
    return Material(
      color: selected ? accent.withValues(alpha: 0.14) : Colors.transparent,
      borderRadius: BorderRadius.circular(10),
      child: InkWell(
        key: Key('sidebar-$label'),
        borderRadius: BorderRadius.circular(10),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          child: Row(
            children: [
              Icon(
                icon,
                size: 20,
                color: selected
                    ? accent
                    : theme.colorScheme.onSurface.withValues(alpha: 0.72),
              ),
              const SizedBox(width: 12),
              Text(
                label,
                style: theme.textTheme.bodyMedium?.copyWith(
                  fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                  color: selected
                      ? accent
                      : theme.colorScheme.onSurface.withValues(alpha: 0.82),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
