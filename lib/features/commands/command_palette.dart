import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/book_repository.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import '../import/import_flow.dart';
import '../library/collections_queue.dart';
import '../library/library_prefs.dart';
import '../library/library_providers.dart';
import '../settings/data_controls.dart';
import 'reader_ui_actions.dart';
import 'shortcuts.dart';

@immutable
class PaletteCommand {
  const PaletteCommand({
    required this.id,
    required this.group,
    required this.label,
    required this.onRun,
    this.subtitle,
    this.keywords = const [],
    this.shortcut,
    this.icon,
  });

  final String id;
  final String group;
  final String label;
  final String? subtitle;
  final List<String> keywords;
  final String? shortcut;
  final IconData? icon;
  final FutureOr<void> Function() onRun;
}

const List<String> kPaletteGroupOrder = [
  'Go to',
  'Reader',
  'Books',
  'Library',
  'Help',
];

List<PaletteCommand> buildPaletteCommands({
  required WidgetRef ref,
  required BuildContext navContext,
  required List<LibraryBook> library,
  required ReaderUiActions? reader,
}) {
  GoRouter? router;
  try {
    router = GoRouter.of(navContext);
  } catch (_) {
    router = null;
  }
  void go(String location) => router?.go(location);
  void push(String location) => router?.push(location);

  final commands = <PaletteCommand>[];
  void add(
    String id,
    String group,
    String label,
    FutureOr<void> Function() onRun, {
    String? subtitle,
    List<String> keywords = const [],
    String? shortcut,
    IconData? icon,
  }) {
    commands.add(
      PaletteCommand(
        id: id,
        group: group,
        label: label,
        subtitle: subtitle,
        keywords: keywords,
        shortcut: shortcut,
        icon: icon,
        onRun: onRun,
      ),
    );
  }

  // Go to
  add('go-home', 'Go to', 'Go to Home', () => go('/'),
      keywords: const ['navigate', 'start'], icon: Icons.home_outlined);
  add('go-library', 'Go to', 'Go to Library', () => go('/library'),
      keywords: const ['books', 'shelf'], icon: Icons.library_books_outlined);
  add('go-settings', 'Go to', 'Go to Settings', () => go('/settings'),
      keywords: const ['preferences', 'account'], icon: Icons.settings_outlined);
  add('go-reading-settings', 'Go to', 'Reading appearance defaults',
      () => go('/settings/reading'),
      keywords: const ['font', 'theme', 'appearance', 'text size', 'spacing'],
      icon: Icons.text_fields_rounded);
  add('go-speech', 'Go to', 'Speech settings', () => go('/settings/speech'),
      keywords: const ['voice', 'tts', 'narration', 'device speech', 'api key'],
      icon: Icons.record_voice_over_outlined);
  add('go-sync', 'Go to', 'Sync & Account', () => go('/settings/sync'),
      keywords: const ['sign in', 'cloud', 'account', 'supabase'],
      icon: Icons.cloud_sync_outlined);
  add('go-storage', 'Go to', 'Storage & data', () => go('/settings/storage'),
      keywords: const ['backup', 'restore', 'clear cache', 'remove all', 'delete'],
      icon: Icons.storage_outlined);

  // Reader actions (only while a reader is mounted).
  if (reader != null) {
    add('reader-contents', 'Reader', 'Open Contents', reader.openContents,
        subtitle: 'Table of contents, highlights, bookmarks, notes, pages',
        keywords: const ['toc', 'chapters'], shortcut: 'T',
        icon: Icons.format_list_bulleted_rounded);
    add('reader-search', 'Reader', 'Search in this book',
        reader.openSearch,
        keywords: const ['find text'], shortcut: '/',
        icon: Icons.search_rounded);
    add('reader-appearance', 'Reader', 'Open Appearance', reader.openAppearance,
        subtitle: 'Typeface, text size, theme, spacing, layout',
        keywords: const ['font', 'theme', 'size', 'layout'], shortcut: 'A',
        icon: Icons.text_fields_rounded);
    add('reader-text-filter', 'Reader', 'Open Text Filter',
        reader.openTextFilter,
        subtitle: 'Filter words for display and narration',
        keywords: const ['filter', 'skip words', 'clean text'],
        icon: Icons.filter_alt_outlined);
    add('reader-play-pause', 'Reader', 'Play or pause narration',
        reader.togglePlayPause,
        subtitle: 'Use device speech or your chosen provider',
        keywords: const ['listen', 'speak', 'tts', 'audio'], shortcut: 'Space',
        icon: Icons.play_arrow_rounded);
    add('reader-clear-desk', 'Reader', 'Toggle Clear desk',
        reader.toggleClearDesk,
        subtitle: 'Hide chrome and focus on the page',
        keywords: const ['focus', 'zen', 'distraction'], shortcut: 'F',
        icon: Icons.fullscreen_rounded);
    add('reader-bookmarks', 'Reader', 'Open Bookmarks',
        reader.openBookmarks,
        subtitle: 'Jump to saved reading positions',
        keywords: const ['bookmark', 'saved place'],
        icon: Icons.bookmark_outline_rounded);
    add('reader-notes', 'Reader', 'Open Notes', reader.openNotes,
        subtitle: 'See notes attached to this book',
        keywords: const ['annotations', 'memo'],
        icon: Icons.sticky_note_2_outlined);
    add('reader-export', 'Reader', 'Export annotations',
        reader.openExport,
        subtitle: 'Markdown, text, HTML, or JSON on this device',
        keywords: const ['download', 'highlights', 'share'],
        icon: Icons.download_rounded);
    add('reader-next-page', 'Reader', 'Next page', reader.nextPage,
        keywords: const ['forward', 'turn', 'page down'],
        shortcut: '→', icon: Icons.chevron_right_rounded);
    add('reader-previous-page', 'Reader', 'Previous page', reader.previousPage,
        keywords: const ['back', 'turn', 'page up'],
        shortcut: '←', icon: Icons.chevron_left_rounded);
    add('reader-original-page', 'Reader', 'Toggle original page',
        reader.toggleOriginalPage,
        subtitle: 'Show the PDF page beside or instead of reflowed text',
        keywords: const ['pdf', 'scan', 'facsimile', 'thumbnail'],
        icon: Icons.picture_as_pdf_outlined);
    add('reader-add-bookmark', 'Reader', 'Add bookmark at current position',
        reader.addBookmark,
        keywords: const ['save', 'mark place'],
        icon: Icons.bookmark_add_outlined);
  }

  // Books
  final sortedBooks = [...library]
    ..sort(
      (a, b) =>
          a.book.title.toLowerCase().compareTo(b.book.title.toLowerCase()),
    );
  for (final entry in sortedBooks) {
    final book = entry.book;
    add(
      'book-${book.id}',
      'Books',
      'Open ${book.title}',
      () {
        if (book.localPdfPath != null) {
          push('/reader/${book.id}');
        } else {
          unawaited(runImportFlow(navContext, ref));
        }
      },
      subtitle: book.author.trim().isEmpty ? 'Unknown author' : book.author,
      keywords: [
        book.title,
        book.author,
        if (book.sourceFileName.isNotEmpty) book.sourceFileName,
      ],
      icon: Icons.auto_stories_outlined,
    );
  }

  // Library actions
  add('library-import', 'Library', 'Import PDF',
      () => unawaited(runImportFlow(navContext, ref)),
      subtitle: kImportSupportHint,
      keywords: const ['add book', 'open file', 'scanned', 'ocr'],
      icon: Icons.file_upload_outlined);
  add('library-search', 'Library', 'Search library', () {
    ref.read(librarySearchFocusRequestProvider.notifier).request();
    go('/library');
  }, keywords: const ['find book', 'filter', 'query'], icon: Icons.search_rounded);
  add('library-collections', 'Library', 'Manage collections',
      () => unawaited(showCollectionsManagerDialog(navContext, ref)),
      subtitle: 'Create, rename, delete, and filter by collection',
      keywords: const ['tags', 'folders', 'organize', 'shelves'],
      icon: Icons.collections_bookmark_outlined);
  add('library-queue', 'Library', 'Open reading queue',
      () => unawaited(showReadingQueueDialog(navContext, ref)),
      subtitle: 'Ordered up-next list and resume next',
      keywords: const ['up next', 'want to read', 'reorder', 'queue'],
      icon: Icons.playlist_play_rounded);
  for (final sort in LibrarySort.values) {
    add('sort-${sort.name}', 'Library', 'Sort library: ${sort.label}', () {
      ref.read(libraryPrefsProvider.notifier).setSort(sort);
      go('/library');
    }, keywords: const ['order', 'sort'], icon: Icons.sort_rounded);
  }
  for (final filter in LibraryFilter.values) {
    add('filter-${filter.name}', 'Library', 'Filter library: ${filter.label}', () {
      ref.read(libraryPrefsProvider.notifier).setFilter(filter);
      go('/library');
    }, keywords: const ['status', 'filter', 'unfinished'], icon: Icons.filter_list_rounded);
  }
  add('library-export', 'Library', 'Export annotations for a book',
      () => unawaited(showExportBookPickerDialog(navContext, ref)),
      subtitle: 'Choose a book and export locally',
      keywords: const ['download', 'markdown', 'json', 'highlights'],
      icon: Icons.download_outlined);
  add('library-backup-export', 'Library', 'Back up library data',
      () => unawaited(exportBackupFlow(navContext, ref)),
      subtitle: 'Versioned JSON without PDFs or API keys',
      keywords: const ['backup', 'export', 'save', 'restore'],
      icon: Icons.save_alt_outlined);
  add('library-backup-import', 'Library', 'Restore from backup',
      () => unawaited(importBackupFlow(navContext, ref)),
      subtitle: 'Validate a Goosh backup and confirm before applying',
      keywords: const ['backup', 'import', 'restore'],
      icon: Icons.upload_file_outlined);

  // Help
  add('help-shortcuts', 'Help', 'Keyboard shortcuts', () {
    unawaited(showShortcutsHelpDialog(navContext));
  }, keywords: const ['keys', 'shortcuts', 'help'], shortcut: '?',
      icon: Icons.keyboard_outlined);
  add('help-about', 'Help', 'About Goosh & privacy',
      () => go('/settings'),
      keywords: const ['version', 'licenses', 'local-first', 'privacy', 'ocr'],
      icon: Icons.info_outline_rounded);

  return commands;
}

