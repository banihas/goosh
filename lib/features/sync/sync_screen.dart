import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../ui/theme.dart';
import 'sync_controller.dart';

class SyncScreen extends ConsumerStatefulWidget {
  const SyncScreen({super.key});

  @override
  ConsumerState<SyncScreen> createState() => _SyncScreenState();
}

class _SyncScreenState extends ConsumerState<SyncScreen> {
  final TextEditingController _emailController = TextEditingController();
  final TextEditingController _codeController = TextEditingController();

  @override
  void initState() {
    super.initState();
    Future<void>.microtask(
      () => ref.read(syncControllerProvider.notifier).initialize(),
    );
  }

  @override
  void dispose() {
    _emailController.dispose();
    _codeController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final state = ref.watch(syncControllerProvider);
    final controller = ref.read(syncControllerProvider.notifier);

    return Scaffold(
      backgroundColor: theme.scaffoldBackgroundColor,
      appBar: AppBar(
        leading: IconButton(
          key: const Key('sync-back-button'),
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
        title: Text(
          'Sync & Account',
          style: PageVoiceType.displayStyle(
            size: PageVoiceType.titleLarge,
            weight: FontWeight.w600,
            color: theme.colorScheme.onSurface,
          ),
        ),
      ),
      body: state.loading
          ? const _SyncSkeleton()
          : !state.configured
          ? _UnconfiguredBody(theme: theme)
          : Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 640),
                child: ListView(
                  padding: const EdgeInsets.fromLTRB(24, 12, 24, 40),
                  children: [
                    Text(
                      'Keep reading progress, highlights, book metadata, '
                      'covers, and preferences in sync across your devices. '
                      'PDFs stay on each device and match by content hash.',
                      style: theme.textTheme.bodyMedium?.copyWith(
                        color: PageVoiceTokens.of(context).mutedText,
                        height: 1.45,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      'Only your provider, model, voice, font, theme, and '
                      'reading preferences sync. API keys stay on this device. '
                      'Notes, bookmarks, image highlights, collections, the '
                      'reading queue, page thumbnails, and extracted text '
                      'stay on this device.',
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: PageVoiceTokens.of(context).mutedText,
                        height: 1.4,
                      ),
                    ),
                    const SizedBox(height: 12),
                    if (state.offline && state.signedIn) ...[
                      _Banner(
                        key: const Key('sync-offline-banner'),
                        color: theme.colorScheme.surfaceContainerHigh,
                        textColor: theme.colorScheme.onSurface,
                        icon: Icons.cloud_off_rounded,
                        message:
                            'You’re offline. Local changes are saved on this '
                            'device and will sync when you reconnect.',
                      ),
                      const SizedBox(height: 12),
                    ],
                    if (state.error != null) ...[
                      _Banner(
                        key: const Key('sync-error'),
                        color: theme.colorScheme.error,
                        textColor: theme.colorScheme.onErrorContainer,
                        icon: Icons.error_outline_rounded,
                        message: state.error!,
                      ),
                      if (state.signedIn || state.codeSent) ...[
                        const SizedBox(height: 8),
                        Align(
                          alignment: AlignmentDirectional.centerStart,
                          child: OutlinedButton.icon(
                            key: const Key('sync-retry-button'),
                            onPressed: state.busy
                                ? null
                                : (state.signedIn
                                      ? controller.syncNow
                                      : controller.resendCode),
                            icon: const Icon(Icons.refresh_rounded, size: 18),
                            label: Text(
                              state.signedIn ? 'Retry sync' : 'Resend code',
                            ),
                          ),
                        ),
                      ],
                      const SizedBox(height: 12),
                    ],
                    if (state.message != null) ...[
                      _Banner(
                        key: const Key('sync-message'),
                        color: theme.colorScheme.primary.withValues(
                          alpha: 0.12,
                        ),
                        textColor: theme.colorScheme.onSurface,
                        icon: Icons.check_circle_outline_rounded,
                        message: state.message!,
                      ),
                      const SizedBox(height: 12),
                    ],
                    if (!state.signedIn &&
                        !state.codeSent &&
                        state.pendingChanges > 0) ...[
                      Text(
                        '${state.pendingChanges} local '
                        '${state.pendingChanges == 1 ? 'change is' : 'changes are'} '
                        'saved on this device and will sync after you sign in.',
                        key: const Key('sync-pending-local'),
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: PageVoiceTokens.of(context).mutedText,
                          fontWeight: FontWeight.w500,
                          height: 1.4,
                        ),
                      ),
                      const SizedBox(height: 12),
                    ],
                    if (state.signedIn)
                      _SignedInCard(
                        state: state,
                        theme: theme,
                        onSyncNow: controller.syncNow,
                        onSignOut: controller.signOut,
                      )
                    else if (state.codeSent)
                      _CodeCard(
                        state: state,
                        theme: theme,
                        codeController: _codeController,
                        onVerify: () async {
                          await controller.verifyCode(_codeController.text);
                        },
                        onResend: controller.resendCode,
                        onChangeEmail: () {
                          _codeController.clear();
                          controller.resetSignIn();
                        },
                      )
                    else
                      _EmailCard(
                        state: state,
                        theme: theme,
                        emailController: _emailController,
                        onSend: () async {
                          await controller.sendCode(_emailController.text);
                          if (mounted) _codeController.clear();
                        },
                      ),
                    const SizedBox(height: 16),
                    _InfoCard(
                      theme: theme,
                      text:
                          'Sign-in uses an email one-time code. This install '
                          'stays linked to the first account that signs in; '
                          'signing out keeps your local books and progress. '
                          'Removing local app data is required to use a '
                          'different account.',
                    ),
                  ],
                ),
              ),
            ),
    );
  }
}

