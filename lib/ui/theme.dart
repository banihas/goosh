import 'package:material_ui/material_ui.dart';

enum ReaderThemeKind {
  paper('Paper'),
  sepia('Sepia'),
  night('Night');

  const ReaderThemeKind(this.label);
  final String label;
}

@immutable
class ReaderPalette {
  const ReaderPalette({
    required this.background,
    required this.ink,
    required this.surface,
    required this.divider,
    required this.accent,
    required this.mutedInk,
    required this.highlight,
  });

  final Color background;
  final Color ink;
  final Color surface;
  final Color divider;
  final Color accent;
  final Color mutedInk;
  final Color highlight;
}

class PageVoiceTheme {
  const PageVoiceTheme._();

  static const Color accent = Color(0xFFC65D21);

  static const readerPaper = ReaderPalette(
    background: Color(0xFFFAF8F3),
    ink: Color(0xFF1D1D1F),
    surface: Color(0xFFFFFFFF),
    divider: Color(0xFFE5E1D8),
    accent: Color(0xFFC65D21),
    mutedInk: Color(0xFF6E6A62),
    highlight: Color(0x66F2C14E),
  );

  static const readerSepia = ReaderPalette(
    background: Color(0xFFF3EAD8),
    ink: Color(0xFF3A2F24),
    surface: Color(0xFFFBF3E4),
    divider: Color(0xFFE0D2B8),
    accent: Color(0xFFB3541E),
    mutedInk: Color(0xFF7A6A56),
    highlight: Color(0x66E8B54A),
  );

  static const readerNight = ReaderPalette(
    background: Color(0xFF111214),
    ink: Color(0xFFE8E6E1),
    surface: Color(0xFF1B1D21),
    divider: Color(0xFF2B2D31),
    accent: Color(0xFFE39A62),
    mutedInk: Color(0xFF9A9892),
    highlight: Color(0x66C99A3E),
  );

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
    final scheme = ColorScheme.fromSeed(
      seedColor: accent,
      brightness: Brightness.light,
    ).copyWith(
      primary: accent,
      surface: const Color(0xFFFBF9F4),
      onSurface: const Color(0xFF1D1D1F),
    );
    return _base(
      scheme: scheme,
      scaffoldBackground: const Color(0xFFF7F5F0),
      divider: const Color(0xFFE5E1D8),
    );
  }

  static ThemeData libraryDark() {
    final scheme = ColorScheme.fromSeed(
      seedColor: accent,
      brightness: Brightness.dark,
    ).copyWith(
      primary: const Color(0xFFE39A62),
      surface: const Color(0xFF1B1D21),
      onSurface: const Color(0xFFE8E6E1),
    );
    return _base(
      scheme: scheme,
      scaffoldBackground: const Color(0xFF111214),
      divider: const Color(0xFF2B2D31),
    );
  }

  static ThemeData _base({
    required ColorScheme scheme,
    required Color scaffoldBackground,
    required Color divider,
  }) {
    final theme = ThemeData(
      colorScheme: scheme,
      useMaterial3: true,
      fontFamily: 'Inter',
      scaffoldBackgroundColor: scaffoldBackground,
      dividerColor: divider,
      visualDensity: VisualDensity.standard,
    );
    return theme.copyWith(
      textTheme: theme.textTheme.apply(
        fontFamily: 'Inter',
        bodyColor: scheme.onSurface,
        displayColor: scheme.onSurface,
      ),
      appBarTheme: AppBarTheme(
        backgroundColor: scaffoldBackground,
        foregroundColor: scheme.onSurface,
        elevation: 0,
        scrolledUnderElevation: 0,
        centerTitle: false,
      ),
      navigationRailTheme: NavigationRailThemeData(
        backgroundColor: scheme.surface.withValues(alpha: 0.72),
        indicatorColor: scheme.primary.withValues(alpha: 0.14),
        selectedIconTheme: IconThemeData(color: scheme.primary),
        selectedLabelTextStyle: TextStyle(
          color: scheme.primary,
          fontWeight: FontWeight.w600,
        ),
      ),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: scheme.surface,
        indicatorColor: scheme.primary.withValues(alpha: 0.14),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: scheme.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
      ),
      cardTheme: CardThemeData(
        color: scheme.surface,
        elevation: 0,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      ),
      inputDecorationTheme: InputDecorationTheme(
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(12),
          borderSide: BorderSide(color: divider),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(12),
          borderSide: BorderSide(color: divider),
        ),
      ),
      snackBarTheme: SnackBarThemeData(
        behavior: SnackBarBehavior.floating,
        backgroundColor: scheme.inverseSurface,
        contentTextStyle: TextStyle(color: scheme.onInverseSurface),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: scheme.primary,
          foregroundColor: scheme.onPrimary,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
        ),
      ),
      segmentedButtonTheme: SegmentedButtonThemeData(
        style: SegmentedButton.styleFrom(
          selectedBackgroundColor: scheme.primary.withValues(alpha: 0.16),
          selectedForegroundColor: scheme.primary,
        ),
      ),
    );
  }
}
