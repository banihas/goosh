import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../config/platform_info.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import '../settings/reading_defaults_controller.dart';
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
    barrierLabel: 'Dismiss appearance',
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
  const AppearanceSheet({super.key, this.bookId});

  /// When null, edits app-wide reader defaults from Settings instead of an
  /// active reader session.
  final String? bookId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final readerId = bookId;
    final state = readerId == null
        ? null
        : ref.watch(readerControllerProvider(readerId));
    final settings = readerId == null
        ? ref.watch(readingDefaultsProvider)
        : state!.settings;
    final palette = PageVoiceTheme.readerPalette(settings.theme);
    final wideWeb =
        isWebTarget &&
        MediaQuery.sizeOf(context).width >= kWideBrowserBreakpoint;
    final twoPageEnabled = wideWeb && !(state?.originalPageVisible ?? false);
    final twoPageHint = (state?.originalPageVisible ?? false)
        ? 'Turn off Original page to use Two-page spread.'
        : 'Two-page spread is available in wide browser windows (1000 px+). '
              'Use Auto or Single page here.';

    ReaderSettings current() => readerId == null
        ? ref.read(readingDefaultsProvider)
        : ref.read(readerControllerProvider(readerId)).settings;

    void apply(ReaderSettings next) {
      if (readerId == null) {
        ref.read(readingDefaultsProvider.notifier).update(next);
      } else {
        ref
            .read(readerControllerProvider(readerId).notifier)
            .updateSettings(next);
      }
    }

    Widget paletteSlider({
      required Key key,
      required String label,
      required String displayValue,
      required double value,
      required double min,
      required double max,
      int? divisions,
      required ValueChanged<double> onChanged,
      required String Function(double) semanticFormatterCallback,
    }) {
      return MergeSemantics(
        child: Semantics(
          label: label,
          child: PageVoiceFocusRing(
            color: palette.accent,
            borderRadius: PageVoiceRadii.pill,
            child: SliderTheme(
              data: SliderThemeData(
                activeTrackColor: palette.accent,
                inactiveTrackColor: palette.mutedInk,
                thumbColor: palette.accent,
                overlayColor: palette.accent.withValues(alpha: 0.14),
                valueIndicatorColor: palette.accent,
                valueIndicatorTextStyle: PageVoiceType.ui(
                  size: PageVoiceType.labelSmall,
                  color: palette.onAccent,
                ),
              ),
              child: Slider(
                key: key,
                value: value,
                min: min,
                max: max,
                divisions: divisions,
                label: displayValue,
                semanticFormatterCallback: semanticFormatterCallback,
                onChanged: onChanged,
              ),
            ),
          ),
        ),
      );
    }

    Widget paletteSwitch({
      required Key key,
      required bool value,
      required ValueChanged<bool> onChanged,
    }) {
      return Switch(
        key: key,
        value: value,
        activeThumbColor: palette.onAccent,
        activeTrackColor: palette.accent,
        inactiveThumbColor: palette.surface,
        inactiveTrackColor: palette.mutedInk,
        trackOutlineColor: WidgetStateProperty.resolveWith((states) {
          return states.contains(WidgetState.selected)
              ? Colors.transparent
              : palette.mutedInk;
        }),
        onChanged: onChanged,
      );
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
                      child: Semantics(
                        header: true,
                        child: Text(
                          bookId == null ? 'Reading defaults' : 'Appearance',
                          style: PageVoiceType.displayStyle(
                            size: PageVoiceType.titleLarge,
                            weight: FontWeight.w600,
                            color: palette.ink,
                          ),
                        ),
                      ),
                    ),
                    PageVoiceFocusRing(
                      color: palette.accent,
                      child: TextButton(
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
                    ),
                    if (bookId != null)
                      PageVoiceFocusRing(
                        color: palette.accent,
                        borderRadius: PageVoiceRadii.pill,
                        child: IconButton(
                          key: const Key('appearance-close'),
                          tooltip: 'Close appearance',
                          onPressed: () => Navigator.of(context).maybePop(),
                          icon: Icon(Icons.close_rounded, color: palette.ink),
                        ),
                      ),
                  ],
                ),
                if (bookId == null) ...[
                  const SizedBox(height: PageVoiceSpace.xs),
                  Text(
                    'These defaults apply when you open a book. You can still '
                    'adjust Appearance inside the reader at any time.',
                    key: const Key('reading-defaults-hint'),
                    style: PageVoiceType.ui(
                      size: PageVoiceType.label,
                      color: palette.mutedInk,
                      height: 1.4,
                    ),
                  ),
                ],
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
                    PageVoiceSegmentOption(
                      value: 'Literata',
                      label: 'Literata',
                    ),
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
                paletteSlider(
                  key: const Key('font-size-slider'),
                  label: 'Text size',
                  displayValue: '${settings.fontSize.round()} pt',
                  value: settings.fontSize
                      .clamp(
                        ReaderSettings.minFontSize,
                        ReaderSettings.maxFontSize,
                      )
                      .toDouble(),
                  min: ReaderSettings.minFontSize,
                  max: ReaderSettings.maxFontSize,
                  divisions: 20,
                  semanticFormatterCallback: (v) => '${v.round()} point text',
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
                paletteSlider(
                  key: const Key('line-height-slider'),
                  label: 'Line spacing',
                  displayValue: settings.lineHeight.toStringAsFixed(2),
                  value: settings.lineHeight
                      .clamp(
                        ReaderSettings.minLineHeight,
                        ReaderSettings.maxLineHeight,
                      )
                      .toDouble(),
                  min: ReaderSettings.minLineHeight,
                  max: ReaderSettings.maxLineHeight,
                  divisions: 10,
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
                            settings.layoutMode == ReaderLayoutMode.paginated &&
                            (layout != ReaderPageLayout.twoPage ||
                                twoPageEnabled),
                      ),
                  ],
                ),
                if (settings.layoutMode == ReaderLayoutMode.continuous) ...[
                  const SizedBox(height: PageVoiceSpace.sm),
                  PageVoiceHint(
                    'Page layout and orientation apply to Paginated reading.',
                    palette: palette,
                  ),
                ] else if (!twoPageEnabled) ...[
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
                        enabled:
                            settings.layoutMode == ReaderLayoutMode.paginated,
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
                      paletteSwitch(
                        key: const Key('fixed-toc-switch'),
                        value: settings.fixedToc,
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
                      paletteSwitch(
                        key: const Key('page-nav-buttons-switch'),
                        value: settings.pageNavButtons,
                        onChanged: (value) =>
                            apply(current().copyWith(pageNavButtons: value)),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: PageVoiceSpace.lg),
                _Label('Reading mode', palette: palette),
                const SizedBox(height: PageVoiceSpace.sm),
                PageVoiceSegmented<ReaderLayoutMode>(
                  key: const Key('reading-mode-segment'),
                  palette: palette,
                  selected: settings.layoutMode,
                  onSelected: (value) =>
                      apply(current().copyWith(layoutMode: value)),
                  options: [
                    for (final mode in ReaderLayoutMode.values)
                      PageVoiceSegmentOption(value: mode, label: mode.label),
                  ],
                ),
                const SizedBox(height: PageVoiceSpace.lg),
                _Label('Reading spacing', palette: palette),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: _Label('Paragraph spacing', palette: palette),
                    ),
                    const SizedBox(width: PageVoiceSpace.sm),
                    Text(
                      '${settings.paragraphSpacing.toStringAsFixed(2)} em',
                      style: PageVoiceType.ui(
                        size: PageVoiceType.label,
                        color: palette.mutedInk,
                      ),
                    ),
                  ],
                ),
                paletteSlider(
                  key: const Key('paragraph-spacing-slider'),
                  label: 'Paragraph spacing',
                  displayValue:
                      '${settings.paragraphSpacing.toStringAsFixed(2)} em',
                  value: settings.paragraphSpacing
                      .clamp(
                        ReaderSettings.minParagraphSpacing,
                        ReaderSettings.maxParagraphSpacing,
                      )
                      .toDouble(),
                  min: ReaderSettings.minParagraphSpacing,
                  max: ReaderSettings.maxParagraphSpacing,
                  divisions: 35,
                  semanticFormatterCallback: (v) =>
                      'Paragraph spacing ${v.toStringAsFixed(2)} em',
                  onChanged: (value) =>
                      apply(current().copyWith(paragraphSpacing: value)),
                ),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(child: _Label('Letter spacing', palette: palette)),
                    const SizedBox(width: PageVoiceSpace.sm),
                    Text(
                      '${settings.letterSpacing.toStringAsFixed(2)} em',
                      style: PageVoiceType.ui(
                        size: PageVoiceType.label,
                        color: palette.mutedInk,
                      ),
                    ),
                  ],
                ),
                paletteSlider(
                  key: const Key('letter-spacing-slider'),
                  label: 'Letter spacing',
                  displayValue:
                      '${settings.letterSpacing.toStringAsFixed(2)} em',
                  value: settings.letterSpacing
                      .clamp(
                        ReaderSettings.minLetterSpacing,
                        ReaderSettings.maxLetterSpacing,
                      )
                      .toDouble(),
                  min: ReaderSettings.minLetterSpacing,
                  max: ReaderSettings.maxLetterSpacing,
                  divisions: 20,
                  semanticFormatterCallback: (v) =>
                      'Letter spacing ${v.toStringAsFixed(2)} em',
                  onChanged: (value) =>
                      apply(current().copyWith(letterSpacing: value)),
                ),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(child: _Label('Word spacing', palette: palette)),
                    const SizedBox(width: PageVoiceSpace.sm),
                    Text(
                      '${settings.wordSpacing.toStringAsFixed(2)} em',
                      style: PageVoiceType.ui(
                        size: PageVoiceType.label,
                        color: palette.mutedInk,
                      ),
                    ),
                  ],
                ),
                paletteSlider(
                  key: const Key('word-spacing-slider'),
                  label: 'Word spacing',
                  displayValue: '${settings.wordSpacing.toStringAsFixed(2)} em',
                  value: settings.wordSpacing
                      .clamp(
                        ReaderSettings.minWordSpacing,
                        ReaderSettings.maxWordSpacing,
                      )
                      .toDouble(),
                  min: ReaderSettings.minWordSpacing,
                  max: ReaderSettings.maxWordSpacing,
                  divisions: 24,
                  semanticFormatterCallback: (v) =>
                      'Word spacing ${v.toStringAsFixed(2)} em',
                  onChanged: (value) =>
                      apply(current().copyWith(wordSpacing: value)),
                ),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(child: _Label('Reading width', palette: palette)),
                    const SizedBox(width: PageVoiceSpace.sm),
                    Text(
                      '${settings.measureChars} characters',
                      style: PageVoiceType.ui(
                        size: PageVoiceType.label,
                        color: palette.mutedInk,
                      ),
                    ),
                  ],
                ),
                paletteSlider(
                  key: const Key('measure-chars-slider'),
                  label: 'Reading width',
                  displayValue: '${settings.measureChars} characters',
                  value: settings.measureChars
                      .clamp(
                        ReaderSettings.minMeasureChars,
                        ReaderSettings.maxMeasureChars,
                      )
                      .toDouble(),
                  min: ReaderSettings.minMeasureChars.toDouble(),
                  max: ReaderSettings.maxMeasureChars.toDouble(),
                  divisions:
                      ReaderSettings.maxMeasureChars -
                      ReaderSettings.minMeasureChars,
                  semanticFormatterCallback: (v) =>
                      'Reading width ${v.round()} characters',
                  onChanged: (value) =>
                      apply(current().copyWith(measureChars: value.round())),
                ),
                const SizedBox(height: PageVoiceSpace.sm),
                MergeSemantics(
                  child: Row(
                    children: [
                      Expanded(
                        child: _Label('Reading ruler', palette: palette),
                      ),
                      paletteSwitch(
                        key: const Key('reading-ruler-switch'),
                        value: settings.readingRuler,
                        onChanged: (value) =>
                            apply(current().copyWith(readingRuler: value)),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: PageVoiceSpace.xs),
                PageVoiceHint(
                  'Reading ruler shows a line-focus band that follows the '
                  'pointer on web or your tap on touch screens. It never '
                  'covers the text.',
                  palette: palette,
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
    return MergeSemantics(
      child: Semantics(
        button: true,
        selected: selected,
        label: '${kind.label} theme',
        value: selected ? 'Selected' : null,
        onTap: onTap,
        child: PageVoiceFocusRing(
          color: palette.accent,
          borderRadius: PageVoiceRadii.md,
          child: Material(
            color: palette.background,
            borderRadius: BorderRadius.circular(PageVoiceRadii.md),
            child: InkWell(
              key: Key('theme-${kind.name}'),
              excludeFromSemantics: true,
              borderRadius: BorderRadius.circular(PageVoiceRadii.md),
              onTap: onTap,
              child: ExcludeSemantics(
                child: ConstrainedBox(
                  constraints: BoxConstraints(minHeight: minHeight),
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      vertical: 12,
                      horizontal: 6,
                    ),
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(PageVoiceRadii.md),
                      border: Border.all(
                        color: selected ? palette.accent : palette.mutedInk,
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
          ),
        ),
      ),
    );
  }
}
