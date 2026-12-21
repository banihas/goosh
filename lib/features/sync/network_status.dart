import 'network_status_io.dart'
    if (dart.library.js_interop) 'network_status_web.dart'
    as platform;

/// Lightweight local connectivity hint used by Sync & Account. It never makes
/// network requests: web reads `navigator.onLine` + online/offline events;
/// Android assumes online and relies on sync failures to surface offline state.
abstract interface class NetworkStatus {
  bool get isOnline;
  Stream<bool> get changes;
  void dispose();
}

NetworkStatus createNetworkStatus() => platform.createPlatformNetworkStatus();
