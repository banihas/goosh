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

enum ReaderThemeKind {
  paper('Paper'),
  sepia('Sepia'),
  night('Night');

  const ReaderThemeKind(this.label);
  final String label;
}

/// Reading surfaces. Warm palettes remain first-class and functionally
/// separate from the Ink & Chalk brand chrome; every text/background pair is
/// WCAG AA (4.5:1 normal, 3:1 large).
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

/// Deterministic typographic bookplate palette (ink or chalk seeded by book
/// id). Both variants are readable in light and dark app themes.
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

  static const chalk = PageVoiceBookplatePalette(
    background: PageVoiceBrand.chalk,
    ink: PageVoiceBrand.ink,
    accent: PageVoiceBrand.vermilionDeep,
    ribbon: PageVoiceBrand.vermilionBright,
  );

  static const ink = PageVoiceBookplatePalette(
    background: PageVoiceBrand.ink,
    ink: PageVoiceBrand.chalk,
    accent: PageVoiceBrand.nightAccent,
    ribbon: PageVoiceBrand.vermilionBright,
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
    return seedFor(id).isEven ? chalk : ink;
  }
}

/// Raw Margin brand constants. Widgets use semantic [PageVoiceTokens] instead
/// of referencing these directly.
class PageVoiceBrand {
  const PageVoiceBrand._();

  static const Color ink = Color(0xFF1B2430);
  static const Color chalk = Color(0xFFF0F1EC);
  static const Color vermilion = Color(0xFFB83C22);
  static const Color vermilionDeep = Color(0xFFA8341C);
  static const Color vermilionBright = Color(0xFFD4532E);
  static const Color libraryGreen = Color(0xFF2F6F6A);
  static const Color graphite = Color(0xFF5A5F66);
  static const Color night = Color(0xFF111214);
  static const Color chalkMuted = Color(0xFFB4BBC4);
  static const Color nightAccent = Color(0xFFE39A62);
}

/// Semantic brand-chrome tokens attached to every app [ThemeData]. Reading
/// widgets use [ReaderPalette] instead; everything else uses these.
@immutable
class PageVoiceTokens extends ThemeExtension<PageVoiceTokens> {
  const PageVoiceTokens({
    required this.brightness,
    required this.ink,
    required this.chalk,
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
    required this.scrim,
  });

  final Brightness brightness;
  final Color ink;
  final Color chalk;

  /// Text/icon accent for actions and selected states (>=4.5:1 on surfaces and
  /// selected tints).
  final Color accentText;

  /// Filled accent background (buttons, switches).
  final Color accentFill;
  final Color onAccentFill;

  /// Brighter vermilion reserved for large/bold text and non-text fills only.
  final Color accentBright;
  final Color mutedText;
  final Color hairline;

  /// Opaque sidebar "spine" rail.
  final Color spine;
  final Color selectedBackground;
  final Color success;
  final Color onSuccess;
  final Color scrim;

  static const light = PageVoiceTokens(
    brightness: Brightness.light,
    ink: PageVoiceBrand.ink,
    chalk: PageVoiceBrand.chalk,
    accentText: PageVoiceBrand.vermilionDeep,
    accentFill: PageVoiceBrand.vermilion,
    onAccentFill: Color(0xFFFFFFFF),
    accentBright: PageVoiceBrand.vermilionBright,
    mutedText: PageVoiceBrand.graphite,
    hairline: Color(0xFFD5DAD2),
    spine: PageVoiceBrand.chalk,
    selectedBackground: Color(0xFFF1E3DD),
    success: PageVoiceBrand.libraryGreen,
    onSuccess: Color(0xFFFFFFFF),
    scrim: Color(0x66000000),
  );

  static const dark = PageVoiceTokens(
    brightness: Brightness.dark,
    ink: PageVoiceBrand.ink,
    chalk: PageVoiceBrand.chalk,
    accentText: PageVoiceBrand.nightAccent,
    accentFill: PageVoiceBrand.nightAccent,
    onAccentFill: PageVoiceBrand.ink,
    accentBright: PageVoiceBrand.vermilionBright,
    mutedText: PageVoiceBrand.chalkMuted,
    hairline: Color(0xFF34404E),
    spine: PageVoiceBrand.ink,
    selectedBackground: Color(0xFF3B3738),
    success: Color(0xFF7CC4BC),
    onSuccess: Color(0xFF10211F),
    scrim: Color(0x99000000),
  );

