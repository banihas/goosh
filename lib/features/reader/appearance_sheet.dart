import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../config/platform_info.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'reader_controller.dart';
import 'reader_settings.dart';

Future<void> showAppearanceSheet(
  BuildContext context, {
  required String bookId,
}) {
  final reduceMotion = PageVoiceMotion.reduced(context);
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    sheetAnimationStyle: reduceMotion ? AnimationStyle.noAnimation : null,
    constraints: const BoxConstraints(maxWidth: 560),
    builder: (context) => ClipRRect(
      borderRadius: const BorderRadius.vertical(
        top: Radius.circular(PageVoiceRadii.lg),
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.9,
        ),
        child: AppearanceSheet(bookId: bookId),
      ),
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
    final wideWeb =
        isWebTarget &&
        MediaQuery.sizeOf(context).width >= kWideBrowserBreakpoint;
    final twoPageEnabled = wideWeb && !state.originalPageVisible;
    final twoPageHint = state.originalPageVisible
        ? 'Turn off Original page to use Two-page spread.'
        : 'Two-page spread is available in wide browser windows (1000 px+). '
              'Use Auto or Single page here.';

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
                        style: PageVoiceType.displayStyle(
                          size: PageVoiceType.titleLarge,
                          weight: FontWeight.w600,
                          color: palette.ink,
                        ),
                      ),
                    ),
                    TextButton(
                      key: const Key('appearance-reset'),
                      onPressed: () => apply(ReaderSettings.defaults),
                      child: Text(
                        'Reset',
                        style: PageVoiceType.ui(
                          size: PageVoiceType.body,
                          weight: FontWeight.w600,
                          color: palette.accent,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: PageVoiceSpace.sm),
                _Label('Typeface', palette: palette),
                const SizedBox(height: PageVoiceSpace.sm),
                PageVoiceSegmented<String>(
                  key: const Key('font-family-segment'),
                  palette: palette,
                  selected: settings.fontFamily,
                  onSelected: (value) =>
                      apply(current().copyWith(fontFamily: value)),
                  options: const [
                    PageVoiceSegmentOption(value: 'Literata', label: 'Literata'),
                    PageVoiceSegmentOption(
                      value: kUiFontFamily,
                      label: 'Atkinson',
                    ),
                  ],
                ),
                const SizedBox(height: PageVoiceSpace.lg),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(child: _Label('Text size', palette: palette)),
                    const SizedBox(width: PageVoiceSpace.sm),
                    Text(
                      '${settings.fontSize.round()} pt',
                      style: PageVoiceType.ui(
                        size: PageVoiceType.label,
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
                  semanticFormatterCallback: (v) =>
                      '${v.round()} point text',
                  onChanged: (value) =>
                      apply(current().copyWith(fontSize: value)),
                ),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(child: _Label('Line spacing', palette: palette)),
                    const SizedBox(width: PageVoiceSpace.sm),
                    Text(
                      settings.lineHeight.toStringAsFixed(2),
                      style: PageVoiceType.ui(
                        size: PageVoiceType.label,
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
                  semanticFormatterCallback: (v) =>
                      'Line height ${v.toStringAsFixed(2)}',
                  onChanged: (value) =>
                      apply(current().copyWith(lineHeight: value)),
                ),
                const SizedBox(height: PageVoiceSpace.sm),
                _Label('Theme', palette: palette),
                const SizedBox(height: PageVoiceSpace.sm),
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
                const SizedBox(height: PageVoiceSpace.lg),
                _Label('Page layout', palette: palette),
                const SizedBox(height: PageVoiceSpace.sm),
                PageVoiceSegmented<ReaderPageLayout>(
                  key: const Key('page-layout-segment'),
                  palette: palette,
                  selected: settings.pageLayout,
                  onSelected: (value) =>
                      apply(current().copyWith(pageLayout: value)),
                  options: [
                    for (final layout in ReaderPageLayout.values)
                      PageVoiceSegmentOption(
                        value: layout,
                        label: layout.label,
                        enabled:
                            layout != ReaderPageLayout.twoPage ||
                            twoPageEnabled,
                      ),
                  ],
                ),
                if (!twoPageEnabled) ...[
                  const SizedBox(height: PageVoiceSpace.sm),
                  PageVoiceHint(twoPageHint, palette: palette),
                ],
                const SizedBox(height: PageVoiceSpace.lg),
                _Label('Orientation', palette: palette),
                const SizedBox(height: PageVoiceSpace.sm),
                PageVoiceSegmented<ReaderOrientation>(
                  key: const Key('orientation-segment'),
                  palette: palette,
                  selected: settings.orientation,
                  onSelected: (value) =>
                      apply(current().copyWith(orientation: value)),
                  options: [
                    for (final orientation in ReaderOrientation.values)
                      PageVoiceSegmentOption(
                        value: orientation,
                        label: orientation.label,
                      ),
                  ],
                ),
                const SizedBox(height: PageVoiceSpace.md),
                MergeSemantics(
                  child: Row(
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
                ),
                const SizedBox(height: PageVoiceSpace.sm),
                MergeSemantics(
                  child: Row(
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
      style: PageVoiceType.ui(
        size: PageVoiceType.label,
        weight: FontWeight.w600,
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
    final minHeight = PageVoiceTargets.min(context);
    return Semantics(
      button: true,
      selected: selected,
      label: '${kind.label} theme',
      value: selected ? 'Selected' : null,
      onTap: onTap,
      excludeSemantics: true,
      child: Material(
        color: palette.background,
        borderRadius: BorderRadius.circular(PageVoiceRadii.md),
        child: InkWell(
          key: Key('theme-${kind.name}'),
          borderRadius: BorderRadius.circular(PageVoiceRadii.md),
          onTap: onTap,
          child: ConstrainedBox(
            constraints: BoxConstraints(minHeight: minHeight),
            child: Container(
              padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 6),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(PageVoiceRadii.md),
                border: Border.all(
                  color: selected ? palette.accent : palette.divider,
                  width: selected ? 2 : 1,
                ),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    'Aa',
                    style: PageVoiceType.displayStyle(
                      size: PageVoiceType.titleLarge,
                      weight: FontWeight.w600,
                      color: palette.ink,
                    ),
                  ),
                  const SizedBox(height: PageVoiceSpace.xs),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (selected) ...[
                        Icon(
                          Icons.check_circle_rounded,
                          size: 14,
                          color: palette.accent,
                        ),
                        const SizedBox(width: 4),
                      ],
                      Flexible(
                        child: Text(
                          kind.label,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: PageVoiceType.ui(
                            size: PageVoiceType.labelSmall,
                            weight: selected
                                ? FontWeight.w600
                                : FontWeight.w400,
                            color: palette.ink,
                          ),
                        ),
                      ),
                    ],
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
