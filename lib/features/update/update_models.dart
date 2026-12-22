import 'dart:convert';

/// Semantic version used to compare the running app against GitHub releases.
class SemanticVersion implements Comparable<SemanticVersion> {
  const SemanticVersion(
    this.major,
    this.minor,
    this.patch, [
    this.prerelease = const <String>[],
  ]);

  final int major;
  final int minor;
  final int patch;
  final List<String> prerelease;

  static final RegExp _digits = RegExp(r'^\d+$');

  static SemanticVersion? tryParse(String raw) {
    var value = raw.trim();
    if (value.startsWith('v') || value.startsWith('V')) {
      value = value.substring(1);
    }
    final plus = value.indexOf('+');
    if (plus >= 0) value = value.substring(0, plus);
    final dash = value.indexOf('-');
    var core = value;
    var pre = '';
    if (dash >= 0) {
      core = value.substring(0, dash);
      pre = value.substring(dash + 1);
    }
    if (core.isEmpty) return null;
    final parts = core.split('.');
    if (parts.length > 3) return null;
    final numbers = <int>[];
    for (final part in parts) {
      if (part.isEmpty || !_digits.hasMatch(part)) return null;
      numbers.add(int.parse(part));
    }
    while (numbers.length < 3) {
      numbers.add(0);
    }
    final preParts = pre.isEmpty ? const <String>[] : pre.split('.');
    return SemanticVersion(
      numbers[0],
      numbers[1],
      numbers[2],
      List.unmodifiable(preParts),
    );
  }

  @override
  int compareTo(SemanticVersion other) {
    if (major != other.major) return major < other.major ? -1 : 1;
    if (minor != other.minor) return minor < other.minor ? -1 : 1;
    if (patch != other.patch) return patch < other.patch ? -1 : 1;
    return _comparePrerelease(prerelease, other.prerelease);
  }

  bool isNewerThan(SemanticVersion other) => compareTo(other) > 0;

  static int _comparePrerelease(List<String> left, List<String> right) {
    if (left.isEmpty && right.isEmpty) return 0;
    // A release without a prerelease suffix is newer than any prerelease.
    if (left.isEmpty) return 1;
    if (right.isEmpty) return -1;
    final length = left.length > right.length ? left.length : right.length;
    for (var i = 0; i < length; i++) {
      if (i >= left.length) return -1;
      if (i >= right.length) return 1;
      final l = left[i];
      final r = right[i];
      if (l == r) continue;
      final lNum = _digits.hasMatch(l);
      final rNum = _digits.hasMatch(r);
      if (lNum && rNum) {
        return int.parse(l) < int.parse(r) ? -1 : 1;
      }
      if (lNum != rNum) return lNum ? -1 : 1;
      return l.compareTo(r);
    }
    return 0;
  }

  @override
  String toString() {
    final base = '$major.$minor.$patch';
    return prerelease.isEmpty ? base : '$base-${prerelease.join('.')}';
  }

  @override
  bool operator ==(Object other) =>
      other is SemanticVersion &&
      other.major == major &&
      other.minor == minor &&
      other.patch == patch &&
      _listEquals(other.prerelease, prerelease);

  @override
  int get hashCode =>
      Object.hash(major, minor, patch, Object.hashAll(prerelease));

  static bool _listEquals(List<String> a, List<String> b) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] != b[i]) return false;
    }
    return true;
  }
}

String normalizeVersion(String raw) {
  final trimmed = raw.trim();
  if (trimmed.startsWith('v') || trimmed.startsWith('V')) {
    return trimmed.substring(1);
  }
  return trimmed;
}

/// Compares two versions; unparseable inputs compare equal.
int compareVersions(String a, String b) {
  final left = SemanticVersion.tryParse(a);
  final right = SemanticVersion.tryParse(b);
  if (left == null || right == null) return 0;
  return left.compareTo(right);
}

bool isNewerVersion(String candidate, String current) {
  final next = SemanticVersion.tryParse(candidate);
  if (next == null) return false;
  final running = SemanticVersion.tryParse(current);
  if (running == null) return true;
  return next.isNewerThan(running);
}

class GithubReleaseAsset {
  const GithubReleaseAsset({
    required this.name,
    required this.sizeBytes,
    required this.downloadUrl,
  });

  final String name;
  final int sizeBytes;
  final Uri downloadUrl;

  static GithubReleaseAsset? tryParse(Object? json) {
    if (json is! Map) return null;
    final name = json['name'];
    final url = json['browser_download_url'];
    if (name is! String || name.trim().isEmpty || url is! String) return null;
    final uri = Uri.tryParse(url.trim());
    if (uri == null || !uri.hasScheme) return null;
    final rawSize = json['size'];
    final size = rawSize is int ? rawSize : int.tryParse('$rawSize') ?? 0;
    return GithubReleaseAsset(
      name: name.trim(),
      sizeBytes: size < 0 ? 0 : size,
      downloadUrl: uri,
    );
  }
}

