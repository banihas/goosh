import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../data/data_providers.dart';
import '../../data/database.dart';
import 'network_status.dart';
import 'supabase_auth_gateway.dart';
import 'supabase_sync_gateway.dart';
import 'sync_auth.dart';
import 'sync_engine.dart';
import 'sync_gateway.dart';

final networkStatusProvider = Provider<NetworkStatus>((ref) {
  final status = createNetworkStatus();
  ref.onDispose(status.dispose);
  return status;
});

const Object _syncUnset = Object();

/// Local mutation debounce before pushing while signed in.
final syncDebounceDurationProvider = Provider<Duration>(
  (_) => const Duration(seconds: 3),
);

final syncAuthGatewayProvider = Provider<SyncAuthGateway>((ref) {
  final config = ref.watch(appConfigProvider);
  if (!config.supabaseConfigured) {
    throw StateError('Supabase sync is not configured.');
  }
  return SupabaseAuthGateway(Supabase.instance.client);
});

final syncGatewayProvider = Provider<SyncGateway>((ref) {
  final config = ref.watch(appConfigProvider);
  if (!config.supabaseConfigured) {
    throw StateError('Supabase sync is not configured.');
  }
  return SupabaseSyncGateway(Supabase.instance.client);
});

final syncEngineProvider = Provider<SyncEngine>((ref) {
  return SyncEngine(
    repository: ref.watch(bookRepositoryProvider),
    store: ref.watch(bookStoreProvider),
    gateway: ref.watch(syncGatewayProvider),
    auth: ref.watch(syncAuthGatewayProvider),
  );
});

@immutable
class SyncControllerState {
  const SyncControllerState({
    this.configured = false,
    this.loading = true,
    this.signedIn = false,
    this.email,
    this.boundEmail,
    this.codeSent = false,
    this.pendingEmail,
    this.sendingCode = false,
    this.verifying = false,
    this.syncing = false,
    this.lastSyncedAt,
    this.error,
    this.message,
    this.offline = false,
    this.pendingChanges = 0,
    this.lastConflictCount = 0,
  });

  final bool configured;
  final bool loading;
  final bool signedIn;
  final String? email;
  final String? boundEmail;
  final bool codeSent;
  final String? pendingEmail;
  final bool sendingCode;
  final bool verifying;
  final bool syncing;
  final DateTime? lastSyncedAt;
  final String? error;
  final String? message;

  /// True when the device reports offline or the last sync failed due to
  /// network connectivity.
  final bool offline;

  /// Number of dirty syncable local rows not yet pushed.
  final int pendingChanges;

  /// Remote rows skipped during the last sync because local edits were newer.
  final int lastConflictCount;

  bool get busy => sendingCode || verifying || syncing;

  SyncControllerState copyWith({
    bool? configured,
    bool? loading,
    bool? signedIn,
    Object? email = _syncUnset,
    Object? boundEmail = _syncUnset,
    bool? codeSent,
    Object? pendingEmail = _syncUnset,
    bool? sendingCode,
    bool? verifying,
    bool? syncing,
     Object? lastSyncedAt = _syncUnset,
     Object? error = _syncUnset,
     Object? message = _syncUnset,
     bool? offline,
     int? pendingChanges,
     int? lastConflictCount,
   }) {
    return SyncControllerState(
      configured: configured ?? this.configured,
      loading: loading ?? this.loading,
      signedIn: signedIn ?? this.signedIn,
      email: email == _syncUnset ? this.email : email as String?,
      boundEmail: boundEmail == _syncUnset
          ? this.boundEmail
          : boundEmail as String?,
      codeSent: codeSent ?? this.codeSent,
      pendingEmail: pendingEmail == _syncUnset
          ? this.pendingEmail
          : pendingEmail as String?,
      sendingCode: sendingCode ?? this.sendingCode,
      verifying: verifying ?? this.verifying,
      syncing: syncing ?? this.syncing,
      lastSyncedAt: lastSyncedAt == _syncUnset
          ? this.lastSyncedAt
          : lastSyncedAt as DateTime?,
      error: error == _syncUnset ? this.error : error as String?,
      message: message == _syncUnset ? this.message : message as String?,
      offline: offline ?? this.offline,
      pendingChanges: pendingChanges ?? this.pendingChanges,
      lastConflictCount: lastConflictCount ?? this.lastConflictCount,
    );
  }
}

