import 'package:flutter/foundation.dart';

/// Test override for the web target flag. Production uses [kIsWeb].
@visibleForTesting
bool? debugWebOverride;

/// True when running as the browser web app (Flutter web).
bool get isWebTarget => debugWebOverride ?? kIsWeb;

/// True for the Android native target (the only non-web target).
bool get isAndroidTarget => !isWebTarget;

const double kWideBrowserBreakpoint = 1000;

/// Desktop-style layout applies to wide browser viewports (>= 1000 logical
/// pixels). Narrow browsers and Android use the mobile layout.
bool isWideBrowserWidth(double logicalWidth) =>
    isWebTarget && logicalWidth >= kWideBrowserBreakpoint;
