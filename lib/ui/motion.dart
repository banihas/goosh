import 'package:material_ui/material_ui.dart';

import 'theme.dart';

/// "Page settle": a short fade plus 2 px rise for cards and overlays. Honors
/// Reduce Motion / `MediaQuery.disableAnimations` with an instant cut.
class PageSettle extends StatefulWidget {
  const PageSettle({
    super.key,
    required this.child,
    this.duration = PageVoiceMotion.pageSettle,
    this.offset = 2,
  });

  final Widget child;
  final Duration duration;
  final double offset;

  @override
  State<PageSettle> createState() => _PageSettleState();
}

class _PageSettleState extends State<PageSettle>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: widget.duration,
  );
  late final Animation<double> _curve = CurvedAnimation(
    parent: _controller,
    curve: Curves.easeOutCubic,
  );

  @override
  void initState() {
    super.initState();
    _controller.forward();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (PageVoiceMotion.reduced(context)) {
      _controller.value = 1;
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (PageVoiceMotion.reduced(context)) return widget.child;
    return AnimatedBuilder(
      animation: _curve,
      builder: (context, child) {
        final t = _curve.value;
        return Opacity(
          opacity: t,
          child: Transform.translate(
            offset: Offset(0, (1 - t) * widget.offset),
            child: child,
          ),
        );
      },
      child: widget.child,
    );
  }
}