class GithubRelease {
  const GithubRelease({
    required this.tagName,
    required this.name,
    required this.body,
    required this.draft,
    required this.prerelease,
    required this.publishedAt,
    required this.htmlUrl,
    required this.assets,
  });

  final String tagName;
  final String name;
  final String body;
  final bool draft;
  final bool prerelease;
  final DateTime? publishedAt;
  final Uri? htmlUrl;
  final List<GithubReleaseAsset> assets;

  String get version => normalizeVersion(tagName);
  SemanticVersion? get semanticVersion => SemanticVersion.tryParse(tagName);
  bool get isPublishedStable => !draft && !prerelease;

  GithubReleaseAsset? get apkAsset {
    for (final asset in assets) {
      if (asset.name == 'Goosh-Android.apk') return asset;
    }
    for (final asset in assets) {
      if (asset.name.toLowerCase().endsWith('.apk')) return asset;
    }
    return null;
  }

  static GithubRelease? tryParse(Object? json) {
    if (json is! Map) return null;
    final tag = json['tag_name'];
    if (tag is! String || tag.trim().isEmpty) return null;
    final rawAssets = json['assets'];
    final parsedAssets = <GithubReleaseAsset>[];
    if (rawAssets is List) {
      for (final item in rawAssets) {
        final asset = GithubReleaseAsset.tryParse(item);
        if (asset != null) parsedAssets.add(asset);
      }
    }
    final rawPublished = json['published_at'];
    final rawHtml = json['html_url'];
    return GithubRelease(
      tagName: tag.trim(),
      name: json['name'] is String ? json['name'] as String : tag.trim(),
      body: json['body'] is String ? json['body'] as String : '',
      draft: json['draft'] == true,
      prerelease: json['prerelease'] == true,
      publishedAt: rawPublished is String
          ? DateTime.tryParse(rawPublished)
          : null,
      htmlUrl: rawHtml is String ? Uri.tryParse(rawHtml) : null,
      assets: List.unmodifiable(parsedAssets),
    );
  }
}

sealed class UpdateCheckResult {
  const UpdateCheckResult();
}

class UpdateAvailable extends UpdateCheckResult {
  const UpdateAvailable(this.release);
  final GithubRelease release;
}

class UpdateUpToDate extends UpdateCheckResult {
  const UpdateUpToDate({required this.currentVersion, this.latestVersion});
  final String currentVersion;
  final String? latestVersion;
}

class UpdateCheckFailed extends UpdateCheckResult {
  const UpdateCheckFailed(this.message, {this.rateLimited = false});
  final String message;
  final bool rateLimited;
}

/// Device-local update preferences persisted on the app settings row.
class UpdatePreferences {
  const UpdatePreferences({this.lastCheckedAt, this.skippedVersion});

  final DateTime? lastCheckedAt;
  final String? skippedVersion;

  static const UpdatePreferences empty = UpdatePreferences();

  bool isDue(DateTime now, {Duration interval = const Duration(hours: 24)}) {
    final last = lastCheckedAt;
    if (last == null) return true;
    final elapsed = now.difference(last);
    return elapsed.isNegative || elapsed >= interval;
  }

  UpdatePreferences copyWith({
    DateTime? lastCheckedAt,
    String? skippedVersion,
    bool clearSkippedVersion = false,
  }) {
    return UpdatePreferences(
      lastCheckedAt: lastCheckedAt ?? this.lastCheckedAt,
      skippedVersion: clearSkippedVersion
          ? null
          : (skippedVersion ?? this.skippedVersion),
    );
  }

  String encode() {
    return jsonEncode(<String, Object?>{
      if (lastCheckedAt != null)
        'lastCheckedAt': lastCheckedAt!.toUtc().millisecondsSinceEpoch,
      if (skippedVersion != null) 'skippedVersion': skippedVersion,
    });
  }

  static UpdatePreferences decode(String? raw) {
    if (raw == null || raw.trim().isEmpty) return empty;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return empty;
      final rawChecked = decoded['lastCheckedAt'];
      DateTime? checked;
      if (rawChecked is int) {
        checked = DateTime.fromMillisecondsSinceEpoch(rawChecked, isUtc: true);
      } else if (rawChecked is String) {
        checked = DateTime.tryParse(rawChecked);
      }
      final skipped = decoded['skippedVersion'];
      return UpdatePreferences(
        lastCheckedAt: checked,
        skippedVersion: skipped is String && skipped.trim().isNotEmpty
            ? skipped.trim()
            : null,
      );
    } catch (_) {
      return empty;
    }
  }
}
