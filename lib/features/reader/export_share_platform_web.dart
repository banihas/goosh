import 'dart:js_interop';
import 'dart:js_interop_unsafe';

import 'package:web/web.dart' as web;

/// True when the browser exposes the Web Share API (typically mobile browsers
/// and some desktop platforms; requires a secure context).
bool get supportsPlatformShare {
  try {
    final navigator = globalContext['navigator'];
    return navigator != null && (navigator as JSObject).has('share');
  } catch (_) {
    return false;
  }
}

Future<void> shareTextPlatform({
  required String subject,
  required String text,
}) async {
  if (!supportsPlatformShare) {
    throw StateError('Web Share API is not available.');
  }
  await web.window.navigator.share(web.ShareData(title: subject, text: text)).toDart;
}
