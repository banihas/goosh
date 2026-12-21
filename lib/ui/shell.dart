import 'package:desktop_drop/desktop_drop.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../config/platform_info.dart';
import '../data/pdf_source.dart';
import '../features/commands/command_palette_host.dart';
import '../features/commands/shortcuts.dart';
import '../features/import/import_flow.dart';
import '../features/tts/narration_mini_player.dart';
import 'brand.dart';
import 'controls.dart';
import 'theme.dart';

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
    if (pdf == null) {
      if (mounted) {
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(
          const SnackBar(content: Text('Only PDF files can be imported.')),
        );
      }
      return;
    }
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
          title: const PageVoiceWordmark(compact: true),
          actions: [
            PageVoiceFocusRing(
              color: PageVoiceTokens.of(context).accentText,
              child: IconButton(
                key: const Key('command-palette-button'),
                tooltip: 'Commands (Ctrl/Cmd+K)',
                onPressed: () =>
                    CommandPaletteScope.maybeOf(context)?.openPalette(),
                icon: const Icon(Icons.keyboard_command_key_rounded),
              ),
            ),
            PageVoiceFocusRing(
              color: PageVoiceTokens.of(context).accentText,
              child: IconButton(
                key: const Key('appbar-import-action'),
                tooltip: 'Import PDF. $kImportSupportHint',
                onPressed: () => runImportFlow(context, ref),
                icon: const Icon(Icons.file_upload_outlined),
              ),
            ),
            PageVoiceFocusRing(
              color: PageVoiceTokens.of(context).accentText,
              child: PopupMenuButton<String>(
                key: const Key('appbar-overflow'),
                tooltip: 'More',
                onSelected: (value) {
                  if (value == 'settings') {
                    context.go('/settings');
                  } else if (value == 'sample') {
                    runSampleImportFlow(context, ref);
                  } else if (value == 'palette') {
                    CommandPaletteScope.maybeOf(context)?.openPalette();
                  } else if (value == 'shortcuts') {
                    showShortcutsHelpDialog(context);
                  }
                },
                itemBuilder: (context) => const [
                  PopupMenuItem(
                    key: Key('appbar-try-sample'),
                    value: 'sample',
                    child: Text('Open sample PDF'),
                  ),
                  PopupMenuItem(
                    key: Key('appbar-command-palette'),
                    value: 'palette',
                    child: Text('Commands'),
                  ),
                  PopupMenuItem(
                    key: Key('appbar-shortcuts'),
                    value: 'shortcuts',
                    child: Text('Keyboard shortcuts'),
                  ),
                  PopupMenuItem(value: 'settings', child: Text('Settings')),
                ],
              ),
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

    final tokens = PageVoiceTokens.of(context);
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
                child: ColoredBox(
                  color: tokens.accentFill.withValues(alpha: 0.10),
                  child: Container(
                    decoration: BoxDecoration(
                      border: Border.all(color: tokens.accentFill, width: 3),
                    ),
                    alignment: Alignment.center,
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 28,
                        vertical: 18,
                      ),
                      decoration: BoxDecoration(
                        color: theme.colorScheme.surface,
                        borderRadius: BorderRadius.circular(PageVoiceRadii.lg),
                      ),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            'Drop a PDF to import',
                            style: PageVoiceType.displayStyle(
                              size: PageVoiceType.title,
                              weight: FontWeight.w600,
                              color: theme.colorScheme.onSurface,
                            ),
                          ),
                          const SizedBox(height: PageVoiceSpace.sm),
                          Text(
                            kImportSupportHint,
                            textAlign: TextAlign.center,
                            style: PageVoiceType.ui(
                              size: PageVoiceType.labelSmall,
                              color: tokens.mutedText,
                              height: 1.4,
                            ),
                          ),
                        ],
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
    final tokens = PageVoiceTokens.of(context);
    final items =
        <({IconData icon, IconData selectedIcon, String label, String route})>[
          (
            icon: Icons.home_outlined,
            selectedIcon: Icons.home_rounded,
            label: 'Home',
            route: '/',
          ),
          (
            icon: Icons.library_books_outlined,
            selectedIcon: Icons.library_books_rounded,
            label: 'Library',
            route: '/library',
          ),
          (
            icon: Icons.settings_outlined,
            selectedIcon: Icons.settings_rounded,
            label: 'Settings',
            route: '/settings',
          ),
        ];
    final selected = _selectedIndex;
    // Opaque "spine" rail: ink or chalk by theme with a 1 px hairline and no
    // glass blur. Destinations are Home, Library, Settings only.
    return ColoredBox(
      key: const Key('sidebar-spine'),
      color: tokens.spine,
      child: SafeArea(
        child: SizedBox(
          width: 224,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Padding(
                padding: EdgeInsets.fromLTRB(20, 22, 20, 16),
                child: PageVoiceWordmark(),
              ),
              Divider(height: 1, color: tokens.hairline),
              const SizedBox(height: PageVoiceSpace.sm),
              for (var i = 0; i < items.length; i++)
                Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: PageVoiceSpace.sm,
                    vertical: 2,
                  ),
                  child: _SidebarDestination(
                    icon: i == selected ? items[i].selectedIcon : items[i].icon,
                    label: items[i].label,
                    selected: i == selected,
                    onTap: () => context.go(items[i].route),
                  ),
                ),
              const Spacer(),
              Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: PageVoiceSpace.sm,
                ),
                child: TextButton.icon(
                  key: const Key('sidebar-command-palette'),
                  onPressed: () =>
                      CommandPaletteScope.maybeOf(context)?.openPalette(),
                  style: TextButton.styleFrom(
                    foregroundColor: theme.colorScheme.onSurface,
                    alignment: AlignmentDirectional.centerStart,
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                  ),
                  icon: Icon(
                    Icons.keyboard_command_key_rounded,
                    size: 18,
                    color: theme.colorScheme.onSurface,
                  ),
                  label: Text(
                    'Commands (Ctrl/Cmd+K)',
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: PageVoiceType.ui(
                      size: PageVoiceType.label,
                      weight: FontWeight.w500,
                      color: theme.colorScheme.onSurface,
                    ),
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: PageVoiceSpace.sm,
                ),
                child: TextButton(
                  key: const Key('sidebar-try-sample'),
                  onPressed: () => runSampleImportFlow(context, ref),
                  style: TextButton.styleFrom(
                    foregroundColor: theme.colorScheme.onSurface,
                    alignment: AlignmentDirectional.centerStart,
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(
                        Icons.auto_stories_outlined,
                        size: 18,
                        color: theme.colorScheme.onSurface,
                      ),
                      const SizedBox(width: PageVoiceSpace.sm),
                      Flexible(
                        child: Text(
                          'Open sample PDF',
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: PageVoiceType.ui(
                            size: PageVoiceType.body,
                            weight: FontWeight.w600,
                            color: theme.colorScheme.onSurface,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 8, 20, 18),
                child: Text(
                  'Your PDFs stay on this device.',
                  style: PageVoiceType.ui(
                    size: PageVoiceType.labelSmall,
                    color: tokens.mutedText,
                    height: 1.4,
                  ),
                ),
              ),
            ],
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
    final tokens = PageVoiceTokens.of(context);
    final minHeight = PageVoiceTargets.min(context);
    return MergeSemantics(
      child: Semantics(
        button: true,
        selected: selected,
        label: label,
        onTap: onTap,
        child: PageVoiceFocusRing(
          color: tokens.accentText,
          child: Material(
            color: selected ? tokens.selectedBackground : Colors.transparent,
            borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
            child: InkWell(
              key: Key('sidebar-$label'),
              excludeFromSemantics: true,
              borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
              onTap: onTap,
              child: ExcludeSemantics(
                child: ConstrainedBox(
                  constraints: BoxConstraints(minHeight: minHeight),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: PageVoiceSpace.md,
                      vertical: 10,
                    ),
                    child: Row(
                      children: [
                        SizedBox(
                          width: 3,
                          height: 20,
                          child: DecoratedBox(
                            decoration: BoxDecoration(
                              color: selected
                                  ? tokens.accentFill
                                  : Colors.transparent,
                              borderRadius: BorderRadius.circular(
                                PageVoiceRadii.pill,
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(width: PageVoiceSpace.sm),
                        Icon(
                          icon,
                          size: 20,
                          color: selected
                              ? tokens.accentText
                              : tokens.mutedText,
                        ),
                        const SizedBox(width: PageVoiceSpace.md),
                        Expanded(
                          child: Text(
                            label,
                            style: PageVoiceType.ui(
                              size: PageVoiceType.body,
                              weight: selected
                                  ? FontWeight.w600
                                  : FontWeight.w500,
                              color: selected
                                  ? tokens.accentText
                                  : theme.colorScheme.onSurface,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
