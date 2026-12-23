import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../config/platform_info.dart';

/// Product UI face (bundled Atkinson Hyperlegible, SIL OFL).
const String kUiFontFamily = 'Atkinson Hyperlegible';

/// Product voice for wordmark, page titles, and headings (bundled Literata).
const String kDisplayFontFamily = 'Literata';

/// Code face used by the paginator and code blocks.
const String kCodeFontFamily = 'RobotoMono';

/// Bundled fallback chain for app typography so symbols such as arrows resolve
/// locally instead of requesting remote Noto font subsets.
List<String> pageVoiceFontFallback(String primary) => <String>[
  if (primary != kUiFontFamily) kUiFontFamily,
  if (primary != kDisplayFontFamily) kDisplayFontFamily,
  if (primary != kCodeFontFamily) kCodeFontFamily,
];

/// The three official Rosé Pine themes. The selected theme styles both the
/// reading surface and the app chrome: Rosé Pine and Moon are dark, Dawn light.
enum ReaderThemeKind {
  rosePine('Rosé Pine', 'rose-pine'),
  rosePineMoon('Rosé Pine Moon', 'rose-pine-moon'),
  rosePineDawn('Rosé Pine Dawn', 'rose-pine-dawn');

  const ReaderThemeKind(this.label, this.storageKey);

  final String label;

  /// Canonical persisted/synced spelling shared with the web client.
  final String storageKey;

  bool get usesDarkChrome => this != rosePineDawn;

  /// Accepts current keys (and Flutter enum names) plus legacy Paper, Sepia
  /// and Night values from older settings, backups and synced rows:
  /// night -> Rosé Pine, paper/sepia -> Rosé Pine Dawn.
  static ReaderThemeKind? fromStorage(Object? value) {
    if (value is! String) return null;
    switch (value.trim()) {
      case 'rose-pine':
      case 'rosePine':
        return rosePine;
      case 'rose-pine-moon':
      case 'rosePineMoon':
        return rosePineMoon;
      case 'rose-pine-dawn':
      case 'rosePineDawn':
        return rosePineDawn;
      case 'night':
        return rosePine;
      case 'paper':
      case 'sepia':
        return rosePineDawn;
      default:
        return null;
    }
  }
}

/// Reading surfaces. Every text/background pair is WCAG AA (4.5:1 normal,
/// 3:1 large) and the palette follows the selected Rosé Pine theme.
@immutable
class ReaderPalette {
  const ReaderPalette({
    required this.background,
    required this.ink,
    required this.surface,
    required this.divider,
    required this.accent,
    required this.onAccent,
    required this.mutedInk,
    required this.highlight,
    required this.success,
    required this.onSuccess,
  });

  final Color background;
  final Color ink;
  final Color surface;
  final Color divider;

  /// Contrast-safe accent for text, active rows, and controls (>=4.5:1 on
  /// background, surface, and accent-tinted selected rows).
  final Color accent;

  /// Foreground on a filled [accent] surface.
  final Color onAccent;
  final Color mutedInk;
  final Color highlight;

  /// Offline/success signal (contrast-safe on background and surface).
  final Color success;
  final Color onSuccess;
}

/// Deterministic typographic bookplate palette (Rosé Pine Main or Dawn seeded
/// by book id). Both variants are readable in light and dark app themes.
@immutable
class PageVoiceBookplatePalette {
  const PageVoiceBookplatePalette({
    required this.background,
    required this.ink,
    required this.accent,
    required this.ribbon,
  });

  final Color background;
  final Color ink;
  final Color accent;
  final Color ribbon;
}

class PageVoiceBookplates {
  const PageVoiceBookplates._();

  static const dawn = PageVoiceBookplatePalette(
    background: PageVoiceBrand.dawnBase,
    ink: PageVoiceBrand.dawnText,
    accent: PageVoiceBrand.dawnPine,
    ribbon: PageVoiceBrand.dawnLove,
  );

  static const main = PageVoiceBookplatePalette(
    background: PageVoiceBrand.surface,
    ink: PageVoiceBrand.text,
    accent: PageVoiceBrand.rose,
    ribbon: PageVoiceBrand.love,
  );

  /// Stable FNV-1a 32-bit seed from the book id.
  static int seedFor(String id) {
    var hash = 0x811c9dc5;
    for (final unit in id.codeUnits) {
      hash ^= unit;
      hash = (hash * 0x01000193) & 0xFFFFFFFF;
    }
    return hash;
  }

  static PageVoiceBookplatePalette forBook(String id) {
    return seedFor(id).isEven ? dawn : main;
  }
}

/// Official Rosé Pine palette constants. Widgets use semantic
/// [PageVoiceTokens] or [ReaderPalette] instead of referencing these directly.
class PageVoiceBrand {
  const PageVoiceBrand._();

