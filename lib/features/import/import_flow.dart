import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/data_providers.dart';
import '../../data/pdf_source.dart';
import '../../ui/theme.dart';
import '../extraction/extraction_types.dart';
import '../ocr/ocr_engine.dart';
import 'file_picker_service.dart';
import 'import_service.dart';
import 'sample_pdf.dart';

const _stages = ['Copying', 'Reading pages', 'Building chapters', 'Done'];

/// Upfront expectation shown wherever an import starts (picker triggers, drop
/// overlay, empty states, and the progress dialog).
const String kImportSupportHint =
    'Text-based PDFs import directly. Scanned PDFs can use on-device OCR when '
    'available; password-protected PDFs aren’t supported.';

sealed class ImportDialogResult {
  const ImportDialogResult();
}

class ImportDialogSuccess extends ImportDialogResult {
  const ImportDialogSuccess(this.result);

  final ImportResult result;
}

class ImportDialogCancelled extends ImportDialogResult {
  const ImportDialogCancelled();
}

class ImportDialogChooseAnother extends ImportDialogResult {
  const ImportDialogChooseAnother();
}

class ImportDialogBack extends ImportDialogResult {
  const ImportDialogBack();
}

/// Picks a PDF (unless [source] is supplied by drag-and-drop), shows staged
/// progress with Cancel, and opens the reader on success. Errors stay in the
/// dialog with Choose another file / Back / Retry recovery actions.
Future<void> runImportFlow(
  BuildContext context,
  WidgetRef ref, {
  PickedPdfFile? source,
}) async {
  var picked = source;
  while (true) {
    if (picked == null) {
      picked = await ref.read(pdfFilePickerProvider).pickPdf();
      if (picked == null) return;
    }
    if (!context.mounted) return;
    final importSource = picked;
    final service = ref.read(importServiceProvider);
    final outcome = await showDialog<ImportDialogResult>(
      context: context,
      barrierDismissible: false,
      animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
      builder: (dialogContext) =>
          ImportProgressDialog(service: service, source: importSource),
    );
    if (!context.mounted) return;
    switch (outcome) {
      case ImportDialogSuccess(:final result):
        context.push('/reader/${result.bookId}');
        return;
      case ImportDialogCancelled():
        ScaffoldMessenger.maybeOf(context)
            ?.showSnackBar(const SnackBar(content: Text('Import cancelled.')));
        return;
      case ImportDialogBack():
        return;
      case ImportDialogChooseAnother():
        picked = null;
        continue;
      case null:
        return;
    }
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
  final outcome = await showDialog<ImportDialogResult>(
    context: context,
    barrierDismissible: false,
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (dialogContext) =>
        ImportProgressDialog(service: service, source: source),
  );
  if (!context.mounted) return;
  switch (outcome) {
    case ImportDialogSuccess(:final result):
      try {
        await ref.read(bookRepositoryProvider).markSamplePdfSeeded();
      } catch (_) {
        // Marking the local onboarding flag is best-effort.
      }
      if (context.mounted) context.push('/reader/${result.bookId}');
      return;
    case ImportDialogChooseAnother():
      await runImportFlow(context, ref);
      return;
    case ImportDialogCancelled():
      ScaffoldMessenger.maybeOf(context)
          ?.showSnackBar(const SnackBar(content: Text('Import cancelled.')));
      return;
    case ImportDialogBack():
    case null:
      return;
  }
}

String importErrorTitle(ExtractionException error, {bool ocrAvailable = false}) {
  if (error is PasswordProtectedPdfException) return 'Password-protected PDF';
  if (error is ScannedPdfException) {
    return ocrAvailable ? 'Scanned PDF detected' : 'Scanned PDF not supported';
  }
  if (error is InsufficientTextPdfException) {
    return ocrAvailable ? 'Not enough text — OCR available' : 'Not enough text to import';
  }
  if (error is OcrUnavailableException) return 'On-device OCR unavailable';
  if (error is OcrPageLimitException) return 'Too many pages for OCR';
  if (error is OcrFailedException) return "OCR couldn't read this PDF";
  if (error is OcrNoTextException) return 'No readable text found';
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
  ImportCancellationToken _cancelToken = ImportCancellationToken();
  bool _running = false;
  bool _failed = false;
  bool _done = false;
  bool _needsOcr = false;
  bool _ocrAttempted = false;
  OcrCapability? _ocrCapability;
  int? _ocrPageCount;
  String? _errorTitle;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _loadOcrCapability();
      _start();
    });
  }

  Future<void> _loadOcrCapability() async {
    try {
      final capability = await widget.service.ocrCapability();
      if (mounted) setState(() => _ocrCapability = capability);
    } catch (_) {
      if (mounted) {
        setState(() => _ocrCapability = const OcrCapability.unavailable());
      }
    }
  }

  Future<void> _start({bool? useOcr}) async {
    if (_running) return;
    _running = true;
    final ocrRun = useOcr ?? _ocrAttempted;
    if (ocrRun) _ocrAttempted = true;
    _cancelToken = ImportCancellationToken();
    final token = _cancelToken;
    if (mounted) {
      setState(() {
        _failed = false;
        _done = false;
        _needsOcr = false;
        _errorTitle = null;
        _errorMessage = null;
        _progress = const ImportProgress(stage: 'Copying');
      });
    }
    try {
      void onProgress(ImportProgress progress) {
        if (!mounted || token.isCancelled) return;
        setState(() => _progress = progress);
      }
      final result = ocrRun
          ? await widget.service.importWithOcr(
              widget.source,
              onProgress: onProgress,
              cancelToken: token,
            )
          : await widget.service.importSource(
              widget.source,
              onProgress: onProgress,
              cancelToken: token,
            );
      if (!mounted || token.isCancelled) return;
      setState(() {
        _done = true;
        _progress = ImportProgress(
          stage: 'Done',
          page: _progress.pageCount,
          pageCount: _progress.pageCount,
          bytesCopied: _progress.totalBytes,
          totalBytes: _progress.totalBytes,
        );
      });
      // Let the final stage render briefly before closing.
      await Future<void>.delayed(const Duration(milliseconds: 250));
      if (mounted && !token.isCancelled) {
        Navigator.of(context).pop(ImportDialogSuccess(result));
      }
    } on ImportCancelledException {
      if (mounted && !token.isCancelled) {
        Navigator.of(context).pop(const ImportDialogCancelled());
      }
    } on ExtractionException catch (error) {
      if (!mounted || token.isCancelled) return;
      final capability = _ocrCapability ?? await widget.service.ocrCapability();
      if (!mounted || token.isCancelled) return;
      _ocrCapability = capability;
      final ocrEligible =
          error is ScannedPdfException ||
          error is InsufficientTextPdfException;
      if (!ocrRun && ocrEligible && capability.available) {
        setState(() {
          _needsOcr = true;
          _failed = false;
          _errorTitle = null;
          _errorMessage = null;
          _ocrPageCount =
              error is ScannedPdfException
                  ? error.pageCount
                  : (error as InsufficientTextPdfException).pageCount;
        });
        return;
      }
      setState(() {
        _failed = true;
        _errorTitle = importErrorTitle(
          error,
          ocrAvailable: capability.available && ocrRun == false,
        );
        _errorMessage = ocrEligible && !capability.available
            ? '${error.message}\n\n${capability.note}'
            : error.message;
      });
    } catch (_) {
      if (!mounted || token.isCancelled) return;
      const fallback = PdfExtractionFailedException();
      setState(() {
        _failed = true;
        _errorTitle = importErrorTitle(fallback);
        _errorMessage = fallback.message;
      });
    } finally {
      _running = false;
    }
  }

  void _cancel() {
    _cancelToken.cancel();
    Navigator.of(context).pop(const ImportDialogCancelled());
  }

  void _handleDismiss() {
    if (_failed || _needsOcr) {
      _back();
    } else if (!_done) {
      _cancel();
    }
  }

  String get _announcement {
    if (_needsOcr) {
      return 'Scanned PDF detected. On-device OCR is available.';
    }
    if (_failed) {
      return 'Import failed: ${_errorTitle ?? "Couldn't import PDF"}';
    }
    if (_done) {
      return 'Import complete: ${_progress.pageCount} pages';
    }
    if (_progress.ocr && _progress.pageCount > 0) {
      return 'Running on-device OCR: page ${_progress.page} of '
          '${_progress.pageCount}';
    }
    return 'Importing PDF: ${_progress.stage}';
  }

  KeyEventResult _handleDialogKey(FocusNode node, KeyEvent event) {
    if (event is KeyDownEvent &&
        event.logicalKey == LogicalKeyboardKey.escape) {
      _handleDismiss();
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  void _retry() {
    setState(() {
      _failed = false;
      _needsOcr = false;
    });
    unawaited(_start());
  }

  void _runOcr() {
    setState(() {
      _needsOcr = false;
      _failed = false;
      _ocrAttempted = true;
    });
    unawaited(_start(useOcr: true));
  }

  void _chooseAnother() {
    Navigator.of(context).pop(const ImportDialogChooseAnother());
  }

  void _back() {
    Navigator.of(context).pop(const ImportDialogBack());
  }

  int get _activeIndex => _stages.indexOf(_progress.stage);

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final activeIndex = _activeIndex < 0 ? 0 : _activeIndex;
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _handleDismiss();
      },
      child: Dialog(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 460),
          child: Focus(
            autofocus: true,
            onKeyEvent: _handleDialogKey,
            child: SingleChildScrollView(
              padding: const EdgeInsetsDirectional.fromSTEB(24, 24, 24, 20),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Semantics(
                    liveRegion: true,
                    container: true,
                    label: _announcement,
                    child: const SizedBox(width: 1, height: 1),
                  ),
                  Semantics(
                    header: true,
                    child: Text(
                      'Importing PDF',
                      style: PageVoiceType.displayStyle(
                        size: PageVoiceType.titleLarge,
                        weight: FontWeight.w600,
                        color: theme.colorScheme.onSurface,
                      ),
                    ),
                  ),
                  const SizedBox(height: PageVoiceSpace.xs),
                  Text(
                    widget.source.name,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: PageVoiceType.ui(
                      size: PageVoiceType.label,
                      color: tokens.mutedText,
                    ),
                  ),
                  const SizedBox(height: PageVoiceSpace.xs),
                  Text(
                    kImportSupportHint,
                    key: const Key('import-dialog-support-hint'),
                    style: PageVoiceType.ui(
                      size: PageVoiceType.labelSmall,
                      color: tokens.mutedText,
                      height: 1.4,
                    ),
                  ),
                  if (_ocrCapability != null) ...[
                    const SizedBox(height: PageVoiceSpace.xs),
                    Text(
                      _ocrCapability!.available
                          ? 'Scanned PDFs: ${_ocrCapability!.engineLabel} is '
                                'available offline (up to '
                                '${_ocrCapability!.maxPages} pages).'
                          : 'Scanned PDFs: ${_ocrCapability!.note}',
                      key: const Key('import-ocr-capability'),
                      style: PageVoiceType.ui(
                        size: PageVoiceType.labelSmall,
                        color: _ocrCapability!.available
                            ? tokens.success
                            : tokens.mutedText,
                        height: 1.4,
                      ),
                    ),
                  ],
                  const SizedBox(height: PageVoiceSpace.lg),
                  for (var i = 0; i < _stages.length; i++)
                    _StageRow(
                      label: _stages[i],
                      state: i < activeIndex
                          ? _StageState.done
                          : (i == activeIndex
                                ? ((_failed || _needsOcr)
                                      ? _StageState.failed
                                      : (_done
                                            ? _StageState.done
                                            : _StageState.active))
                                : _StageState.pending),
                      detail: _detailFor(_stages[i]),
                    ),
                  const SizedBox(height: PageVoiceSpace.lg),
                  LinearProgressIndicator(
                    value: (_failed || _needsOcr)
                        ? 0
                        : _progressValue(activeIndex),
                    minHeight: 4,
                    borderRadius: BorderRadius.circular(PageVoiceRadii.pill),
                  ),
                  if (_needsOcr) ...[
                    const SizedBox(height: PageVoiceSpace.lg),
                    Container(
                      key: const Key('import-ocr-offer'),
                      width: double.infinity,
                      padding: const EdgeInsets.all(PageVoiceSpace.md),
                      decoration: BoxDecoration(
                        color: theme.colorScheme.surfaceContainerHigh,
                        borderRadius: BorderRadius.circular(PageVoiceRadii.md),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Icon(
                                Icons.document_scanner_outlined,
                                size: 20,
                                color: tokens.accentText,
                              ),
                              const SizedBox(width: PageVoiceSpace.sm),
                              Expanded(
                                child: Text(
                                  'Scanned PDF detected',
                                  key: const Key('import-ocr-title'),
                                  style: PageVoiceType.ui(
                                    size: PageVoiceType.body,
                                    weight: FontWeight.w600,
                                    color: theme.colorScheme.onSurface,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: PageVoiceSpace.xs),
                          Text(
                            'This PDF has no usable text layer. Goosh can read '
                            '${_ocrPageCount == null ? 'its pages' : '${_ocrPageCount! > _ocrCapability!.maxPages ? _ocrCapability!.maxPages : _ocrPageCount!} pages'} '
                            'with ${_ocrCapability!.engineLabel} entirely on '
                            'this device. ${_ocrCapability!.note}',
                            key: const Key('import-ocr-message'),
                            style: PageVoiceType.ui(
                              size: PageVoiceType.label,
                              color: tokens.mutedText,
                              height: 1.45,
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: PageVoiceSpace.md),
                    Wrap(
                      spacing: PageVoiceSpace.sm,
                      runSpacing: PageVoiceSpace.sm,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        FilledButton.icon(
                          key: const Key('import-run-ocr'),
                          autofocus: true,
                          onPressed: _runOcr,
                          icon: const Icon(
                            Icons.document_scanner_outlined,
                            size: 18,
                          ),
                          label: const Text('Run on-device OCR'),
                        ),
                        OutlinedButton(
                          key: const Key('import-choose-another'),
                          onPressed: _chooseAnother,
                          child: const Text('Choose another file'),
                        ),
                        TextButton(
                          key: const Key('import-back'),
                          onPressed: _back,
                          child: const Text('Back'),
                        ),
                      ],
                    ),
                  ] else if (_failed) ...[
                    const SizedBox(height: PageVoiceSpace.lg),
                    Container(
                      width: double.infinity,
                      padding: const EdgeInsets.all(PageVoiceSpace.md),
                      decoration: BoxDecoration(
                        color: theme.colorScheme.errorContainer,
                        borderRadius: BorderRadius.circular(PageVoiceRadii.md),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Icon(
                                Icons.error_outline_rounded,
                                size: 20,
                                color: theme.colorScheme.onErrorContainer,
                              ),
                              const SizedBox(width: PageVoiceSpace.sm),
                              Expanded(
                                child: Text(
                                  _errorTitle ?? "Couldn't import PDF",
                                  key: const Key('import-error-title'),
                                  style: PageVoiceType.ui(
                                    size: PageVoiceType.body,
                                    weight: FontWeight.w600,
                                    color: theme.colorScheme.onErrorContainer,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: PageVoiceSpace.xs),
                          Text(
                            _errorMessage ?? '',
                            key: const Key('import-error-message'),
                            style: PageVoiceType.ui(
                              size: PageVoiceType.label,
                              color: theme.colorScheme.onErrorContainer,
                              height: 1.45,
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: PageVoiceSpace.md),
                    Wrap(
                      spacing: PageVoiceSpace.sm,
                      runSpacing: PageVoiceSpace.sm,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        FilledButton(
                          key: const Key('import-choose-another'),
                          autofocus: true,
                          onPressed: _chooseAnother,
                          child: const Text('Choose another file'),
                        ),
                        OutlinedButton(
                          key: const Key('import-back'),
                          onPressed: _back,
                          child: const Text('Back'),
                        ),
                        TextButton(
                          key: const Key('import-retry'),
                          onPressed: _retry,
                          child: const Text('Retry'),
                        ),
                      ],
                    ),
                  ] else if (!_done) ...[
                    const SizedBox(height: PageVoiceSpace.md),
                    Align(
                      alignment: AlignmentDirectional.centerEnd,
                      child: OutlinedButton(
                        key: const Key('import-cancel'),
                        onPressed: _cancel,
                        child: const Text('Cancel'),
                      ),
                    ),
                  ],
                ],
              ),
            ),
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
      if (_progress.ocr) {
        return 'OCR page ${_progress.page} of ${_progress.pageCount}';
      }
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
    final tokens = PageVoiceTokens.of(context);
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
          color: tokens.mutedText,
        );
      case _StageState.failed:
        icon = Icon(
          Icons.error_outline_rounded,
          size: 20,
          color: theme.colorScheme.error,
        );
    }
    final stateLabel = switch (state) {
      _StageState.done => 'completed',
      _StageState.active => 'in progress',
      _StageState.pending => 'pending',
      _StageState.failed => 'failed',
    };
    return Semantics(
      container: true,
      label: '$label${detail != null ? ', $detail' : ''}, $stateLabel',
      excludeSemantics: true,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            icon,
            const SizedBox(width: PageVoiceSpace.md),
            Expanded(
              child: Text(
                label,
                style: PageVoiceType.ui(
                  size: PageVoiceType.body,
                  weight: state == _StageState.active
                      ? FontWeight.w600
                      : FontWeight.w400,
                  color: state == _StageState.pending
                      ? tokens.mutedText
                      : theme.colorScheme.onSurface,
                ),
              ),
            ),
            if (detail != null) ...[
              const SizedBox(width: PageVoiceSpace.sm),
              Text(
                detail!,
                style: PageVoiceType.ui(
                  size: PageVoiceType.labelSmall,
                  color: tokens.mutedText,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
