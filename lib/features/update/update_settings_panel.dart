import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../config/app_info.dart';
import '../../config/platform_info.dart';
import '../../data/storage_summary.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'update_controller.dart';
import 'update_models.dart';

const String kLatestReleaseUrl =
    'https://github.com/banihas/goosh/releases/latest';

Future<void> _openLatestRelease() async {
  await launchUrl(
    Uri.parse(kLatestReleaseUrl),
    mode: LaunchMode.externalApplication,
  );
}

class UpdateSettingsPanel extends ConsumerWidget {
  const UpdateSettingsPanel({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final state = ref.watch(updateControllerProvider);
    final controller = ref.read(updateControllerProvider.notifier);
    final web = isWebTarget;

    return Padding(
      padding: const EdgeInsets.all(PageVoiceSpace.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Semantics(
            header: true,
            child: Text(
              'App updates',
              style: PageVoiceType.displayStyle(
                size: PageVoiceType.title,
                weight: FontWeight.w600,
                color: theme.colorScheme.onSurface,
              ),
            ),
          ),
          const SizedBox(height: PageVoiceSpace.xs),
          Text(
            'Current version: $kAppVersion (build $kAppBuildNumber)',
            key: const Key('update-current-version'),
            style: PageVoiceType.ui(
              size: PageVoiceType.label,
              weight: FontWeight.w600,
              color: tokens.mutedText,
            ),
          ),
          if (!web) ...[
            const SizedBox(height: PageVoiceSpace.sm),
            _UpdateActionButton(
              key: const Key('update-check-button'),
              label: state.phase == UpdatePhase.checking
                  ? 'Checking…'
                  : 'Check for updates',
              icon: Icons.refresh_rounded,
              filled: false,
              onPressed: state.busy ? null : () => controller.checkForUpdates(),
            ),
          ],
          const SizedBox(height: PageVoiceSpace.sm),
          if (web)
            _buildWebNotice(context, tokens)
          else
            _buildStatus(context, ref, tokens, state, controller),
        ],
      ),
    );
  }