  // Rosé Pine (main)
  static const Color base = Color(0xFF191724);
  static const Color surface = Color(0xFF1F1D2E);
  static const Color overlay = Color(0xFF26233A);
  static const Color muted = Color(0xFF6E6A86);
  static const Color subtle = Color(0xFF908CAA);
  static const Color text = Color(0xFFE0DEF4);
  static const Color love = Color(0xFFEB6F92);
  static const Color gold = Color(0xFFF6C177);
  static const Color rose = Color(0xFFEBBCBA);
  static const Color pine = Color(0xFF31748F);
  static const Color foam = Color(0xFF9CCFD8);
  static const Color iris = Color(0xFFC4A7E7);
  static const Color highlightLow = Color(0xFF21202E);
  static const Color highlightMed = Color(0xFF403D52);
  static const Color highlightHigh = Color(0xFF524F67);

  // Rosé Pine Dawn
  static const Color dawnBase = Color(0xFFFAF4ED);
  static const Color dawnSurface = Color(0xFFFFFAF3);
  static const Color dawnOverlay = Color(0xFFF2E9E1);
  static const Color dawnMuted = Color(0xFF9893A5);
  static const Color dawnSubtle = Color(0xFF797593);
  static const Color dawnText = Color(0xFF464261);
  static const Color dawnLove = Color(0xFFB4637A);
  static const Color dawnGold = Color(0xFFEA9D34);
  static const Color dawnRose = Color(0xFFD7827E);
  static const Color dawnPine = Color(0xFF286983);
  static const Color dawnFoam = Color(0xFF56949F);
  static const Color dawnIris = Color(0xFF907AA9);
  static const Color dawnHighlightLow = Color(0xFFF4EDE8);
  static const Color dawnHighlightMed = Color(0xFFDFDAD9);
  static const Color dawnHighlightHigh = Color(0xFFCECACD);
}

/// Semantic Rosé Pine tokens attached to every app [ThemeData]. Reading
/// widgets use [ReaderPalette] instead; everything else uses these.
@immutable
class PageVoiceTokens extends ThemeExtension<PageVoiceTokens> {
  const PageVoiceTokens({
    required this.brightness,
    required this.text,
    required this.accentText,
    required this.accentFill,
    required this.onAccentFill,
    required this.accentBright,
    required this.mutedText,
    required this.hairline,
    required this.spine,
    required this.selectedBackground,
    required this.success,
    required this.onSuccess,
    required this.warning,
    required this.danger,
    required this.info,
    required this.focusRing,
    required this.scrim,
  });

  final Brightness brightness;
  final Color text;

  /// Text/icon accent for actions and selected states (>=4.5:1 on surfaces and
  /// selected tints).
  final Color accentText;

  /// Filled accent background (buttons, switches).
  final Color accentFill;
  final Color onAccentFill;

  /// Strong accent reserved for large/bold text and non-text fills only.
  final Color accentBright;
  final Color mutedText;
  final Color hairline;

  /// Opaque sidebar "spine" rail.
  final Color spine;
  final Color selectedBackground;
  final Color success;
  final Color onSuccess;
  final Color warning;
  final Color danger;
  final Color info;
  final Color focusRing;
  final Color scrim;

  static const rosePineDawn = PageVoiceTokens(
    brightness: Brightness.light,
    text: Color(0xFF464261),
    accentText: Color(0xFF79586B),
    accentFill: Color(0xFF79586B),
    onAccentFill: Color(0xFFFFFAF3),
    accentBright: Color(0xFFB4637A),
    mutedText: Color(0xFF6F6189),
    hairline: Color(0xFFDFDAD9),
    spine: Color(0xFFFFFAF3),
    selectedBackground: Color(0xFFF2E9E1),
    success: Color(0xFF286983),
    onSuccess: Color(0xFFFFFAF3),
    warning: Color(0xFF775D53),
    danger: Color(0xFF78516C),
    info: Color(0xFF286983),
    focusRing: Color(0xFF6F6189),
    scrim: Color(0x61464261),
  );

  static const rosePine = PageVoiceTokens(
    brightness: Brightness.dark,
    text: Color(0xFFE0DEF4),
    accentText: Color(0xFFEBBCBA),
    accentFill: Color(0xFFEBBCBA),
    onAccentFill: Color(0xFF191724),
    accentBright: Color(0xFFEBBCBA),
    mutedText: Color(0xFFB8B5CD),
    hairline: Color(0xFF403D52),
    spine: Color(0xFF1F1D2E),
    selectedBackground: Color(0xFF302D45),
    success: Color(0xFF9CCFD8),
    onSuccess: Color(0xFF191724),
    warning: Color(0xFFF6C177),
    danger: Color(0xFFEB6F92),
    info: Color(0xFF9CCFD8),
    focusRing: Color(0xFFC4A7E7),
    scrim: Color(0xB8191724),
  );

  static const rosePineMoon = PageVoiceTokens(
    brightness: Brightness.dark,
    text: Color(0xFFE0DEF4),
    accentText: Color(0xFFEA9A97),
    accentFill: Color(0xFFEA9A97),
    onAccentFill: Color(0xFF232136),
    accentBright: Color(0xFFEA9A97),
    mutedText: Color(0xFFB8B5CD),
    hairline: Color(0xFF44415A),
    spine: Color(0xFF2A273F),
    selectedBackground: Color(0xFF3A3751),
    success: Color(0xFF9CCFD8),
    onSuccess: Color(0xFF232136),
    warning: Color(0xFFF6C177),
    danger: Color(0xFFF091AD),
    info: Color(0xFF9CCFD8),
    focusRing: Color(0xFFC4A7E7),
    scrim: Color(0xB8232136),
  );