final syncControllerProvider =
    NotifierProvider<SyncController, SyncControllerState>(SyncController.new);

/// Owns the sync settings UI state, email OTP verification, the single-account
/// device binding, and automatic sync triggers (sign-in, app resume, pause
/// flush, manual sync, and a 3-second debounce after signed-in local edits).
class SyncController extends Notifier<SyncControllerState> {
  bool _initialized = false;
  bool _disposed = false;
  String? _activeUserId;
  String? _refusedUserId;
  bool _verifyInProgress = false;
  Timer? _debounceTimer;
  Duration _debounce = const Duration(seconds: 3);
  int _syncInFlight = 0;
  Future<void> _authTail = Future<void>.value();
  StreamSubscription<SyncUser?>? _authSub;
  StreamSubscription<void>? _mutationSub;
  StreamSubscription<bool>? _networkSub;
  NetworkStatus? _network;
  bool _networkOnline = true;
  bool _syncOfflineFailure = false;
  SyncAuthGateway? _auth;
  SyncEngine? _engine;

  SyncAuthGateway get _authGateway {
    final existing = _auth;
    if (existing != null) return existing;
    final created = ref.read(syncAuthGatewayProvider);
    _auth = created;
    return created;
  }

  SyncEngine get _syncEngine {
    final existing = _engine;
    if (existing != null) return existing;
    final created = ref.read(syncEngineProvider);
    _engine = created;
    return created;
  }

  @override
  SyncControllerState build() {
    ref.onDispose(() {
      _disposed = true;
      _debounceTimer?.cancel();
      _debounceTimer = null;
      _authSub?.cancel();
      _mutationSub?.cancel();
      _networkSub?.cancel();
    });
    final network = ref.watch(networkStatusProvider);
    _network = network;
    _networkOnline = network.isOnline;
    final config = ref.watch(appConfigProvider);
    if (!config.supabaseConfigured) {
      return const SyncControllerState(configured: false, loading: false);
    }
    return SyncControllerState(
      configured: true,
      loading: true,
      offline: !_networkOnline,
    );
  }

  void _updateOffline() {
    if (_disposed || !state.configured) return;
    final offline = !_networkOnline || _syncOfflineFailure;
    if (state.offline != offline) {
      state = state.copyWith(offline: offline);
    }
  }

  Future<void> _refreshPendingChanges() async {
    if (_disposed || !state.configured) return;
    try {
      final count = await ref
          .read(bookRepositoryProvider)
          .getPendingSyncChangeCount();
      if (_disposed) return;
      if (count != state.pendingChanges) {
        state = state.copyWith(pendingChanges: count);
      }
    } catch (_) {
      // Pending count is best-effort UI feedback.
    }
  }

  /// Starts auth/session observation once. Idempotent; safe to call from the
  /// app lifecycle observer and the Sync screen.
  Future<void> initialize() async {
    if (_initialized || _disposed || !state.configured) return;
    _initialized = true;
    _debounce = ref.read(syncDebounceDurationProvider);
    final auth = _authGateway;
    final repository = ref.read(bookRepositoryProvider);
    final NetworkStatus network = _network ?? ref.read(networkStatusProvider);
    _networkOnline = network.isOnline;
    _networkSub ??= network.changes.listen((online) {
      _networkOnline = online;
      _updateOffline();
      if (online && state.configured && state.signedIn) {
        unawaited(syncNow());
      }
    });
    _authSub = auth.authStateChanges.listen((user) {
      if (_verifyInProgress) return;
      unawaited(_enqueueAuth(user).then((_) {}, onError: (_) {}));
    }, onError: (_) {});
    _mutationSub = repository.mutations.listen((_) => _onLocalMutation());

    try {
      final syncState = await repository.getSyncState();
      if (_disposed) return;
      final pending = await repository.getPendingSyncChangeCount();
      state = state.copyWith(
        loading: false,
        boundEmail: syncState.boundEmail,
        lastSyncedAt: syncState.lastSyncedAt,
        pendingChanges: pending,
        offline: !_networkOnline || _syncOfflineFailure,
      );
    } catch (_) {
      if (_disposed) return;
      state = state.copyWith(loading: false);
    }
    final current = auth.currentUser;
    if (current != null && !_disposed) {
      await _enqueueAuth(current);
    } else if (!_disposed && state.loading) {
      state = state.copyWith(loading: false);
    }
  }

