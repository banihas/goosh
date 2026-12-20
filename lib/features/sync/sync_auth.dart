import 'sync_models.dart';

export 'sync_models.dart';

/// Authentication contract for the sync settings flow. Production wraps
/// Supabase email one-time-code auth; tests use an in-memory fake.
abstract interface class SyncAuthGateway {
  /// The currently authenticated user, or null when signed out/session expired.
  SyncUser? get currentUser;

  /// Emits signed-in/signed-out transitions, including restored sessions.
  Stream<SyncUser?> get authStateChanges;

  /// Sends an email one-time sign-in code ([signInWithOtp]).
  Future<void> sendOtp(String email);

  /// Verifies the email one-time code ([verifyOTP]) and returns the user.
  Future<SyncUser> verifyOtp({required String email, required String code});

  /// Signs out locally/remotely without touching local library data.
  Future<void> signOut();
}