  static PageVoiceTokens of(BuildContext context) {
    final theme = Theme.of(context);
    return theme.extension<PageVoiceTokens>() ??
        (theme.brightness == Brightness.dark ? rosePine : rosePineDawn);
  }

  @override
  PageVoiceTokens copyWith({
    Brightness? brightness,
    Color? text,
    Color? accentText,
    Color? accentFill,
    Color? onAccentFill,
    Color? accentBright,
    Color? mutedText,
    Color? hairline,
    Color? spine,
    Color? selectedBackground,
    Color? success,
    Color? onSuccess,
    Color? warning,
    Color? danger,
    Color? info,
    Color? focusRing,
    Color? scrim,
  }) {
    return PageVoiceTokens(
      brightness: brightness ?? this.brightness,
      text: text ?? this.text,
      accentText: accentText ?? this.accentText,
      accentFill: accentFill ?? this.accentFill,
      onAccentFill: onAccentFill ?? this.onAccentFill,
      accentBright: accentBright ?? this.accentBright,
      mutedText: mutedText ?? this.mutedText,
      hairline: hairline ?? this.hairline,
      spine: spine ?? this.spine,
      selectedBackground: selectedBackground ?? this.selectedBackground,
      success: success ?? this.success,
      onSuccess: onSuccess ?? this.onSuccess,
      warning: warning ?? this.warning,
      danger: danger ?? this.danger,
      info: info ?? this.info,
      focusRing: focusRing ?? this.focusRing,
      scrim: scrim ?? this.scrim,
    );
  }

  @override
  PageVoiceTokens lerp(PageVoiceTokens? other, double t) {
    if (other == null) return this;
    return PageVoiceTokens(
      brightness: t < 0.5 ? brightness : other.brightness,
      text: Color.lerp(text, other.text, t)!,
      accentText: Color.lerp(accentText, other.accentText, t)!,
      accentFill: Color.lerp(accentFill, other.accentFill, t)!,
      onAccentFill: Color.lerp(onAccentFill, other.onAccentFill, t)!,
      accentBright: Color.lerp(accentBright, other.accentBright, t)!,
      mutedText: Color.lerp(mutedText, other.mutedText, t)!,
      hairline: Color.lerp(hairline, other.hairline, t)!,
      spine: Color.lerp(spine, other.spine, t)!,
      selectedBackground: Color.lerp(
        selectedBackground,
        other.selectedBackground,
        t,
      )!,
      success: Color.lerp(success, other.success, t)!,
      onSuccess: Color.lerp(onSuccess, other.onSuccess, t)!,
      warning: Color.lerp(warning, other.warning, t)!,
      danger: Color.lerp(danger, other.danger, t)!,
      info: Color.lerp(info, other.info, t)!,
      focusRing: Color.lerp(focusRing, other.focusRing, t)!,
      scrim: Color.lerp(scrim, other.scrim, t)!,
    );
  }
}

/// Margin type roles. UI minimum is 12 px; body roles are 14/15 px.
class PageVoiceType {
  const PageVoiceType._();

  static const double labelSmall = 12;
  static const double label = 13;
  static const double body = 14;
  static const double bodyLarge = 15;
  static const double title = 17;
  static const double titleLarge = 20;
  static const double headline = 26;
  static const double display = 32;

  static const double minUi = labelSmall;
  static const double minBody = body;
  static const List<double> scale = [
    labelSmall,
    label,
    body,
    bodyLarge,
    title,
    titleLarge,
    headline,
    display,
  ];

  static TextStyle ui({
    double size = body,
    FontWeight weight = FontWeight.w400,
    Color? color,
    double? height,
    double? letterSpacing,
  }) {
    return TextStyle(
      fontFamily: kUiFontFamily,
      fontFamilyFallback: const [kDisplayFontFamily, kCodeFontFamily],
      fontSize: size,
      fontWeight: weight,
      color: color,
      height: height,
      letterSpacing: letterSpacing,
    );
  }

  static TextStyle displayStyle({
    double size = title,
    FontWeight weight = FontWeight.w600,
    Color? color,
    double? height,
    double? letterSpacing,
  }) {
    return TextStyle(
      fontFamily: kDisplayFontFamily,
      fontFamilyFallback: const [kUiFontFamily, kCodeFontFamily],
      fontSize: size,
      fontWeight: weight,
      color: color,
      height: height,
      letterSpacing: letterSpacing,
    );
  }

  static TextStyle code({double size = body, Color? color, double? height}) {
    return TextStyle(
      fontFamily: kCodeFontFamily,
      fontFamilyFallback: const [kUiFontFamily, kDisplayFontFamily],
      fontSize: size,
      color: color,
      height: height,
    );
  }
}

