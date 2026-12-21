import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../ui/theme.dart';
import 'command_palette.dart';
import 'shortcuts.dart';

/// Exposes the host's palette opener to shell and reader controls.
class CommandPaletteScope extends InheritedWidget {
  const CommandPaletteScope({
    super.key,
    required this.openPalette,
    required super.child,
  });

  final VoidCallback openPalette;

  static CommandPaletteScope? maybeOf(BuildContext context) {
    return context.dependOnInheritedWidgetOfExactType<CommandPaletteScope>();
  }

  @override
  bool updateShouldNotify(CommandPaletteScope oldWidget) => false;
}

/// Global shell/reader host: listens for Ctrl/Cmd+K and `?`, opens the command
/// palette as a modal dialog route (so it has a real Overlay, focus trap,
/// barrier semantics, and focus restoration), and stays available everywhere.
class CommandPaletteHost extends ConsumerStatefulWidget {
  const CommandPaletteHost({
    super.key,
    required this.navigatorKey,
    required this.child,
  });

  final GlobalKey<NavigatorState> navigatorKey;
  final Widget child;

  @override
  ConsumerState<CommandPaletteHost> createState() => _CommandPaletteHostState();
}

class _CommandPaletteHostState extends ConsumerState<CommandPaletteHost> {
  bool _opening = false;

  bool _modalRouteActive() {
    final focusContext = FocusManager.instance.primaryFocus?.context;
    if (focusContext == null) return false;
    final route = ModalRoute.of(focusContext);
    return route is PopupRoute;
  }

  BuildContext? get _overlayContext =>
      widget.navigatorKey.currentState?.overlay?.context;

  Future<void> _openPalette() async {
    if (_opening) return;
    final navContext = _overlayContext;
    if (navContext == null) return;
    if (_modalRouteActive()) return;
    _opening = true;
    final previousFocus = FocusManager.instance.primaryFocus;
    final ran = await showDialog<bool>(
      context: navContext,
      barrierDismissible: true,
      barrierLabel: 'Close command palette',
      barrierColor: PageVoiceTokens.of(navContext).scrim,
      builder: (_) => CommandPaletteOverlay(
        key: const Key('command-palette-overlay'),
        navigatorKey: widget.navigatorKey,
      ),
    );
    _opening = false;
    if (ran != true) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (previousFocus != null &&
            previousFocus.context != null &&
            previousFocus.canRequestFocus) {
          previousFocus.requestFocus();
        }
      });
    }
  }

  KeyEventResult _handleGlobalKey(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent && event is! KeyRepeatEvent) {
      return KeyEventResult.ignored;
    }
    final hardware = HardwareKeyboard.instance;
    final primary = hardware.isControlPressed || hardware.isMetaPressed;
    final alt = hardware.isAltPressed;
    final key = event.logicalKey;

    if (primary && key == LogicalKeyboardKey.keyK) {
      if (event is KeyRepeatEvent) return KeyEventResult.handled;
      if (_modalRouteActive()) return KeyEventResult.ignored;
      if (globalShortcutShouldIgnore()) return KeyEventResult.ignored;
      unawaited(_openPalette());
      return KeyEventResult.handled;
    }

    if (!primary &&
        !alt &&
        event is KeyDownEvent &&
        event.character == '?') {
      if (_modalRouteActive()) return KeyEventResult.ignored;
      if (globalShortcutShouldIgnore()) return KeyEventResult.ignored;
      final navContext = _overlayContext;
      if (navContext != null) {
        unawaited(showShortcutsHelpDialog(navContext));
        return KeyEventResult.handled;
      }
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    return CommandPaletteScope(
      openPalette: () => unawaited(_openPalette()),
      child: Focus(
        canRequestFocus: false,
        skipTraversal: true,
        includeSemantics: false,
        onKeyEvent: _handleGlobalKey,
        child: widget.child,
      ),
    );
  }
}
