import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/ui/theme.dart';

double contrastRatio(Color a, Color b) {
  final la = a.computeLuminance();
  final lb = b.computeLuminance();
  final hi = la > lb ? la : lb;
  final lo = la > lb ? lb : la;
  return (hi + 0.05) / (lo + 0.05);
}

Color tint(Color fg, Color bg, double alpha) {
  return Color.alphaBlend(fg.withValues(alpha: alpha), bg);
}

void expectContrast(
  Color foreground,
  Color background,
  double minimum, {
  required String label,
}) {
  final ratio = contrastRatio(foreground, background);
  expect(
    ratio,
    greaterThanOrEqualTo(minimum),
    reason:
        '$label contrast ${ratio.toStringAsFixed(2)}:1 is below '
        '${minimum.toStringAsFixed(1)}:1',
  );
}

class _ThemeCase {
  const _ThemeCase(this.label, this.theme, this.tokens);
  final String label;
  final ThemeData theme;
  final PageVoiceTokens tokens;
}

List<_ThemeCase> get _themeCases => [
  _ThemeCase('Rosé Pine Dawn', PageVoiceTheme.rosePineDawn(), PageVoiceTokens.rosePineDawn),
  _ThemeCase('Rosé Pine', PageVoiceTheme.rosePine(), PageVoiceTokens.rosePine),
  _ThemeCase('Rosé Pine Moon', PageVoiceTheme.rosePineMoon(), PageVoiceTokens.rosePineMoon),
];

