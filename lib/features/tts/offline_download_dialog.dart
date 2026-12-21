import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../data/data_providers.dart';
import '../../data/database.dart';
import '../../ui/theme.dart';
import 'offline_downloads.dart';
import 'speech_settings_controller.dart';
import 'tts_models.dart';
import 'tts_providers.dart';
import 'tts_settings.dart';

String formatCharacterCount(int count) {
  final digits = count.toString();
  final buffer = StringBuffer();
  for (var i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 == 0) buffer.write(',');
    buffer.write(digits[i]);
  }
  return buffer.toString();
}

Future<void> showOfflineDownloadDialog(BuildContext context) {
  return showDialog<void>(
    context: context,
    barrierLabel: 'Close offline audio downloads',
    animationStyle: PageVoiceMotion.dialogAnimationStyle(context),
    builder: (_) => const _OfflineDownloadDialog(),
  );
}

class _OfflineDownloadDialog extends ConsumerStatefulWidget {
  const _OfflineDownloadDialog();

  @override
  ConsumerState<_OfflineDownloadDialog> createState() =>
      _OfflineDownloadDialogState();
}

class _OfflineDownloadDialogState
    extends ConsumerState<_OfflineDownloadDialog> {
  List<Book>? _books;
  List<Chapter> _chapters = const [];
  String? _bookId;
  String? _chapterId;
  List<TtsSegment>? _segments;
  bool _loadingSegments = false;
  bool _costConfirmed = false;
  String? _loadError;
  int _loadToken = 0;

  @override
  void initState() {
    super.initState();
    Future<void>.microtask(_loadBooks);
  }

  Future<void> _loadBooks() async {
    try {
      final books = await ref.read(bookRepositoryProvider).getAllBooks(
        includeDeleted: false,
      );
      final local = [
        for (final book in books)
          if (book.localPdfPath != null) book,
      ];
      if (!mounted) return;
      setState(() {
        _books = local;
        _loadError = null;
      });
      if (local.isNotEmpty) {
        await _selectBook(local.first.id);
      }
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _books = const [];
        _loadError = 'Could not load your library books.';
      });
    }
  }

  Future<void> _selectBook(String? bookId) async {
    if (bookId == null) return;
    final token = ++_loadToken;
    setState(() {
      _bookId = bookId;
      _chapterId = null;
      _chapters = const [];
      _segments = null;
      _loadingSegments = true;
      _costConfirmed = false;
      _loadError = null;
    });
    try {
      final chapters = await ref
          .read(bookRepositoryProvider)
          .getChapters(bookId);
      if (!mounted || token != _loadToken) return;
      setState(() => _chapters = chapters);
      await _loadSegments(token);
    } catch (_) {
      if (!mounted || token != _loadToken) return;
      setState(() {
        _loadingSegments = false;
        _segments = const [];
        _loadError = 'Could not prepare this book for download.';
      });
    }
  }

  Future<void> _selectChapter(String? chapterId) async {
    if (_bookId == null) return;
    final normalized = chapterId == null || chapterId.isEmpty
        ? null
        : chapterId;
    final token = ++_loadToken;
    setState(() {
      _chapterId = normalized;
      _segments = null;
      _loadingSegments = true;
      _costConfirmed = false;
      _loadError = null;
    });
    await _loadSegments(token);
  }

  Future<void> _loadSegments(int token) async {
    final bookId = _bookId;
    if (bookId == null) return;
    try {
      final segments = await loadNarrationSegmentsForBook(
        ref.read(bookRepositoryProvider),
        bookId,
        chapterId: _chapterId,
      );
      if (!mounted || token != _loadToken) return;
      setState(() {
        _segments = segments;
        _loadingSegments = false;
        _loadError = null;
      });
    } catch (_) {
      if (!mounted || token != _loadToken) return;
      setState(() {
        _segments = const [];
        _loadingSegments = false;
        _loadError = 'Could not prepare this selection for download.';
      });
    }
  }

  TtsVoice? _voiceFromState(List<TtsVoice> voices, String id) {
    if (id.isEmpty) return null;
    for (final voice in voices) {
      if (voice.id == id) return voice;
    }
    return TtsVoice(id: id, name: id);
  }

  OfflineDownloadRequest? _buildRequest(
    List<Book> books,
    SpeechSettingsState speech,
  ) {
    final segments = _segments;
    final bookId = _bookId;
    if (segments == null || bookId == null || segments.isEmpty) return null;
    Book? book;
    for (final candidate in books) {
      if (candidate.id == bookId) {
        book = candidate;
        break;
      }
    }
    if (book == null) return null;
    final settings = speech.settings;
    final model = speech.models.where((m) => m.id == settings.modelId).firstOrNull;
    final effectiveModel =
        model ??
        (settings.modelId.trim().isEmpty
            ? null
            : TtsModel(id: settings.modelId, name: settings.modelId));
    if (effectiveModel == null) return null;
    final primaryId = settings.voiceId.trim();
    final primary = _voiceFromState(speech.voices, primaryId);
    final secondaryId = settings.secondaryVoiceId.trim();
    final secondary =
        secondaryId.isEmpty || secondaryId == primaryId
        ? null
        : _voiceFromState(speech.voices, secondaryId);
    final chapter = _chapters
        .where((c) => c.id == _chapterId && c.title.trim().isNotEmpty)
        .firstOrNull;
    final scopeLabel = _chapterId == null
        ? 'Entire book'
        : 'Chapter: ${chapter?.title ?? _chapterId}';
    return buildOfflineDownloadRequest(
      bookId: book.id,
      bookTitle: book.title,
      scopeLabel: scopeLabel,
      chapterId: _chapterId,
      settings: settings,
      model: effectiveModel,
      primaryVoice: primary,
      secondaryVoice: secondary,
      segments: segments,
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tokens = PageVoiceTokens.of(context);
    final speech = ref.watch(speechSettingsControllerProvider);
    final downloads = ref.watch(offlineDownloadControllerProvider);
    ref.listen<OfflineDownloadsState>(offlineDownloadControllerProvider, (
      previous,
      next,
    ) {
      final job = next.job;
      final previousJob = previous?.job;
      if (job == null) return;
      if (previousJob?.status != job.status && !job.isRunning) {
        unawaited(
          ref
              .read(speechSettingsControllerProvider.notifier)
              .refreshCacheSummary(),
        );
      }
    });
    final books = _books;
    final providerId = speech.settings.providerId;
    final isSystem = isSystemTtsProvider(providerId);
    final providerLabel = ttsProviderLabel(providerId);
    final request = books == null || isSystem
        ? null
        : _buildRequest(books, speech);
    final job = downloads.job;
    final running = job?.isRunning == true;
    final canStart =
        !isSystem &&
        request != null &&
        request.segments.isNotEmpty &&
        speech.hasKey &&
        speech.settings.modelId.trim().isNotEmpty &&
        !running &&
        !_loadingSegments;
    final hostVoiceForSelect = isSystem && speech.voices.length <= 1;
    final primaryLabel = speech.voices
        .where((v) => v.id == speech.settings.voiceId)
        .map((v) => v.name)
        .firstOrNull;

    return AlertDialog(
      key: const Key('offline-download-dialog'),
      title: const Text('Download audio offline'),
      content: SizedBox(
        width: 460,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Pre-synthesize cloud narration with your own provider key so '
                'this book can play without a connection. Downloaded clips '
                'stay on this device and can be removed in Speech settings.',
                style: theme.textTheme.bodySmall?.copyWith(
                  color: tokens.mutedText,
                  height: 1.4,
                ),
              ),
              const SizedBox(height: PageVoiceSpace.md),
              if (isSystem) ...[
                Text(
                  hostVoiceForSelect
                      ? 'Device and Chrome voices already read on this device '
                            'and work offline. Offline downloads are only '
                            'needed for cloud voices such as OpenRouter or '
                            'ElevenLabs.'
                      : 'Device and Chrome voices already read on this device '
                            'and work offline. Offline downloads are only '
                            'needed for cloud voices such as OpenRouter or '
                            'ElevenLabs.',
                  key: const Key('offline-system-note'),
                  style: theme.textTheme.bodyMedium?.copyWith(height: 1.4),
                ),
              ] else ...[
                if (_loadError != null) ...[
                  Text(
                    _loadError!,
                    key: const Key('offline-load-error'),
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.error,
                    ),
                  ),
                  const SizedBox(height: PageVoiceSpace.sm),
                ],
                if (books == null)
                  const LinearProgressIndicator(minHeight: 2)
                else if (books.isEmpty)
                  Text(
                    'No local books with readable text are available to '
                    'download.',
                    key: const Key('offline-no-books'),
                    style: theme.textTheme.bodyMedium?.copyWith(height: 1.4),
                  )
                else ...[
                  DropdownButtonFormField<String>(
                    key: const Key('offline-book-dropdown'),
                    initialValue: _bookId,
                    isExpanded: true,
                    decoration: const InputDecoration(labelText: 'Book'),
                    items: [
                      for (final book in books)
                        DropdownMenuItem(
                          value: book.id,
                          child: Text(
                            book.title,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                    ],
                    onChanged: running ? null : _selectBook,
                  ),
                  if (_chapters.length > 1) ...[
                    const SizedBox(height: PageVoiceSpace.sm),
                    DropdownButtonFormField<String>(
                      key: const Key('offline-scope-dropdown'),
                      initialValue: _chapterId ?? '',
                      isExpanded: true,
                      decoration: const InputDecoration(labelText: 'Scope'),
                      items: [
                        const DropdownMenuItem(
                          value: '',
                          child: Text('Entire book'),
                        ),
                        for (final chapter in _chapters)
                          DropdownMenuItem(
                            value: chapter.id,
                            child: Text(
                              chapter.title.trim().isEmpty
                                  ? 'Untitled chapter'
                                  : chapter.title,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                      ],
                      onChanged: running ? null : _selectChapter,
                    ),
                  ],
                  const SizedBox(height: PageVoiceSpace.sm),
                  Text(
                    _loadingSegments
                        ? 'Estimating clips and characters…'
                        : request == null
                        ? 'No narratable text was found for this selection.'
                        : '${request.segments.length} '
                              '${request.segments.length == 1 ? 'clip' : 'clips'}'
                              ' · ${formatCharacterCount(request.totalCharacters)} '
                              '${request.totalCharacters == 1 ? 'character' : 'characters'}'
                              ' · ${isSystem ? 'device speech' : providerLabel}',
                    key: const Key('offline-estimate'),
                    style: theme.textTheme.bodyMedium?.copyWith(
                      fontWeight: FontWeight.w600,
                      height: 1.35,
                    ),
                  ),
                  const SizedBox(height: PageVoiceSpace.sm),
                  Text(
                    'Uses your current model${primaryLabel == null ? '' : ' ($primaryLabel)'}'
                    ', voice cast, pronunciations, and speech settings. This '
                    'sends the selected text to $providerLabel using your API '
                    'key and may incur charges from your $providerLabel '
                    'account. A network connection is required.',
                    key: const Key('offline-cost-warning'),
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: tokens.mutedText,
                      height: 1.4,
                    ),
                  ),
                  if (!speech.hasKey || speech.settings.modelId.trim().isEmpty) ...[
                    const SizedBox(height: PageVoiceSpace.xs),
                    Text(
                      speech.hasKey
                          ? 'Choose a cloud model and voice in Speech settings '
                                'before downloading audio.'
                          : 'Add your $providerLabel API key in Speech settings '
                                'before downloading audio.',
                      key: const Key('offline-config-note'),
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.error,
                        height: 1.4,
                      ),
                    ),
                  ],
                  const SizedBox(height: PageVoiceSpace.xs),
                  CheckboxListTile(
                    key: const Key('offline-cost-confirm'),
                    contentPadding: EdgeInsets.zero,
                    controlAffinity: ListTileControlAffinity.leading,
                    value: _costConfirmed,
                    onChanged: canStart
                        ? (value) {
                            setState(() => _costConfirmed = value ?? false);
                          }
                        : null,
                    title: Text(
                      'I understand this uses my network and my provider '
                      'account and may incur charges.',
                      style: theme.textTheme.bodySmall?.copyWith(height: 1.35),
                    ),
                  ),
                ],
              ],
              if (job != null) ...[
                const SizedBox(height: PageVoiceSpace.md),
                Container(
                  key: const Key('offline-job-card'),
                  padding: const EdgeInsets.all(PageVoiceSpace.md),
                  decoration: BoxDecoration(
                    color: theme.colorScheme.surfaceContainerHigh,
                    borderRadius: BorderRadius.circular(PageVoiceRadii.md),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        '${job.bookTitle} · ${job.scopeLabel}',
                        style: theme.textTheme.titleSmall?.copyWith(
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const SizedBox(height: PageVoiceSpace.xs),
                      Text(
                        '${job.providerLabel} · ${job.totalClips} '
                        '${job.totalClips == 1 ? 'clip' : 'clips'} · '
                        '${formatCharacterCount(job.totalCharacters)} characters',
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: tokens.mutedText,
                        ),
                      ),
                      const SizedBox(height: PageVoiceSpace.sm),
                      Semantics(
                        label: 'Download progress',
                        value:
                            '${job.processedClips} of ${job.totalClips} clips',
                        child: ExcludeSemantics(
                          child: LinearProgressIndicator(
                            value: job.totalClips == 0
                                ? 1
                                : job.progress,
                            minHeight: 4,
                          ),
                        ),
                      ),
                      const SizedBox(height: PageVoiceSpace.xs),
                      Text(
                        switch (job.status) {
                          OfflineDownloadStatus.running =>
                            '${job.processedClips} of ${job.totalClips} clips '
                                'prepared',
                          OfflineDownloadStatus.completed =>
                            'Downloaded ${job.totalClips} '
                                '${job.totalClips == 1 ? 'clip' : 'clips'} '
                                'for offline listening.',
                          OfflineDownloadStatus.cancelled =>
                            'Cancelled after ${job.processedClips} of '
                                '${job.totalClips} clips. Already prepared '
                                'clips stay cached.',
                          OfflineDownloadStatus.failed =>
                            job.errorMessage ??
                                'Download failed. Check your connection and '
                                    'try again.',
                        },
                        key: const Key('offline-progress-text'),
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: job.status == OfflineDownloadStatus.failed
                              ? theme.colorScheme.error
                              : tokens.mutedText,
                          height: 1.35,
                        ),
                      ),
                      const SizedBox(height: PageVoiceSpace.xs),
                      Wrap(
                        spacing: PageVoiceSpace.sm,
                        runSpacing: PageVoiceSpace.sm,
                        children: [
                          if (job.isRunning)
                            OutlinedButton(
                              key: const Key('offline-download-cancel'),
                              onPressed: () => ref
                                  .read(
                                    offlineDownloadControllerProvider.notifier,
                                  )
                                  .cancel(),
                              child: const Text('Cancel download'),
                            ),
                          if (job.status == OfflineDownloadStatus.failed ||
                              job.status == OfflineDownloadStatus.cancelled)
                            FilledButton(
                              key: const Key('offline-download-retry'),
                              onPressed: () {
                                setState(() => _costConfirmed = false);
                                unawaited(
                                  ref
                                      .read(
                                        offlineDownloadControllerProvider
                                            .notifier,
                                      )
                                      .retry(),
                                );
                              },
                              child: const Text('Retry'),
                            ),
                          if (!job.isRunning &&
                              job.status != OfflineDownloadStatus.running)
                            TextButton(
                              key: const Key('offline-download-dismiss'),
                              onPressed: () {
                                ref
                                    .read(
                                      offlineDownloadControllerProvider
                                          .notifier,
                                    )
                                    .dismiss();
                              },
                              child: const Text('Dismiss'),
                            ),
                        ],
                      ),
                    ],
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          key: const Key('offline-dialog-close'),
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Close'),
        ),
        if (!isSystem)
          FilledButton(
            key: const Key('offline-download-start'),
            onPressed: canStart && _costConfirmed && !running
                ? () {
                    setState(() => _costConfirmed = false);
                    unawaited(
                      ref
                          .read(offlineDownloadControllerProvider.notifier)
                          .start(request),
                    );
                  }
                : null,
            child: const Text('Confirm download'),
          ),
      ],
    );
  }
}
