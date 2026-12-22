import 'package:flutter/services.dart';

class ApkInstallException implements Exception {
  const ApkInstallException(this.message);
  final String message;

  @override
  String toString() => message;
}

abstract class ApkInstaller {
  /// Whether Android allows this app to request installing packages
  /// ("Install unknown apps"). Always true before Android 8.0.
  Future<bool> canRequestPackageInstalls();

  /// Opens the system "Install unknown apps" screen for Goosh.
  Future<void> openInstallPermissionSettings();

  /// Opens the Android package installer for the downloaded APK file at [path].
  Future<void> installApk(String path);
}

class MethodChannelApkInstaller implements ApkInstaller {
  const MethodChannelApkInstaller();

  static const MethodChannel _channel = MethodChannel(
    'com.pagevoice.pagevoice/installer',
  );

  @override
  Future<bool> canRequestPackageInstalls() async {
    try {
      final allowed = await _channel.invokeMethod<bool>(
        'canRequestPackageInstalls',
      );
      return allowed ?? false;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }

  @override
  Future<void> openInstallPermissionSettings() async {
    try {
      await _channel.invokeMethod<void>('openInstallPermissionSettings');
    } on MissingPluginException {
      throw const ApkInstallException(
        'Install permission settings are unavailable on this platform.',
      );
    } on PlatformException catch (error) {
      throw ApkInstallException(
        error.message ?? 'Could not open the install permission settings.',
      );
    }
  }

  @override
  Future<void> installApk(String path) async {
    try {
      await _channel.invokeMethod<void>('installApk', <String, String>{
        'path': path,
      });
    } on MissingPluginException {
      throw const ApkInstallException(
        'The Android package installer is unavailable on this platform.',
      );
    } on PlatformException catch (error) {
      throw ApkInstallException(
        error.message ?? 'Could not open the Android package installer.',
      );
    }
  }
}
