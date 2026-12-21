import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../ui/theme.dart';
import '../reader/appearance_sheet.dart';

/// App-wide reader appearance defaults. Uses the same controls and keys as the
/// reader's Appearance sheet and persists to the shared settings row.
class ReadingSettingsScreen extends StatelessWidget {
  const ReadingSettingsScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      backgroundColor: theme.scaffoldBackgroundColor,
      appBar: AppBar(
        leading: IconButton(
          key: const Key('reading-settings-back'),
          tooltip: 'Back',
          onPressed: () {
            if (context.canPop()) {
              context.pop();
            } else {
              context.go('/settings');
            }
          },
          icon: const Icon(Icons.arrow_back_rounded),
        ),
        title: Semantics(
          header: true,
          child: Text(
            'Reading appearance',
            style: PageVoiceType.displayStyle(
              size: PageVoiceType.titleLarge,
              weight: FontWeight.w600,
              color: theme.colorScheme.onSurface,
            ),
          ),
        ),
      ),
      body: Align(
        alignment: Alignment.topCenter,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 760),
          child: const AppearanceSheet(),
        ),
      ),
    );
  }
}
