import 'package:material_ui/material_ui.dart';

import '../../config/platform_info.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';

enum ShortcutScope {
  global('Global'),
  reader('Reader'),
  general('General');

  const ShortcutScope(this.label);
  final String label;
}

@immutable
class ShortcutHelpEntry {
  const ShortcutHelpEntry({
    required this.keys,
    required this.action,
    required this.scope,
  });

  final List<String> keys;
  final String action;
  final ShortcutScope scope;
}

/// The exact shortcuts implemented in the app. Keep in sync with
/// `_handleKeyEvent` in `reader_screen.dart` and `CommandPaletteHost`.
const List<ShortcutHelpEntry> kShortcutHelpEntries = [
  ShortcutHelpEntry(
    scope: ShortcutScope.global,
    keys: ['Ctrl/Cmd', 'K'],
    action: 'Open the command palette from anywhere',
  ),
  ShortcutHelpEntry(
    scope: ShortcutScope.global,
    keys: ['?'],
    action: 'Show this keyboard shortcuts help',
  ),
  ShortcutHelpEntry(
    scope: ShortcutScope.global,
    keys: ['Esc'],
    action: 'Close a dialog, sheet, or the command palette',
  ),
  ShortcutHelpEntry(
    scope: ShortcutScope.reader,
    keys: ['Space'],
    action: 'Play or pause narration',
  ),
  ShortcutHelpEntry(
    scope: ShortcutScope.reader,
    keys: ['J'],
    action: 'Move narration to the previous sentence',
  ),
  ShortcutHelpEntry(
    scope: ShortcutScope.reader,
    keys: ['K'],
    action: 'Move narration to the next sentence',
  ),
  ShortcutHelpEntry(
    scope: ShortcutScope.reader,
    keys: ['F'],
    action: 'Toggle Clear desk (hide reader chrome)',
  ),
  ShortcutHelpEntry(
    scope: ShortcutScope.reader,
    keys: ['T'],
    action: 'Open or close Contents',
  ),
  ShortcutHelpEntry(
    scope: ShortcutScope.reader,
    keys: ['A'],
    action: 'Open Appearance settings',
  ),
  ShortcutHelpEntry(
    scope: ShortcutScope.reader,
    keys: ['/'],
    action: 'Search in this book',
  ),
  ShortcutHelpEntry(
    scope: ShortcutScope.reader,
    keys: ['+', '='],
    action: 'Increase text size',
  ),
  ShortcutHelpEntry(
    scope: ShortcutScope.reader,
    keys: ['-'],
    action: 'Decrease text size',
  ),
  ShortcutHelpEntry(
    scope: ShortcutScope.reader,
    keys: ['←', '→', '↑', '↓', 'Page Up', 'Page Down'],
    action: 'Previous or next page',
  ),
  ShortcutHelpEntry(
    scope: ShortcutScope.reader,
    keys: ['Esc'],
    action: 'Exit Clear desk or close Contents',
  ),
  ShortcutHelpEntry(
    scope: ShortcutScope.general,
    keys: ['Tab', 'Shift+Tab'],
    action: 'Move focus between controls',
  ),
  ShortcutHelpEntry(
    scope: ShortcutScope.general,
    keys: ['Enter', 'Space'],
    action: 'Activate the focused button or control',
  ),
];

Future<void> showShortcutsHelpDialog(BuildContext context) {
  return showDialog<void>(
    context: context,
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (dialogContext) => Dialog(
      key: const Key('shortcuts-dialog'),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 640),
        child: const ShortcutsHelpContent(),
      ),
    ),
  );
}

class ShortcutsHelpContent extends StatelessWidget {
  const ShortcutsHelpContent({super.key});

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: Semantics(
                    header: true,
                    child: Text(
                      'Keyboard shortcuts',
                      style: PageVoiceType.displayStyle(
                        size: PageVoiceType.titleLarge,
                        weight: FontWeight.w600,
                        color: theme.colorScheme.onSurface,
                      ),
                    ),
                  ),
                ),
                PageVoiceFocusRing(
                  color: tokens.accentText,
                  child: IconButton(
                    key: const Key('shortcuts-close-button'),
                    tooltip: 'Close keyboard shortcuts',
                    onPressed: () => Navigator.of(context).pop(),
                    icon: Icon(
                      Icons.close_rounded,
                      color: theme.colorScheme.onSurface,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: PageVoiceSpace.xs),
            Text(
              'These shortcuts are active when focus is not inside a text '
              'field. On Android they work with a connected hardware keyboard; '
              'touch users can open the command palette and the same actions '
              'from buttons and menus.',
              style: PageVoiceType.ui(
                size: PageVoiceType.label,
                color: tokens.mutedText,
                height: 1.4,
              ),
            ),
            for (final scope in ShortcutScope.values) ...[
              const SizedBox(height: PageVoiceSpace.lg),
              Semantics(
                header: true,
                child: Text(
                  scope.label.toUpperCase(),
                  style: PageVoiceType.ui(
                    size: PageVoiceType.labelSmall,
                    weight: FontWeight.w600,
                    color: tokens.accentText,
                    letterSpacing: 0.8,
                  ),
                ),
              ),
              const SizedBox(height: PageVoiceSpace.sm),
              for (final entry
                  in kShortcutHelpEntries.where((e) => e.scope == scope))
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 5),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      SizedBox(
                        width: 150,
                        child: Wrap(
                          spacing: 4,
                          runSpacing: 4,
                          children: [
                            for (final key in entry.keys)
                              _KeyCap(label: key),
                          ],
                        ),
                      ),
                      const SizedBox(width: PageVoiceSpace.sm),
                      Expanded(
                        child: Text(
                          entry.action,
                          style: PageVoiceType.ui(
                            size: PageVoiceType.body,
                            color: theme.colorScheme.onSurface,
                            height: 1.35,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
            ],
            const SizedBox(height: PageVoiceSpace.md),
            Text(
              isWebTarget
                  ? 'Keyboard shortcuts use Ctrl on Windows/Linux and Cmd on macOS.'
                  : 'Android hardware-keyboard shortcuts use Ctrl when supported.',
              style: PageVoiceType.ui(
                size: PageVoiceType.labelSmall,
                color: tokens.mutedText,
                height: 1.4,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _KeyCap extends StatelessWidget {
  const _KeyCap({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: theme.colorScheme.surfaceContainerHigh,
        borderRadius: BorderRadius.circular(6),
        border: Border.all(color: tokens.hairline),
      ),
      child: Text(
        label,
        style: PageVoiceType.ui(
          size: PageVoiceType.labelSmall,
          weight: FontWeight.w600,
          color: theme.colorScheme.onSurface,
        ),
      ),
    );
  }
}

/// True when keyboard focus is inside editable text (TextEditingController),
/// so global single-key/typing shortcuts stay out of the way.
bool globalShortcutShouldIgnore() {
  final focusContext = FocusManager.instance.primaryFocus?.context;
  if (focusContext == null) return false;
  if (focusContext.widget is EditableText) return true;
  return focusContext.findAncestorWidgetOfExactType<EditableText>() != null;
}