/// 4/8-based spacing scale.
class PageVoiceSpace {
  const PageVoiceSpace._();

  static const double xxs = 2;
  static const double xs = 4;
  static const double sm = 8;
  static const double md = 12;
  static const double lg = 16;
  static const double xl = 24;
  static const double xxl = 32;
}

/// Corner radii.
class PageVoiceRadii {
  const PageVoiceRadii._();

  static const double sm = 8;
  static const double md = 12;
  static const double lg = 16;
  static const double pill = 999;
}

/// Motion tokens. All durations resolve to zero under Reduce Motion /
/// `MediaQuery.disableAnimations`.
class PageVoiceMotion {
  const PageVoiceMotion._();

  /// "Page settle": overlays and cards fade and rise 2 px.
  static const Duration pageSettle = Duration(milliseconds: 140);

  /// Sentence / voice-source change crossfade.
  static const Duration ribbonCrossfade = Duration(milliseconds: 160);

  static bool reduced(BuildContext context) {
    return MediaQuery.maybeDisableAnimationsOf(context) ?? false;
  }

  static Duration resolve(BuildContext context, Duration duration) {
    return reduced(context) ? Duration.zero : duration;
  }

  /// Dialog routes resolve to an instant cut under Reduce Motion.
  static AnimationStyle? dialogAnimationStyle(BuildContext context) {
    return reduced(context) ? AnimationStyle.noAnimation : null;
  }
}

/// Minimum pointer targets: 48 dp Android, 44 pt web pointer.
class PageVoiceTargets {
  const PageVoiceTargets._();

  static const double spacing = 8;

  static double min(BuildContext context) => isWebTarget ? 44 : 48;

  static BoxConstraints minBox(BuildContext context) {
    final size = min(context);
    return BoxConstraints(minWidth: size, minHeight: size);
  }
}

class PageVoiceTheme {
  const PageVoiceTheme._();

  static const readerRosePine = ReaderPalette(
    background: Color(0xFF191724),
    ink: Color(0xFFE0DEF4),
    surface: Color(0xFF1F1D2E),
    divider: Color(0xFF403D52),
    accent: Color(0xFFEBBCBA),
    onAccent: Color(0xFF191724),
    mutedInk: Color(0xFF908CAA),
    highlight: Color(0x61F6C177),
    success: Color(0xFF9CCFD8),
    onSuccess: Color(0xFF191724),
  );

  static const readerRosePineMoon = ReaderPalette(
    background: Color(0xFF232136),
    ink: Color(0xFFE0DEF4),
    surface: Color(0xFF2A273F),
    divider: Color(0xFF44415A),
    accent: Color(0xFFEA9A97),
    onAccent: Color(0xFF232136),
    mutedInk: Color(0xFFB8B5CD),
    highlight: Color(0x61F6C177),
    success: Color(0xFF9CCFD8),
    onSuccess: Color(0xFF232136),
  );

  static const readerRosePineDawn = ReaderPalette(
    background: Color(0xFFFAF4ED),
    ink: Color(0xFF464261),
    surface: Color(0xFFFFFAF3),
    divider: Color(0xFFDFDAD9),
    accent: Color(0xFF286983),
    onAccent: Color(0xFFFFFAF3),
    mutedInk: Color(0xFF6F6189),
    highlight: Color(0x61F6C177),
    success: Color(0xFF286983),
    onSuccess: Color(0xFFFFFAF3),
  );

