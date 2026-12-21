import 'package:material_ui/material_ui.dart';

import '../../ui/theme.dart';

/// Crossfades text changes with Margin's 160 ms sentence-change motion. Under
/// Reduce Motion / `MediaQuery.disableAnimations` the change is an instant cut.
/// A generation key prevents duplicate keys when rapid updates happen.
class NarrationCrossfadeText extends StatefulWidget {
  const NarrationCrossfadeText({
    super.key,
    required this.text,
    required this.duration,
    required this.style,
    this.maxLines = 2,
    this.textAlign,
  });

  final String text;
  final Duration duration;
  final TextStyle style;
  final int maxLines;
  final TextAlign? textAlign;

  @override
  State<NarrationCrossfadeText> createState() => _NarrationCrossfadeTextState();
}

class _NarrationCrossfadeTextState extends State<NarrationCrossfadeText> {
  int _generation = 0;
  late String _text = widget.text;

  @override
  void didUpdateWidget(covariant NarrationCrossfadeText oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.text != widget.text) {
      _text = widget.text;
      _generation++;
    }
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedSwitcher(
      duration: PageVoiceMotion.resolve(context, widget.duration),
      switchInCurve: Curves.easeOut,
      switchOutCurve: Curves.easeIn,
      child: Text(
        _text,
        key: ValueKey(_generation),
        maxLines: widget.maxLines,
        overflow: TextOverflow.ellipsis,
        textAlign: widget.textAlign,
        style: widget.style,
      ),
    );
  }
}
