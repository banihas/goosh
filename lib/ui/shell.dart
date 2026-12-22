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
import '../features/update/update_banner.dart';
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
  bool _sidebarCollapsed = false;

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
            const UpdateBanner(),
            Expanded(
              child: Material(
                color: theme.scaffoldBackgroundColor,
                child: Row(
                  children: [
                    _Sidebar(
                      location: location,
                      collapsed: _sidebarCollapsed,
                      onToggleCollapsed: () => setState(
                        () => _sidebarCollapsed = !_sidebarCollapsed,
                      ),
                    ),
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
            const UpdateBanner(),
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

class _Sidebar extends ConsumerStatefulWidget {
  const _Sidebar({
    required this.location,
    required this.collapsed,
    required this.onToggleCollapsed,
  });

  final String location;
  final bool collapsed;
  final VoidCallback onToggleCollapsed;

  @override
  ConsumerState<_Sidebar> createState() => _SidebarState();
}

class _SidebarState extends ConsumerState<_Sidebar> {
  bool _hovered = false;
  bool _toggleFocused = false;
  final FocusNode _toggleFocus = FocusNode(debugLabel: 'SidebarToggle');

  @override
  void initState() {
    super.initState();
    _toggleFocus.addListener(_handleToggleFocusChange);
  }

  void _handleToggleFocusChange() {
    // A pointer activation happens while the sidebar is hovered; hover stays
    // the reveal source so the control hides again when the pointer leaves.
    // Keyboard focus (pointer outside the sidebar) pins it visible.
    final focused = _toggleFocus.hasFocus && !_hovered;
    if (focused != _toggleFocused && mounted) {
      setState(() => _toggleFocused = focused);
    }
  }

  @override
  void dispose() {
    _toggleFocus.removeListener(_handleToggleFocusChange);
    _toggleFocus.dispose();
    super.dispose();
  }

  int get _selectedIndex {
    if (widget.location.startsWith('/library')) return 1;
    if (widget.location.startsWith('/settings')) return 2;
    return 0;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final collapsed = widget.collapsed;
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
    final target = PageVoiceTargets.min(context);
    final revealToggle = _hovered || _toggleFocused;
    final ltr = Directionality.of(context) == TextDirection.ltr;
    final toggleLabel = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    final toggleIcon = collapsed
        ? (ltr
              ? Icons.keyboard_double_arrow_right_rounded
              : Icons.keyboard_double_arrow_left_rounded)
        : (ltr
              ? Icons.keyboard_double_arrow_left_rounded
              : Icons.keyboard_double_arrow_right_rounded);
    final toggleButton = AnimatedOpacity(
      key: const Key('sidebar-toggle-reveal'),
      opacity: revealToggle ? 1 : 0,
      alwaysIncludeSemantics: true,
      duration: PageVoiceMotion.resolve(
        context,
        const Duration(milliseconds: 120),
      ),
      child: PageVoiceFocusRing(
        color: tokens.accentText,
        borderRadius: PageVoiceRadii.pill,
        child: IconButton(
          key: const Key('sidebar-collapse-toggle'),
          focusNode: _toggleFocus,
          tooltip: toggleLabel,
          onPressed: () {
            final hadFocus = _toggleFocus.hasFocus;
            widget.onToggleCollapsed();
            if (hadFocus) {
              WidgetsBinding.instance.addPostFrameCallback((_) {
                if (mounted) _toggleFocus.requestFocus();
              });
            }
          },
          constraints: BoxConstraints.tightFor(width: target, height: target),
          padding: EdgeInsets.zero,
          iconSize: 20,
          style: IconButton.styleFrom(
            minimumSize: Size(target, target),
            padding: EdgeInsets.zero,
            tapTargetSize: MaterialTapTargetSize.padded,
            backgroundColor: collapsed ? tokens.spine : Colors.transparent,
            foregroundColor: theme.colorScheme.onSurface,
            shape: const CircleBorder(),
          ),
          icon: Icon(
            toggleIcon,
            size: 20,
            color: collapsed ? tokens.accentText : tokens.mutedText,
          ),
        ),
      ),
    );

    // Opaque "spine" rail: ink or chalk by theme with a 1 px hairline and no
    // glass blur. Destinations are Home, Library, Settings only. On wide web
    // it collapses to a 72 px icon rail; the collapse/expand control reveals
    // on sidebar hover or keyboard focus (never hover-only).
    return MouseRegion(
      onEnter: (_) {
        if (!_hovered && mounted) setState(() => _hovered = true);
      },
      onExit: (_) {
        if (_hovered && mounted) setState(() => _hovered = false);
      },
      child: ColoredBox(
        key: const Key('sidebar-spine'),
        color: tokens.spine,
        child: SafeArea(
          child: SizedBox(
            width: collapsed ? 72 : 224,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                SizedBox(
                  height: 68,
                  child: Stack(
                    children: [
                      if (collapsed)
                        Positioned.fill(
                          child: Center(
                            child: Semantics(
                              label: 'Goosh',
                              header: true,
                              excludeSemantics: true,
                              child: const PageVoiceMark(size: 28),
                            ),
                          ),
                        )
                      else
                        const PositionedDirectional(
                          start: 20,
                          top: 22,
                          bottom: 16,
                          child: PageVoiceWordmark(),
                        ),
                      Positioned.fill(
                        child: Align(
                          alignment: collapsed
                              ? Alignment.center
                              : AlignmentDirectional.centerEnd,
                          child: Padding(
                            padding: collapsed
                                ? EdgeInsets.zero
                                : const EdgeInsetsDirectional.only(end: 4),
                            child: toggleButton,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
                Divider(height: 1, color: tokens.hairline),
                const SizedBox(height: PageVoiceSpace.sm),
                for (var i = 0; i < items.length; i++)
                  Padding(
                    padding: EdgeInsets.symmetric(
                      horizontal: collapsed ? 12 : PageVoiceSpace.sm,
                      vertical: 2,
                    ),
                    child: _SidebarDestination(
                      icon: i == selected
                          ? items[i].selectedIcon
                          : items[i].icon,
                      label: items[i].label,
                      selected: i == selected,
                      collapsed: collapsed,
                      onTap: () => context.go(items[i].route),
                    ),
                  ),
                const Spacer(),
                if (collapsed) ...[
                  Align(
                    alignment: AlignmentDirectional.center,
                    child: PageVoiceIconButton(
                      buttonKey: const Key('sidebar-command-palette'),
                      label: 'Commands (Ctrl/Cmd+K)',
                      tooltip: 'Commands (Ctrl/Cmd+K)',
                      focusRingColor: tokens.accentText,
                      focusRingBorderRadius: PageVoiceRadii.pill,
                      onPressed: () =>
                          CommandPaletteScope.maybeOf(context)?.openPalette(),
                      constraints: BoxConstraints.tightFor(
                        width: target,
                        height: target,
                      ),
                      style: IconButton.styleFrom(
                        minimumSize: Size(target, target),
                        padding: EdgeInsets.zero,
                        tapTargetSize: MaterialTapTargetSize.padded,
                        foregroundColor: theme.colorScheme.onSurface,
                        shape: const CircleBorder(),
                      ),
                      icon: Icon(
                        Icons.keyboard_command_key_rounded,
                        size: 20,
                        color: theme.colorScheme.onSurface,
                      ),
                    ),
                  ),
                  const SizedBox(height: 2),
                  Align(
                    alignment: AlignmentDirectional.center,
                    child: PageVoiceIconButton(
                      buttonKey: const Key('sidebar-try-sample'),
                      label: 'Open sample PDF',
                      tooltip: 'Open sample PDF',
                      focusRingColor: tokens.accentText,
                      focusRingBorderRadius: PageVoiceRadii.pill,
                      onPressed: () => runSampleImportFlow(context, ref),
                      constraints: BoxConstraints.tightFor(
                        width: target,
                        height: target,
                      ),
                      style: IconButton.styleFrom(
                        minimumSize: Size(target, target),
                        padding: EdgeInsets.zero,
                        tapTargetSize: MaterialTapTargetSize.padded,
                        foregroundColor: theme.colorScheme.onSurface,
                        shape: const CircleBorder(),
                      ),
                      icon: Icon(
                        Icons.auto_stories_outlined,
                        size: 20,
                        color: theme.colorScheme.onSurface,
                      ),
                    ),
                  ),
                  const SizedBox(height: PageVoiceSpace.md),
                ] else ...[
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
              ],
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
    this.collapsed = false,
  });

  final IconData icon;
  final String label;
  final bool selected;
  final VoidCallback onTap;
  final bool collapsed;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final minHeight = PageVoiceTargets.min(context);
    Widget surface = PageVoiceFocusRing(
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
              constraints: BoxConstraints(
                minHeight: minHeight,
                minWidth: collapsed ? minHeight : 0,
              ),
              child: collapsed
                  ? Stack(
                      alignment: AlignmentDirectional.center,
                      children: [
                        if (selected)
                          PositionedDirectional(
                            start: 0,
                            top: 0,
                            bottom: 0,
                            child: Center(
                              child: SizedBox(
                                width: 3,
                                height: 20,
                                child: DecoratedBox(
                                  decoration: BoxDecoration(
                                    color: tokens.accentFill,
                                    borderRadius: BorderRadius.circular(
                                      PageVoiceRadii.pill,
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: 10),
                          child: Icon(
                            icon,
                            size: 22,
                            color: selected
                                ? tokens.accentText
                                : tokens.mutedText,
                          ),
                        ),
                      ],
                    )
                  : Padding(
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
    );
    if (collapsed) {
      surface = Tooltip(
        message: label,
        excludeFromSemantics: true,
        child: surface,
      );
    }
    return MergeSemantics(
      child: Semantics(
        button: true,
        selected: selected,
        label: label,
        onTap: onTap,
        child: surface,
      ),
    );
  }
}