  /// Tonal action style (soft accent-tinted fill). Material's
  /// `FilledButton.tonal` inherits [FilledButtonThemeData], which maps to the
  /// solid primary fill; call sites pass this style so secondary actions read
  /// as tonal instead of duplicating the primary CTA.
  static ButtonStyle tonalButtonStyle(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final tokens =
        theme.extension<PageVoiceTokens>() ??
        (theme.brightness == Brightness.dark
            ? PageVoiceTokens.rosePine
            : PageVoiceTokens.rosePineDawn);
    final minTarget = isWebTarget ? 44.0 : 48.0;
    final base = FilledButton.styleFrom(
      backgroundColor: scheme.primaryContainer,
      foregroundColor: scheme.onPrimaryContainer,
      minimumSize: Size(64, minTarget),
      tapTargetSize: MaterialTapTargetSize.padded,
      textStyle: PageVoiceType.ui(
        size: PageVoiceType.body,
        weight: FontWeight.w600,
      ),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(PageVoiceRadii.md),
      ),
      padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
    );
    return base.copyWith(
      backgroundColor: WidgetStateProperty.resolveWith((states) {
        if (states.contains(WidgetState.disabled)) {
          return scheme.onSurface.withValues(alpha: 0.08);
        }
        return scheme.primaryContainer;
      }),
      foregroundColor: WidgetStateProperty.resolveWith((states) {
        if (states.contains(WidgetState.disabled)) {
          return tokens.mutedText.withValues(alpha: 0.78);
        }
        return scheme.onPrimaryContainer;
      }),
      side: WidgetStateProperty.resolveWith((states) {
        if (states.contains(WidgetState.focused)) {
          return BorderSide(color: tokens.focusRing, width: 2);
        }
        return BorderSide.none;
      }),
    );
  }

  /// System bar style matching a reading palette so status/navigation icons
  /// keep contrast when the reader theme differs from the app chrome theme.
  static SystemUiOverlayStyle readerSystemOverlayStyle(ReaderPalette palette) {
    final dark =
        ThemeData.estimateBrightnessForColor(palette.background) ==
        Brightness.dark;
    return SystemUiOverlayStyle(
      statusBarColor: Colors.transparent,
      statusBarIconBrightness: dark ? Brightness.light : Brightness.dark,
      statusBarBrightness: dark ? Brightness.dark : Brightness.light,
      systemNavigationBarColor: palette.background,
      systemNavigationBarIconBrightness: dark
          ? Brightness.light
          : Brightness.dark,
      systemNavigationBarDividerColor: Colors.transparent,
      systemStatusBarContrastEnforced: false,
      systemNavigationBarContrastEnforced: false,
    );
  }

  static ReaderPalette readerPalette(ReaderThemeKind kind) {
    switch (kind) {
      case ReaderThemeKind.rosePine:
        return readerRosePine;
      case ReaderThemeKind.rosePineMoon:
        return readerRosePineMoon;
      case ReaderThemeKind.rosePineDawn:
        return readerRosePineDawn;
    }
  }

  static ThemeData rosePineDawn() {
    final scheme = const ColorScheme(
      brightness: Brightness.light,
      primary: Color(0xFF79586B),
      onPrimary: Color(0xFFFFFAF3),
      primaryContainer: Color(0xFFF2E9E1),
      onPrimaryContainer: Color(0xFF464261),
      secondary: Color(0xFF286983),
      onSecondary: Color(0xFFFFFAF3),
      secondaryContainer: Color(0xFFD4E5E4),
      onSecondaryContainer: Color(0xFF1E4B5F),
      tertiary: Color(0xFF6F6189),
      onTertiary: Color(0xFFFFFAF3),
      tertiaryContainer: Color(0xFFE9E0EE),
      onTertiaryContainer: Color(0xFF4A4064),
      error: Color(0xFF78516C),
      onError: Color(0xFFFFFAF3),
      errorContainer: Color(0xFFE9DFDD),
      onErrorContainer: Color(0xFF5A3348),
      surface: Color(0xFFFFFAF3),
      onSurface: Color(0xFF464261),
      onSurfaceVariant: Color(0xFF6F6189),
      surfaceContainerLowest: Color(0xFFFFFAF3),
      surfaceContainerLow: Color(0xFFF4EDE8),
      surfaceContainer: Color(0xFFF2E9E1),
      surfaceContainerHigh: Color(0xFFF2E9E1),
      surfaceContainerHighest: Color(0xFFEFE6DE),
      outline: Color(0xFF797593),
      outlineVariant: Color(0xFFDFDAD9),
      inverseSurface: Color(0xFF464261),
      onInverseSurface: Color(0xFFFFFAF3),
      inversePrimary: Color(0xFFEBBCBA),
      scrim: Color(0xFF464261),
      shadow: Color(0xFF464261),
      surfaceTint: Colors.transparent,
    );
    return _base(
      scheme: scheme,
      scaffoldBackground: PageVoiceBrand.dawnBase,
      divider: const Color(0xFFDFDAD9),
      tokens: PageVoiceTokens.rosePineDawn,
    );
  }

  static ThemeData rosePine() {
    final scheme = const ColorScheme(
      brightness: Brightness.dark,
      primary: Color(0xFFEBBCBA),
      onPrimary: Color(0xFF191724),
      primaryContainer: Color(0xFF403D52),
      onPrimaryContainer: Color(0xFFE0DEF4),
      secondary: Color(0xFF9CCFD8),
      onSecondary: Color(0xFF191724),
      secondaryContainer: Color(0xFF2A3B44),
      onSecondaryContainer: Color(0xFFD6EEF2),
      tertiary: Color(0xFFC4A7E7),
      onTertiary: Color(0xFF191724),
      tertiaryContainer: Color(0xFF3A3352),
      onTertiaryContainer: Color(0xFFE8DFF8),
      error: Color(0xFFEB6F92),
      onError: Color(0xFF191724),
      errorContainer: Color(0xFF3B2536),
      onErrorContainer: Color(0xFFF7D7E0),
      surface: Color(0xFF1F1D2E),
      onSurface: Color(0xFFE0DEF4),
      onSurfaceVariant: Color(0xFFB8B5CD),
      surfaceContainerLowest: Color(0xFF191724),
      surfaceContainerLow: Color(0xFF1F1D2E),
      surfaceContainer: Color(0xFF26233A),
      surfaceContainerHigh: Color(0xFF2C2940),
      surfaceContainerHighest: Color(0xFF302D45),
      outline: Color(0xFF908CAA),
      outlineVariant: Color(0xFF403D52),
      inverseSurface: Color(0xFFE0DEF4),
      onInverseSurface: Color(0xFF191724),
      inversePrimary: Color(0xFF78516C),
      scrim: Color(0xFF000000),
      shadow: Color(0xFF000000),
      surfaceTint: Colors.transparent,
    );
    return _base(
      scheme: scheme,
      scaffoldBackground: PageVoiceBrand.base,
      divider: const Color(0xFF403D52),
      tokens: PageVoiceTokens.rosePine,
    );
  }

  static ThemeData rosePineMoon() {
    final scheme = const ColorScheme(
      brightness: Brightness.dark,
      primary: Color(0xFFEA9A97),
      onPrimary: Color(0xFF232136),
      primaryContainer: Color(0xFF44415A),
      onPrimaryContainer: Color(0xFFE0DEF4),
      secondary: Color(0xFF9CCFD8),
      onSecondary: Color(0xFF232136),
      secondaryContainer: Color(0xFF2D4048),
      onSecondaryContainer: Color(0xFFD8EEF2),
      tertiary: Color(0xFFC4A7E7),
      onTertiary: Color(0xFF232136),
      tertiaryContainer: Color(0xFF3E3755),
      onTertiaryContainer: Color(0xFFE9E1F8),
      error: Color(0xFFF091AD),
      onError: Color(0xFF232136),
      errorContainer: Color(0xFF3B2A41),
      onErrorContainer: Color(0xFFF5D8E2),
      surface: Color(0xFF2A273F),
      onSurface: Color(0xFFE0DEF4),
      onSurfaceVariant: Color(0xFFB8B5CD),
      surfaceContainerLowest: Color(0xFF232136),
      surfaceContainerLow: Color(0xFF2A273F),
      surfaceContainer: Color(0xFF393552),
      surfaceContainerHigh: Color(0xFF35324C),
      surfaceContainerHighest: Color(0xFF3A3751),
      outline: Color(0xFF908CAA),
      outlineVariant: Color(0xFF44415A),
      inverseSurface: Color(0xFFE0DEF4),
      onInverseSurface: Color(0xFF232136),
      inversePrimary: Color(0xFF78516C),
      scrim: Color(0xFF000000),
      shadow: Color(0xFF000000),
      surfaceTint: Colors.transparent,
    );
    return _base(
      scheme: scheme,
      scaffoldBackground: PageVoiceBrand.base,
      divider: const Color(0xFF44415A),
      tokens: PageVoiceTokens.rosePineMoon,
    );
  }

  static ThemeData _base({
    required ColorScheme scheme,
    required Color scaffoldBackground,
    required Color divider,
    required PageVoiceTokens tokens,
  }) {
    final minTarget = isWebTarget ? 44.0 : 48.0;
    final textTheme = TextTheme(
      displayLarge: PageVoiceType.displayStyle(
        size: PageVoiceType.display,
        color: scheme.onSurface,
        height: 1.15,
      ),
      displayMedium: PageVoiceType.displayStyle(
        size: PageVoiceType.headline,
        color: scheme.onSurface,
        height: 1.2,
      ),
      displaySmall: PageVoiceType.displayStyle(
        size: PageVoiceType.display,
        color: scheme.onSurface,
        height: 1.15,
      ),
      headlineLarge: PageVoiceType.displayStyle(
        size: PageVoiceType.display,
        color: scheme.onSurface,
        height: 1.15,
      ),
      headlineMedium: PageVoiceType.displayStyle(
        size: PageVoiceType.display,
        color: scheme.onSurface,
        height: 1.15,
      ),
      headlineSmall: PageVoiceType.displayStyle(
        size: PageVoiceType.headline,
        color: scheme.onSurface,
        height: 1.2,
      ),
      titleLarge: PageVoiceType.displayStyle(
        size: PageVoiceType.titleLarge,
        color: scheme.onSurface,
        height: 1.2,
      ),
      titleMedium: PageVoiceType.displayStyle(
        size: PageVoiceType.title,
        color: scheme.onSurface,
        height: 1.25,
      ),
      titleSmall: PageVoiceType.ui(
        size: PageVoiceType.title,
        weight: FontWeight.w600,
        color: scheme.onSurface,
        height: 1.25,
      ),
      bodyLarge: PageVoiceType.ui(
        size: PageVoiceType.bodyLarge,
        color: scheme.onSurface,
        height: 1.45,
      ),
      bodyMedium: PageVoiceType.ui(
        size: PageVoiceType.body,
        color: scheme.onSurface,
        height: 1.45,
      ),
      bodySmall: PageVoiceType.ui(
        size: PageVoiceType.body,
        color: scheme.onSurfaceVariant,
        height: 1.4,
      ),
      labelLarge: PageVoiceType.ui(
        size: PageVoiceType.label,
        weight: FontWeight.w600,
        color: scheme.onSurface,
      ),
      labelMedium: PageVoiceType.ui(
        size: PageVoiceType.label,
        weight: FontWeight.w500,
        color: scheme.onSurface,
      ),
      labelSmall: PageVoiceType.ui(
        size: PageVoiceType.labelSmall,
        weight: FontWeight.w500,
        color: scheme.onSurfaceVariant,
      ),
    );
    final theme = ThemeData(
      colorScheme: scheme,
      brightness: scheme.brightness,
      useMaterial3: true,
      fontFamily: kUiFontFamily,
      scaffoldBackgroundColor: scaffoldBackground,
      dividerColor: divider,
      visualDensity: VisualDensity.standard,
      materialTapTargetSize: MaterialTapTargetSize.padded,
      focusColor: tokens.focusRing.withValues(alpha: 0.18),
      hoverColor: scheme.primary.withValues(alpha: 0.08),
      extensions: [tokens],
    );
    return theme.copyWith(
      textTheme: textTheme,
      primaryTextTheme: textTheme.apply(
        fontFamily: kUiFontFamily,
        bodyColor: scheme.onPrimary,
        displayColor: scheme.onPrimary,
      ),
      appBarTheme: AppBarTheme(
        backgroundColor: scaffoldBackground,
        foregroundColor: scheme.onSurface,
        elevation: 0,
        scrolledUnderElevation: 0,
        centerTitle: false,
        titleTextStyle: textTheme.titleLarge,
      ),
      dividerTheme: DividerThemeData(color: divider, thickness: 1, space: 1),
      navigationRailTheme: NavigationRailThemeData(
        backgroundColor: tokens.spine,
        indicatorColor: tokens.selectedBackground,
        selectedIconTheme: IconThemeData(color: tokens.accentText),
        unselectedIconTheme: IconThemeData(color: tokens.mutedText),
        selectedLabelTextStyle: PageVoiceType.ui(
          size: PageVoiceType.label,
          weight: FontWeight.w600,
          color: tokens.accentText,
        ),
        unselectedLabelTextStyle: PageVoiceType.ui(
          size: PageVoiceType.label,
          weight: FontWeight.w500,
          color: tokens.mutedText,
        ),
      ),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: scheme.surface,
        indicatorColor: tokens.selectedBackground,
        height: 72,
        iconTheme: WidgetStateProperty.resolveWith((states) {
          return IconThemeData(
            color: states.contains(WidgetState.selected)
                ? tokens.accentText
                : tokens.mutedText,
          );
        }),
        labelTextStyle: WidgetStateProperty.resolveWith((states) {
          final selected = states.contains(WidgetState.selected);
          return PageVoiceType.ui(
            size: PageVoiceType.label,
            weight: selected ? FontWeight.w600 : FontWeight.w500,
            color: selected ? tokens.accentText : tokens.mutedText,
          );
        }),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: scheme.surface,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(PageVoiceRadii.lg),
        ),
        titleTextStyle: PageVoiceType.displayStyle(
          size: PageVoiceType.titleLarge,
          color: scheme.onSurface,
        ),
        contentTextStyle: PageVoiceType.ui(
          size: PageVoiceType.body,
          color: scheme.onSurface,
          height: 1.45,
        ),
      ),
      cardTheme: CardThemeData(
        color: scheme.surface,
        elevation: 0,
        shadowColor: Colors.transparent,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(PageVoiceRadii.md),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(PageVoiceRadii.md),
          borderSide: BorderSide(color: scheme.outline),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(PageVoiceRadii.md),
          borderSide: BorderSide(color: scheme.outline),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(PageVoiceRadii.md),
          borderSide: BorderSide(color: tokens.focusRing, width: 2),
        ),
        labelStyle: PageVoiceType.ui(
          size: PageVoiceType.label,
          color: scheme.onSurfaceVariant,
        ),
        hintStyle: PageVoiceType.ui(
          size: PageVoiceType.label,
          color: scheme.onSurfaceVariant,
        ),
        helperStyle: PageVoiceType.ui(
          size: PageVoiceType.labelSmall,
          color: scheme.onSurfaceVariant,
        ),
        errorStyle: PageVoiceType.ui(
          size: PageVoiceType.labelSmall,
          color: scheme.error,
        ),
      ),
      snackBarTheme: SnackBarThemeData(
        behavior: SnackBarBehavior.floating,
        backgroundColor: scheme.inverseSurface,
        contentTextStyle: PageVoiceType.ui(
          size: PageVoiceType.body,
          color: scheme.onInverseSurface,
        ),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(PageVoiceRadii.md),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style:
            FilledButton.styleFrom(
              backgroundColor: scheme.primary,
              foregroundColor: scheme.onPrimary,
              minimumSize: Size(64, minTarget),
              tapTargetSize: MaterialTapTargetSize.padded,
              textStyle: PageVoiceType.ui(
                size: PageVoiceType.body,
                weight: FontWeight.w600,
              ),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(PageVoiceRadii.md),
              ),
              padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
            ).copyWith(
              backgroundColor: WidgetStateProperty.resolveWith((states) {
                if (states.contains(WidgetState.disabled)) {
                  return scheme.onSurface.withValues(alpha: 0.08);
                }
                return scheme.primary;
              }),
              foregroundColor: WidgetStateProperty.resolveWith((states) {
                if (states.contains(WidgetState.disabled)) {
                  return tokens.mutedText.withValues(alpha: 0.78);
                }
                return scheme.onPrimary;
              }),
              side: WidgetStateProperty.resolveWith((states) {
                if (states.contains(WidgetState.focused)) {
                  return BorderSide(color: scheme.onPrimary, width: 2);
                }
                return BorderSide.none;
              }),
            ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style:
            OutlinedButton.styleFrom(
              foregroundColor: scheme.onSurface,
              minimumSize: Size(64, minTarget),
              tapTargetSize: MaterialTapTargetSize.padded,
              textStyle: PageVoiceType.ui(
                size: PageVoiceType.body,
                weight: FontWeight.w600,
              ),
              side: BorderSide(color: scheme.outline),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(PageVoiceRadii.md),
              ),
              padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
            ).copyWith(
              foregroundColor: WidgetStateProperty.resolveWith((states) {
                if (states.contains(WidgetState.disabled)) {
                  return tokens.mutedText.withValues(alpha: 0.78);
                }
                return scheme.onSurface;
              }),
              side: WidgetStateProperty.resolveWith((states) {
                if (states.contains(WidgetState.focused)) {
                  return BorderSide(color: tokens.focusRing, width: 2);
                }
                return BorderSide(color: scheme.outline);
              }),
            ),
      ),
      textButtonTheme: TextButtonThemeData(
        style:
            TextButton.styleFrom(
              foregroundColor: tokens.accentText,
              minimumSize: Size(48, minTarget),
              tapTargetSize: MaterialTapTargetSize.padded,
              textStyle: PageVoiceType.ui(
                size: PageVoiceType.body,
                weight: FontWeight.w600,
              ),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
              ),
            ).copyWith(
              foregroundColor: WidgetStateProperty.resolveWith((states) {
                if (states.contains(WidgetState.disabled)) {
                  return tokens.mutedText.withValues(alpha: 0.78);
                }
                return tokens.accentText;
              }),
              side: WidgetStateProperty.resolveWith((states) {
                if (states.contains(WidgetState.focused)) {
                  return BorderSide(color: tokens.focusRing, width: 2);
                }
                return BorderSide.none;
              }),
            ),
      ),
      iconButtonTheme: IconButtonThemeData(
        style:
            IconButton.styleFrom(
              minimumSize: Size(minTarget, minTarget),
              tapTargetSize: MaterialTapTargetSize.padded,
              foregroundColor: scheme.onSurface,
            ).copyWith(
              side: WidgetStateProperty.resolveWith((states) {
                if (states.contains(WidgetState.focused)) {
                  return BorderSide(color: tokens.focusRing, width: 2);
                }
                return BorderSide.none;
              }),
            ),
      ),
      bottomSheetTheme: BottomSheetThemeData(
        backgroundColor: scheme.surface,
        surfaceTintColor: Colors.transparent,
        showDragHandle: false,
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(
            top: Radius.circular(PageVoiceRadii.lg),
          ),
        ),
      ),
      segmentedButtonTheme: SegmentedButtonThemeData(
        style: SegmentedButton.styleFrom(
          foregroundColor: scheme.onSurface,
          selectedBackgroundColor: tokens.selectedBackground,
          selectedForegroundColor: tokens.accentText,
          side: BorderSide(color: scheme.outline),
          minimumSize: Size(48, minTarget),
          textStyle: PageVoiceType.ui(
            size: PageVoiceType.label,
            weight: FontWeight.w600,
          ),
        ),
      ),
      sliderTheme: SliderThemeData(
        activeTrackColor: scheme.primary,
        // Inactive tracks and component outlines meet >=3:1 non-text contrast.
        inactiveTrackColor: scheme.outline,
        thumbColor: scheme.primary,
        overlayColor: scheme.primary.withValues(alpha: 0.14),
        valueIndicatorTextStyle: PageVoiceType.ui(
          size: PageVoiceType.labelSmall,
          color: scheme.onPrimary,
        ),
      ),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.disabled)) {
            return scheme.onSurface.withValues(alpha: 0.38);
          }
          if (states.contains(WidgetState.selected)) {
            return tokens.onAccentFill;
          }
          return scheme.onSurface;
        }),
        trackColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.disabled)) {
            return scheme.onSurface.withValues(alpha: 0.24);
          }
          if (states.contains(WidgetState.selected)) {
            return tokens.accentFill;
          }
          return scheme.outline;
        }),
        trackOutlineColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) {
            return Colors.transparent;
          }
          return scheme.outline;
        }),
      ),
      progressIndicatorTheme: ProgressIndicatorThemeData(
        color: scheme.primary,
        linearTrackColor: scheme.outline,
      ),
      listTileTheme: ListTileThemeData(
        textColor: scheme.onSurface,
        iconColor: scheme.onSurfaceVariant,
        titleTextStyle: PageVoiceType.ui(
          size: PageVoiceType.bodyLarge,
          weight: FontWeight.w600,
          color: scheme.onSurface,
        ),
        subtitleTextStyle: PageVoiceType.ui(
          size: PageVoiceType.label,
          color: scheme.onSurfaceVariant,
          height: 1.4,
        ),
        minVerticalPadding: 10,
      ),
    );
  }
}
