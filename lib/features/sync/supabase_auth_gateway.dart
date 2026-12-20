import 'package:supabase_flutter/supabase_flutter.dart';

import 'sync_auth.dart';

/// Supabase email OTP auth adapter. No gateway method logs tokens, sessions,
/// or email contents; errors are mapped to actionable, key-free messages.
class SupabaseAuthGateway implements SyncAuthGateway {
  SupabaseAuthGateway(this._client);

  final SupabaseClient _client;

  @override
  SyncUser? get currentUser {
    final user = _client.auth.currentUser;
    if (user == null) return null;
    return SyncUser(id: user.id, email: user.email ?? '');
  }

  @override
  Stream<SyncUser?> get authStateChanges {
    return _client.auth.onAuthStateChange.map((state) {
      final user = state.session?.user;
      if (user == null) return null;
      return SyncUser(id: user.id, email: user.email ?? '');
    });
  }

  @override
  Future<void> sendOtp(String email) async {
    try {
      await _client.auth.signInWithOtp(email: email);
    } on AuthException catch (error) {
      throw SyncAuthException(_mapAuthMessage(error, verify: false));
    } catch (_) {
      throw const SyncAuthException(
        'Could not send a sign-in code. Check your connection and email.',
      );
    }
  }

  @override
  Future<SyncUser> verifyOtp({
    required String email,
    required String code,
  }) async {
    try {
      final response = await _client.auth.verifyOTP(
        email: email,
        token: code,
        type: OtpType.email,
      );
      final user = response.user ?? _client.auth.currentUser;
      if (user == null) {
        throw const SyncAuthException(
          'Could not verify that code. Request a new code and try again.',
        );
      }
      return SyncUser(id: user.id, email: user.email ?? '');
    } on SyncAuthException {
      rethrow;
    } on AuthException catch (error) {
      throw SyncAuthException(_mapAuthMessage(error, verify: true));
    } catch (_) {
      throw const SyncAuthException(
        'Could not verify that code. Check your connection and try again.',
      );
    }
  }

  @override
  Future<void> signOut() async {
    try {
      await _client.auth.signOut();
    } catch (_) {
      // Local sign-out state is still cleared by the controller even if the
      // server revoke call fails offline.
    }
  }

  static String _mapAuthMessage(AuthException error, {required bool verify}) {
    final status = error.statusCode;
    final code = error.code?.toLowerCase() ?? '';
    if (status == '429' || code.contains('rate')) {
      return 'Too many requests. Wait a moment and try again.';
    }
    if (verify) {
      return 'That sign-in code is invalid or has expired. Request a new code '
          'and try again.';
    }
    return 'Could not send a sign-in code. Check the email address and try '
        'again.';
  }
}
