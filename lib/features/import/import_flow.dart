import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/data_providers.dart';
import '../../data/pdf_source.dart';
import '../extraction/extraction_types.dart';
import 'file_picker_service.dart';
import 'import_service.dart';
import 'sample_pdf.dart';

const _stages = ['Copying', 'Reading pages', 'Building chapters', 'Done'];

/// Picks a PDF (unless [source] is supplied by drag-and-drop), shows stage
/// progress, displays explicit error dialogs, and opens the reader on success.
Future<void> runImportFlow(
  BuildContext context,
  WidgetRef ref, {
  PickedPdfFile? source,
}) async {
  var picked = source;
  if (picked == null) {
    picked = await ref.read(pdfFilePickerProvider).pickPdf();
    if (picked == null) return;
  }
  if (!context.mounted) return;
  final importSource = picked;
  final service = ref.read(importServiceProvider);
  final result = await showDialog<ImportResult>(
    context: context,
    barrierDismissible: false,
    builder: (dialogContext) => ImportProgressDialog(
      service: service,
      source: importSource,
    ),
  );
  if (!context.mounted) return;
  if (result != null) {
    context.push('/reader/${result.bookId}');
  }
}

/// Loads the bundled sample PDF and runs the normal import pipeline without a
/// picker, then opens the reader.
Future<void> runSampleImportFlow(BuildContext context, WidgetRef ref) async {
  final PickedPdfFile source;
  try {
    final bytes = await ref.read(samplePdfBytesLoaderProvider)();
    source = PickedPdfFile(name: kSamplePdfFileName, bytes: bytes);
  } catch (_) {
    if (context.mounted) {
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(
        const SnackBar(content: Text('Could not load the sample PDF.')),
      );
    }
    return;
  }
  if (!context.mounted) return;
  final service = ref.read(importServiceProvider);
  final result = await showDialog<ImportResult>(
    context: context,
    barrierDismissible: false,
    builder: (dialogContext) =>
        ImportProgressDialog(service: service, source: source),
  );
  if (!context.mounted) return;
  if (result != null) {
    try {
      await ref.read(bookRepositoryProvider).markSamplePdfSeeded();
    } catch (_) {
      // Marking the local onboarding flag is best-effort.
    }
    if (context.mounted) context.push('/reader/${result.bookId}');
  }
}

String importErrorTitle(ExtractionException error) {
  if (error is PasswordProtectedPdfException) return 'Password-protected PDF';
  if (error is ScannedPdfException) return 'Scanned PDF not supported';
  if (error is InsufficientTextPdfException) {
    return 'Not enough text to import';
  }
  return "Couldn't import PDF";
}

class ImportProgressDialog extends StatefulWidget {
  const ImportProgressDialog({
    super.key,
    required this.service,
    required this.source,
  });

  final ImportService service;
  final PickedPdfFile source;

  @override
  State<ImportProgressDialog> createState() => _ImportProgressDialogState();
}

