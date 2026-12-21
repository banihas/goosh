import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../ui/controls.dart';
import '../../ui/theme.dart';
import 'page_thumbnail_provider.dart';

/// Optional note for a whole-figure highlight. Returns '' for save-without-note
/// and null when cancelled.
Future<String?> showFigureHighlightNoteDialog(
  BuildContext context, {
  required String figureLabel,
}) {
  return showDialog<String>(
    context: context,
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (dialogContext) => _FigureHighlightDialog(figureLabel: figureLabel),
  );
}

class _FigureHighlightDialog extends StatefulWidget {
  const _FigureHighlightDialog({required this.figureLabel});

  final String figureLabel;

  @override
  State<_FigureHighlightDialog> createState() => _FigureHighlightDialogState();
}

class _FigureHighlightDialogState extends State<_FigureHighlightDialog> {
  final TextEditingController _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      key: const Key('figure-highlight-dialog'),
      title: const Text('Highlight this figure'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            widget.figureLabel.trim().isEmpty
                ? 'Figure'
                : widget.figureLabel.trim(),
            style: PageVoiceType.ui(weight: FontWeight.w600),
          ),
          const SizedBox(height: PageVoiceSpace.sm),
          const Text('Add an optional note. It stays on this device.'),
          const SizedBox(height: PageVoiceSpace.md),
          TextField(
            key: const Key('image-highlight-note-field'),
            controller: _controller,
            maxLines: 3,
            minLines: 1,
            maxLength: 500,
            decoration: const InputDecoration(
              labelText: 'Note (optional)',
              counterText: '',
            ),
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(null),
          child: const Text('Cancel'),
        ),
        FilledButton(
          key: const Key('figure-highlight-save'),
          onPressed: () => Navigator.of(context).pop(_controller.text.trim()),
          child: const Text('Save highlight'),
        ),
      ],
    );
  }
}

Future<String?> showImageHighlightNoteDialog(
  BuildContext context, {
  required String title,
  String? initialNote,
}) {
  return showDialog<String>(
    context: context,
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (dialogContext) =>
        _EditImageNoteDialog(title: title, initialNote: initialNote),
  );
}

class _EditImageNoteDialog extends StatefulWidget {
  const _EditImageNoteDialog({required this.title, this.initialNote});

  final String title;
  final String? initialNote;

  @override
  State<_EditImageNoteDialog> createState() => _EditImageNoteDialogState();
}

class _EditImageNoteDialogState extends State<_EditImageNoteDialog> {
  late final TextEditingController _controller = TextEditingController(
    text: widget.initialNote ?? '',
  );

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      key: const Key('image-highlight-note-dialog'),
      title: Text(widget.title),
      content: TextField(
        key: const Key('image-highlight-note-edit-field'),
        controller: _controller,
        maxLines: 3,
        minLines: 1,
        maxLength: 500,
        decoration: const InputDecoration(
          labelText: 'Note (optional)',
          counterText: '',
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(null),
          child: const Text('Cancel'),
        ),
        FilledButton(
          key: const Key('image-highlight-note-save'),
          onPressed: () => Navigator.of(context).pop(_controller.text.trim()),
          child: const Text('Save note'),
        ),
      ],
    );
  }
}

/// Rectangular page-region highlight picker. Supports mouse/touch drag on the
/// page preview plus keyboard-accessible sliders for left/top/width/height and
/// an optional note. Renders existing highlights on that page in the preview.
Future<bool> showPageRegionHighlightDialog(
  BuildContext context, {
  required String bookId,
  required int pageNumber,
  required ReaderPalette palette,
  required Future<void> Function({
    required double left,
    required double top,
    required double width,
    required double height,
    String? note,
  })
  onSave,
}) {
  return showDialog<bool>(
    context: context,
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (dialogContext) => Dialog(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 560),
        child: PageRegionHighlightDialog(
          bookId: bookId,
          pageNumber: pageNumber,
          palette: palette,
          onSave: onSave,
        ),
      ),
    ),
  ).then((value) => value == true);
}

