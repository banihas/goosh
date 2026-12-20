import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../ui/theme.dart';
import 'reader_controller.dart';
import 'reader_settings.dart';

Future<void> showAppearanceSheet(
  BuildContext context, {
  required String bookId,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    constraints: const BoxConstraints(maxWidth: 560),
    builder: (context) => ClipRRect(
      borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
      child: AppearanceSheet(bookId: bookId),
    ),
  );
}

class AppearanceSheet extends ConsumerWidget {
  const AppearanceSheet({super.key, required this.bookId});

  final String bookId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(readerControllerProvider(bookId));
    final controller = ref.read(readerControllerProvider(bookId).notifier);
    final settings = state.settings;
    final palette = PageVoiceTheme.readerPalette(settings.theme);

    ReaderSettings current() =>
        ref.read(readerControllerProvider(bookId)).settings;

    void apply(ReaderSettings next) {
      controller.updateSettings(next);
    }

    return Material(
      color: palette.surface,
      child: Padding(
        padding: EdgeInsets.fromLTRB(
          24,
          18,
          24,
          24 + MediaQuery.viewInsetsOf(context).bottom,
        ),
        child: SafeArea(
          top: false,
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        'Appearance',
                        style: TextStyle(
                          fontFamily: 'Literata',
                          fontSize: 20,
                          fontWeight: FontWeight.w600,
                          color: palette.ink,
                        ),
                      ),
                    ),
                    TextButton(
                      key: const Key('appearance-reset'),
                      onPressed: () => apply(ReaderSettings.defaults),
                      child: Text(
                        'Reset',
                        style: TextStyle(color: palette.accent),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                _Label('Typeface', palette: palette),
                const SizedBox(height: 8),
                SegmentedButton<String>(
                  key: const Key('font-family-segment'),
                  showSelectedIcon: false,
                  style: SegmentedButton.styleFrom(
                    foregroundColor: palette.ink,
                    selectedForegroundColor: palette.accent,
                    selectedBackgroundColor: palette.accent.withValues(
                      alpha: 0.14,
                    ),
                    side: BorderSide(color: palette.divider),
                  ),
                  segments: const [
                    ButtonSegment(value: 'Literata', label: Text('Literata')),
                    ButtonSegment(value: 'Inter', label: Text('Inter')),
                  ],
                  selected: {settings.fontFamily},
                  onSelectionChanged: (selection) {
                    apply(current().copyWith(fontFamily: selection.first));
                  },
                ),
                const SizedBox(height: 16),
                Row(
                  children: [
                    _Label('Text size', palette: palette),
                    const Spacer(),
                    Text(
                      '${settings.fontSize.round()} pt',
                      style: TextStyle(
                        fontFamily: 'Inter',
                        fontSize: 12.5,
                        color: palette.mutedInk,
                      ),
                    ),
                  ],
                ),
                Slider(
                  key: const Key('font-size-slider'),
                  value: settings.fontSize.clamp(
                    ReaderSettings.minFontSize,
                    ReaderSettings.maxFontSize,
                  ),
                  min: ReaderSettings.minFontSize,
                  max: ReaderSettings.maxFontSize,
                  divisions: 20,
                  activeColor: palette.accent,
                  label: '${settings.fontSize.round()} pt',
                  onChanged: (value) =>
                      apply(current().copyWith(fontSize: value)),
                ),
                Row(
                  children: [
                    _Label('Line spacing', palette: palette),
                    const Spacer(),
                    Text(
                      settings.lineHeight.toStringAsFixed(2),
                      style: TextStyle(
                        fontFamily: 'Inter',
                        fontSize: 12.5,
                        color: palette.mutedInk,
                      ),
                    ),
                  ],
                ),
                Slider(
                  key: const Key('line-height-slider'),
                  value: settings.lineHeight.clamp(
                    ReaderSettings.minLineHeight,
                    ReaderSettings.maxLineHeight,
                  ),
                  min: ReaderSettings.minLineHeight,
                  max: ReaderSettings.maxLineHeight,
                  divisions: 10,
                  activeColor: palette.accent,
                  label: settings.lineHeight.toStringAsFixed(2),
                  onChanged: (value) =>
                      apply(current().copyWith(lineHeight: value)),
                ),
                const SizedBox(height: 8),
                _Label('Theme', palette: palette),
                const SizedBox(height: 10),
                Row(
                  children: [
                    for (final kind in ReaderThemeKind.values) ...[
                      Expanded(
                        child: _ThemeSwatch(
                          kind: kind,
                          selected: settings.theme == kind,
                          onTap: () => apply(current().copyWith(theme: kind)),
                        ),
                      ),
                      if (kind != ReaderThemeKind.values.last)
                        const SizedBox(width: 10),
                    ],
                  ],
                ),
                const SizedBox(height: 18),
                _Label('Page layout', palette: palette),
                const SizedBox(height: 8),
                SegmentedButton<ReaderPageLayout>(
                  key: const Key('page-layout-segment'),
                  showSelectedIcon: false,
                  style: SegmentedButton.styleFrom(
                    foregroundColor: palette.ink,
                    selectedForegroundColor: palette.accent,
                    selectedBackgroundColor: palette.accent.withValues(
                      alpha: 0.14,
                    ),
                    side: BorderSide(color: palette.divider),
                    textStyle: const TextStyle(
                      fontFamily: 'Inter',
                      fontSize: 12.5,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                  segments: [
                    for (final layout in ReaderPageLayout.values)
                      ButtonSegment(value: layout, label: Text(layout.label)),
                  ],
                  selected: {settings.pageLayout},
                  onSelectionChanged: (selection) {
                    apply(current().copyWith(pageLayout: selection.first));
                  },
                ),
                const SizedBox(height: 16),
                _Label('Orientation', palette: palette),
                const SizedBox(height: 8),
                SegmentedButton<ReaderOrientation>(
                  key: const Key('orientation-segment'),
                  showSelectedIcon: false,
                  style: SegmentedButton.styleFrom(
                    foregroundColor: palette.ink,
                    selectedForegroundColor: palette.accent,
                    selectedBackgroundColor: palette.accent.withValues(
                      alpha: 0.14,
                    ),
                    side: BorderSide(color: palette.divider),
                  ),
                  segments: [
                    for (final orientation in ReaderOrientation.values)
                      ButtonSegment(
                        value: orientation,
                        label: Text(orientation.label),
                      ),
                  ],
                  selected: {settings.orientation},
                  onSelectionChanged: (selection) {
                    apply(current().copyWith(orientation: selection.first));
                  },
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: _Label(
                        'Fixed table of contents',
                        palette: palette,
                      ),
                    ),
                    Switch(
                      key: const Key('fixed-toc-switch'),
                      value: settings.fixedToc,
                      activeThumbColor: palette.accent,
                      onChanged: (value) =>
                          apply(current().copyWith(fixedToc: value)),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: _Label(
                        'Page navigation buttons',
                        palette: palette,
                      ),
                    ),
                    Switch(
                      key: const Key('page-nav-buttons-switch'),
                      value: settings.pageNavButtons,
                      activeThumbColor: palette.accent,
                      onChanged: (value) =>
                          apply(current().copyWith(pageNavButtons: value)),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _Label extends StatelessWidget {
  const _Label(this.text, {required this.palette});

  final String text;
  final ReaderPalette palette;

  @override
  Widget build(BuildContext context) {
    return Text(
      text,
      style: TextStyle(
        fontFamily: 'Inter',
        fontSize: 13,
        fontWeight: FontWeight.w600,
        color: palette.ink,
      ),
    );
  }
}

class _ThemeSwatch extends StatelessWidget {
  const _ThemeSwatch({
    required this.kind,
    required this.selected,
    required this.onTap,
  });

  final ReaderThemeKind kind;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final palette = PageVoiceTheme.readerPalette(kind);
    final activeAccent = PageVoiceTheme.readerPalette(ReaderThemeKind.paper)
        .accent;
    return InkWell(
      key: Key('theme-${kind.name}'),
      borderRadius: BorderRadius.circular(12),
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 12),
        decoration: BoxDecoration(
          color: palette.background,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(
            color: selected ? activeAccent : palette.divider,
            width: selected ? 2 : 1,
          ),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              'Aa',
              style: TextStyle(
                fontFamily: 'Literata',
                fontSize: 18,
                fontWeight: FontWeight.w600,
                color: palette.ink,
              ),
            ),
            const SizedBox(height: 4),
            Text(
              kind.label,
              style: TextStyle(
                fontFamily: 'Inter',
                fontSize: 12,
                fontWeight: selected ? FontWeight.w600 : FontWeight.w400,
                color: palette.ink,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