  Future<void> sendCode(String rawEmail) async {
    if (!state.configured || state.sendingCode || state.verifying) return;
    final email = rawEmail.trim().toLowerCase();
    if (!_looksLikeEmail(email)) {
      state = state.copyWith(
        error: 'Enter a valid email address.',
        message: null,
      );
      return;
    }
    state = state.copyWith(
      sendingCode: true,
      error: null,
      message: null,
      pendingEmail: email,
      codeSent: false,
    );
    try {
      await _authGateway.sendOtp(email);
      if (_disposed) return;
      state = state.copyWith(
        sendingCode: false,
        codeSent: true,
        pendingEmail: email,
        error: null,
        message: 'We sent a sign-in code to $email.',
      );
    } on SyncAuthException catch (error) {
      if (_disposed) return;
      state = state.copyWith(
        sendingCode: false,
        error: error.message,
        message: null,
      );
    } catch (_) {
      if (_disposed) return;
      state = state.copyWith(
        sendingCode: false,
        error:
            'Could not send a sign-in code. Check your connection and try '
            'again.',
        message: null,
      );
    }
  }

  Future<void> resendCode() async {
    final email = state.pendingEmail;
    if (!state.configured ||
        email == null ||
        state.sendingCode ||
        state.verifying) {
      return;
    }
    state = state.copyWith(sendingCode: true, error: null, message: null);
    try {
      await _authGateway.sendOtp(email);
      if (_disposed) return;
      state = state.copyWith(
        sendingCode: false,
        codeSent: true,
        pendingEmail: email,
        error: null,
        message: 'We sent a new sign-in code to $email.',
      );
    } on SyncAuthException catch (error) {
      if (_disposed) return;
      state = state.copyWith(
        sendingCode: false,
        error: error.message,
        message: null,
      );
    } catch (_) {
      if (_disposed) return;
      state = state.copyWith(
        sendingCode: false,
        error:
            'Could not send a sign-in code. Check your connection and try '
            'again.',
        message: null,
      );
    }
  }

  void resetSignIn() {
    if (state.sendingCode || state.verifying) return;
    state = state.copyWith(
      codeSent: false,
      pendingEmail: null,
      error: null,
      message: null,
    );
  }

  Future<void> verifyCode(String code) async {
    if (!state.configured || state.verifying) return;
    final email = state.pendingEmail;
    final trimmed = code.trim();
    if (email == null || email.isEmpty) {
      state = state.copyWith(
        error: 'Request a sign-in code first.',
        message: null,
      );
      return;
    }
    if (trimmed.isEmpty) {
      state = state.copyWith(
        error: 'Enter the sign-in code from your email.',
        message: null,
      );
      return;
    }
    state = state.copyWith(verifying: true, error: null, message: null);
    _verifyInProgress = true;
    try {
      final user = await _authGateway.verifyOtp(email: email, code: trimmed);
      _verifyInProgress = false;
      await _enqueueAuth(user);
      if (_disposed) return;
      final accepted = state.signedIn && state.email == user.email;
      state = state.copyWith(
        verifying: false,
        codeSent: accepted ? false : state.codeSent,
        pendingEmail: accepted ? null : state.pendingEmail,
      );
    } on SyncAuthException catch (error) {
      _verifyInProgress = false;
      if (_disposed) return;
      state = state.copyWith(
        verifying: false,
        error: error.message,
        message: null,
      );
    } catch (_) {
      _verifyInProgress = false;
      if (_disposed) return;
      state = state.copyWith(
        verifying: false,
        error:
            'Could not verify that code. Check your connection and try again.',
        message: null,
      );
    } finally {
      _verifyInProgress = false;
    }
  }