List<PaletteCommand> filterPaletteCommands(
  List<PaletteCommand> commands,
  String query,
) {
  final tokens = query
      .trim()
      .toLowerCase()
      .split(RegExp(r'\s+'))
      .where((token) => token.isNotEmpty)
      .toList();
  if (tokens.isEmpty) return commands;
  final filtered = <PaletteCommand>[];
  for (final command in commands) {
    final haystack = [
      command.group,
      command.label,
      if (command.subtitle != null) command.subtitle!,
      if (command.shortcut != null) command.shortcut!,
      ...command.keywords,
    ].join(' ').toLowerCase();
    if (tokens.every(haystack.contains)) filtered.add(command);
  }
  filtered.sort((a, b) {
    final groupCompare = kPaletteGroupOrder
        .indexOf(a.group)
        .compareTo(kPaletteGroupOrder.indexOf(b.group));
    if (groupCompare != 0) return groupCompare;
    return 0;
  });
  return filtered;
}

class CommandPaletteOverlay extends ConsumerStatefulWidget {
  const CommandPaletteOverlay({super.key, required this.navigatorKey});

  final GlobalKey<NavigatorState> navigatorKey;

  @override
  ConsumerState<CommandPaletteOverlay> createState() =>
      _CommandPaletteOverlayState();
}