class _UnconfiguredBody extends StatelessWidget {
  const _UnconfiguredBody({required this.theme});

  final ThemeData theme;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 520),
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Column(
            key: const Key('sync-unconfigured'),
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.cloud_off_outlined,
                size: 44,
                color: PageVoiceTokens.of(context).mutedText,
              ),
              const SizedBox(height: 14),
              Text(
                'Sync isn’t configured',
                textAlign: TextAlign.center,
                style: theme.textTheme.titleMedium?.copyWith(
                  fontWeight: FontWeight.w600,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                'Goosh runs fully on this device. Add SUPABASE_URL and '
                'SUPABASE_ANON_KEY at build time to enable optional cloud '
                'sync for progress, highlights, metadata, covers, and '
                'preferences.',
                textAlign: TextAlign.center,
                style: theme.textTheme.bodySmall?.copyWith(
                  height: 1.5,
                  color: PageVoiceTokens.of(context).mutedText,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _EmailCard extends StatelessWidget {
  const _EmailCard({
    required this.state,
    required this.theme,
    required this.emailController,
    required this.onSend,
  });

  final SyncControllerState state;
  final ThemeData theme;
  final TextEditingController emailController;
  final Future<void> Function() onSend;

  @override
  Widget build(BuildContext context) {
    final busy = state.sendingCode || state.verifying;
    return _Card(
      theme: theme,
      children: [
        Semantics(
          header: true,
          child: Text(
            'Sign in with email',
            style: theme.textTheme.titleSmall?.copyWith(
              fontWeight: FontWeight.w600,
            ),
          ),
        ),
        const SizedBox(height: 6),
        Text(
          'We’ll email you a one-time code to verify this device.',
          style: theme.textTheme.bodySmall?.copyWith(
            color: PageVoiceTokens.of(context).mutedText,
            height: 1.4,
          ),
        ),
        const SizedBox(height: 14),
        TextField(
          key: const Key('sync-email-field'),
          controller: emailController,
          enabled: !busy,
          keyboardType: TextInputType.emailAddress,
          autocorrect: false,
          enableSuggestions: false,
          autofillHints: const [AutofillHints.email],
          textInputAction: TextInputAction.done,
          onSubmitted: (_) => onSend(),
          decoration: const InputDecoration(
            labelText: 'Email address',
            hintText: 'you@example.com',
          ),
        ),
        const SizedBox(height: 14),
        Align(
          alignment: AlignmentDirectional.centerStart,
          child: FilledButton(
            key: const Key('sync-send-code'),
            onPressed: busy ? null : onSend,
            child: state.sendingCode
                ? const Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      ),
                      SizedBox(width: 8),
                      Flexible(child: Text('Sending…')),
                    ],
                  )
                : const Text('Send sign-in code'),
          ),
        ),
      ],
    );
  }
}

