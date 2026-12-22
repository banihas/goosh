import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../config/platform_info.dart';
import 'update_controller.dart';

/// Runs the silent daily update check once at app startup. Only the native
/// Android app can install an APK update; web builds skip startup checks.
class UpdateLifecycleObserver extends ConsumerStatefulWidget {
  const UpdateLifecycleObserver({super.key, required this.child});

  final Widget child;

  @override
  ConsumerState<UpdateLifecycleObserver> createState() =>
      _UpdateLifecycleObserverState();
}

class _UpdateLifecycleObserverState
    extends ConsumerState<UpdateLifecycleObserver> {
  @override
  void initState() {
    super.initState();
    if (!isWebTarget) {
      Future<void>.microtask(
        () => ref.read(updateControllerProvider.notifier).initialize(),
      );
    }
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
