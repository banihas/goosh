import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../config/platform_info.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import '../tts/text_filter_settings.dart';
import 'reader_controller.dart';

Future<void> showTextFilterSheet(
  BuildContext context, {
  required String bookId,
}) {
  final wide = isWideBrowserWidth(MediaQuery.sizeOf(context).width);
  final reduceMotion = PageVoiceMotion.reduced(context);
  if (wide) {
    return showDialog<void>(
      context: context,
      barrierLabel: 'Close text filter',
      animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
      builder: (dialogContext) {
        final height = MediaQuery.sizeOf(dialogContext).height * 0.82;
        return Dialog(
          backgroundColor: Colors.transparent,
          insetPadding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: BoxConstraints(maxWidth: 640, maxHeight: height),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(PageVoiceRadii.lg),
              child: TextFilterSheet(bookId: bookId),
            ),
          ),
        );
      },
    );
  }
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    barrierLabel: 'Close text filter',
    sheetAnimationStyle: reduceMotion ? AnimationStyle.noAnimation : null,
    constraints: const BoxConstraints(maxWidth: 680),
    builder: (sheetContext) => ClipRRect(
      borderRadius: const BorderRadius.vertical(
        top: Radius.circular(PageVoiceRadii.lg),
      ),
      child: SizedBox(
        height: MediaQuery.sizeOf(sheetContext).height * 0.86,
        child: TextFilterSheet(bookId: bookId),
      ),
    ),
  );
}

class TextFilterSheet extends ConsumerStatefulWidget {
  const TextFilterSheet({super.key, required this.bookId});

  final String bookId;

  @override
  ConsumerState<TextFilterSheet> createState() => _TextFilterSheetState();
}

class _TextFilterSheetState extends ConsumerState<TextFilterSheet> {
  int _tab = 0;

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(readerControllerProvider(widget.bookId));
    final controller = ref.read(
      readerControllerProvider(widget.bookId).notifier,
    );
    final palette = PageVoiceTheme.readerPalette(state.settings.theme);
    final settings = state.textFilter;

    void apply(TextFilterSettings Function(TextFilterSettings current) update) {
      final current = ref
          .read(readerControllerProvider(widget.bookId))
          .textFilter;
      controller.updateTextFilter(update(current));
    }