  Future<void> signOut() async {
    if (!state.configured) return;
    _debounceTimer?.cancel();
    _debounceTimer = null;
    try {
      await _authGateway.signOut();
    } catch (_) {}
    _activeUserId = null;
    _verifyInProgress = false;
    if (_disposed) return;
    state = state.copyWith(
      loading: false,
      signedIn: false,
      email: null,
      codeSent: false,
      pendingEmail: null,
      verifying: false,
      error: null,
      message: 'Signed out. Local books and progress stay on this device.',
    );
  }

  /// Manual/triggered sync. Safe to call concurrently; [SyncEngine] serializes
  /// actual runs and [SyncController] keeps the spinner stable until all finish.
  Future<void> syncNow() async {
    if (!state.configured || _disposed) return;
    final auth = _authGateway;
    if (!state.signedIn || auth.currentUser == null) return;
    if (!_networkOnline) {
      _updateOffline();
      await _refreshPendingChanges();
      return;
    }
    _syncInFlight++;
    state = state.copyWith(syncing: true, error: null);
    try {
      final result = await _syncEngine.syncNow();
      if (_disposed) return;
      if (result.outcome == SyncOutcome.notSignedIn) {
        _activeUserId = null;
        state = state.copyWith(
          signedIn: false,
          email: null,
          error: 'Your sync session ended. Sign in again to sync.',
        );
        return;
      }
      _syncOfflineFailure = false;
      final row = await ref.read(bookRepositoryProvider).getSyncState();
      final pending = await ref
          .read(bookRepositoryProvider)
          .getPendingSyncChangeCount();
      if (_disposed) return;
      final conflicts = result.conflicts;
      state = state.copyWith(
        syncing: _syncInFlight > 1,
        lastSyncedAt: result.lastSyncedAt ?? row.lastSyncedAt,
        boundEmail: row.boundEmail,
        error: null,
        message: conflicts > 0
            ? 'Sync complete. $conflicts remote '
                  '${conflicts == 1 ? 'change was' : 'changes were'} kept as '
                  'local edits and will push on the next sync.'
            : 'Sync complete.',
        pendingChanges: pending,
        lastConflictCount: conflicts,
        offline: !_networkOnline,
      );
      // Metadata-only cloud books may have just downloaded covers into the
      // local blob store; refresh any cached cover futures.
      ref.invalidate(bookCoverBytesProvider);
    } on SyncAccountMismatchException catch (error) {
      try {
        await auth.signOut();
      } catch (_) {}
      _activeUserId = null;
      if (_disposed) return;
      state = state.copyWith(
        signedIn: false,
        email: null,
        error: error.message,
        message: null,
      );
    } on SyncException catch (error) {
      if (_disposed) return;
      state = state.copyWith(error: error.message, message: null);
    } catch (_) {
      if (_disposed) return;
      _syncOfflineFailure = true;
      state = state.copyWith(
        error: 'Sync failed. Check your connection and try again.',
        message: null,
        offline: !_networkOnline || _syncOfflineFailure,
      );
    } finally {
      _syncInFlight = _syncInFlight > 0 ? _syncInFlight - 1 : 0;
      if (!_disposed) {
        state = state.copyWith(syncing: _syncInFlight > 0);
      }
    }
  }

  void onAppResume() {
    if (!state.configured || _disposed) return;
    if (!_initialized) {
      unawaited(initialize());
      return;
    }
    if (state.signedIn) {
      _debounceTimer?.cancel();
      _debounceTimer = null;
      unawaited(syncNow());
    }
  }

  void onAppPause() {
    if (!state.configured || _disposed) return;
    _debounceTimer?.cancel();
    _debounceTimer = null;
    if (state.signedIn) unawaited(syncNow());
  }

