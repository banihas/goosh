import 'dart:async';
import 'dart:js_interop';

import 'package:web/web.dart' as web;

import 'network_status.dart';

NetworkStatus createPlatformNetworkStatus() => WebNetworkStatus();

class WebNetworkStatus implements NetworkStatus {
  WebNetworkStatus() {
    _onlineListener = ((web.Event _) {
      if (!_changes.isClosed) _changes.add(isOnline);
    }).toJS;
    _offlineListener = ((web.Event _) {
      if (!_changes.isClosed) _changes.add(isOnline);
    }).toJS;
    try {
      web.window.addEventListener('online', _onlineListener);
      web.window.addEventListener('offline', _offlineListener);
    } catch (_) {}
  }

  final StreamController<bool> _changes = StreamController<bool>.broadcast();
  late final web.EventListener _onlineListener;
  late final web.EventListener _offlineListener;

  @override
  bool get isOnline {
    try {
      return web.window.navigator.onLine;
    } catch (_) {
      return true;
    }
  }

  @override
  Stream<bool> get changes => _changes.stream;

  @override
  void dispose() {
    try {
      web.window.removeEventListener('online', _onlineListener);
      web.window.removeEventListener('offline', _offlineListener);
    } catch (_) {}
    _changes.close();
  }
}
