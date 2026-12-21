import 'dart:js_interop';

import 'package:web/web.dart' as web;

Future<bool>? _persistFuture;

/// Best-effort Storage API persistence request once the browser has local
/// library data to protect. Browsers may grant or deny silently; failures
/// never affect storage writes.
Future<bool> requestPersistentStorage() => _persistFuture ??= _persist();

Future<bool> _persist() async {
  try {
    final storage = web.window.navigator.storage;
    if ((await storage.persisted().toDart).toDart) return true;
    return (await storage.persist().toDart).toDart;
  } catch (_) {
    return false;
  }
}
