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

void main() {
  group('Ink & Chalk brand tokens meet WCAG AA', () {
    test('light chrome pairs', () {
      const t = PageVoiceTokens.light;
      const surface = Color(0xFFF9FAF7);
      const scaffold = PageVoiceBrand.chalk;
      expectContrast(t.ink, scaffold, 4.5, label: 'ink on chalk');
      expectContrast(t.ink, surface, 4.5, label: 'ink on surface');
      expectContrast(
        t.accentText,
        scaffold,
        4.5,
        label: 'accent text on chalk',
      );
      expectContrast(
        t.accentText,
        surface,
        4.5,
        label: 'accent text on surface',
      );
      expectContrast(
        t.accentText,
        t.selectedBackground,
        4.5,
        label: 'accent text on selected tint',
      );
      expectContrast(
        t.accentFill,
        scaffold,
        4.5,
        label: 'accent fill text on chalk',
      );
      expectContrast(
        t.onAccentFill,
        t.accentFill,
        4.5,
        label: 'onPrimary on primary fill',
      );
      expectContrast(
        t.accentBright,
        scaffold,
        3.0,
        label: 'bright vermilion non-text on chalk',
      );
      expectContrast(t.mutedText, scaffold, 4.5, label: 'muted on chalk');
      expectContrast(t.mutedText, surface, 4.5, label: 'muted on surface');
      expectContrast(
        t.mutedText,
        t.selectedBackground,
        4.5,
        label: 'muted on selected tint',
      );
      expectContrast(t.success, scaffold, 4.5, label: 'success on chalk');
      expectContrast(t.success, surface, 4.5, label: 'success on surface');
      expectContrast(
        t.onSuccess,
        t.success,
        4.5,
        label: 'onSuccess on success',
      );
    });

    test('dark chrome pairs', () {
      const t = PageVoiceTokens.dark;
      const scaffold = PageVoiceBrand.night;
      const surface = PageVoiceBrand.ink;
      final high =
          PageVoiceTheme.libraryDark().colorScheme.surfaceContainerHigh;
      expectContrast(t.chalk, scaffold, 4.5, label: 'chalk on night');
      expectContrast(t.chalk, surface, 4.5, label: 'chalk on ink surface');
      expectContrast(t.accentText, scaffold, 4.5, label: 'accent on night');
      expectContrast(
        t.accentText,
        surface,
        4.5,
        label: 'accent on ink surface',
      );
      expectContrast(
        t.accentText,
        t.selectedBackground,
        4.5,
        label: 'accent on selected tint',
      );
      expectContrast(
        t.onAccentFill,
        t.accentFill,
        4.5,
        label: 'onPrimary on primary fill',
      );
      expectContrast(t.mutedText, scaffold, 4.5, label: 'muted on night');
      expectContrast(t.mutedText, surface, 4.5, label: 'muted on ink surface');
      expectContrast(t.mutedText, high, 4.5, label: 'muted on high surface');
      expectContrast(t.success, scaffold, 4.5, label: 'success on night');
      expectContrast(t.success, surface, 4.5, label: 'success on ink surface');
      expectContrast(
        t.onSuccess,
        t.success,
        4.5,
        label: 'onSuccess on success',
      );
    });

    test(
      'non-text component boundaries, tracks and focus indicators meet 3:1',
      () {
        for (final entry in [
          (PageVoiceTheme.libraryLight(), 'light'),
          (PageVoiceTheme.libraryDark(), 'dark'),
        ]) {
          final theme = entry.$1;
          final label = entry.$2;
          final scheme = theme.colorScheme;
          final tokens = theme.extension<PageVoiceTokens>()!;
          final scaffold = theme.scaffoldBackgroundColor;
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
            tokens.selectedBackground,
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
            tokens.accentText,
            scheme.surface,
            3.0,
            label: '$label focus ring on surface',
          );
          expectContrast(
            tokens.accentText,
            tokens.selectedBackground,
            3.0,
            label: '$label focus ring on selected tint',
          );
          expectContrast(
            tokens.onAccentFill,
            tokens.accentFill,
            3.0,
            label: '$label selected switch thumb on track',
          );
        }
      },
    );

    test('resolved theme onPrimary matches token and passes AA', () {
      for (final theme in [
        PageVoiceTheme.libraryLight(),
        PageVoiceTheme.libraryDark(),
      ]) {
        final scheme = theme.colorScheme;
        expectContrast(
          scheme.onPrimary,
          scheme.primary,
          4.5,
          label: 'resolved onPrimary on primary (${scheme.brightness.name})',
        );
        expectContrast(
          scheme.onSurface,
          theme.scaffoldBackgroundColor,
          4.5,
          label: 'onSurface on scaffold (${scheme.brightness.name})',
        );
        expectContrast(
          scheme.onSurfaceVariant,
          scheme.surface,
          4.5,
          label: 'onSurfaceVariant on surface (${scheme.brightness.name})',
        );
        expect(theme.extension<PageVoiceTokens>(), isNotNull);
      }
    });
  });

  group('Reading palettes meet WCAG AA across theme/state pairs', () {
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
          tint(p.accent, p.background, 0.46),
          4.5,
          label: '${kind.label} ink on word narration highlight',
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
          p.ink,
          tint(p.success, p.background, 0.30),
          4.5,
          label: '${kind.label} ink on search highlight',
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
        PageVoiceBookplates.chalk,
        PageVoiceBookplates.ink,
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
      }
      final variants = {
        for (var i = 0; i < 20; i++) PageVoiceBookplates.forBook('book-$i'),
      };
      expect(
        variants,
        hasLength(2),
        reason: 'id seeds select both ink and chalk plates',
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
      for (final theme in [
        PageVoiceTheme.libraryLight(),
        PageVoiceTheme.libraryDark(),
      ]) {
        final tt = theme.textTheme;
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

  testWidgets('resolved onPrimary is actually painted by FilledButton', (
    tester,
  ) async {
    for (final theme in [
      PageVoiceTheme.libraryLight(),
      PageVoiceTheme.libraryDark(),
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
