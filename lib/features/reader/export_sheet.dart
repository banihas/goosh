import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'annotation_export.dart';
import 'export_delivery.dart';
import 'reader_controller.dart';

Future<void> showAnnotationExportSheet(
  BuildContext context, {
  required String bookId,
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
        child: AnnotationExportSheet(bookId: bookId),
      ),
    ),
  );
}

class AnnotationExportSheet extends ConsumerStatefulWidget {
  const AnnotationExportSheet({super.key, required this.bookId});

  final String bookId;

  @override
  ConsumerState<AnnotationExportSheet> createState() =>
      _AnnotationExportSheetState();
}

class _AnnotationExportSheetState extends ConsumerState<AnnotationExportSheet> {
  AnnotationExportFormat _format = AnnotationExportFormat.markdown;
  bool _includeHighlights = true;
  bool _includeNotes = true;
  bool _includeBookmarks = true;
  bool _includePositions = true;
  bool _busy = false;
  String? _status;
  late final DateTime _exportedAt;
  AnnotationExportData? _data;

  @override
  void initState() {
    super.initState();
    _exportedAt = DateTime.now().toUtc();
  }

  AnnotationExportData get _dataSnapshot {
    return _data ??= ref
        .read(readerControllerProvider(widget.bookId).notifier)
        .buildExportData(now: _exportedAt);
  }

  bool get _hasSelection =>
      _includeHighlights ||
      _includeNotes ||
      _includeBookmarks ||
      _includePositions;

  String _serialize() {
    final data = _dataSnapshot;
    if (_format == AnnotationExportFormat.json) {
      return buildAnnotationJson(
        data,
        includeHighlights: _includeHighlights,
        includeNotes: _includeNotes,
        includeBookmarks: _includeBookmarks,
        includePositions: _includePositions,
      );
    }
    return buildAnnotationMarkdown(
      data,
      includeHighlights: _includeHighlights,
      includeNotes: _includeNotes,
      includeBookmarks: _includeBookmarks,
      includePositions: _includePositions,
    );
  }

  String _fileName() {
    final base = exportFileBaseName(_dataSnapshot.bookTitle);
    return '$base-annotations.${_format.extension}';
  }

  Future<void> _copy() async {
    if (!_hasSelection || _busy) return;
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

  Future<void> _save() async {
    if (!_hasSelection || _busy) return;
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
  }) {
    final palette = PageVoiceTheme.readerPalette(
      ref.watch(readerControllerProvider(widget.bookId)).settings.theme,
    );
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
    final state = ref.watch(readerControllerProvider(widget.bookId));
    final palette = PageVoiceTheme.readerPalette(state.settings.theme);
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
                'Create a local Markdown or JSON file with highlights, notes, '
                'bookmarks, and reading/listening positions. Nothing is '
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
                label: 'Highlights (${_dataSnapshot.highlights.length})',
                value: _includeHighlights,
                onChanged: (value) => _includeHighlights = value,
              ),
              _scopeSwitch(
                key: const Key('export-include-notes'),
                label: 'Notes (${_dataSnapshot.notes.length})',
                value: _includeNotes,
                onChanged: (value) => _includeNotes = value,
              ),
              _scopeSwitch(
                key: const Key('export-include-bookmarks'),
                label: 'Bookmarks (${_dataSnapshot.bookmarks.length})',
                value: _includeBookmarks,
                onChanged: (value) => _includeBookmarks = value,
              ),
              _scopeSwitch(
                key: const Key('export-include-positions'),
                label: 'Reading & listening positions',
                value: _includePositions,
                onChanged: (value) => _includePositions = value,
              ),
              const SizedBox(height: PageVoiceSpace.sm),
              _SectionLabel('Preview', palette: palette),
              const SizedBox(height: PageVoiceSpace.xs),
              ConstrainedBox(
                constraints: const BoxConstraints(
                  minHeight: 80,
                  maxHeight: 220,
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