  Widget _buildWebNotice(BuildContext context, PageVoiceTokens tokens) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'In-app updates are available in the Goosh Android app. Download the '
          'latest APK or desktop build from GitHub Releases.',
          key: const Key('update-web-note'),
          style: PageVoiceType.ui(
            size: PageVoiceType.body,
            color: tokens.mutedText,
            height: 1.5,
          ),
        ),
        const SizedBox(height: PageVoiceSpace.sm),
        _UpdateActionButton(
          key: const Key('update-manual-link'),
          label: 'Open GitHub Releases',
          icon: Icons.open_in_new_rounded,
          filled: false,
          outlined: true,
          onPressed: _openLatestRelease,
        ),
      ],
    );
  }

  Widget _buildStatus(
    BuildContext context,
    WidgetRef ref,
    PageVoiceTokens tokens,
    UpdateState state,
    UpdateController controller,
  ) {
    final theme = Theme.of(context);
    final release = state.release;

    Widget message(String text, {Color? color}) {
      return Text(
        text,
        key: const Key('update-status'),
        style: PageVoiceType.ui(
          size: PageVoiceType.body,
          color: color ?? tokens.mutedText,
          height: 1.45,
        ),
      );
    }

    Widget manualLink() {
      return Wrap(
        spacing: PageVoiceSpace.sm,
        runSpacing: PageVoiceSpace.xs,
        children: [
          _UpdateActionButton(
            key: const Key('update-manual-link'),
            label: 'Open GitHub Releases',
            icon: Icons.open_in_new_rounded,
            filled: false,
            outlined: true,
            onPressed: _openLatestRelease,
          ),
        ],
      );
    }

    Widget releaseDetails(GithubRelease release) {
      final apk = release.apkAsset;
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Update available: version ${release.version}',
            key: const Key('update-available-title'),
            style: PageVoiceType.ui(
              size: PageVoiceType.body,
              weight: FontWeight.w600,
              color: theme.colorScheme.onSurface,
            ),
          ),
          if (release.body.trim().isNotEmpty) ...[
            const SizedBox(height: PageVoiceSpace.xs),
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 160),
              child: SingleChildScrollView(
                child: Text(
                  release.body.trim(),
                  key: const Key('update-release-notes'),
                  style: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    color: tokens.mutedText,
                    height: 1.45,
                  ),
                ),
              ),
            ),
          ],
          const SizedBox(height: PageVoiceSpace.xs),
          Text(
            apk == null
                ? 'This release has no Android APK attached.'
                : 'APK size: ${formatStorageBytes(apk.sizeBytes)}',
            key: const Key('update-apk-size'),
            style: PageVoiceType.ui(
              size: PageVoiceType.label,
              color: tokens.mutedText,
            ),
          ),
        ],
      );
    }

    Widget downloadButton() {
      return _UpdateActionButton(
        key: const Key('update-download-button'),
        label: 'Download & install',
        icon: Icons.system_update_alt_rounded,
        onPressed: state.busy ? null : () => controller.downloadAndInstall(),
      );
    }

    switch (state.phase) {
      case UpdatePhase.idle:
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            message('Tap “Check for updates” to look for a newer release.'),
            const SizedBox(height: PageVoiceSpace.xs),
            manualLink(),
          ],
        );
      case UpdatePhase.checking:
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
                const SizedBox(width: PageVoiceSpace.sm),
                Flexible(child: message('Checking GitHub Releases…')),
              ],
            ),
          ],
        );
      case UpdatePhase.upToDate:
        final latest = state.latestVersion;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            message(
              latest == null || latest == kAppVersion
                  ? 'You are up to date (version $kAppVersion).'
                  : 'You are up to date (latest release: version $latest).',
              color: tokens.mutedText,
            ),
          ],
        );
      case UpdatePhase.available:
        if (release == null) return const SizedBox.shrink();
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            releaseDetails(release),
            const SizedBox(height: PageVoiceSpace.sm),
            Wrap(
              spacing: PageVoiceSpace.sm,
              runSpacing: PageVoiceSpace.xs,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [downloadButton(), manualLink()],
            ),
            if (state.message != null)
              Padding(
                padding: const EdgeInsets.only(top: PageVoiceSpace.xs),
                child: message(state.message!),
              ),
          ],
        );
      case UpdatePhase.downloading:
        final total = state.totalBytes;
        final ratio = total != null && total > 0
            ? (state.downloadedBytes / total).clamp(0.0, 1.0)
            : null;
        final progressText = ratio != null
            ? '${(ratio * 100).round()}% · '
                  '${formatStorageBytes(state.downloadedBytes)} of '
                  '${formatStorageBytes(total!)}'
            : '${formatStorageBytes(state.downloadedBytes)} downloaded';
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (release != null) releaseDetails(release),
            const SizedBox(height: PageVoiceSpace.sm),
            LinearProgressIndicator(
              key: const Key('update-progress'),
              value: ratio,
            ),
            const SizedBox(height: PageVoiceSpace.xs),
            Text(
              'Downloading version ${release?.version ?? ''}… $progressText',
              key: const Key('update-progress-text'),
              style: PageVoiceType.ui(
                size: PageVoiceType.label,
                color: tokens.mutedText,
              ),
            ),
            const SizedBox(height: PageVoiceSpace.sm),
            _UpdateActionButton(
              key: const Key('update-cancel-button'),
              label: 'Cancel download',
              icon: Icons.close_rounded,
              filled: false,
              outlined: true,
              onPressed: controller.cancelDownload,
            ),
          ],
        );
      case UpdatePhase.needsPermission:
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (release != null) releaseDetails(release),
            const SizedBox(height: PageVoiceSpace.sm),
            message(
              state.message ??
                  'Allow “Install unknown apps” for Goosh in Settings, then '
                      'tap Download & install again.',
              color: theme.colorScheme.onSurface,
            ),
            const SizedBox(height: PageVoiceSpace.sm),
            Wrap(
              spacing: PageVoiceSpace.sm,
              runSpacing: PageVoiceSpace.xs,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                _UpdateActionButton(
                  key: const Key('update-permission-button'),
                  label: 'Open settings',
                  icon: Icons.settings_rounded,
                  filled: false,
                  outlined: true,
                  onPressed: controller.openPermissionSettings,
                ),
                downloadButton(),
              ],
            ),
          ],
        );
      case UpdatePhase.installing:
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
                const SizedBox(width: PageVoiceSpace.sm),
                Flexible(child: message('Opening the Android installer…')),
              ],
            ),
          ],
        );
      case UpdatePhase.readyToInstall:
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            message(
              state.message ??
                  'Confirm the update in the Android installer. Your Goosh '
                      'library stays on this device.',
              color: theme.colorScheme.onSurface,
            ),
            const SizedBox(height: PageVoiceSpace.xs),
            if (release != null)
              Text(
                'Installed version ${release.version} after confirmation.',
                style: PageVoiceType.ui(
                  size: PageVoiceType.label,
                  color: tokens.mutedText,
                ),
              ),
          ],
        );
      case UpdatePhase.error:
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (release != null) ...[
              releaseDetails(release),
              const SizedBox(height: PageVoiceSpace.sm),
            ],
            Text(
              state.message ??
                  'Something went wrong while checking for updates.',
              key: const Key('update-error'),
              style: PageVoiceType.ui(
                size: PageVoiceType.body,
                color: theme.colorScheme.error,
                height: 1.45,
              ),
            ),
            const SizedBox(height: PageVoiceSpace.sm),
            Wrap(
              spacing: PageVoiceSpace.sm,
              runSpacing: PageVoiceSpace.xs,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [if (release != null) downloadButton(), manualLink()],
            ),
          ],
        );
    }
  }
}

/// Wrap-safe action button so Settings → Updates stays within 320 px at 200%
/// text scale without horizontal overflow.
class _UpdateActionButton extends StatelessWidget {
  const _UpdateActionButton({
    super.key,
    required this.label,
    required this.icon,
    required this.onPressed,
    this.filled = true,
    this.outlined = false,
  });

  final String label;
  final IconData icon;
  final VoidCallback? onPressed;
  final bool filled;
  final bool outlined;

  @override
  Widget build(BuildContext context) {
    final tokens = PageVoiceTokens.of(context);
    final enabled = onPressed != null;
    final background = filled
        ? tokens.accentFill
        : (outlined ? Colors.transparent : tokens.selectedBackground);
    final foreground = filled ? tokens.onAccentFill : tokens.accentText;
    final border = outlined ? tokens.hairline : Colors.transparent;
    return Semantics(
      button: true,
      enabled: enabled,
      label: label,
      child: Opacity(
        opacity: enabled ? 1 : 0.55,
        child: PageVoiceFocusRing(
          color: tokens.accentText,
          child: Material(
            color: background,
            clipBehavior: Clip.antiAlias,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(PageVoiceRadii.pill),
              side: BorderSide(color: border),
            ),
            child: InkWell(
              onTap: onPressed,
              child: ConstrainedBox(
                constraints: BoxConstraints(
                  minHeight: PageVoiceTargets.min(context),
                ),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 8,
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(icon, size: 18, color: foreground),
                      const SizedBox(width: 8),
                      Flexible(
                        child: Text(
                          label,
                          textAlign: TextAlign.center,
                          style: PageVoiceType.ui(
                            size: PageVoiceType.label,
                            weight: FontWeight.w600,
                            color: foreground,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
