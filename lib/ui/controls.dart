import 'package:material_ui/material_ui.dart';

import 'theme.dart';

class PageVoiceSegmentOption<T> {
  const PageVoiceSegmentOption({
    required this.value,
    required this.label,
    this.enabled = true,
  });

  final T value;
  final String label;
  final bool enabled;
}

/// Wrap-safe segmented choice control used across appearance, contents, and
/// speech settings. Labels never shrink below the UI type floor and wrap to a
/// new run instead of clipping at narrow widths or 200% text scale. Selected
/// state is conveyed with a check glyph + tint + weight, not color alone.
class PageVoiceSegmented<T> extends StatelessWidget {
  const PageVoiceSegmented({
    super.key,
    required this.options,
    required this.selected,
    required this.onSelected,
    this.palette,
    this.expand = false,
  });

  final List<PageVoiceSegmentOption<T>> options;
  final T selected;
  final ValueChanged<T> onSelected;
  final ReaderPalette? palette;
  final bool expand;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final ink = palette?.ink ?? theme.colorScheme.onSurface;
    final accent = palette?.accent ?? tokens.accentText;
    final selectedBg =
        palette?.accent.withValues(alpha: 0.12) ?? tokens.selectedBackground;
    final border = palette?.divider ?? theme.colorScheme.outline;
    final minHeight = PageVoiceTargets.min(context);

    final children = <Widget>[];
    for (var i = 0; i < options.length; i++) {
      final option = options[i];
      final isSelected = option.value == selected;
      final fg = !option.enabled
          ? (palette?.mutedInk ?? tokens.mutedText).withValues(alpha: 0.7)
          : isSelected
          ? accent
          : ink;
      final segment = Semantics(
        button: true,
        selected: isSelected,
        enabled: option.enabled,
        label: option.label,
        onTap: option.enabled ? () => onSelected(option.value) : null,
        excludeSemantics: true,
        child: Material(
          color: isSelected ? selectedBg : Colors.transparent,
          borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
          child: InkWell(
            key: Key('segment-${option.label.toLowerCase().replaceAll(' ', '-')}'),
            borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
            onTap: option.enabled ? () => onSelected(option.value) : null,
            child: ConstrainedBox(
              constraints: BoxConstraints(
                minHeight: minHeight,
                minWidth: minHeight,
              ),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
                  border: Border.all(
                    color: isSelected ? accent : border,
                    width: isSelected ? 2 : 1,
                  ),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    if (isSelected) ...[
                      Icon(Icons.check_rounded, size: 16, color: fg),
                      const SizedBox(width: 6),
                    ],
                    Flexible(
                      child: Text(
                        option.label,
                        textAlign: TextAlign.center,
                        style: PageVoiceType.ui(
                          size: PageVoiceType.label,
                          weight: isSelected ? FontWeight.w600 : FontWeight.w500,
                          color: fg,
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
      children.add(segment);
      if (i != options.length - 1) {
        children.add(const SizedBox(width: 8, height: 8));
      }
    }

    return Wrap(
      spacing: 0,
      runSpacing: 8,
      crossAxisAlignment: WrapCrossAlignment.center,
      alignment: expand ? WrapAlignment.start : WrapAlignment.start,
      children: children,
    );
  }
}

/// Small informational hint row with consistent spacing.
class PageVoiceHint extends StatelessWidget {
  const PageVoiceHint(this.text, {super.key, this.palette});

  final String text;
  final ReaderPalette? palette;

  @override
  Widget build(BuildContext context) {
    final tokens = PageVoiceTokens.of(context);
    return Text(
      text,
      style: PageVoiceType.ui(
        size: PageVoiceType.labelSmall,
        color: palette?.mutedInk ?? tokens.mutedText,
        height: 1.4,
      ),
    );
  }
}
