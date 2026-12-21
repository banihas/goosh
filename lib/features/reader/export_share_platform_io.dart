import 'package:flutter/services.dart';

/// Native Android sharing uses the Goosh method channel rather than Web Share.
bool get supportsPlatformShare => false;

Future<void> shareTextPlatform({
  required String subject,
  required String text,
}) async {
  await const MethodChannel('com.pagevoice.pagevoice/share').invokeMethod<void>(
    'shareText',
    <String, String>{'subject': subject, 'text': text},
  );
}