class _CommandPaletteOverlayState
    extends ConsumerState<CommandPaletteOverlay> {
  final TextEditingController _query = TextEditingController();
  final FocusNode _fieldFocus = FocusNode(debugLabel: 'CommandPaletteSearch');
  final FocusScopeNode _scopeNode = FocusScopeNode(
    debugLabel: 'CommandPaletteScope',
    traversalEdgeBehavior: TraversalEdgeBehavior.closedLoop,
  );
  final ScrollController _scroll = ScrollController();
  final Map<String, GlobalKey> _rowKeys = {};
  int _selected = 0;
  bool _activating = false;
  List<PaletteCommand> _visible = const [];

  @override
  void dispose() {
    _query.dispose();
    _fieldFocus.dispose();
    _scopeNode.dispose();
    _scroll.dispose();
    super.dispose();
  }

  BuildContext? get _navContext =>
      widget.navigatorKey.currentState?.overlay?.context;

  void _scrollToSelected() {
    if (_selected < 0 || _selected >= _visible.length) return;
    final key = _rowKeys[_visible[_selected].id];
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final ctx = key?.currentContext;
      if (ctx != null && mounted) {
        Scrollable.ensureVisible(
          ctx,
          alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtEnd,
          duration: PageVoiceMotion.resolve(
            context,
            PageVoiceMotion.pageSettle,
          ),
        );
      }
    });
  }

  void _moveSelection(int delta) {
    if (_visible.isEmpty) return;
    setState(() {
      _selected = (_selected + delta).clamp(0, _visible.length - 1);
    });
    _scrollToSelected();
  }

  void _runSelected() {
    if (_activating || _visible.isEmpty) return;
    if (_selected < 0 || _selected >= _visible.length) return;
    _activating = true;
    final command = _visible[_selected];
    final action = command.onRun;
    Navigator.of(context).pop(true);
    Future<void>.microtask(() async {
      await action();
    });
  }

  void _runCommand(PaletteCommand command) {
    if (_activating) return;
    _activating = true;
    final action = command.onRun;
    Navigator.of(context).pop(true);
    Future<void>.microtask(() async {
      await action();
    });
  }

  KeyEventResult _handlePanelKey(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent && event is! KeyRepeatEvent) {
      return KeyEventResult.ignored;
    }
    final key = event.logicalKey;
    if (key == LogicalKeyboardKey.escape) {
      Navigator.of(context).pop(false);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowDown) {
      _moveSelection(1);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowUp) {
      _moveSelection(-1);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.pageDown) {
      _moveSelection(6);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.pageUp) {
      _moveSelection(-6);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.enter ||
        key == LogicalKeyboardKey.numpadEnter) {
      if (event is KeyDownEvent) _runSelected();
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final library = ref.watch(libraryProvider).value ?? const <LibraryBook>[];
    final reader = ref.watch(readerUiActionsProvider);
    final navContext = _navContext;
    final allCommands = navContext == null
        ? const <PaletteCommand>[]
        : buildPaletteCommands(
            ref: ref,
            navContext: navContext,
            library: library,
            reader: reader,
          );
    final query = _query.text;
    final visible = filterPaletteCommands(allCommands, query);
    _visible = visible;
    if (_selected >= visible.length) {
      _selected = visible.isEmpty ? 0 : visible.length - 1;
    }
    final selectedCommand = visible.isEmpty ? null : visible[_selected];

    final scale = MediaQuery.textScalerOf(context).scale(1.0);
    final compact = scale > 1.4 || MediaQuery.sizeOf(context).width < 380;

    final items = <Widget>[];
    String? lastGroup;
    for (final command in visible) {
      final index = visible.indexOf(command);
      if (command.group != lastGroup) {
        lastGroup = command.group;
        items.add(
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(16, 12, 16, 4),
            child: Semantics(
              header: true,
              child: Text(
                command.group.toUpperCase(),
                style: PageVoiceType.ui(
                  size: PageVoiceType.labelSmall,
                  weight: FontWeight.w600,
                  color: tokens.accentText,
                  letterSpacing: 0.8,
                ),
              ),
            ),
          ),
        );
      }
      final isSelected = index == _selected;
      final rowKey = _rowKeys.putIfAbsent(command.id, GlobalKey.new);
      final shortcutWidget = command.shortcut == null
          ? null
          : _PaletteKeyCap(label: command.shortcut!);
      final title = Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            command.label,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: PageVoiceType.ui(
              size: PageVoiceType.bodyLarge,
              weight: isSelected ? FontWeight.w600 : FontWeight.w500,
              color: theme.colorScheme.onSurface,
              height: 1.3,
            ),
          ),
          if (command.subtitle != null) ...[
            const SizedBox(height: 2),
            Text(
              command.subtitle!,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: PageVoiceType.ui(
                size: PageVoiceType.labelSmall,
                color: tokens.mutedText,
                height: 1.3,
              ),
            ),
          ],
          if (compact && shortcutWidget != null) ...[
            const SizedBox(height: 4),
            shortcutWidget,
          ],
        ],
      );
      items.add(
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 1),
          child: MergeSemantics(
            child: Semantics(
              button: true,
              selected: isSelected,
              label:
                  '${command.label}, ${command.group}'
                  '${command.subtitle == null ? '' : ', ${command.subtitle}'}'
                  '${command.shortcut == null ? '' : ', shortcut ${command.shortcut}'}',
              onTap: () => _runCommand(command),
              child: PageVoiceFocusRing(
                color: tokens.accentText,
                borderRadius: PageVoiceRadii.md,
                child: Material(
                  key: rowKey,
                  color: isSelected
                      ? tokens.selectedBackground
                      : Colors.transparent,
                  borderRadius: BorderRadius.circular(PageVoiceRadii.md),
                  child: InkWell(
                    key: Key('command-result-${command.id}'),
                    excludeFromSemantics: true,
                    borderRadius: BorderRadius.circular(PageVoiceRadii.md),
                    onTap: () => _runCommand(command),
                    child: ExcludeSemantics(
                      child: ConstrainedBox(
                        constraints: BoxConstraints(
                          minHeight: PageVoiceTargets.min(context),
                        ),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 8,
                          ),
                          child: Row(
                            children: [
                              Icon(
                                command.icon ?? Icons.chevron_right_rounded,
                                size: 20,
                                color: isSelected
                                    ? tokens.accentText
                                    : tokens.mutedText,
                              ),
                              const SizedBox(width: PageVoiceSpace.md),
                              Expanded(child: title),
                              if (!compact && shortcutWidget != null) ...[
                                const SizedBox(width: PageVoiceSpace.sm),
                                shortcutWidget,
                              ],
                            ],
                          ),
                        ),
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

    final panel = FocusScope(
      node: _scopeNode,
      autofocus: true,
      child: Focus(
        onKeyEvent: _handlePanelKey,
        child: FocusTraversalGroup(
        child: Semantics(
          scopesRoute: true,
          namesRoute: true,
          explicitChildNodes: true,
          label: 'Command palette',
          child: Material(
            color: theme.colorScheme.surface,
            borderRadius: BorderRadius.circular(PageVoiceRadii.lg),
            clipBehavior: Clip.antiAlias,
            child: Container(
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(PageVoiceRadii.lg),
                border: Border.all(color: theme.colorScheme.outline),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(12, 12, 8, 8),
                    child: Row(
                      children: [
                        Expanded(
                          child: TextField(
                            key: const Key('command-palette-field'),
                            controller: _query,
                            focusNode: _fieldFocus,
                            autofocus: true,
                            textInputAction: TextInputAction.go,
                            onChanged: (_) {
                              setState(() => _selected = 0);
                            },
                            onSubmitted: (_) => _runSelected(),
                            decoration: const InputDecoration(
                              labelText: 'Search commands',
                              hintText: 'Go to, read, library, help…',
                              prefixIcon: Icon(Icons.search_rounded),
                            ),
                          ),
                        ),
                        PageVoiceFocusRing(
                          color: tokens.accentText,
                          child: IconButton(
                            key: const Key('command-palette-close'),
                            tooltip: 'Close command palette',
                            onPressed: () => Navigator.of(context).pop(false),
                            icon: Icon(
                              Icons.close_rounded,
                              color: theme.colorScheme.onSurface,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  Divider(height: 1, color: tokens.hairline),
                  Flexible(
                    child: visible.isEmpty
                        ? Padding(
                            padding: const EdgeInsets.all(24),
                            child: Semantics(
                              liveRegion: true,
                              child: Column(
                                key: const Key('command-palette-empty'),
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Text(
                                    'No commands match “$query”',
                                    textAlign: TextAlign.center,
                                    style: PageVoiceType.displayStyle(
                                      size: PageVoiceType.title,
                                      weight: FontWeight.w600,
                                      color: theme.colorScheme.onSurface,
                                    ),
                                  ),
                                  const SizedBox(height: PageVoiceSpace.sm),
                                  Text(
                                    'Try a destination, book title, or an '
                                    'action such as export, queue, or '
                                    'shortcuts.',
                                    textAlign: TextAlign.center,
                                    style: PageVoiceType.ui(
                                      size: PageVoiceType.label,
                                      color: tokens.mutedText,
                                      height: 1.4,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          )
                        : ListView.builder(
                            key: const Key('command-palette-results'),
                            controller: _scroll,
                            shrinkWrap: true,
                            padding: const EdgeInsets.only(bottom: 8),
                            itemCount: items.length,
                            itemBuilder: (context, index) => items[index],
                          ),
                  ),
                  Semantics(
                    container: true,
                    liveRegion: true,
                    label: selectedCommand == null
                        ? 'No commands match'
                        : 'Selected ${selectedCommand.label}, '
                              '${_selected + 1} of ${visible.length}',
                    child: const SizedBox(width: 1, height: 1),
                  ),
                  Divider(height: 1, color: tokens.hairline),
                  Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 16,
                      vertical: 8,
                    ),
                    child: Text(
                      '↑ ↓ to choose · Enter to run · Esc to close',
                      style: PageVoiceType.ui(
                        size: PageVoiceType.labelSmall,
                        color: tokens.mutedText,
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

    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Align(
          alignment: Alignment.topCenter,
          child: BlockSemantics(
            child: ConstrainedBox(
              constraints: BoxConstraints(
                maxWidth: 640,
                maxHeight: MediaQuery.sizeOf(context).height * 0.86,
              ),
              child: panel,
            ),
          ),
        ),
      ),
    );
  }
}

class _PaletteKeyCap extends StatelessWidget {
  const _PaletteKeyCap({required this.label});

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
