import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/data_providers.dart';
import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'annotation_export.dart';
import 'annotation_export_service.dart';
import 'export_delivery.dart';

Future<void> showAnnotationExportSheet(
  BuildContext context, {
  required String bookId,
  ReaderThemeKind? theme,
}) {
  final reduceMotion = PageVoiceMotion.reduced(context);
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    barrierLabel: 'Close export',
    sheetAnimationStyle: reduceMotion ? AnimationStyle.noAnimation : null,
    constraints: const BoxConstraints(maxWidth: 640),
    builder: (context) => ClipRRect(
      borderRadius: const BorderRadius.vertical(
        top: Radius.circular(PageVoiceRadii.lg),
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.9,
        ),
        child: AnnotationExportSheet(bookId: bookId, theme: theme),
      ),
    ),
  );
}

class AnnotationExportSheet extends ConsumerStatefulWidget {
  const AnnotationExportSheet({super.key, required this.bookId, this.theme});

  final String bookId;

  /// Active reader theme when opened from the reader; settings-launched
  /// exports fall back to the app brightness.
  final ReaderThemeKind? theme;

  @override
  ConsumerState<AnnotationExportSheet> createState() =>
      _AnnotationExportSheetState();
}

class _AnnotationExportSheetState extends ConsumerState<AnnotationExportSheet> {
  AnnotationExportFormat _format = AnnotationExportFormat.markdown;
  bool _includeHighlights = true;
  bool _includeNotes = true;
  bool _includeBookmarks = true;
  bool _includeImageHighlights = true;
  bool _includePositions = true;
  bool _busy = false;
  bool _loadingData = true;
  String? _loadError;
  String? _status;
  late final DateTime _exportedAt;
  AnnotationExportData? _data;

  @override
  void initState() {
    super.initState();
    _exportedAt = DateTime.now().toUtc();
    unawaited(_loadData());
  }

  Future<void> _loadData() async {
    try {
      final data = await loadAnnotationExportData(
        repository: ref.read(bookRepositoryProvider),
        bookId: widget.bookId,
        now: _exportedAt,
      );
      if (!mounted) return;
      setState(() {
        _data = data;
        _loadingData = false;
        _loadError = null;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loadingData = false;
        _loadError = 'Could not load annotations for this book.';
      });
    }
  }

  bool get _hasSelection =>
      _includeHighlights ||
      _includeNotes ||
      _includeBookmarks ||
      _includeImageHighlights ||
      _includePositions;

  String _serialize() {
    final data = _data;
    if (data == null) return '';
    return serializeAnnotationExport(
      data,
      _format,
      includeHighlights: _includeHighlights,
      includeNotes: _includeNotes,
      includeBookmarks: _includeBookmarks,
      includeImageHighlights: _includeImageHighlights,
      includePositions: _includePositions,
    );
  }

  String _fileName() {
    final data = _data;
    return annotationExportFileName(
      data?.bookTitle ?? 'Untitled',
      _format,
    );
  }

  Future<void> _copy() async {
    if (!_hasSelection || _busy || _data == null) return;
    setState(() => _busy = true);
    try {
      await Clipboard.setData(ClipboardData(text: _serialize()));
      if (mounted) {
        setState(() {
          _busy = false;
          _status = 'Annotations copied to clipboard.';
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _busy = false;
          _status = 'Could not copy annotations.';
        });
      }
    }
  }

  Future<void> _share() async {
    if (!_hasSelection || _busy || _data == null) return;
    setState(() {
      _busy = true;
      _status = null;
    });
    final text = _serialize();
    final subject = '${_data!.bookTitle} — Goosh annotations';
    try {
      await ref
          .read(exportShareServiceProvider)
          .shareText(subject: subject, text: text);
      if (mounted) {
        setState(() {
          _busy = false;
          _status = 'Share sheet opened.';
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _busy = false;
          _status = 'Could not open the share sheet. Try Save file or Copy.';
        });
      }
    }
  }

  Future<void> _save() async {
    if (!_hasSelection || _busy || _data == null) return;
    setState(() {
      _busy = true;
      _status = null;
    });
    final text = _serialize();
    final bytes = Uint8List.fromList(utf8.encode(text));
    final writer = ref.read(exportFileWriterProvider);
    try {
      final location = await writer.save(
        fileName: _fileName(),
        bytes: bytes,
        mimeType: _format.mimeType,
      );
      if (mounted) {
        setState(() {
          _busy = false;
          _status = 'Saved ${_fileName()} ($location).';
        });
      }
    } on ExportSaveCancelled {
      if (mounted) {
        setState(() {
          _busy = false;
          _status = 'Export cancelled.';
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _busy = false;
          _status = 'Could not save the file. Try Copy to clipboard instead.';
        });
      }
    }
  }