    return Material(
      key: const Key('text-filter-sheet'),
      color: palette.surface,
      child: SafeArea(
        top: false,
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(20, 14, 8, 4),
              child: Row(
                children: [
                  Expanded(
                    child: Semantics(
                      header: true,
                      child: Text(
                        'Text Filter',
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
                    child: IconButton(
                      key: const Key('text-filter-close'),
                      tooltip: 'Close',
                      onPressed: () => Navigator.of(context).maybePop(),
                      icon: Icon(Icons.close_rounded, color: palette.ink),
                    ),
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(16, 4, 16, 8),
              child: PageVoiceSegmented<int>(
                key: const Key('text-filter-tabs'),
                palette: palette,
                selected: _tab,
                onSelected: (value) => setState(() => _tab = value),
                options: const [
                  PageVoiceSegmentOption(
                    value: 0,
                    label: 'Skip Text',
                    controlKey: Key('text-filter-tab-skip-text'),
                  ),
                  PageVoiceSegmentOption(
                    value: 1,
                    label: 'AI Filter (PDF)',
                    controlKey: Key('text-filter-tab-ai-filter'),
                  ),
                  PageVoiceSegmentOption(
                    value: 2,
                    label: 'Margins (PDF)',
                    controlKey: Key('text-filter-tab-margins'),
                  ),
                ],
              ),
            ),
            Divider(height: 1, color: palette.divider),
            Expanded(
              child: switch (_tab) {
                0 => _buildSkipTextTab(settings, apply, palette),
                1 => _buildAiFilterTab(settings, apply, palette),
                _ => _buildMarginsTab(settings, apply, palette),
              },
            ),
          ],
        ),
      ),
    );
  }

  Widget _scrollTab(List<Widget> children) {
    return Align(
      alignment: Alignment.topCenter,
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 620),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: children,
          ),
        ),
      ),
    );
  }

  Widget _toggleTile({
    required Key key,
    required String label,
    required bool value,
    required ReaderPalette palette,
    required void Function(bool) onChanged,
  }) {
    return PageVoiceFocusRing(
      color: palette.accent,
      child: SwitchListTile(
        key: key,
        contentPadding: const EdgeInsets.symmetric(horizontal: 8),
        title: Text(
          label,
          style: PageVoiceType.ui(size: PageVoiceType.body, color: palette.ink),
        ),
        value: value,
        activeThumbColor: palette.onAccent,
        activeTrackColor: palette.accent,
        inactiveThumbColor: palette.surface,
        inactiveTrackColor: palette.mutedInk,
        trackOutlineColor: WidgetStatePropertyAll(palette.mutedInk),
        onChanged: onChanged,
      ),
    );
  }

  Widget _buildSkipTextTab(
    TextFilterSettings settings,
    void Function(TextFilterSettings Function(TextFilterSettings)) apply,
    ReaderPalette palette,
  ) {
    return _scrollTab([
      _toggleTile(
        key: const Key('filter-round-brackets'),
        label: 'Text inside round brackets ()',
        value: settings.skipRoundBrackets,
        palette: palette,
        onChanged: (v) => apply((s) => s.copyWith(skipRoundBrackets: v)),
      ),
      _toggleTile(
        key: const Key('filter-square-brackets'),
        label: 'Text inside square brackets []',
        value: settings.skipSquareBrackets,
        palette: palette,
        onChanged: (v) => apply((s) => s.copyWith(skipSquareBrackets: v)),
      ),
      _toggleTile(
        key: const Key('filter-curly-brackets'),
        label: 'Text inside curly brackets {}',
        value: settings.skipCurlyBrackets,
        palette: palette,
        onChanged: (v) => apply((s) => s.copyWith(skipCurlyBrackets: v)),
      ),
      _toggleTile(
        key: const Key('filter-urls'),
        label: 'URLs',
        value: settings.skipUrls,
        palette: palette,
        onChanged: (v) => apply((s) => s.copyWith(skipUrls: v)),
      ),
      _toggleTile(
        key: const Key('filter-superscript-subscript'),
        label: 'Superscripts and subscripts',
        value: settings.skipSuperscriptsSubscripts,
        palette: palette,
        onChanged: (v) =>
            apply((s) => s.copyWith(skipSuperscriptsSubscripts: v)),
      ),
      _toggleTile(
        key: const Key('filter-vertical-text'),
        label: 'Vertical text',
        value: settings.skipVerticalText,
        palette: palette,
        onChanged: (v) => apply((s) => s.copyWith(skipVerticalText: v)),
      ),
    ]);
  }

  Widget _buildAiFilterTab(
    TextFilterSettings settings,
    void Function(TextFilterSettings Function(TextFilterSettings)) apply,
    ReaderPalette palette,
  ) {
    return _scrollTab([
      Container(
        margin: const EdgeInsets.only(bottom: 10),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: palette.background,
          borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
          border: Border.all(color: palette.divider),
        ),
        child: Text(
          'AI Filter (PDF) uses deterministic on-device PDF layout analysis. '
          'No external AI service or API key is required.',
          style: PageVoiceType.ui(
            size: PageVoiceType.label,
            height: 1.4,
            color: palette.mutedInk,
          ),
        ),
      ),
      _toggleTile(
        key: const Key('filter-headers-footers-footnotes'),
        label: 'Headers, footers, and footnotes',
        value: settings.skipHeadersFootersFootnotes,
        palette: palette,
        onChanged: (v) =>
            apply((s) => s.copyWith(skipHeadersFootersFootnotes: v)),
      ),
      _toggleTile(
        key: const Key('filter-figures-images'),
        label: 'Figures and images',
        value: settings.skipFiguresImages,
        palette: palette,
        onChanged: (v) => apply((s) => s.copyWith(skipFiguresImages: v)),
      ),
      _toggleTile(
        key: const Key('filter-figure-captions'),
        label: 'Figure captions',
        value: settings.skipFigureCaptions,
        palette: palette,
        onChanged: (v) => apply((s) => s.copyWith(skipFigureCaptions: v)),
      ),
      _toggleTile(
        key: const Key('filter-tables-charts-graphs'),
        label: 'Tables, charts, and graphs',
        value: settings.skipTablesChartsGraphs,
        palette: palette,
        onChanged: (v) => apply((s) => s.copyWith(skipTablesChartsGraphs: v)),
      ),
      _toggleTile(
        key: const Key('filter-table-chart-graph-captions'),
        label: 'Table, chart, and graph captions',
        value: settings.skipTableChartGraphCaptions,
        palette: palette,
        onChanged: (v) =>
            apply((s) => s.copyWith(skipTableChartGraphCaptions: v)),
      ),
      _toggleTile(
        key: const Key('filter-math-formulas'),
        label: 'Mathematical formulas',
        value: settings.skipMathFormulas,
        palette: palette,
        onChanged: (v) => apply((s) => s.copyWith(skipMathFormulas: v)),
      ),
    ]);
  }

  Widget _buildMarginsTab(
    TextFilterSettings settings,
    void Function(TextFilterSettings Function(TextFilterSettings)) apply,
    ReaderPalette palette,
  ) {
    Widget marginControl({
      required String label,
      required String keyName,
      required double value,
      required TextFilterSettings Function(TextFilterSettings, double) update,
    }) {
      final clamped = value.clamp(0.0, TextFilterSettings.maxMarginPercent);
      return Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    label,
                    style: PageVoiceType.ui(
                      size: PageVoiceType.body,
                      color: palette.ink,
                    ),
                  ),
                ),
                Text(
                  '${clamped.round()}%',
                  key: Key('$keyName-value'),
                  style: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    weight: FontWeight.w600,
                    color: palette.accent,
                  ),
                ),
              ],
            ),
            MergeSemantics(
              child: Semantics(
                label: '$label margin',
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
                      key: Key('$keyName-control'),
                      value: clamped.toDouble(),
                      min: 0,
                      max: TextFilterSettings.maxMarginPercent,
                      divisions: TextFilterSettings.maxMarginPercent.toInt(),
                      label: '${clamped.round()}%',
                      semanticFormatterCallback: (v) =>
                          '$label margin ${v.round()} percent',
                      onChanged: (v) => apply((s) => update(s, v)),
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
      );
    }

    return _scrollTab([
      Container(
        margin: const EdgeInsets.only(bottom: 10),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: palette.background,
          borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
          border: Border.all(color: palette.divider),
        ),
        child: Text(
          'Margins exclude text outside the inner page rectangle from '
          'narration. Reflowed text and original pages are unchanged. '
          'OCR margin re-scanning is out of scope.',
          style: PageVoiceType.ui(
            size: PageVoiceType.label,
            height: 1.4,
            color: palette.mutedInk,
          ),
        ),
      ),
      Row(
        children: [
          Expanded(
            child: Text(
              'Page margins',
              style: PageVoiceType.ui(
                size: PageVoiceType.body,
                weight: FontWeight.w600,
                color: palette.ink,
              ),
            ),
          ),
          PageVoiceFocusRing(
            color: palette.accent,
            child: TextButton(
              key: const Key('margins-reset'),
              onPressed: () => apply((s) => s.resetMargins()),
              style: TextButton.styleFrom(foregroundColor: palette.accent),
              child: Text(
                'Reset to 0%',
                style: PageVoiceType.ui(
                  size: PageVoiceType.body,
                  weight: FontWeight.w600,
                  color: palette.accent,
                ),
              ),
            ),
          ),
        ],
      ),
      marginControl(
        label: 'Top',
        keyName: 'margin-top',
        value: settings.marginTop,
        update: (s, v) => s.copyWith(marginTop: v),
      ),
      marginControl(
        label: 'Bottom',
        keyName: 'margin-bottom',
        value: settings.marginBottom,
        update: (s, v) => s.copyWith(marginBottom: v),
      ),
      marginControl(
        label: 'Left',
        keyName: 'margin-left',
        value: settings.marginLeft,
        update: (s, v) => s.copyWith(marginLeft: v),
      ),
      marginControl(
        label: 'Right',
        keyName: 'margin-right',
        value: settings.marginRight,
        update: (s, v) => s.copyWith(marginRight: v),
      ),
    ]);
  }
}
