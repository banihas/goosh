import 'dart:async';

import 'network_status.dart';

NetworkStatus createPlatformNetworkStatus() => const IoNetworkStatus();

class IoNetworkStatus implements NetworkStatus {
  const IoNetworkStatus();

  @override
  bool get isOnline => true;

  @override
  Stream<bool> get changes => const Stream<bool>.empty();

  @override
  void dispose() {}
}