class _CodeCard extends StatelessWidget {
  const _CodeCard({
    required this.state,
    required this.theme,
    required this.codeController,
    required this.onVerify,
    required this.onResend,
    required this.onChangeEmail,
  });

  final SyncControllerState state;
  final ThemeData theme;
  final TextEditingController codeController;
  final Future<void> Function() onVerify;
  final Future<void> Function() onResend;
  final VoidCallback onChangeEmail;

  @override
  Widget build(BuildContext context) {
    final busy = state.sendingCode || state.verifying;
    return _Card(
      theme: theme,
      children: [
        Semantics(
          header: true,
          child: Text(
            'Enter your sign-in code',
            style: theme.textTheme.titleSmall?.copyWith(
              fontWeight: FontWeight.w600,
            ),
          ),
        ),
        const SizedBox(height: 6),
        Text(
          'Code sent to ${state.pendingEmail ?? ''}',
          key: const Key('sync-pending-email'),
          style: theme.textTheme.bodySmall?.copyWith(
            color: PageVoiceTokens.of(context).mutedText,
          ),
        ),
        const SizedBox(height: 14),
        TextField(
          key: const Key('sync-code-field'),
          controller: codeController,
          enabled: !state.verifying,
          keyboardType: TextInputType.number,
          autocorrect: false,
          enableSuggestions: false,
          autofillHints: const [AutofillHints.oneTimeCode],
          textInputAction: TextInputAction.done,
          onSubmitted: (_) => onVerify(),
          decoration: const InputDecoration(
            labelText: 'Sign-in code',
            hintText: '6-digit code',
          ),
        ),
        const SizedBox(height: 14),
        Wrap(
          spacing: 10,
          runSpacing: 8,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            FilledButton(
              key: const Key('sync-verify-code'),
              onPressed: busy ? null : onVerify,
              child: state.verifying
                  ? const Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        ),
                        SizedBox(width: 8),
                        Flexible(child: Text('Verifying…')),
                      ],
                    )
                  : const Text('Verify code'),
            ),
            OutlinedButton(
              key: const Key('sync-resend-code'),
              onPressed: busy ? null : onResend,
              child: const Text('Resend code'),
            ),
            TextButton(
              key: const Key('sync-change-email'),
              onPressed: busy ? null : onChangeEmail,
              child: const Text('Use a different email'),
            ),
          ],
        ),
      ],
    );
  }
}

class _SignedInCard extends StatelessWidget {
  const _SignedInCard({
    required this.state,
    required this.theme,
    required this.onSyncNow,
    required this.onSignOut,
  });

  final SyncControllerState state;
  final ThemeData theme;
  final Future<void> Function() onSyncNow;
  final Future<void> Function() onSignOut;