  void _onLocalMutation() {
    if (_disposed || !state.configured) return;
    unawaited(_refreshPendingChanges());
    if (!state.signedIn) return;
    _debounceTimer?.cancel();
    _debounceTimer = Timer(_debounce, () {
      _debounceTimer = null;
      unawaited(syncNow());
    });
  }

  Future<bool> _enqueueAuth(SyncUser? user) {
    final completer = Completer<bool>();
    _authTail = _authTail.then((_) async {
      try {
        final result = await _handleAuthUser(user);
        if (!completer.isCompleted) completer.complete(result);
      } catch (error, stackTrace) {
        if (!completer.isCompleted) {
          completer.completeError(error, stackTrace);
        }
      }
    });
    return completer.future;
  }

  Future<bool> _handleAuthUser(SyncUser? user) async {
    if (_disposed) return false;
    if (user == null) {
      _activeUserId = null;
      if (state.signedIn || state.email != null || state.loading) {
        state = state.copyWith(loading: false, signedIn: false, email: null);
      }
      return true;
    }
    if (_refusedUserId == user.id) {
      // Late signed-in event for an account already refused on this install.
      if (_authGateway.currentUser?.id == user.id) {
        try {
          await _authGateway.signOut();
        } catch (_) {}
      }
      if (state.signedIn || state.email != null || state.loading) {
        state = state.copyWith(loading: false, signedIn: false, email: null);
      }
      return false;
    }
    if (state.signedIn &&
        _activeUserId == user.id &&
        state.email == user.email) {
      return true;
    }
    final repository = ref.read(bookRepositoryProvider);
    SyncStateRow syncState;
    try {
      syncState = await repository.getSyncState();
    } catch (_) {
      if (!_disposed) {
        state = state.copyWith(
          loading: false,
          error: 'Could not read local sync state.',
          message: null,
        );
      }
      return false;
    }
    if (_disposed) return false;
    if (syncState.userId == null) {
      try {
        await repository.bindSyncUser(user.id, email: user.email);
      } catch (_) {
        if (!_disposed) {
          state = state.copyWith(
            loading: false,
            error: 'Could not link this device to your account.',
            message: null,
          );
        }
        return false;
      }
      syncState = await repository.getSyncState();
    } else if (syncState.userId != user.id) {
      final linkedEmail =
          (syncState.boundEmail != null && syncState.boundEmail!.isNotEmpty)
          ? syncState.boundEmail!
          : user.email;
      _refusedUserId = user.id;
      _activeUserId = null;
      try {
        await _authGateway.signOut();
      } catch (_) {}
      if (_disposed) return false;
      state = state.copyWith(
        loading: false,
        signedIn: false,
        email: null,
        boundEmail: syncState.boundEmail,
        codeSent: false,
        pendingEmail: null,
        error:
            'Goosh is linked to $linkedEmail. Remove local app data to use '
            'another account.',
        message: null,
      );
      return false;
    }
    if (_disposed) return false;
    _activeUserId = user.id;
    _refusedUserId = null;
    state = state.copyWith(
      loading: false,
      signedIn: true,
      email: user.email,
      boundEmail: syncState.boundEmail ?? user.email,
      error: null,
      message: 'Signed in as ${user.email}.',
      codeSent: false,
      pendingEmail: null,
      lastConflictCount: 0,
    );
    unawaited(_refreshPendingChanges());
    unawaited(syncNow());
    return true;
  }

  /// Refreshes the dirty/pending count (for Sync screen init or manual refresh).
  Future<void> refreshPendingChanges() => _refreshPendingChanges();

  static bool _looksLikeEmail(String email) {
    if (email.isEmpty || email.contains(' ') || email.contains('\n')) {
      return false;
    }
    final at = email.indexOf('@');
    if (at <= 0 || at != email.lastIndexOf('@')) return false;
    final domain = email.substring(at + 1);
    return domain.contains('.') &&
        !domain.startsWith('.') &&
        !domain.endsWith('.');
  }
}