  static PageVoiceTokens of(BuildContext context) {
    final theme = Theme.of(context);
    return theme.extension<PageVoiceTokens>() ??
        (theme.brightness == Brightness.dark ? dark : light);
  }

  @override
  PageVoiceTokens copyWith({
    Brightness? brightness,
    Color? ink,
    Color? chalk,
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
    Color? scrim,
  }) {
    return PageVoiceTokens(
      brightness: brightness ?? this.brightness,
      ink: ink ?? this.ink,
      chalk: chalk ?? this.chalk,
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
      scrim: scrim ?? this.scrim,
    );
  }

  @override
  PageVoiceTokens lerp(PageVoiceTokens? other, double t) {
    if (other == null) return this;
    return PageVoiceTokens(
      brightness: t < 0.5 ? brightness : other.brightness,
      ink: Color.lerp(ink, other.ink, t)!,
      chalk: Color.lerp(chalk, other.chalk, t)!,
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

  static const readerPaper = ReaderPalette(
    background: Color(0xFFFAF8F3),
    ink: Color(0xFF1D1D1F),
    surface: Color(0xFFFFFFFF),
    divider: Color(0xFFE5E1D8),
    accent: Color(0xFFA8341C),
    onAccent: Color(0xFFFFFFFF),
    mutedInk: Color(0xFF6E6A62),
    highlight: Color(0x66F2C14E),
    success: Color(0xFF2F6F6A),
    onSuccess: Color(0xFFFFFFFF),
  );

  static const readerSepia = ReaderPalette(
    background: Color(0xFFF3EAD8),
    ink: Color(0xFF3A2F24),
    surface: Color(0xFFFBF3E4),
    divider: Color(0xFFE0D2B8),
    accent: Color(0xFF964016),
    onAccent: Color(0xFFFFFFFF),
    mutedInk: Color(0xFF655543),
    highlight: Color(0x66E8B54A),
    success: Color(0xFF2F6F6A),
    onSuccess: Color(0xFFFFFFFF),
  );

  static const readerNight = ReaderPalette(
    background: Color(0xFF111214),
    ink: Color(0xFFE8E6E1),
    surface: Color(0xFF1B1D21),
    divider: Color(0xFF2B2D31),
    accent: Color(0xFFE39A62),
    onAccent: Color(0xFF1B2430),
    mutedInk: Color(0xFF9A9892),
    highlight: Color(0x66C99A3E),
    success: Color(0xFF7CC4BC),
    onSuccess: Color(0xFF10211F),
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
            ? PageVoiceTokens.dark
            : PageVoiceTokens.light);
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
          return BorderSide(color: tokens.accentText, width: 2);
        }
        return BorderSide.none;
      }),
    );
  }

  /// System bar style matching a reading palette so status/navigation icons
  /// keep contrast when the reader theme differs from the app chrome theme
  /// (for example Paper reading while Android is in dark mode).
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
      case ReaderThemeKind.paper:
        return readerPaper;
      case ReaderThemeKind.sepia:
        return readerSepia;
      case ReaderThemeKind.night:
        return readerNight;
    }
  }

  static ThemeData libraryLight() {
    final scheme =
        ColorScheme.fromSeed(
          seedColor: PageVoiceBrand.vermilion,
          brightness: Brightness.light,
        ).copyWith(
          primary: PageVoiceBrand.vermilion,
          onPrimary: const Color(0xFFFFFFFF),
          primaryContainer: const Color(0xFFF6DDD5),
          onPrimaryContainer: const Color(0xFF5A1B0D),
          secondary: PageVoiceBrand.libraryGreen,
          onSecondary: const Color(0xFFFFFFFF),
          secondaryContainer: const Color(0xFFD5E9E7),
          onSecondaryContainer: const Color(0xFF123634),
          tertiary: PageVoiceBrand.vermilionBright,
          onTertiary: PageVoiceBrand.ink,
          error: const Color(0xFFB3261E),
          onError: const Color(0xFFFFFFFF),
          errorContainer: const Color(0xFFF9DEDC),
          onErrorContainer: const Color(0xFF410E0B),
          surface: const Color(0xFFF9FAF7),
          onSurface: PageVoiceBrand.ink,
          onSurfaceVariant: PageVoiceBrand.graphite,
          surfaceContainerLowest: const Color(0xFFFFFFFF),
          surfaceContainerLow: const Color(0xFFF5F6F2),
          surfaceContainer: const Color(0xFFECEEE9),
          surfaceContainerHigh: const Color(0xFFE5E8E2),
          surfaceContainerHighest: const Color(0xFFDEE2DA),
          // Component boundaries meet WCAG 1.4.11 non-text contrast (>=3:1 on
          // surface, scaffold, and selected tint).
          outline: const Color(0xFF7A8279),
          outlineVariant: const Color(0xFFD5DAD2),
          inverseSurface: PageVoiceBrand.ink,
          onInverseSurface: PageVoiceBrand.chalk,
          inversePrimary: PageVoiceBrand.nightAccent,
          scrim: const Color(0xFF000000),
          shadow: const Color(0xFF000000),
          surfaceTint: Colors.transparent,
        );
    return _base(
      scheme: scheme,
      scaffoldBackground: PageVoiceBrand.chalk,
      divider: const Color(0xFFD5DAD2),
      tokens: PageVoiceTokens.light,
    );
  }

  static ThemeData libraryDark() {
    final scheme =
        ColorScheme.fromSeed(
          seedColor: PageVoiceBrand.nightAccent,
          brightness: Brightness.dark,
        ).copyWith(
          primary: PageVoiceBrand.nightAccent,
          onPrimary: PageVoiceBrand.ink,
          primaryContainer: const Color(0xFF4A2B1E),
          onPrimaryContainer: const Color(0xFFF7D8C6),
          secondary: const Color(0xFF7CC4BC),
          onSecondary: const Color(0xFF10211F),
          secondaryContainer: const Color(0xFF1E4744),
          onSecondaryContainer: const Color(0xFFD0EFEA),
          tertiary: PageVoiceBrand.nightAccent,
          onTertiary: PageVoiceBrand.ink,
          error: const Color(0xFFF2B8B5),
          onError: const Color(0xFF601410),
          errorContainer: const Color(0xFF8C1D18),
          onErrorContainer: const Color(0xFFF9DEDC),
          surface: PageVoiceBrand.ink,
          onSurface: PageVoiceBrand.chalk,
          onSurfaceVariant: PageVoiceBrand.chalkMuted,
          surfaceContainerLowest: const Color(0xFF111214),
          surfaceContainerLow: const Color(0xFF151C26),
          surfaceContainer: const Color(0xFF1B2430),
          surfaceContainerHigh: const Color(0xFF232E3C),
          surfaceContainerHighest: const Color(0xFF2C3949),
          outline: const Color(0xFF76879C),
          outlineVariant: const Color(0xFF34404E),
          inverseSurface: PageVoiceBrand.chalk,
          onInverseSurface: PageVoiceBrand.ink,
          inversePrimary: PageVoiceBrand.vermilion,
          scrim: const Color(0xFF000000),
          shadow: const Color(0xFF000000),
          surfaceTint: Colors.transparent,
        );
    return _base(
      scheme: scheme,
      scaffoldBackground: PageVoiceBrand.night,
      divider: const Color(0xFF34404E),
      tokens: PageVoiceTokens.dark,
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
      focusColor: scheme.primary.withValues(alpha: 0.18),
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
          borderSide: BorderSide(color: scheme.primary, width: 2),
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
                  return BorderSide(color: tokens.accentText, width: 2);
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
                  return BorderSide(color: tokens.accentText, width: 2);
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
                  return BorderSide(color: tokens.accentText, width: 2);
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