class PageRegionHighlightDialog extends ConsumerStatefulWidget {
  const PageRegionHighlightDialog({
    super.key,
    required this.bookId,
    required this.pageNumber,
    required this.palette,
    required this.onSave,
  });

  final String bookId;
  final int pageNumber;
  final ReaderPalette palette;
  final Future<void> Function({
    required double left,
    required double top,
    required double width,
    required double height,
    String? note,
  })
  onSave;

  @override
  ConsumerState<PageRegionHighlightDialog> createState() =>
      _PageRegionHighlightDialogState();
}

class _PageRegionHighlightDialogState
    extends ConsumerState<PageRegionHighlightDialog> {
  final TextEditingController _note = TextEditingController();
  Rect _rect = const Rect.fromLTWH(0.12, 0.12, 0.76, 0.76);
  Offset? _dragStart;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  void _setRect(Rect next) {
    const minSize = 0.04;
    final width = next.width.clamp(minSize, 1.0).toDouble();
    final height = next.height.clamp(minSize, 1.0).toDouble();
    final left = next.left.clamp(0.0, 1.0 - width).toDouble();
    final top = next.top.clamp(0.0, 1.0 - height).toDouble();
    setState(() {
      _rect = Rect.fromLTWH(left, top, width, height);
      _error = null;
    });
  }

  void _setLeft(double value) {
    final width = _rect.width.clamp(0.04, 1.0);
    _setRect(Rect.fromLTWH(value.clamp(0, 1 - width), _rect.top, width, _rect.height));
  }

  void _setTop(double value) {
    final height = _rect.height.clamp(0.04, 1.0);
    _setRect(Rect.fromLTWH(_rect.left, value.clamp(0, 1 - height), _rect.width, height));
  }

  void _setWidth(double value) {
    final width = value.clamp(0.04, 1 - _rect.left);
    _setRect(Rect.fromLTWH(_rect.left, _rect.top, width, _rect.height));
  }

  void _setHeight(double value) {
    final height = value.clamp(0.04, 1 - _rect.top);
    _setRect(Rect.fromLTWH(_rect.left, _rect.top, _rect.width, height));
  }

  void _onPanStart(DragStartDetails details, Size size) {
    final local = _normalize(details.localPosition, size);
    _dragStart = local;
  }

  void _onPanUpdate(DragUpdateDetails details, Size size) {
    final start = _dragStart;
    if (start == null) return;
    final current = _normalize(details.localPosition, size);
    _setRect(Rect.fromPoints(start, current));
  }

  Offset _normalize(Offset position, Size size) {
    if (size.width <= 0 || size.height <= 0) return Offset.zero;
    return Offset(
      (position.dx / size.width).clamp(0.0, 1.0),
      (position.dy / size.height).clamp(0.0, 1.0),
    );
  }

  Future<void> _save() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final note = _note.text.trim();
      await widget.onSave(
        left: _rect.left,
        top: _rect.top,
        width: _rect.width,
        height: _rect.height,
        note: note.isEmpty ? null : note,
      );
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = 'Could not save the page highlight. Try again.';
      });
    }
  }

  Widget _slider({
    required Key key,
    required String label,
    required double value,
    required double min,
    required double max,
    required ValueChanged<double> onChanged,
  }) {
    final palette = widget.palette;
    final percent = (value * 100).round();
    return MergeSemantics(
      child: Semantics(
        label: label,
        value: '$percent%',
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    label,
                    style: PageVoiceType.ui(
                      size: PageVoiceType.label,
                      weight: FontWeight.w600,
                      color: palette.ink,
                    ),
                  ),
                ),
                Text(
                  '$percent%',
                  style: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    color: palette.mutedInk,
                  ),
                ),
              ],
            ),
            SliderTheme(
              data: SliderThemeData(
                activeTrackColor: palette.accent,
                inactiveTrackColor: palette.mutedInk,
                thumbColor: palette.accent,
                overlayColor: palette.accent.withValues(alpha: 0.14),
              ),
              child: Slider(
                key: key,
                value: value.clamp(min, max),
                min: min,
                max: max,
                divisions: 50,
                semanticFormatterCallback: (v) => '${(v * 100).round()} percent',
                onChanged: _busy ? null : onChanged,
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final palette = widget.palette;
    final async = ref.watch(
      renderedPageImageProvider((
        bookId: widget.bookId,
        page: widget.pageNumber,
        maxWidth: 900,
      )),
    );
    final rendered = async.value;
    final aspect = rendered != null && rendered.width > 0
        ? rendered.width / rendered.height
        : 612 / 792;
    final tokens = PageVoiceTokens.of(context);
    final imageBytes = rendered?.jpegBytes;

    return Material(
      color: palette.surface,
      child: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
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
                        'Highlight page ${widget.pageNumber} region',
                        style: PageVoiceType.displayStyle(
                          size: PageVoiceType.title,
                          weight: FontWeight.w600,
                          color: palette.ink,
                        ),
                      ),
                    ),
                  ),
                  PageVoiceFocusRing(
                    color: palette.accent,
                    child: IconButton(
                      key: const Key('page-region-close'),
                      tooltip: 'Close page highlight',
                      onPressed: _busy
                          ? null
                          : () => Navigator.of(context).pop(false),
                      icon: Icon(Icons.close_rounded, color: palette.ink),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: PageVoiceSpace.xs),
              Text(
                'Drag on the page preview or use the sliders to frame a '
                'region. The highlight stays on this device.',
                style: PageVoiceType.ui(
                  size: PageVoiceType.label,
                  color: palette.mutedInk,
                  height: 1.4,
                ),
              ),
              const SizedBox(height: PageVoiceSpace.md),
              Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 360),
                  child: AspectRatio(
                    aspectRatio: aspect,
                    child: LayoutBuilder(
                      builder: (context, constraints) {
                        final size = Size(
                          constraints.maxWidth,
                          constraints.maxHeight,
                        );
                        return GestureDetector(
                          key: const Key('page-region-preview'),
                          behavior: HitTestBehavior.opaque,
                          onPanStart: (details) => _onPanStart(details, size),
                          onPanUpdate: (details) =>
                              _onPanUpdate(details, size),
                          onPanEnd: (_) => _dragStart = null,
                          onPanCancel: () => _dragStart = null,
                          child: Stack(
                            fit: StackFit.expand,
                            children: [
                              Container(
                                color: palette.background,
                                alignment: Alignment.center,
                                child: imageBytes != null && imageBytes.isNotEmpty
                                    ? Image.memory(
                                        imageBytes,
                                        fit: BoxFit.contain,
                                        gaplessPlayback: true,
                                        errorBuilder: (_, _, _) =>
                                            _pageFallback(palette),
                                      )
                                    : _pageFallback(palette),
                              ),
                              Positioned(
                                left: _rect.left * size.width,
                                top: _rect.top * size.height,
                                width: _rect.width * size.width,
                                height: _rect.height * size.height,
                                child: IgnorePointer(
                                  child: DecoratedBox(
                                    key: const Key('page-region-selection'),
                                    decoration: BoxDecoration(
                                      color: palette.accent.withValues(
                                        alpha: 0.18,
                                      ),
                                      border: Border.all(
                                        color: palette.accent,
                                        width: 2.5,
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            ],
                          ),
                        );
                      },
                    ),
                  ),
                ),
              ),
              const SizedBox(height: PageVoiceSpace.lg),
              _slider(
                key: const Key('page-region-left-slider'),
                label: 'Left edge',
                value: _rect.left,
                min: 0,
                max: 1 - _rect.width,
                onChanged: _setLeft,
              ),
              _slider(
                key: const Key('page-region-top-slider'),
                label: 'Top edge',
                value: _rect.top,
                min: 0,
                max: 1 - _rect.height,
                onChanged: _setTop,
              ),
              _slider(
                key: const Key('page-region-width-slider'),
                label: 'Width',
                value: _rect.width,
                min: 0.04,
                max: 1 - _rect.left,
                onChanged: _setWidth,
              ),
              _slider(
                key: const Key('page-region-height-slider'),
                label: 'Height',
                value: _rect.height,
                min: 0.04,
                max: 1 - _rect.top,
                onChanged: _setHeight,
              ),
              const SizedBox(height: PageVoiceSpace.sm),
              TextField(
                key: const Key('page-region-note'),
                controller: _note,
                enabled: !_busy,
                maxLines: 2,
                minLines: 1,
                maxLength: 500,
                style: PageVoiceType.ui(color: palette.ink),
                decoration: InputDecoration(
                  labelText: 'Note (optional)',
                  counterText: '',
                  labelStyle: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    color: palette.mutedInk,
                  ),
                ),
              ),
              if (_error != null) ...[
                const SizedBox(height: PageVoiceSpace.sm),
                Semantics(
                  liveRegion: true,
                  child: Text(
                    _error!,
                    key: const Key('page-region-error'),
                    style: PageVoiceType.ui(
                      size: PageVoiceType.label,
                      color: tokens.accentText,
                      weight: FontWeight.w600,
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
                  OutlinedButton(
                    onPressed: _busy
                        ? null
                        : () => Navigator.of(context).pop(false),
                    child: Text(
                      'Cancel',
                      style: TextStyle(color: palette.ink),
                    ),
                  ),
                  FilledButton.icon(
                    key: const Key('page-region-save'),
                    onPressed: _busy ? null : _save,
                    icon: const Icon(Icons.highlight_alt_rounded, size: 18),
                    label: Text(_busy ? 'Saving…' : 'Save highlight'),
                    style: FilledButton.styleFrom(
                      backgroundColor: palette.accent,
                      foregroundColor: palette.onAccent,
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

  Widget _pageFallback(ReaderPalette palette) {
    return Padding(
      padding: const EdgeInsets.all(12),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Icon(Icons.picture_as_pdf_outlined, color: palette.mutedInk),
          const SizedBox(height: PageVoiceSpace.sm),
          Text(
            'Page ${widget.pageNumber}',
            style: PageVoiceType.ui(
              size: PageVoiceType.label,
              color: palette.mutedInk,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            'Use the sliders to set the highlight region.',
            textAlign: TextAlign.center,
            style: PageVoiceType.ui(
              size: PageVoiceType.labelSmall,
              color: palette.mutedInk,
            ),
          ),
        ],
      ),
    );
  }
}

/// Small visual used to render a selected image highlight rectangle on top of
/// a figure preview (normalized 0..1).
class ImageHighlightOverlay extends StatelessWidget {
  const ImageHighlightOverlay({
    super.key,
    required this.rect,
    required this.color,
    required this.onColor,
    this.showBadge = true,
  });

  final Rect rect;
  final Color color;
  final Color onColor;
  final bool showBadge;

  @override
  Widget build(BuildContext context) {
    return IgnorePointer(
      child: LayoutBuilder(
        builder: (context, constraints) {
          return Stack(
            fit: StackFit.expand,
            children: [
              Positioned(
                left: rect.left * constraints.maxWidth,
                top: rect.top * constraints.maxHeight,
                width: rect.width * constraints.maxWidth,
                height: rect.height * constraints.maxHeight,
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    color: color.withValues(alpha: 0.12),
                    border: Border.all(color: color, width: 2.5),
                    borderRadius: BorderRadius.circular(4),
                  ),
                ),
              ),
              if (showBadge)
                PositionedDirectional(
                  start: 4,
                  bottom: 4,
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 6,
                      vertical: 2,
                    ),
                    decoration: BoxDecoration(
                      color: color,
                      borderRadius: BorderRadius.circular(PageVoiceRadii.pill),
                    ),
                    child: Text(
                      'Highlighted',
                      textScaler: TextScaler.noScaling,
                      style: PageVoiceType.ui(
                        size: PageVoiceType.labelSmall,
                        weight: FontWeight.w600,
                        color: onColor,
                      ),
                    ),
                  ),
                ),
            ],
          );
        },
      ),
    );
  }
}