class _ImportProgressDialogState extends State<ImportProgressDialog> {
  ImportProgress _progress = const ImportProgress(stage: 'Copying');
  bool _started = false;
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _start());
  }

  Future<void> _start() async {
    if (_started) return;
    _started = true;
    try {
      final result = await widget.service.importSource(
        widget.source,
        onProgress: (progress) {
          if (!mounted) return;
          setState(() => _progress = progress);
        },
      );
      if (!mounted) return;
      setState(
        () => _progress = ImportProgress(
          stage: 'Done',
          page: _progress.pageCount,
          pageCount: _progress.pageCount,
          bytesCopied: _progress.totalBytes,
          totalBytes: _progress.totalBytes,
        ),
      );
      // Let the final stage render briefly before closing.
      await Future<void>.delayed(const Duration(milliseconds: 250));
      if (mounted) Navigator.of(context).pop(result);
    } on ExtractionException catch (error) {
      if (!mounted) return;
      setState(() => _failed = true);
      await _showError(
        title: importErrorTitle(error),
        message: error.message,
      );
      if (mounted) Navigator.of(context).pop();
    } catch (_) {
      if (!mounted) return;
      setState(() => _failed = true);
      const fallback = PdfExtractionFailedException();
      await _showError(
        title: importErrorTitle(fallback),
        message: fallback.message,
      );
      if (mounted) Navigator.of(context).pop();
    }
  }

  Future<void> _showError({
    required String title,
    required String message,
  }) async {
    await showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: Text(message),
        actions: [
          FilledButton(
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('OK'),
          ),
        ],
      ),
    );
  }

  int get _activeIndex => _stages.indexOf(_progress.stage);

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final activeIndex = _activeIndex < 0 ? 0 : _activeIndex;
    return Dialog(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 440),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(24, 24, 24, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Importing PDF',
                style: theme.textTheme.titleLarge?.copyWith(
                  fontWeight: FontWeight.w600,
                ),
              ),
              const SizedBox(height: 6),
              Text(
                widget.source.name,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: theme.textTheme.bodySmall?.copyWith(
                  color: theme.colorScheme.onSurface.withValues(alpha: 0.6),
                ),
              ),
              const SizedBox(height: 20),
              for (var i = 0; i < _stages.length; i++)
                _StageRow(
                  label: _stages[i],
                  state: i < activeIndex
                      ? _StageState.done
                      : (i == activeIndex
                            ? (_failed
                                  ? _StageState.failed
                                  : _StageState.active)
                            : _StageState.pending),
                  detail: _detailFor(_stages[i]),
                ),
              const SizedBox(height: 16),
              LinearProgressIndicator(
                value: _failed ? 0 : _progressValue(activeIndex),
                minHeight: 4,
                borderRadius: BorderRadius.circular(2),
              ),
            ],
          ),
        ),
      ),
    );
  }

  String? _detailFor(String stage) {
    if (stage == 'Copying' &&
        _progress.totalBytes > 0 &&
        _progress.bytesCopied > 0) {
      final mb = _progress.totalBytes / (1024 * 1024);
      return mb >= 1
          ? '${mb.toStringAsFixed(1)} MB'
          : '${(_progress.totalBytes / 1024).round()} KB';
    }
    if (stage == 'Reading pages' && _progress.pageCount > 0) {
      return 'Page ${_progress.page} of ${_progress.pageCount}';
    }
    if (stage == 'Done' && _progress.pageCount > 0) {
      return '${_progress.pageCount} pages';
    }
    return null;
  }

  double? _progressValue(int activeIndex) {
    final stage = _stages[activeIndex];
    if (stage == 'Copying') {
      if (_progress.totalBytes <= 0) return null;
      return (_progress.bytesCopied / _progress.totalBytes).clamp(0, 1);
    }
    if (stage == 'Reading pages') {
      if (_progress.pageCount <= 0) return null;
      return (_progress.page / _progress.pageCount).clamp(0, 1);
    }
    if (stage == 'Building chapters') return null;
    return 1;
  }
}

enum _StageState { done, active, pending, failed }

class _StageRow extends StatelessWidget {
  const _StageRow({required this.label, required this.state, this.detail});

  final String label;
  final _StageState state;
  final String? detail;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final accent = theme.colorScheme.primary;
    final Widget icon;
    switch (state) {
      case _StageState.done:
        icon = Icon(Icons.check_circle_rounded, size: 20, color: accent);
      case _StageState.active:
        icon = SizedBox(
          width: 20,
          height: 20,
          child: Padding(
            padding: const EdgeInsets.all(2),
            child: CircularProgressIndicator(strokeWidth: 2.2, color: accent),
          ),
        );
      case _StageState.pending:
        icon = Icon(
          Icons.radio_button_unchecked_rounded,
          size: 20,
          color: theme.colorScheme.onSurface.withValues(alpha: 0.3),
        );
      case _StageState.failed:
        icon = Icon(
          Icons.error_outline_rounded,
          size: 20,
          color: theme.colorScheme.error,
        );
    }
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(
        children: [
          icon,
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              label,
              style: theme.textTheme.bodyMedium?.copyWith(
                fontWeight: state == _StageState.active
                    ? FontWeight.w600
                    : FontWeight.w400,
                color: state == _StageState.pending
                    ? theme.colorScheme.onSurface.withValues(alpha: 0.5)
                    : null,
              ),
            ),
          ),
          if (detail != null)
            Text(
              detail!,
              style: theme.textTheme.bodySmall?.copyWith(
                color: theme.colorScheme.onSurface.withValues(alpha: 0.6),
              ),
            ),
        ],
      ),
    );
  }
}
