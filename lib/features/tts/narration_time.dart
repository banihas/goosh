import 'dart:math' as math;

/// Conservative text-only speech estimate used when an audio duration is not
/// available (device/browser speech or an uncached cloud segment). ~190 wpm
/// at 5 characters per word ≈ 15 characters per second at 1x.
const double kEstimatedNarrationCharsPerSecond = 15.0;

/// Estimated spoken duration for [text] at [speed].
Duration estimateNarrationDuration(String text, {double speed = 1.0}) {
  final chars = text.trim().length;
  if (chars <= 0) return Duration.zero;
  final effectiveSpeed = speed <= 0 ? 1.0 : speed;
  final seconds = chars / (kEstimatedNarrationCharsPerSecond * effectiveSpeed);
  return Duration(milliseconds: math.max(1, (seconds * 1000).round()));
}

/// Estimated elapsed duration for the first [chars] characters of speech.
Duration estimateCharsDuration(
  int chars, {
  double speed = 1.0,
  double charsPerSecond = kEstimatedNarrationCharsPerSecond,
}) {
  if (chars <= 0) return Duration.zero;
  final effectiveSpeed = speed <= 0 ? 1.0 : speed;
  final seconds = chars / (charsPerSecond * effectiveSpeed);
  return Duration(milliseconds: math.max(0, (seconds * 1000).round()));
}

/// Human-readable clock value: `0:07`, `12:05`, `1:02:09`.
String formatNarrationTime(Duration duration) {
  final totalSeconds = duration.inSeconds < 0 ? 0 : duration.inSeconds;
  final hours = totalSeconds ~/ 3600;
  final minutes = (totalSeconds % 3600) ~/ 60;
  final seconds = totalSeconds % 60;
  final two = seconds.toString().padLeft(2, '0');
  if (hours > 0) {
    return '$hours:${minutes.toString().padLeft(2, '0')}:$two';
  }
  return '$minutes:$two';
}

/// Remaining time wording used in the transport and Continue Listening row.
String formatNarrationRemaining(Duration duration) {
  final safe = duration.isNegative ? Duration.zero : duration;
  return '${formatNarrationTime(safe)} left';
}
