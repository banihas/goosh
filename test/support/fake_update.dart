import 'package:pagevoice/features/update/apk_installer.dart';
import 'package:pagevoice/features/update/update_download.dart';
import 'package:pagevoice/features/update/update_models.dart';
import 'package:pagevoice/features/update/update_service.dart';

class FakeUpdateService implements UpdateService {
  FakeUpdateService({
    this.result = const UpdateUpToDate(currentVersion: '0.1.0'),
    this.checkError,
    this.downloadHandler,
  });

  UpdateCheckResult result;
  Object? checkError;
  Future<String> Function(
    GithubRelease release,
    void Function(int received, int? totalBytes) onProgress,
    bool Function() isCancelled,
  )?
  downloadHandler;

  int checkCalls = 0;
  final List<String> cleanupKeepNames = <String>[];

  @override
  Future<UpdateCheckResult> checkForUpdate() async {
    checkCalls++;
    final error = checkError;
    if (error != null) throw error;
    return result;
  }

  @override
  Future<String> downloadApk(
    GithubRelease release, {
    required void Function(int received, int? totalBytes) onProgress,
    required bool Function() isCancelled,
  }) {
    final handler = downloadHandler;
    if (handler == null) {
      return Future<String>.error(
        const UpdateDownloadException('download was not stubbed'),
      );
    }
    return handler(release, onProgress, isCancelled);
  }

  @override
  Future<void> cleanupOldDownloads({required String keepFileName}) async {
    cleanupKeepNames.add(keepFileName);
  }
}

class StubApkInstaller implements ApkInstaller {
  StubApkInstaller({
    this.allowed = true,
    this.permissionSettingsError,
    this.installError,
  });

  bool allowed;
  Object? permissionSettingsError;
  Object? installError;
  int permissionSettingsOpened = 0;
  final List<String> installedPaths = <String>[];

  @override
  Future<bool> canRequestPackageInstalls() async => allowed;

  @override
  Future<void> openInstallPermissionSettings() async {
    permissionSettingsOpened++;
    final error = permissionSettingsError;
    if (error != null) throw error;
  }

  @override
  Future<void> installApk(String path) async {
    installedPaths.add(path);
    final error = installError;
    if (error != null) throw error;
  }
}
