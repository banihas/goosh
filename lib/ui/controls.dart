import 'package:material_ui/material_ui.dart';

import 'theme.dart';

class PageVoiceSegmentOption<T> {
  const PageVoiceSegmentOption({
    required this.value,
    required this.label,
    this.enabled = true,
    this.semanticLabel,
    this.controlKey,
  });

  final T value;
  final String label;
  final bool enabled;

  /// Optional longer screen-reader label when the visible label is terse
  /// (for example "All" -> "All books").
  final String? semanticLabel;

  /// Optional key for the interactive control, preserving existing test and
  /// automation keys when the default segment-<label> key is unsuitable.
  final Key? controlKey;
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
    final border = palette?.mutedInk ?? theme.colorScheme.outline;
    final focusColor = palette?.accent ?? tokens.accentText;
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
      final segment = MergeSemantics(
        child: Semantics(
          button: true,
          selected: isSelected,
          enabled: option.enabled,
          label: option.semanticLabel ?? option.label,
          onTap: option.enabled ? () => onSelected(option.value) : null,
          child: PageVoiceFocusRing(
            color: focusColor,
            child: Material(
              color: isSelected ? selectedBg : Colors.transparent,
              borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
              child: InkWell(
                key:
                    option.controlKey ??
                    Key(
                      'segment-${option.label.toLowerCase().replaceAll(' ', '-')}',
                    ),
                excludeFromSemantics: true,
                borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
                onTap: option.enabled ? () => onSelected(option.value) : null,
                child: ExcludeSemantics(
                  child: ConstrainedBox(
                    constraints: BoxConstraints(
                      minHeight: minHeight,
                      minWidth: minHeight,
                    ),
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 6,
                      ),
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
                                weight: isSelected
                                    ? FontWeight.w600
                                    : FontWeight.w500,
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

/// Icon action button whose single merged semantics node stays keyboard
/// focusable on Flutter web (Tooltip visual text is excluded from semantics so
/// the label is not announced twice).
class PageVoiceIconButton extends StatelessWidget {
  const PageVoiceIconButton({
    super.key,
    this.buttonKey,
    required this.label,
    required this.onPressed,
    required this.icon,
    this.focusNode,
    this.selected,
    this.enabled,
    this.tooltip,
    this.constraints,
    this.style,
    this.focusRingColor,
    this.focusRingBorderRadius = PageVoiceRadii.sm,
  });

  final Key? buttonKey;
  final String label;
  final VoidCallback? onPressed;
  final Widget icon;
  final FocusNode? focusNode;
  final bool? selected;
  final bool? enabled;
  final String? tooltip;
  final BoxConstraints? constraints;
  final ButtonStyle? style;
  final Color? focusRingColor;
  final double focusRingBorderRadius;

  @override
  Widget build(BuildContext context) {
    Widget child = Tooltip(
      message: tooltip ?? label,
      excludeFromSemantics: true,
      child: IconButton(
        key: buttonKey,
        focusNode: focusNode,
        tooltip: null,
        onPressed: onPressed,
        icon: icon,
        constraints: constraints,
        style: style,
      ),
    );
    if (focusRingColor != null) {
      child = PageVoiceFocusRing(
        color: focusRingColor,
        borderRadius: focusRingBorderRadius,
        child: child,
      );
    }
    return MergeSemantics(
      child: Semantics(
        button: true,
        label: label,
        selected: selected,
        enabled: enabled,
        onTap: onPressed,
        child: child,
      ),
    );
  }
}

/// Paints a high-contrast focus ring around [child] whenever any descendant
/// holds keyboard focus. The ring uses a token color that meets >=3:1 against
/// the surrounding surface (WCAG 2.4.7/1.4.11) without shifting layout.
class PageVoiceFocusRing extends StatefulWidget {
  const PageVoiceFocusRing({
    super.key,
    required this.child,
    this.color,
    this.borderRadius = PageVoiceRadii.sm,
    this.width = 2,
  });

  final Widget child;
  final Color? color;
  final double borderRadius;
  final double width;

  @override
  State<PageVoiceFocusRing> createState() => _PageVoiceFocusRingState();
}

class _PageVoiceFocusRingState extends State<PageVoiceFocusRing> {
  bool _focused = false;

  @override
  Widget build(BuildContext context) {
    final tokens = PageVoiceTokens.of(context);
    final ringColor = widget.color ?? tokens.accentText;
    return Focus(
      canRequestFocus: false,
      skipTraversal: true,
      includeSemantics: false,
      onFocusChange: (focused) {
        if (focused != _focused && mounted) {
          setState(() => _focused = focused);
        }
      },
      child: CustomPaint(
        foregroundPainter: _focused
            ? _FocusRingPainter(
                color: ringColor,
                radius: widget.borderRadius,
                strokeWidth: widget.width,
              )
            : null,
        child: widget.child,
      ),
    );
  }
}

class _FocusRingPainter extends CustomPainter {
  const _FocusRingPainter({
    required this.color,
    required this.radius,
    required this.strokeWidth,
  });

  final Color color;
  final double radius;
  final double strokeWidth;

  @override
  void paint(Canvas canvas, Size size) {
    if (size.width <= 0 || size.height <= 0) return;
    final inset = strokeWidth / 2 + 1;
    final rect = RRect.fromRectAndRadius(
      Rect.fromLTWH(
        inset,
        inset,
        size.width - inset * 2,
        size.height - inset * 2,
      ),
      Radius.circular(radius),
    );
    canvas.drawRRect(
      rect,
      Paint()
        ..color = color
        ..style = PaintingStyle.stroke
        ..strokeWidth = strokeWidth,
    );
  }

  @override
  bool shouldRepaint(covariant _FocusRingPainter oldDelegate) =>
      oldDelegate.color != color ||
      oldDelegate.radius != radius ||
      oldDelegate.strokeWidth != strokeWidth;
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
