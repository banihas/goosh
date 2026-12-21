import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image/image.dart' as img;
import 'package:material_ui/material_ui.dart';

import '../../data/data_providers.dart';
import '../../ui/theme.dart';
import '../import/file_picker_service.dart';

/// Validates and saves edited title/author with inline field feedback.
Future<bool> showEditBookMetadataDialog(
  BuildContext context,
  WidgetRef ref, {
  required String bookId,
  required String initialTitle,
  required String initialAuthor,
}) async {
  final repository = ref.read(bookRepositoryProvider);
  final saved = await showDialog<bool>(
    context: context,
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (dialogContext) => _EditBookMetadataDialog(
      initialTitle: initialTitle,
      initialAuthor: initialAuthor,
      onSave: (title, author) => repository.updateBookMetadata(
        bookId: bookId,
        title: title,
        author: author,
      ),
    ),
  );
  if (saved == true && context.mounted) {
    ScaffoldMessenger.maybeOf(context)
        ?.showSnackBar(const SnackBar(content: Text('Book details updated')));
  }
  return saved == true;
}

class _EditBookMetadataDialog extends StatefulWidget {
  const _EditBookMetadataDialog({
    required this.initialTitle,
    required this.initialAuthor,
    required this.onSave,
  });

  final String initialTitle;
  final String initialAuthor;
  final Future<void> Function(String title, String author) onSave;

  @override
  State<_EditBookMetadataDialog> createState() =>
      _EditBookMetadataDialogState();
}

class _EditBookMetadataDialogState extends State<_EditBookMetadataDialog> {
  final _formKey = GlobalKey<FormState>();
  late final TextEditingController _titleController;
  late final TextEditingController _authorController;
  bool _saving = false;
  String? _saveError;

  @override
  void initState() {
    super.initState();
    _titleController = TextEditingController(text: widget.initialTitle);
    _authorController = TextEditingController(text: widget.initialAuthor);
  }

  @override
  void dispose() {
    _titleController.dispose();
    _authorController.dispose();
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
      await widget.onSave(_titleController.text, _authorController.text);
      if (mounted) Navigator.of(context).pop(true);
    } catch (_) {
      if (mounted) {
        setState(() {
          _saving = false;
          _saveError = 'Could not save book details. Please try again.';
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = PageVoiceTokens.of(context);
    return AlertDialog(
      title: const Text('Edit book details'),
      content: SingleChildScrollView(
        child: Form(
          key: _formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              TextFormField(
                key: const Key('metadata-title-field'),
                controller: _titleController,
                autofocus: true,
                textInputAction: TextInputAction.next,
                maxLength: 200,
                decoration: const InputDecoration(
                  labelText: 'Title',
                  hintText: 'Required',
                ),
                validator: (value) {
                  final trimmed = (value ?? '').trim();
                  if (trimmed.isEmpty) return 'Title is required.';
                  if (trimmed.length > 200) {
                    return 'Keep the title under 200 characters.';
                  }
                  return null;
                },
              ),
              const SizedBox(height: PageVoiceSpace.sm),
              TextFormField(
                key: const Key('metadata-author-field'),
                controller: _authorController,
                textInputAction: TextInputAction.done,
                maxLength: 200,
                onFieldSubmitted: (_) => _save(),
                decoration: const InputDecoration(
                  labelText: 'Author',
                  hintText: 'Optional',
                ),
                validator: (value) {
                  final trimmed = (value ?? '').trim();
                  if (trimmed.length > 200) {
                    return 'Keep the author under 200 characters.';
                  }
                  return null;
                },
              ),
              if (_saveError != null) ...[
                const SizedBox(height: PageVoiceSpace.sm),
                Semantics(
                  liveRegion: true,
                  child: Text(
                    _saveError!,
                    key: const Key('metadata-save-error'),
                    style: PageVoiceType.ui(
                      size: PageVoiceType.label,
                      color: Theme.of(context).colorScheme.error,
                      height: 1.35,
                    ),
                  ),
                ),
              ],
              const SizedBox(height: PageVoiceSpace.xs),
              Text(
                'Title and author sync with your account. Cover images stay '
                'on this device.',
                style: PageVoiceType.ui(
                  size: PageVoiceType.labelSmall,
                  color: tokens.mutedText,
                  height: 1.4,
                ),
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          key: const Key('metadata-cancel'),
          onPressed: _saving ? null : () => Navigator.of(context).pop(false),
          child: const Text('Cancel'),
        ),
        FilledButton(
          key: const Key('metadata-save'),
          onPressed: _saving ? null : _save,
          child: Text(_saving ? 'Saving…' : 'Save'),
        ),
      ],
    );
  }
}

/// Picks a replacement cover image, decodes and bounds it to a cover JPEG, and
/// stores it device-locally.
Future<void> replaceBookCoverFlow(
  BuildContext context,
  WidgetRef ref, {
  required String bookId,
  required String title,
}) async {
  final picker = ref.read(coverImagePickerProvider);
  final Uint8List? raw;
  try {
    raw = await picker.pickImage();
  } catch (_) {
    if (context.mounted) {
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(
        const SnackBar(content: Text('Could not open the image picker.')),
      );
    }
    return;
  }
  if (raw == null || !context.mounted) return;
  final messenger = ScaffoldMessenger.maybeOf(context);
  final repository = ref.read(bookRepositoryProvider);
  try {
    final decoded = img.decodeImage(raw);
    if (decoded == null) {
      messenger?.showSnackBar(
        const SnackBar(content: Text('Could not read that image.')),
      );
      return;
    }
    var cover = decoded;
    const maxWidth = 900;
    const maxHeight = 1350;
    if (cover.width > maxWidth || cover.height > maxHeight) {
      final scale =
          (maxWidth / cover.width).clamp(0.0, 1.0) <
              (maxHeight / cover.height).clamp(0.0, 1.0)
          ? (maxWidth / cover.width).clamp(0.0, 1.0)
          : (maxHeight / cover.height).clamp(0.0, 1.0);
      cover = img.copyResize(
        cover,
        width: (cover.width * scale).round().clamp(1, maxWidth),
        height: (cover.height * scale).round().clamp(1, maxHeight),
        interpolation: img.Interpolation.average,
      );
    }
    final jpeg = img.encodeJpg(cover, quality: 88);
    await repository.replaceBookCover(bookId, Uint8List.fromList(jpeg));
    ref.invalidate(bookCoverBytesProvider(bookId));
    messenger?.showSnackBar(
      SnackBar(content: Text('Cover updated for “$title”')),
    );
  } catch (_) {
    messenger?.showSnackBar(
      const SnackBar(content: Text('Could not update the cover.')),
    );
  }
}

Future<void> removeBookCoverFlow(
  BuildContext context,
  WidgetRef ref, {
  required String bookId,
  required String title,
}) async {
  final messenger = ScaffoldMessenger.maybeOf(context);
  try {
    await ref.read(bookRepositoryProvider).clearBookCover(bookId);
    ref.invalidate(bookCoverBytesProvider(bookId));
    messenger?.showSnackBar(
      SnackBar(content: Text('Cover removed for “$title”')),
    );
  } catch (_) {
    messenger?.showSnackBar(
      const SnackBar(content: Text('Could not remove the cover.')),
    );
  }
}