  Widget _scopeSwitch({
    required Key key,
    required String label,
    required bool value,
    required ValueChanged<bool> onChanged,
    required ReaderPalette palette,
  }) {
    void toggle() {
      if (_busy) return;
      setState(() {
        onChanged(!value);
        _status = null;
      });
    }

    return MergeSemantics(
      child: PageVoiceFocusRing(
        color: palette.accent,
        child: InkWell(
          key: key,
          canRequestFocus: false,
          onTap: _busy ? null : toggle,
          borderRadius: BorderRadius.circular(PageVoiceRadii.sm),
          child: ConstrainedBox(
            constraints: BoxConstraints(
              minHeight: PageVoiceTargets.min(context),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    label,
                    style: PageVoiceType.ui(
                      size: PageVoiceType.body,
                      color: palette.ink,
                      height: 1.3,
                    ),
                  ),
                ),
                const SizedBox(width: PageVoiceSpace.sm),
                Switch(
                  value: value,
                  activeThumbColor: palette.onAccent,
                  activeTrackColor: palette.accent,
                  inactiveThumbColor: palette.surface,
                  inactiveTrackColor: palette.mutedInk,
                  trackOutlineColor: WidgetStateProperty.resolveWith((states) {
                    return states.contains(WidgetState.selected)
                        ? Colors.transparent
                        : palette.mutedInk;
                  }),
                  onChanged: _busy
                      ? null
                      : (next) {
                          setState(() {
                            onChanged(next);
                            _status = null;
                          });
                        },
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final palette = widget.theme != null
        ? PageVoiceTheme.readerPalette(widget.theme!)
        : Theme.of(context).brightness == Brightness.dark
        ? PageVoiceTheme.readerNight
        : PageVoiceTheme.readerPaper;
    if (_loadingData || _loadError != null) {
      return Material(
        color: palette.surface,
        child: SafeArea(
          top: false,
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(20, 14, 20, 18),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Semantics(
                        header: true,
                        child: Text(
                          'Export annotations',
                          style: PageVoiceType.displayStyle(
                            size: PageVoiceType.titleLarge,
                            weight: FontWeight.w600,
                            color: palette.ink,
                          ),
                        ),
                      ),
                    ),
                    PageVoiceFocusRing(
                      color: palette.accent,
                      child: IconButton(
                        key: const Key('export-close-button'),
                        tooltip: 'Close export',
                        onPressed: () => Navigator.of(context).pop(),
                        icon: Icon(Icons.close_rounded, color: palette.ink),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: PageVoiceSpace.lg),
                Semantics(
                  liveRegion: true,
                  child: Text(
                    _loadError ?? 'Loading annotations…',
                    key: const Key('export-loading-status'),
                    style: PageVoiceType.ui(
                      size: PageVoiceType.body,
                      color: _loadError == null
                          ? palette.mutedInk
                          : palette.accent,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      );
    }
    final data = _data!;
    final preview = _hasSelection
        ? _serialize()
        : 'Choose at least one section to export.';

    return Material(
      color: palette.surface,
      child: SafeArea(
        top: false,
        child: SingleChildScrollView(
          padding: EdgeInsets.fromLTRB(
            20,
            14,
            20,
            18 + MediaQuery.viewInsetsOf(context).bottom,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Semantics(
                      header: true,
                      child: Text(
                        'Export annotations',
                        style: PageVoiceType.displayStyle(
                          size: PageVoiceType.titleLarge,
                          weight: FontWeight.w600,
                          color: palette.ink,
                        ),
                      ),
                    ),
                  ),
                  PageVoiceFocusRing(
                    color: palette.accent,
                    child: IconButton(
                      key: const Key('export-close-button'),
                      tooltip: 'Close export',
                      onPressed: () => Navigator.of(context).pop(),
                      icon: Icon(Icons.close_rounded, color: palette.ink),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: PageVoiceSpace.xs),
              Text(
                'Choose a local export format and sections. Nothing is '
                'uploaded.',
                style: PageVoiceType.ui(
                  size: PageVoiceType.label,
                  color: palette.mutedInk,
                  height: 1.4,
                ),
              ),
              const SizedBox(height: PageVoiceSpace.md),
              _SectionLabel('Format', palette: palette),
              const SizedBox(height: PageVoiceSpace.sm),
              PageVoiceSegmented<AnnotationExportFormat>(
                key: const Key('export-format-segment'),
                palette: palette,
                selected: _format,
                onSelected: (format) {
                  if (_busy) return;
                  setState(() {
                    _format = format;
                    _status = null;
                  });
                },
                options: [
                  for (final format in AnnotationExportFormat.values)
                    PageVoiceSegmentOption(value: format, label: format.label),
                ],
              ),
              const SizedBox(height: PageVoiceSpace.md),
              _SectionLabel('Include', palette: palette),
              _scopeSwitch(
                key: const Key('export-include-highlights'),
                label: 'Highlights (${data.highlights.length})',
                value: _includeHighlights,
                palette: palette,
                onChanged: (value) => _includeHighlights = value,
              ),
              _scopeSwitch(
                key: const Key('export-include-notes'),
                label: 'Notes (${data.notes.length})',
                value: _includeNotes,
                palette: palette,
                onChanged: (value) => _includeNotes = value,
              ),
              _scopeSwitch(
                key: const Key('export-include-bookmarks'),
                label: 'Bookmarks (${data.bookmarks.length})',
                value: _includeBookmarks,
                palette: palette,
                onChanged: (value) => _includeBookmarks = value,
              ),
              _scopeSwitch(
                key: const Key('export-include-images'),
                label: 'Image highlights (${data.imageHighlights.length})',
                value: _includeImageHighlights,
                palette: palette,
                onChanged: (value) => _includeImageHighlights = value,
              ),
              _scopeSwitch(
                key: const Key('export-include-positions'),
                label: 'Reading & listening positions',
                value: _includePositions,
                palette: palette,
                onChanged: (value) => _includePositions = value,
              ),
              const SizedBox(height: PageVoiceSpace.sm),
              _SectionLabel('Preview', palette: palette),
              const SizedBox(height: PageVoiceSpace.xs),
              ConstrainedBox(
                constraints: const BoxConstraints(
                  minHeight: 72,
                  maxHeight: 140,
                ),
                child: Container(
                  key: const Key('export-preview'),
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(PageVoiceRadii.md),
                    border: Border.all(color: palette.divider),
                    color: palette.background,
                  ),
                  child: SingleChildScrollView(
                    child: SelectableText(
                      preview,
                      semanticsLabel: preview,
                      style: PageVoiceType.code(
                        size: PageVoiceType.labelSmall,
                        color: palette.ink,
                        height: 1.4,
                      ),
                    ),
                  ),
                ),
              ),
              if (_status != null) ...[
                const SizedBox(height: PageVoiceSpace.sm),
                Semantics(
                  liveRegion: true,
                  child: Text(
                    _status!,
                    key: const Key('export-status'),
                    style: PageVoiceType.ui(
                      size: PageVoiceType.label,
                      color: palette.mutedInk,
                    ),
                  ),
                ),
              ],
              const SizedBox(height: PageVoiceSpace.md),
              Wrap(
                spacing: PageVoiceSpace.sm,
                runSpacing: PageVoiceSpace.sm,
                alignment: WrapAlignment.end,
                children: [
                  if (supportsExportShare)
                    PageVoiceFocusRing(
                      color: palette.accent,
                      child: OutlinedButton.icon(
                        key: const Key('export-share-button'),
                        onPressed: _hasSelection && !_busy ? _share : null,
                        icon: const Icon(Icons.share_rounded, size: 18),
                        label: const Text('Share'),
                        style: OutlinedButton.styleFrom(
                          foregroundColor: palette.ink,
                          side: BorderSide(color: palette.mutedInk),
                        ),
                      ),
                    ),
                  PageVoiceFocusRing(
                    color: palette.accent,
                    child: OutlinedButton.icon(
                      key: const Key('export-copy-button'),
                      onPressed: _hasSelection && !_busy ? _copy : null,
                      icon: const Icon(Icons.copy_rounded, size: 18),
                      label: const Text('Copy'),
                      style: OutlinedButton.styleFrom(
                        foregroundColor: palette.ink,
                        side: BorderSide(color: palette.mutedInk),
                      ),
                    ),
                  ),
                  PageVoiceFocusRing(
                    color: palette.onAccent,
                    child: FilledButton.icon(
                      key: const Key('export-save-button'),
                      onPressed: _hasSelection && !_busy ? _save : null,
                      icon: const Icon(Icons.download_rounded, size: 18),
                      label: Text(_busy ? 'Working…' : 'Save file'),
                      style: FilledButton.styleFrom(
                        backgroundColor: palette.accent,
                        foregroundColor: palette.onAccent,
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SectionLabel extends StatelessWidget {
  const _SectionLabel(this.text, {required this.palette});

  final String text;
  final ReaderPalette palette;

  @override
  Widget build(BuildContext context) {
    return Text(
      text,
      style: PageVoiceType.ui(
        size: PageVoiceType.label,
        weight: FontWeight.w600,
        color: palette.ink,
      ),
    );
  }
}