void main() {
  group('Rosé Pine brand tokens meet WCAG AA', () {
    test('chrome pairs pass in every theme', () {
      for (final entry in _themeCases) {
        final t = entry.tokens;
        final label = entry.label;
        final scheme = entry.theme.colorScheme;
        final scaffold = entry.theme.scaffoldBackgroundColor;
        final surfaces = <String, Color>{
          'scaffold': scaffold,
          'surface': scheme.surface,
          'selected tint': t.selectedBackground,
          'panel high': scheme.surfaceContainerHigh,
          'panel highest': scheme.surfaceContainerHighest,
        };
        for (final surface in surfaces.entries) {
          expectContrast(
            t.text,
            surface.value,
            4.5,
            label: '$label text on ${surface.key}',
          );
          expectContrast(
            t.mutedText,
            surface.value,
            4.5,
            label: '$label muted on ${surface.key}',
          );
          expectContrast(
            t.accentText,
            surface.value,
            4.5,
            label: '$label accent text on ${surface.key}',
          );
          expectContrast(
            t.danger,
            surface.value,
            4.5,
            label: '$label danger on ${surface.key}',
          );
          expectContrast(
            t.warning,
            surface.value,
            4.5,
            label: '$label warning on ${surface.key}',
          );
          expectContrast(
            t.success,
            surface.value,
            4.5,
            label: '$label success on ${surface.key}',
          );
          expectContrast(
            t.focusRing,
            surface.value,
            3.0,
            label: '$label focus ring on ${surface.key}',
          );
        }
        expectContrast(
          t.onAccentFill,
          t.accentFill,
          4.5,
          label: '$label onAccent on accent fill',
        );
        expectContrast(
          t.onSuccess,
          t.success,
          4.5,
          label: '$label onSuccess on success',
        );
        expectContrast(
          t.accentBright,
          scaffold,
          3.0,
          label: '$label bright accent non-text on scaffold',
        );
        expectContrast(
          t.focusRing,
          scheme.surface,
          3.0,
          label: '$label focus ring on surface',
        );
        expectContrast(
          scheme.outline,
          scheme.surface,
          3.0,
          label: '$label outline on surface',
        );
        expectContrast(
          scheme.outline,
          scaffold,
          3.0,
          label: '$label outline on scaffold',
        );
        expectContrast(
          scheme.outline,
          t.selectedBackground,
          3.0,
          label: '$label outline on selected tint',
        );
        expectContrast(
          scheme.primary,
          scheme.surface,
          3.0,
          label: '$label primary track/thumb on surface',
        );
        expectContrast(
          scheme.onPrimary,
          scheme.primary,
          4.5,
          label: '$label onPrimary on primary',
        );
        expectContrast(
          scheme.onPrimaryContainer,
          scheme.primaryContainer,
          4.5,
          label: '$label onPrimaryContainer on primaryContainer',
        );
        expectContrast(
          scheme.onSecondary,
          scheme.secondary,
          4.5,
          label: '$label onSecondary on secondary',
        );
        expectContrast(
          scheme.onSecondaryContainer,
          scheme.secondaryContainer,
          4.5,
          label: '$label onSecondaryContainer on secondaryContainer',
        );
        expectContrast(
          scheme.onTertiary,
          scheme.tertiary,
          4.5,
          label: '$label onTertiary on tertiary',
        );
        expectContrast(
          scheme.onTertiaryContainer,
          scheme.tertiaryContainer,
          4.5,
          label: '$label onTertiaryContainer on tertiaryContainer',
        );
        expectContrast(
          scheme.onError,
          scheme.error,
          4.5,
          label: '$label onError on error',
        );
        expectContrast(
          scheme.onErrorContainer,
          scheme.errorContainer,
          4.5,
          label: '$label onErrorContainer on errorContainer',
        );
        expectContrast(
          scheme.onSurface,
          scheme.surface,
          4.5,
          label: '$label onSurface on surface',
        );
        expectContrast(
          scheme.onSurfaceVariant,
          scheme.surface,
          4.5,
          label: '$label onSurfaceVariant on surface',
        );
        expectContrast(
          scheme.onInverseSurface,
          scheme.inverseSurface,
          4.5,
          label: '$label onInverseSurface on inverseSurface',
        );
        expectContrast(
          scheme.inversePrimary,
          scheme.inverseSurface,
          4.5,
          label: '$label inversePrimary on inverseSurface',
        );
        for (final container in <String, Color>{
          'lowest': scheme.surfaceContainerLowest,
          'low': scheme.surfaceContainerLow,
          'container': scheme.surfaceContainer,
          'high': scheme.surfaceContainerHigh,
          'highest': scheme.surfaceContainerHighest,
        }.entries) {
          expectContrast(
            scheme.onSurface,
            container.value,
            4.5,
            label: '$label onSurface on surfaceContainer ${container.key}',
          );
          expectContrast(
            scheme.onSurfaceVariant,
            container.value,
            4.5,
            label: '$label onSurfaceVariant on surfaceContainer ${container.key}',
          );
        }
        expect(entry.theme.extension<PageVoiceTokens>(), isNotNull);
      }
    });

    test('resolved FilledButton paints onPrimary on primary', () {
      for (final entry in _themeCases) {
        final resolved = entry.theme.filledButtonTheme.style!;
        final states = <WidgetState>{};
        final background = resolved.backgroundColor!.resolve(states);
        final foreground = resolved.foregroundColor!.resolve(states);
        expect(foreground, entry.theme.colorScheme.onPrimary);
        expect(background, entry.theme.colorScheme.primary);
      }
    });
  });

  group('Rosé Pine reading palettes meet WCAG AA across theme/state pairs', () {
    for (final kind in ReaderThemeKind.values) {
      test('${kind.label} palette', () {
        final p = PageVoiceTheme.readerPalette(kind);
        expectContrast(
          p.ink,
          p.background,
          4.5,
          label: '${kind.label} ink on background',
        );
        expectContrast(
          p.ink,
          p.surface,
          4.5,
          label: '${kind.label} ink on surface',
        );
        expectContrast(
          p.mutedInk,
          p.background,
          4.5,
          label: '${kind.label} muted on background',
        );
        expectContrast(
          p.mutedInk,
          p.surface,
          4.5,
          label: '${kind.label} muted on surface',
        );
        expectContrast(
          p.accent,
          p.background,
          4.5,
          label: '${kind.label} accent on background',
        );
        expectContrast(
          p.accent,
          p.surface,
          4.5,
          label: '${kind.label} accent on surface',
        );
        expectContrast(
          p.accent,
          tint(p.accent, p.background, 0.12),
          4.5,
          label: '${kind.label} active TOC accent on tinted row',
        );
        expectContrast(
          p.accent,
          tint(p.accent, p.surface, 0.12),
          4.5,
          label: '${kind.label} selected accent on tinted surface',
        );
        expectContrast(
          p.onAccent,
          p.accent,
          4.5,
          label: '${kind.label} onAccent on accent',
        );
        expectContrast(
          p.ink,
          Color.alphaBlend(p.highlight, p.background),
          4.5,
          label: '${kind.label} ink on highlight',
        );
        expectContrast(
          p.ink,
          tint(p.accent, p.background, 0.26),
          4.5,
          label: '${kind.label} ink on narration highlight',
        );
        expectContrast(
          p.ink,
          tint(p.accent, p.background, 0.36),
          4.5,
          label: '${kind.label} ink on word narration highlight',
        );
        expectContrast(
          p.ink,
          tint(p.success, p.background, 0.30),
          4.5,
          label: '${kind.label} ink on search highlight',
        );
        expectContrast(
          p.success,
          p.background,
          4.5,
          label: '${kind.label} success on background',
        );
        expectContrast(
          p.onSuccess,
          p.success,
          4.5,
          label: '${kind.label} onSuccess on success',
        );
        expectContrast(
          p.accent,
          p.background,
          3.0,
          label: '${kind.label} accent focus ring on background',
        );
        expectContrast(
          p.mutedInk,
          p.surface,
          3.0,
          label: '${kind.label} muted control track on surface',
        );
      });
    }
  });

  group('Bookplates and type scale', () {
    test('bookplate palettes are deterministic and readable', () {
      expect(
        PageVoiceBookplates.forBook('same-id'),
        PageVoiceBookplates.forBook('same-id'),
      );
      for (final palette in [
        PageVoiceBookplates.dawn,
        PageVoiceBookplates.main,
      ]) {
        expectContrast(
          palette.ink,
          palette.background,
          4.5,
          label: 'bookplate ink',
        );
        expectContrast(
          palette.accent,
          palette.background,
          4.5,
          label: 'bookplate accent',
        );
        expectContrast(
          palette.ribbon,
          palette.background,
          3.0,
          label: 'bookplate ribbon',
        );
      }
      final variants = {
        for (var i = 0; i < 20; i++) PageVoiceBookplates.forBook('book-$i'),
      };
      expect(
        variants,
        hasLength(2),
        reason: 'id seeds select both Rosé Pine Dawn and main plates',
      );
    });

    test('type scale enforces 12 px UI floor and 14 px body floor', () {
      expect(PageVoiceType.scale.length, greaterThanOrEqualTo(6));
      expect(PageVoiceType.scale.every((s) => s >= 12), isTrue);
      expect(PageVoiceType.labelSmall, 12);
      expect(PageVoiceType.label, 13);
      expect(PageVoiceType.body, 14);
      expect(PageVoiceType.bodyLarge, 15);
      expect(PageVoiceType.title, 17);
      expect(PageVoiceType.titleLarge, 20);
      expect(PageVoiceType.headline, 26);
      expect(PageVoiceType.display, 32);
      for (final size in PageVoiceType.scale) {
        expect(size, greaterThanOrEqualTo(PageVoiceType.minUi));
      }
      expect(PageVoiceType.body, greaterThanOrEqualTo(PageVoiceType.minBody));
      expect(
        PageVoiceType.bodyLarge,
        greaterThanOrEqualTo(PageVoiceType.minBody),
      );
    });

    test('theme text theme maps to type roles and minimums', () {
      for (final entry in _themeCases) {
        final tt = entry.theme.textTheme;
        expect(tt.labelSmall!.fontSize, PageVoiceType.labelSmall);
        expect(tt.labelLarge!.fontSize, PageVoiceType.label);
        expect(tt.bodyMedium!.fontSize, PageVoiceType.body);
        expect(tt.bodyLarge!.fontSize, PageVoiceType.bodyLarge);
        expect(tt.titleMedium!.fontSize, PageVoiceType.title);
        expect(tt.titleLarge!.fontSize, PageVoiceType.titleLarge);
        expect(tt.headlineSmall!.fontSize, PageVoiceType.headline);
        expect(tt.displaySmall!.fontSize, PageVoiceType.display);
        expect(tt.labelSmall!.fontFamily, kUiFontFamily);
        expect(tt.titleLarge!.fontFamily, kDisplayFontFamily);
      }
    });
  });

  group('ReaderThemeKind storage migration', () {
    test('migrates legacy Night/Paper/Sepia values to Rosé Pine themes', () {
      expect(ReaderThemeKind.rosePine.storageKey, 'rose-pine');
      expect(ReaderThemeKind.rosePineMoon.storageKey, 'rose-pine-moon');
      expect(ReaderThemeKind.rosePineDawn.storageKey, 'rose-pine-dawn');
      expect(ReaderThemeKind.fromStorage('night'), ReaderThemeKind.rosePine);
      expect(ReaderThemeKind.fromStorage('paper'), ReaderThemeKind.rosePineDawn);
      expect(ReaderThemeKind.fromStorage('sepia'), ReaderThemeKind.rosePineDawn);
      expect(
        ReaderThemeKind.fromStorage('rose-pine-moon'),
        ReaderThemeKind.rosePineMoon,
      );
      expect(ReaderThemeKind.fromStorage('unknown'), isNull);
      expect(ReaderThemeKind.rosePine.usesDarkChrome, isTrue);
      expect(ReaderThemeKind.rosePineMoon.usesDarkChrome, isTrue);
      expect(ReaderThemeKind.rosePineDawn.usesDarkChrome, isFalse);
    });
  });

  testWidgets('resolved onPrimary is actually painted by FilledButton', (
    tester,
  ) async {
    for (final theme in [
      PageVoiceTheme.rosePineDawn(),
      PageVoiceTheme.rosePine(),
      PageVoiceTheme.rosePineMoon(),
    ]) {
      await tester.pumpWidget(
        MaterialApp(
          theme: theme,
          home: Scaffold(
            body: Center(
              child: FilledButton(onPressed: () {}, child: const Text('Open')),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final context = tester.element(find.byType(FilledButton));
      final resolvedStyle = Theme.of(context).filledButtonTheme.style!;
      final background = resolvedStyle.backgroundColor!.resolve({});
      final foreground = resolvedStyle.foregroundColor!.resolve({});
      expect(foreground, theme.colorScheme.onPrimary);
      expect(background, theme.colorScheme.primary);
      expectContrast(
        foreground!,
        background!,
        4.5,
        label: 'FilledButton foreground',
      );
      final inherited = DefaultTextStyle.of(tester.element(find.text('Open')))
          .style
          .color;
      if (inherited != null) {
        expectContrast(
          inherited,
          background,
          4.5,
          label: 'painted button label',
        );
      }
    }
  });
}
