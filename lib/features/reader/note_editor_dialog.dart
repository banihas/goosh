import 'package:material_ui/material_ui.dart';

import '../../ui/theme.dart';

/// Multi-line note editor used for creating and editing device-local notes.
/// Validates empty content with clear inline feedback.
Future<bool> showNoteEditorDialog(
  BuildContext context, {
  required ReaderPalette palette,
  required String title,
  String initialText = '',
  String? contextSnippet,
  required Future<void> Function(String text) onSave,
}) async {
  final saved = await showDialog<bool>(
    context: context,
    builder: (dialogContext) => _NoteEditorDialog(
      palette: palette,
      title: title,
      initialText: initialText,
      contextSnippet: contextSnippet,
      onSave: onSave,
    ),
  );
  return saved == true;
}

class _NoteEditorDialog extends StatefulWidget {
  const _NoteEditorDialog({
    required this.palette,
    required this.title,
    required this.initialText,
    required this.onSave,
    this.contextSnippet,
  });

  final ReaderPalette palette;
  final String title;
  final String initialText;
  final String? contextSnippet;
  final Future<void> Function(String text) onSave;

  @override
  State<_NoteEditorDialog> createState() => _NoteEditorDialogState();
}

class _NoteEditorDialogState extends State<_NoteEditorDialog> {
  late final TextEditingController _controller;
  final _formKey = GlobalKey<FormState>();
  bool _saving = false;
  String? _saveError;

  @override
  void initState() {
    super.initState();
    _controller = TextEditingController(text: widget.initialText);
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (_saving) return;
    if (!(_formKey.currentState?.validate() ?? false)) return;
    setState(() {
      _saving = true;
      _saveError = null;
    });
    try {
      await widget.onSave(_controller.text);
      if (mounted) Navigator.of(context).pop(true);
    } catch (_) {
      if (mounted) {
        setState(() {
          _saving = false;
          _saveError = 'Could not save the note. Please try again.';
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = widget.palette;
    return AlertDialog(
      backgroundColor: palette.surface,
      title: Text(
        widget.title,
        style: PageVoiceType.displayStyle(
          size: PageVoiceType.titleLarge,
          weight: FontWeight.w600,
          color: palette.ink,
        ),
      ),
      content: SingleChildScrollView(
        child: Form(
          key: _formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (widget.contextSnippet != null &&
                  widget.contextSnippet!.trim().isNotEmpty) ...[
                Text(
                  widget.contextSnippet!.trim(),
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                  style: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    color: palette.mutedInk,
                    height: 1.4,
                  ),
                ),
                const SizedBox(height: PageVoiceSpace.sm),
              ],
              TextFormField(
                key: const Key('note-editor-field'),
                controller: _controller,
                autofocus: true,
                minLines: 4,
                maxLines: 8,
                maxLength: 4000,
                keyboardType: TextInputType.multiline,
                style: PageVoiceType.ui(
                  size: PageVoiceType.bodyLarge,
                  color: palette.ink,
                  height: 1.45,
                ),
                decoration: const InputDecoration(
                  labelText: 'Note',
                  hintText: 'Write your note',
                  alignLabelWithHint: true,
                ),
                validator: (value) {
                  if ((value ?? '').trim().isEmpty) {
                    return 'Write a note before saving.';
                  }
                  return null;
                },
              ),
              if (_saveError != null) ...[
                const SizedBox(height: PageVoiceSpace.xs),
                Text(
                  _saveError!,
                  key: const Key('note-editor-error'),
                  style: PageVoiceType.ui(
                    size: PageVoiceType.label,
                    color: Theme.of(context).colorScheme.error,
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          key: const Key('note-editor-cancel'),
          onPressed: _saving ? null : () => Navigator.of(context).pop(false),
          child: const Text('Cancel'),
        ),
        FilledButton(
          key: const Key('note-editor-save'),
          onPressed: _saving ? null : _save,
          style: FilledButton.styleFrom(
            backgroundColor: palette.accent,
            foregroundColor: palette.onAccent,
          ),
          child: Text(_saving ? 'Saving…' : 'Save note'),
        ),
      ],
    );
  }
}
