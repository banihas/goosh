import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../ui/theme.dart';
import 'update_controller.dart';

/// Subtle dismissible "Update available" row shown after the silent daily
/// check finds a newer release.
class UpdateBanner extends ConsumerWidget {
  const UpdateBanner({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(updateControllerProvider);
    if (!state.showBanner || state.release == null) {
      return const SizedBox.shrink();
    }
    final release = state.release!;
    final tokens = PageVoiceTokens.of(context);
    return Material(
      key: const Key('update-banner'),
      color: tokens.selectedBackground,
      child: Padding(
        padding: const EdgeInsetsDirectional.fromSTEB(16, 4, 8, 4),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: Icon(
                Icons.system_update_alt_rounded,
                size: 18,
                color: tokens.accentText,
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Padding(
                    padding: const EdgeInsets.only(top: 6),
                    child: Text(
                      'Update available: version ${release.version}',
                      key: const Key('update-banner-text'),
                      style: PageVoiceType.ui(
                        size: PageVoiceType.label,
                        weight: FontWeight.w600,
                        color: tokens.text,
                      ),
                    ),
                  ),
                  Wrap(
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      TextButton(
                        key: const Key('update-banner-view'),
                        onPressed: () => context.go('/settings'),
                        child: const Text('View'),
                      ),
                      IconButton(
                        key: const Key('update-banner-dismiss'),
                        tooltip: 'Dismiss update notification',
                        onPressed: () => ref
                            .read(updateControllerProvider.notifier)
                            .dismissBanner(),
                        icon: const Icon(Icons.close_rounded, size: 18),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