  @override
  Widget build(BuildContext context) {
    final email = state.email ?? '';
    final bound = state.boundEmail ?? email;
    return _Card(
      theme: theme,
      children: [
        Row(
          children: [
            CircleAvatar(
              backgroundColor: PageVoiceTokens.of(context).selectedBackground,
              foregroundColor: PageVoiceTokens.of(context).accentText,
              child: const Icon(Icons.person_outline_rounded),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Signed in',
                    style: theme.textTheme.labelSmall?.copyWith(
                      color: PageVoiceTokens.of(context).mutedText,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    email,
                    key: const Key('sync-account-email'),
                    style: theme.textTheme.titleSmall?.copyWith(
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
        const SizedBox(height: 14),
        Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: theme.colorScheme.surfaceContainerHighest.withValues(
              alpha: 0.45,
            ),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Icon(
                    state.offline
                        ? Icons.cloud_off_rounded
                        : Icons.cloud_done_outlined,
                    size: 18,
                    color: state.offline
                        ? PageVoiceTokens.of(context).mutedText
                        : PageVoiceTokens.of(context).success,
                  ),
                  const SizedBox(width: 6),
                  Text(
                    state.offline ? 'Offline' : 'Online',
                    key: const Key('sync-connection-state'),
                    style: theme.textTheme.bodySmall?.copyWith(
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Text(
                      state.pendingChanges == 0
                          ? 'Up to date'
                          : '${state.pendingChanges} pending '
                                '${state.pendingChanges == 1 ? 'change' : 'changes'}',
                      key: const Key('sync-pending-state'),
                      textAlign: TextAlign.end,
                      style: theme.textTheme.bodySmall?.copyWith(
                        fontWeight: FontWeight.w600,
                        color: state.pendingChanges == 0
                            ? PageVoiceTokens.of(context).success
                            : PageVoiceTokens.of(context).accentText,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 6),
              Text(
                'Last synced: ${_formatSyncedAt(state.lastSyncedAt)}',
                key: const Key('sync-last-synced'),
                style: theme.textTheme.bodySmall?.copyWith(
                  fontWeight: FontWeight.w500,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                'This device is linked to $bound.',
                key: const Key('sync-linked-account'),
                style: theme.textTheme.bodySmall?.copyWith(
                  color: PageVoiceTokens.of(context).mutedText,
                  height: 1.4,
                ),
              ),
              if (state.lastConflictCount > 0) ...[
                const SizedBox(height: 6),
                Text(
                  '${state.lastConflictCount} remote '
                  '${state.lastConflictCount == 1 ? 'change was' : 'changes were'} '
                  'kept as your local edits. They will be pushed on the next '
                  'sync.',
                  key: const Key('sync-conflict-summary'),
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: PageVoiceTokens.of(context).accentText,
                    fontWeight: FontWeight.w500,
                    height: 1.4,
                  ),
                ),
              ],
            ],
          ),
        ),
        const SizedBox(height: 14),
        Wrap(
          spacing: 10,
          runSpacing: 8,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            FilledButton.icon(
              key: const Key('sync-now-button'),
              onPressed: state.syncing ? null : onSyncNow,
              icon: state.syncing
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Icon(Icons.sync_rounded, size: 18),
              label: Text(state.syncing ? 'Syncing…' : 'Sync now'),
            ),
            OutlinedButton(
              key: const Key('sync-sign-out-button'),
              onPressed: onSignOut,
              child: const Text('Sign out'),
            ),
          ],
        ),
        if (state.syncing) ...[
          const SizedBox(height: 12),
          const LinearProgressIndicator(minHeight: 2),
        ],
      ],
    );
  }

  static String _formatSyncedAt(DateTime? at) {
    if (at == null) return 'Never';
    final local = at.toLocal();
    String two(int value) => value.toString().padLeft(2, '0');
    return '${local.year}-${two(local.month)}-${two(local.day)} '
        '${two(local.hour)}:${two(local.minute)}';
  }
}

class _Banner extends StatelessWidget {
  const _Banner({
    super.key,
    required this.color,
    required this.textColor,
    required this.icon,
    required this.message,
  });

  final Color color;
  final Color textColor;
  final IconData icon;
  final String message;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      container: true,
      liveRegion: true,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: color,
          borderRadius: BorderRadius.circular(12),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, size: 18, color: textColor),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                message,
                style: PageVoiceType.ui(
                  size: PageVoiceType.label,
                  color: textColor,
                  height: 1.4,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _SyncSkeleton extends StatelessWidget {
  const _SyncSkeleton();

  @override
  Widget build(BuildContext context) {
    final fill = Theme.of(context).colorScheme.surfaceContainerHigh;
    Widget box({double height = 96}) => Container(
      width: double.infinity,
      height: height,
      decoration: BoxDecoration(
        color: fill,
        borderRadius: BorderRadius.circular(PageVoiceRadii.lg),
      ),
    );
    return Semantics(
      label: 'Loading sync settings',
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 640),
          child: ListView(
            padding: const EdgeInsets.fromLTRB(24, 12, 24, 40),
            children: [
              box(height: 44),
              const SizedBox(height: PageVoiceSpace.md),
              box(height: 36),
              const SizedBox(height: PageVoiceSpace.lg),
              box(height: 220),
            ],
          ),
        ),
      ),
    );
  }
}

class _InfoCard extends StatelessWidget {
  const _InfoCard({required this.theme, required this.text});

  final ThemeData theme;
  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 4),
      child: Text(
        text,
        style: theme.textTheme.bodySmall?.copyWith(
          color: PageVoiceTokens.of(context).mutedText,
          height: 1.5,
        ),
      ),
    );
  }
}

class _Card extends StatelessWidget {
  const _Card({required this.theme, required this.children});

  final ThemeData theme;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: theme.colorScheme.surface,
      borderRadius: BorderRadius.circular(16),
      clipBehavior: Clip.antiAlias,
      child: DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(PageVoiceRadii.lg),
        ),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: children,
          ),
        ),
      ),
    );
  }
}
