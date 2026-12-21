import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// A user-selected local backup file read into memory for validation.
class PickedBackupFile {
  const PickedBackupFile({required this.name, required this.text});

  final String name;
  final String text;
}

/// Raised when the picked file cannot be read or decoded as UTF-8 text.
class BackupFileReadException implements Exception {
  const BackupFileReadException(this.message);

  final String message;

  @override
  String toString() => 'BackupFileReadException: $message';
}

abstract interface class BackupFilePicker {
  Future<PickedBackupFile?> pickBackup();
}

class SystemBackupFilePicker implements BackupFilePicker {
  const SystemBackupFilePicker();

  static const int maxBackupBytes = 25 * 1024 * 1024;

  @override
  Future<PickedBackupFile?> pickBackup() async {
    final file = await FilePicker.pickFile(
      type: FileType.custom,
      allowedExtensions: const ['json'],
    );
    if (file == null) return null;
    final bytes = await file.readAsBytes();
    if (bytes.length > maxBackupBytes) {
      throw const BackupFileReadException(
        'That backup file is larger than 25 MB.',
      );
    }
    try {
      return PickedBackupFile(
        name: file.name,
        text: utf8.decode(bytes),
      );
    } on FormatException {
      throw const BackupFileReadException(
        'That file is not UTF-8 text. Choose a Goosh backup JSON file.',
      );
    }
  }
}

final backupFilePickerProvider = Provider<BackupFilePicker>(
  (ref) => const SystemBackupFilePicker(),
);
