import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { StoredChapter, TtsProviderId } from '../types';
import { useAppStore } from '../state/store';
import { getChapters } from '../lib/storage';
import {
  PAUSE_MODES,
  supportsPitchFor,
  ttsProviderLabel,
} from '../lib/tts/settings';
import { formatCacheBytes, formatCharacterCount } from '../lib/tts/audioCache';
import {
  estimateOfflineCharacters,
  narrationSegmentsForBook,
} from '../lib/tts/offlineDownloads';
import {
  previewCloudVoice,
  previewSystemVoice,
  stopVoicePreview,
} from '../lib/tts/preview';
import {
  describeModelCost,
  formatModelCostShort,
  modelPricingFor,
} from '../lib/tts/pricing';
import { displayVoiceName, resolveSystemVoice } from '../lib/tts/systemSpeech';
import { Modal, Switch } from './ui';
import { Icon } from './Icons';

const PROVIDERS: Array<{ id: TtsProviderId; label: string; description: string }> = [
  {
    id: 'openrouter',
    label: 'OpenRouter',
    description: 'Catalog-driven speech models including per-model voices and MP3 output.',
  },
  {
    id: 'elevenlabs',
    label: 'ElevenLabs',
    description: 'Direct ElevenLabs speech models with per-character timestamps for sentence highlighting.',
  },
  {
    id: 'system',
    label: 'Device',
    description:
      'Uses browser speech voices with no API key. Depending on the voice, text may be sent to the browser’s speech service.',
  },
];

function OfflineJobCard() {
  const job = useAppStore((s) => s.offlineJob);
  const cancelOfflineDownload = useAppStore((s) => s.cancelOfflineDownload);
  const retryOfflineDownload = useAppStore((s) => s.retryOfflineDownload);
  const dismissOfflineDownload = useAppStore((s) => s.dismissOfflineDownload);
  if (!job) return null;
  const percent =
    job.totalClips > 0 ? Math.round((job.processedClips / job.totalClips) * 100) : 0;
  return (
    <div className="card offline-job" key="offline-job-card">
      <div className="offline-job-head">
        <strong>
          {job.bookTitle} · {job.scopeLabel}
        </strong>
        <span className="muted small">
          {job.providerLabel} · {job.totalClips} clip
          {job.totalClips === 1 ? '' : 's'} ·{' '}
          {formatCharacterCount(job.totalCharacters)} characters
        </span>
      </div>
      <div
        className="import-progress"
        role="progressbar"
        aria-label={`${job.processedClips} of ${job.totalClips} clips`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div className="import-progress-fill" style={{ width: `${percent}%` }} />
      </div>
      <p className="small" role="status" aria-live="polite">
        {job.status === 'running'
          ? `${job.processedClips} of ${job.totalClips} clips prepared`
          : job.status === 'completed'
            ? `Downloaded ${job.totalClips} clip${job.totalClips === 1 ? '' : 's'} for offline listening.`
            : job.status === 'cancelled'
              ? `Cancelled after ${job.processedClips} of ${job.totalClips} clips. Already prepared clips stay cached.`
              : job.errorMessage ?? 'Download failed. Check your connection and try again.'}
      </p>
      <div className="menu-actions">
        {job.status === 'running' ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={cancelOfflineDownload}
          >
            Cancel download
          </button>
        ) : null}
        {job.status === 'failed' || job.status === 'cancelled' ? (
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            onClick={() => void retryOfflineDownload()}
          >
            Retry
          </button>
        ) : null}
        {job.status !== 'running' ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={dismissOfflineDownload}
          >
            Dismiss
          </button>
        ) : null}
      </div>
    </div>
  );
}

function OfflineDownloadDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const documents = useAppStore((s) => s.documents);
  const settings = useAppStore((s) => s.settings);
  const speech = useAppStore((s) => s.speech);
  const job = useAppStore((s) => s.offlineJob);
  const startOfflineDownload = useAppStore((s) => s.startOfflineDownload);
  const [documentId, setBookId] = useState<string>('');
  const [chapterId, setChapterId] = useState<string>('');
  const [chapters, setChapters] = useState<StoredChapter[]>([]);
  const [costConfirmed, setCostConfirmed] = useState(false);
  const [loadingChapters, setLoadingChapters] = useState(false);
  const isSystem = settings.tts.providerId === 'system';
  const provider = settings.tts.providerId;

  useEffect(() => {
    if (!open) return;
    const localBooks = documents.filter((book) => book.hasLocalPdf !== false);
    if (!documentId && localBooks.length > 0) setBookId(localBooks[0].id);
  }, [open, documents, documentId]);

  useEffect(() => {
    if (!open || !documentId) {
      setChapters([]);
      return;
    }
    let cancelled = false;
    setLoadingChapters(true);
    void getChapters(documentId)
      .then((rows) => {
        if (cancelled) return;
        setChapters(rows);
        setChapterId('');
      })
      .finally(() => {
        if (!cancelled) setLoadingChapters(false);
      });
    setCostConfirmed(false);
    return () => {
      cancelled = true;
    };
  }, [open, documentId]);

  useEffect(() => {
    setCostConfirmed(false);
  }, [chapterId]);

  const segments = useMemo(
    () =>
      documentId
        ? narrationSegmentsForBook(
            documentId,
            chapters,
            settings.textFilter,
            chapterId || null,
          )
        : [],
    [documentId, chapters, settings.textFilter, chapterId],
  );
  const totalCharacters = useMemo(
    () => estimateOfflineCharacters(segments, settings.tts.pronunciations),
    [segments, settings.tts.pronunciations],
  );
  const selectedBook = documents.find((book) => book.id === documentId) ?? null;
  const primaryVoice =
    speech.voices.find((voice) => voice.id === settings.tts.voiceId) ??
    speech.voices[0] ??
    null;
  const running = job?.status === 'running';
  const canStart =
    !isSystem &&
    segments.length > 0 &&
    speech.hasKey &&
    settings.tts.modelId.trim().length > 0 &&
    !running &&
    !loadingChapters &&
    costConfirmed;

  const configNote = !speech.hasKey
    ? `Add your ${ttsProviderLabel(provider)} API key in Speech settings before downloading audio.`
    : !settings.tts.modelId.trim()
      ? 'Choose a cloud model and voice in Speech settings before downloading audio.'
      : null;

  return (
    <Modal open={open} onClose={onClose} title="Download audio offline">
      <div className="modal-form">
        <p className="panel-note">
          Pre-synthesize cloud narration with your own provider key so this book
          can play without a connection. Downloaded clips stay on this device
          and can be removed in Speech settings.
        </p>
        {isSystem ? (
          <p className="muted small">
            Device and Chrome voices already read on this device and work
            offline. Offline downloads are only needed for cloud voices such as
            OpenRouter or ElevenLabs.
          </p>
        ) : (
          <>
            {documents.filter((book) => book.hasLocalPdf !== false).length === 0 ? (
              <p className="muted small">
                No local documents with readable text are available to download.
              </p>
            ) : (
              <>
                <label className="field-label">
                  Document
                  <span className="field">
                    <select
                      id="offline-audio-book"
                      name="offline-audio-book"
                      value={documentId}
                      disabled={running}
                      onChange={(event) => setBookId(event.target.value)}
                    >
                      {documents
                        .filter((book) => book.hasLocalPdf !== false)
                        .map((book) => (
                          <option key={book.id} value={book.id}>
                            {book.title}
                          </option>
                        ))}
                    </select>
                  </span>
                </label>
                {chapters.length > 1 ? (
                  <label className="field-label">
                    Scope
                    <span className="field">
                      <select
                        id="offline-audio-chapter"
                        name="offline-audio-chapter"
                        value={chapterId}
                        disabled={running}
                        onChange={(event) => setChapterId(event.target.value)}
                      >
                        <option value="">Entire book</option>
                        {chapters.map((chapter) => (
                          <option key={chapter.id} value={chapter.id}>
                            {chapter.title.trim() || 'Untitled chapter'}
                          </option>
                        ))}
                      </select>
                    </span>
                  </label>
                ) : null}
                <p className="small" style={{ margin: 0 }}>
                  {loadingChapters
                    ? 'Estimating clips and characters…'
                    : segments.length === 0
                      ? 'No narratable text was found for this selection.'
                      : `${segments.length} clip${segments.length === 1 ? '' : 's'} · ${formatCharacterCount(totalCharacters)} character${totalCharacters === 1 ? '' : 's'} · ${ttsProviderLabel(provider)}`}
                </p>
                {selectedBook ? (
                  <p className="muted small" style={{ margin: 0 }}>
                    {settings.tts.modelId || 'No model selected'}
                    {primaryVoice ? ` · ${primaryVoice.name}` : ''}
                  </p>
                ) : null}
                <p className="small" style={{ margin: 0 }}>
                  Uses your current model, voice cast, pronunciations, and
                  speech settings. This sends the selected text to{' '}
                  {ttsProviderLabel(provider)} using your API key and may incur
                  charges from your {ttsProviderLabel(provider)} account. A network
                  connection is required.
                </p>
                {configNote ? (
                  <p className="small" style={{ color: 'var(--error)', margin: 0 }}>
                    {configNote}
                  </p>
                ) : null}
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    name="offline-cost-confirm"
                    checked={costConfirmed}
                    disabled={running}
                    onChange={(event) => setCostConfirmed(event.target.checked)}
                  />
                  <span>
                    I understand this uses my network and my provider account and
                    may incur charges.
                  </span>
                </label>
              </>
            )}
            <OfflineJobCard />
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                Close
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!canStart}
                onClick={() => {
                  setCostConfirmed(false);
                  if (documentId) void startOfflineDownload(documentId, chapterId || null);
                }}
              >
                Confirm download
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

export function SpeechSettings() {
  const settings = useAppStore((s) => s.settings);
  const speech = useAppStore((s) => s.speech);
  const updateNarrationSettings = useAppStore((s) => s.updateNarrationSettings);
  const setNarrationProvider = useAppStore((s) => s.setNarrationProvider);
  const saveSpeechKey = useAppStore((s) => s.saveSpeechKey);
  const removeSpeechKey = useAppStore((s) => s.removeSpeechKey);
  const testSpeechConnection = useAppStore((s) => s.testSpeechConnection);
  const selectSpeechModel = useAppStore((s) => s.selectSpeechModel);
  const selectSpeechVoice = useAppStore((s) => s.selectSpeechVoice);
  const selectSpeechSecondaryVoice = useAppStore((s) => s.selectSpeechSecondaryVoice);
  const toast = useAppStore((s) => s.toast);
  const addPronunciation = useAppStore((s) => s.addPronunciation);
  const updatePronunciation = useAppStore((s) => s.updatePronunciation);
  const deletePronunciation = useAppStore((s) => s.deletePronunciation);
  const togglePronunciation = useAppStore((s) => s.togglePronunciation);
  const clearNarrationCacheAction = useAppStore((s) => s.clearNarrationCacheAction);
  const removeDocumentNarrationCacheAction = useAppStore((s) => s.removeDocumentNarrationCacheAction);
  const pruneNarrationCacheAction = useAppStore((s) => s.pruneNarrationCacheAction);

  const tts = settings.tts;
  const isSystem = tts.providerId === 'system';
  const provider = tts.providerId;
  const label = ttsProviderLabel(provider);
  const currentProvider = PROVIDERS.find((item) => item.id === provider);

  const [keyDraft, setKeyDraft] = useState('');
  const [pronSearch, setPronSearch] = useState('');
  const [pronDialog, setPronDialog] = useState<{
    open: boolean;
    editingId: string | null;
    source: string;
    replacement: string;
    error: string | null;
    saving: boolean;
  }>({
    open: false,
    editingId: null,
    source: '',
    replacement: '',
    error: null,
    saving: false,
  });
  const [offlineOpen, setOfflineOpen] = useState(false);
  const [previewing, setPreviewing] = useState<
    'device' | 'primary' | 'cast' | null
  >(null);
  const previewRunRef = useRef(0);
  const mountedRef = useRef(true);
  const wasSystemRef = useRef(isSystem);
  const [clearConfirm, setClearConfirm] = useState(false);
  const [removeBookTarget, setRemoveBookTarget] = useState<{
    documentId: string;
    bookTitle: string;
    bytes: number;
  } | null>(null);

  const pronunciations = tts.pronunciations;
  const filteredPronunciations = pronunciations.filter((entry) => {
    const needle = pronSearch.trim().toLowerCase();
    if (!needle) return true;
    return (
      entry.source.toLowerCase().includes(needle) ||
      entry.replacement.toLowerCase().includes(needle)
    );
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      previewRunRef.current += 1;
      stopVoicePreview();
    };
  }, []);

  // Changing provider, model, primary voice or second voice cancels an
  // in-flight cloud preview. Device preview behavior is left unchanged,
  // except that switching to Device stops a cloud preview already playing.
  useEffect(() => {
    const wasSystem = wasSystemRef.current;
    wasSystemRef.current = isSystem;
    if (isSystem) {
      if (wasSystem) return;
    }
    previewRunRef.current += 1;
    stopVoicePreview();
    setPreviewing(null);
  }, [isSystem, provider, tts.modelId, tts.voiceId, tts.secondaryVoiceId]);

  const distinctVoices = useMemo(
    () =>
      speech.voices.filter(
        (voice) => voice.id && voice.id !== tts.voiceId,
      ),
    [speech.voices, tts.voiceId],
  );
  const selectedModel =
    speech.models.find((model) => model.id === tts.modelId) ?? null;
  const selectedVoice =
    speech.voices.find((voice) => voice.id === tts.voiceId) ?? null;
  const selectedModelPricing = selectedModel
    ? modelPricingFor(provider, selectedModel)
    : null;
  const selectedModelCost = selectedModel
    ? formatModelCostShort(selectedModelPricing)
    : '';
  const selectedModelCostHelp = selectedModel
    ? describeModelCost(provider, selectedModel)
    : '';
  const secondaryVoice =
    speech.voices.find((voice) => voice.id === tts.secondaryVoiceId) ??
    (isSystem
      ? speech.systemVoices.find((voice) => voice.id === tts.secondaryVoiceId) ??
        null
      : null);

  const systemVoiceName = (voiceId: string): string => {
    const listed =
      speech.systemVoices.find((voice) => voice.id === voiceId) ??
      speech.voices.find((voice) => voice.id === voiceId);
    if (listed) return listed.name;
    if (!voiceId) {
      const resolved = resolveSystemVoice('');
      if (resolved) return displayVoiceName(resolved.name, resolved.lang);
      return 'the system default voice';
    }
    return voiceId;
  };
  const deviceVoiceName = systemVoiceName(tts.voiceId);
  const secondaryVoiceName = !tts.secondaryVoiceId.trim()
    ? ''
    : isSystem
      ? systemVoiceName(tts.secondaryVoiceId)
      : (secondaryVoice?.name ?? '');

  const devicePreviewHelp = speech.systemSpeechAvailable
    ? null
    : 'Device speech is not available in this browser.';
  const devicePreviewDisabled = devicePreviewHelp !== null;

  let castPreviewHelp: string | null = null;
  if (isSystem) {
    if (!tts.secondaryVoiceId.trim()) {
      castPreviewHelp = 'Choose a second voice to preview.';
    } else if (!speech.systemSpeechAvailable) {
      castPreviewHelp = 'Device speech is not available in this browser.';
    } else if (
      !secondaryVoice &&
      !speech.systemVoices.some((voice) => voice.id === tts.secondaryVoiceId)
    ) {
      castPreviewHelp = 'Selected second voice is unavailable.';
    }
  } else if (!speech.hasKey) {
    castPreviewHelp = `Add your ${label} API key to preview this voice.`;
  } else if (speech.loadingVoices) {
    castPreviewHelp = 'Loading voices…';
  } else if (!selectedModel) {
    castPreviewHelp = `Choose a ${label} model to preview this voice.`;
  } else if (!tts.secondaryVoiceId.trim()) {
    castPreviewHelp = 'Choose a second voice to preview.';
  } else if (!secondaryVoice) {
    castPreviewHelp = 'Selected second voice is unavailable.';
  }
  const castPreviewDisabled = castPreviewHelp !== null;

  let primaryPreviewHelp: string | null = null;
  if (!isSystem) {
    if (!speech.hasKey) {
      primaryPreviewHelp = `Add your ${label} API key to preview this voice.`;
    } else if (speech.loadingVoices) {
      primaryPreviewHelp = 'Loading voices…';
    } else if (!selectedModel) {
      primaryPreviewHelp = `Choose a ${label} model to preview this voice.`;
    } else if (speech.voices.length === 0 || !selectedVoice) {
      primaryPreviewHelp = 'Choose a voice to preview it.';
    }
  }
  const primaryPreviewDisabled = primaryPreviewHelp !== null;
  const selectedVoiceName = selectedVoice?.name ?? 'selected voice';

  const runPreview = async (
    target: 'device' | 'primary' | 'cast',
    start: () => Promise<void>,
  ) => {
    const run = previewRunRef.current + 1;
    previewRunRef.current = run;
    setPreviewing(target);
    try {
      await start();
    } catch (error) {
      if (mountedRef.current) {
        toast(
          error instanceof Error && error.message
            ? error.message
            : 'Could not preview this voice.',
          { tone: 'error' },
        );
      }
    } finally {
      if (mountedRef.current && previewRunRef.current === run) {
        setPreviewing(null);
      }
    }
  };

  const previewDeviceVoice = () => {
    void runPreview('device', () =>
      previewSystemVoice({
        voiceId: tts.voiceId,
        voiceName: deviceVoiceName,
        speed: tts.speed,
        pitch: tts.pitch,
      }),
    );
  };

  const previewPrimaryVoice = () => {
    if (isSystem || !selectedModel || !selectedVoice) return;
    void runPreview('primary', () =>
      previewCloudVoice({
        providerId: provider,
        model: selectedModel,
        voice: selectedVoice,
        voiceName: selectedVoice.name,
      }),
    );
  };

  const previewSecondaryVoice = () => {
    if (isSystem) {
      void runPreview('cast', () =>
        previewSystemVoice({
          voiceId: tts.secondaryVoiceId,
          voiceName: secondaryVoiceName,
          speed: tts.speed,
          pitch: tts.pitch,
        }),
      );
      return;
    }
    if (!secondaryVoice || !selectedModel) return;
    void runPreview('cast', () =>
      previewCloudVoice({
        providerId: provider,
        model: selectedModel,
        voice: secondaryVoice,
        voiceName: secondaryVoice.name,
      }),
    );
  };
  const canCast = distinctVoices.length > 0;
  const castSummary = (() => {
    if (tts.voiceCastMode === 'off') return 'Single voice is used for the whole book.';
    if (!tts.secondaryVoiceId.trim()) {
      return 'Choose a second voice to alternate; the primary voice is used until then.';
    }
    if (speech.voices.length === 0) {
      return 'Voices are not loaded yet; the primary voice is used if the second voice is unavailable.';
    }
    if (!speech.voices.some((voice) => voice.id === tts.secondaryVoiceId)) {
      return 'Selected second voice is unavailable; the primary voice will be used.';
    }
    const primaryName =
      speech.voices.find((voice) => voice.id === tts.voiceId)?.name ||
      (tts.voiceId || 'the primary voice');
    const secondaryName =
      speech.voices.find((voice) => voice.id === tts.secondaryVoiceId)?.name ||
      tts.secondaryVoiceId;
    return `Alternates ${tts.voiceCastMode === 'paragraph' ? 'by paragraph' : 'by chapter'} between ${primaryName} and ${secondaryName}.`;
  })();

  const canDownloadOffline =
    !isSystem && speech.hasKey && tts.modelId.trim().length > 0;
  const offlineNote = isSystem
    ? 'Device and Chrome voices already work offline; no download is needed.'
    : !speech.hasKey
      ? `Add your ${label} API key to download cloud audio for offline listening.`
      : !tts.modelId.trim()
        ? 'Choose a model and voice in Speech settings to download audio.'
        : 'Choose a book or chapter, review the clip and character estimate, then confirm network and provider cost before starting. Offline playback uses downloaded clips; uncached passages offer a device voice fallback.';

  const savePron = async (event: FormEvent) => {
    event.preventDefault();
    if (pronDialog.saving) return;
    setPronDialog((prev) => ({ ...prev, saving: true, error: null }));
    const error = pronDialog.editingId
      ? await updatePronunciation(
          pronDialog.editingId,
          pronDialog.source,
          pronDialog.replacement,
        )
      : await addPronunciation(pronDialog.source, pronDialog.replacement);
    if (error) {
      setPronDialog((prev) => ({ ...prev, saving: false, error }));
      return;
    }
    setPronDialog({
      open: false,
      editingId: null,
      source: '',
      replacement: '',
      error: null,
      saving: false,
    });
  };

  return (
    <div className="speech-settings">
      <p className="panel-note">
        {isSystem
          ? 'Device speech reads your book using speech built into this browser. No API key or account is required.'
          : 'Cloud narration uses OpenRouter or ElevenLabs with an API key you provide. Device speech works offline with no key.'}
      </p>

      <section className="reader-panel-section" aria-labelledby="speech-provider-title">
        <h3 id="speech-provider-title">Provider</h3>
        <div className="segmented" role="group" aria-label="Narration provider">
          {PROVIDERS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={provider === item.id}
              onClick={() => {
                setKeyDraft('');
                void setNarrationProvider(item.id);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <p className="muted small">{currentProvider?.description}</p>
      </section>

      {isSystem ? (
        <section className="reader-panel-section" aria-labelledby="device-speech-title">
          <div className="context-section-head">
            <h3 id="device-speech-title">Device speech</h3>
            <span className="tag">
              {speech.systemSpeechAvailable ? 'Available' : 'Unavailable'}
            </span>
          </div>
          <p className="muted small">
            {speech.systemSpeechAvailable
              ? 'Browser speech is available. Choose a device voice below, or keep the system default.'
              : "Device speech isn't available in this browser. Choose OpenRouter or ElevenLabs, or use a browser with speech voices enabled."}
          </p>
          <div className="field-label">
            <label htmlFor="speech-voice-dropdown">Voice</label>
            <div className="voice-select-row">
              <span className="field">
                <select
                  id="speech-voice-dropdown"
                  value={tts.voiceId}
                  disabled={speech.systemVoices.length === 0}
                  onChange={(event) => void selectSpeechVoice(event.target.value)}
                >
                  <option value="">System default</option>
                  {speech.systemVoices.map((voice) => (
                    <option key={voice.id} value={voice.id}>
                      {voice.name}
                    </option>
                  ))}
                </select>
              </span>
              <button
                type="button"
                className={`btn btn-tonal btn-sm voice-preview-btn ${previewing === 'device' ? 'is-previewing' : ''}`}
                disabled={devicePreviewDisabled}
                aria-label={`Preview ${deviceVoiceName}`}
                aria-describedby={
                  devicePreviewHelp ? 'speech-device-preview-help' : undefined
                }
                aria-busy={previewing === 'device'}
                onClick={previewDeviceVoice}
              >
                <Icon name="play" size={14} />
                {previewing === 'device' ? 'Previewing…' : 'Preview'}
              </button>
            </div>
            {devicePreviewHelp ? (
              <p
                id="speech-device-preview-help"
                className="muted small voice-preview-help"
              >
                {devicePreviewHelp}
              </p>
            ) : null}
          </div>
        </section>
      ) : (
        <>
          <section className="reader-panel-section" aria-labelledby="speech-key-title">
            <div className="context-section-head">
              <h3 id="speech-key-title">{label} API key</h3>
              <span className="tag">{speech.hasKey ? 'Key saved' : 'No key saved'}</span>
            </div>
            <p className="muted small">
              Stored encrypted on this device only. Keys never enter the
              database, sync payloads, exports, or logs.
            </p>
            <label className="field-label" htmlFor="speech-key-field">
              {speech.hasKey ? 'Replace API key' : 'Paste API key'}
              <span className="field">
                <input
                  id="speech-key-field"
                  type="password"
                  name="tts-api-key"
                  autoComplete="off"
                  spellCheck={false}
                  value={keyDraft}
                  placeholder={provider === 'elevenlabs' ? 'xi-…' : 'sk-or-…'}
                  onChange={(event) => setKeyDraft(event.target.value)}
                />
              </span>
            </label>
            <div className="settings-inline">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={speech.testing}
                onClick={() => {
                  void saveSpeechKey(keyDraft).then((ok) => {
                    if (ok) setKeyDraft('');
                  });
                }}
              >
                Save key
              </button>
              <button
                type="button"
                className="btn btn-tonal btn-sm"
                disabled={!speech.hasKey}
                onClick={() => void removeSpeechKey()}
              >
                Remove key
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={speech.testing}
                onClick={() => void testSpeechConnection(keyDraft)}
              >
                {speech.testing ? 'Testing…' : 'Test connection'}
              </button>
            </div>
            <p className="muted small">
              <a
                className="link-btn"
                href={
                  provider === 'elevenlabs'
                    ? 'https://elevenlabs.io/app/settings/api-keys'
                    : 'https://openrouter.ai/keys'
                }
                target="_blank"
                rel="noreferrer noopener"
              >
                Get {provider === 'elevenlabs' ? 'an ElevenLabs' : 'an OpenRouter'} key
              </a>
            </p>
            {speech.error ? (
              <p className="small speech-error" role="alert">
                {speech.error}
              </p>
            ) : null}
            {speech.message ? (
              <p className="small speech-message" role="status" aria-live="polite">
                {speech.message}
              </p>
            ) : null}
          </section>

          <section className="reader-panel-section" aria-labelledby="speech-model-title">
            <h3 id="speech-model-title">Model &amp; voice</h3>
            {speech.models.length === 0 ? (
              <p className="muted small">
                {tts.modelId.trim()
                  ? `Current model: ${tts.modelId}. Run Test connection to refresh the catalog.`
                  : `Run Test connection to load available models for ${label}.`}
              </p>
            ) : null}
            <label className="field-label" htmlFor="speech-model-dropdown">
              Model
              <span className="field">
                <select
                  id="speech-model-dropdown"
                  value={tts.modelId}
                  disabled={speech.models.length === 0 || speech.loadingVoices}
                  aria-describedby={
                    selectedModel ? 'speech-model-cost-help' : undefined
                  }
                  onChange={(event) => void selectSpeechModel(event.target.value)}
                >
                  <option value="">Select a model</option>
                  {speech.models.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.name} —{' '}
                      {formatModelCostShort(modelPricingFor(provider, model))}
                    </option>
                  ))}
                </select>
              </span>
            </label>
            {selectedModel ? (
              <div className="model-cost-block">
                <p className="small model-cost-line">
                  <span
                    className="tag model-cost-tag"
                    title={selectedModelCostHelp}
                  >
                    {selectedModelCost}
                  </span>
                  <span className="muted small">
                    Estimated {label} model cost
                  </span>
                </p>
                <p
                  id="speech-model-cost-help"
                  className="muted small voice-preview-help"
                >
                  {selectedModelCostHelp}
                </p>
              </div>
            ) : null}
            <div className="field-label">
              <label htmlFor="speech-cloud-voice">Voice</label>
              <div className="voice-select-row">
                <span className="field">
                  <select
                    id="speech-cloud-voice"
                    value={tts.voiceId}
                    disabled={speech.voices.length === 0 || speech.loadingVoices}
                    onChange={(event) => void selectSpeechVoice(event.target.value)}
                  >
                    {speech.voices.length === 0 ? (
                      <option value="">
                        {speech.loadingVoices ? 'Loading voices…' : 'No voices loaded'}
                      </option>
                    ) : null}
                    {speech.voices.map((voice) => (
                      <option key={voice.id} value={voice.id}>
                        {voice.name}
                      </option>
                    ))}
                  </select>
                </span>
                <button
                  type="button"
                  className={`btn btn-tonal btn-sm voice-preview-btn ${previewing === 'primary' ? 'is-previewing' : ''}`}
                  disabled={primaryPreviewDisabled}
                  aria-label={
                    previewing === 'primary'
                      ? `Previewing ${selectedVoiceName}`
                      : `Preview ${selectedVoiceName}`
                  }
                  aria-describedby={
                    primaryPreviewHelp ? 'speech-primary-preview-help' : undefined
                  }
                  aria-busy={previewing === 'primary'}
                  onClick={previewPrimaryVoice}
                >
                  <Icon name="play" size={14} />
                  {previewing === 'primary' ? 'Previewing…' : 'Preview'}
                </button>
              </div>
              {primaryPreviewHelp ? (
                <p
                  id="speech-primary-preview-help"
                  className="muted small voice-preview-help"
                >
                  {primaryPreviewHelp}
                </p>
              ) : null}
            </div>
            {speech.loadingVoices ? (
              <p className="muted small" role="status">
                Loading voices…
              </p>
            ) : null}
          </section>
        </>
      )}

      <section className="reader-panel-section" aria-labelledby="speech-cast-title">
        <h3 id="speech-cast-title">Voice cast</h3>
        <p className="muted small">
          Add a second voice for the current provider and alternate by paragraph
          or chapter. Single-voice playback is the default.
        </p>
        <div className="segmented" role="group" aria-label="Voice cast mode">
          <button
            type="button"
            aria-pressed={tts.voiceCastMode === 'off'}
            aria-label="Off: single voice"
            onClick={() => void updateNarrationSettings({ voiceCastMode: 'off' })}
          >
            Off
          </button>
          <button
            type="button"
            aria-pressed={tts.voiceCastMode === 'paragraph'}
            aria-label="Alternate voices by paragraph"
            disabled={!canCast && tts.voiceCastMode !== 'paragraph'}
            onClick={() => void updateNarrationSettings({ voiceCastMode: 'paragraph' })}
          >
            By paragraph
          </button>
          <button
            type="button"
            aria-pressed={tts.voiceCastMode === 'chapter'}
            aria-label="Alternate voices by chapter"
            disabled={!canCast && tts.voiceCastMode !== 'chapter'}
            onClick={() => void updateNarrationSettings({ voiceCastMode: 'chapter' })}
          >
            By chapter
          </button>
        </div>
        <div className="field-label">
          <label htmlFor="speech-secondary-voice">Second voice</label>
          <div className="voice-select-row">
            <span className="field">
              <select
                id="speech-secondary-voice"
                value={tts.secondaryVoiceId}
                disabled={!canCast}
                onChange={(event) => void selectSpeechSecondaryVoice(event.target.value)}
              >
                <option value="">None</option>
                {distinctVoices.map((voice) => (
                  <option key={voice.id} value={voice.id}>
                    {voice.name}
                  </option>
                ))}
              </select>
            </span>
            <button
              type="button"
              className={`btn btn-tonal btn-sm voice-preview-btn ${previewing === 'cast' ? 'is-previewing' : ''}`}
              disabled={castPreviewDisabled}
              aria-label={
                secondaryVoiceName
                  ? `Preview ${secondaryVoiceName}`
                  : 'Preview second voice'
              }
              aria-describedby={
                castPreviewHelp ? 'speech-cast-preview-help' : undefined
              }
              aria-busy={previewing === 'cast'}
              onClick={previewSecondaryVoice}
            >
              <Icon name="play" size={14} />
              {previewing === 'cast' ? 'Previewing…' : 'Preview'}
            </button>
          </div>
          {castPreviewHelp ? (
            <p
              id="speech-cast-preview-help"
              className="muted small voice-preview-help"
            >
              {castPreviewHelp}
            </p>
          ) : null}
        </div>
        <p className="muted small" role="status">
          {speech.voices.length === 0 && tts.voiceCastMode !== 'off'
            ? 'Voices are not loaded yet. Load a model and voices first to configure a second voice.'
            : speech.voices.length === 1 && tts.voiceCastMode !== 'off'
              ? 'This provider offers only one voice; add another voice to alternate.'
              : castSummary}
        </p>
        {tts.voiceCastMode !== 'off' ? (
          <p className="muted small">
            The transport shows which voice is speaking. Cast clips are cached
            separately from single-voice clips.
          </p>
        ) : null}
      </section>

      <section className="reader-panel-section" aria-labelledby="speech-pitch-title">
        <h3 id="speech-pitch-title">Pitch &amp; pauses</h3>
        <p className="muted small">
          Adjust speech pitch where the active engine supports it and add a
          pause between sentences and paragraphs.
        </p>
        <div className="slider-row">
          <div className="slider-head">
            <label htmlFor="speech-pitch-slider">Pitch</label>
            <output htmlFor="speech-pitch-slider">
              {tts.pitch.toFixed(1)}
              {Math.abs(tts.pitch - 1) < 0.001 ? ' · neutral' : ''}
            </output>
          </div>
          <input
            id="speech-pitch-slider"
            type="range"
            min={0.5}
            max={2}
            step={0.1}
            value={tts.pitch}
            disabled={!supportsPitchFor(provider)}
            aria-label={`Speech pitch ${tts.pitch.toFixed(1)}${Math.abs(tts.pitch - 1) < 0.001 ? ' · neutral' : ''}`}
            onChange={(event) =>
              void updateNarrationSettings({ pitch: Number(event.target.value) })
            }
          />
        </div>
        <p className="muted small">
          {isSystem
            ? 'Applies to Chrome speech. 1.0 is neutral.'
            : `Pitch applies to Device and Chrome voices; ${label} cloud voices keep their natural pitch.`}
        </p>
        <p className="small" style={{ marginBottom: 4 }}>
          Pause between sentences
        </p>
        <div className="segmented" role="group" aria-label="Pause between sentences">
          {(Object.keys(PAUSE_MODES) as Array<keyof typeof PAUSE_MODES>).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={tts.pauseMode === mode}
              aria-label={PAUSE_MODES[mode].detailLabel}
              title={PAUSE_MODES[mode].detailLabel}
              onClick={() => void updateNarrationSettings({ pauseMode: mode })}
            >
              {PAUSE_MODES[mode].label}
            </button>
          ))}
        </div>
        <p className="muted small">
          Current pause: {PAUSE_MODES[tts.pauseMode].detailLabel}. Applied at
          playback time between sentences and paragraphs so cached audio is
          reused.
        </p>
      </section>

      <section className="reader-panel-section" aria-labelledby="speech-pron-title">
        <div className="context-section-head">
          <h3 id="speech-pron-title">Pronunciation dictionary</h3>
          <span className="section-count">
            {pronunciations.length} entr{pronunciations.length === 1 ? 'y' : 'ies'} · spoken
            audio only
          </span>
        </div>
        <button
          type="button"
          className="btn btn-tonal btn-sm"
          onClick={() =>
            setPronDialog({
              open: true,
              editingId: null,
              source: '',
              replacement: '',
              error: null,
              saving: false,
            })
          }
        >
          <Icon name="plus" size={16} />
          Add entry
        </button>
        <p className="muted small">
          Entries match whole words case-insensitively. Multi-word phrases match
          words separated by spaces; punctuation around a match is kept. Changes
          affect spoken audio only — displayed text, highlights, bookmarks,
          notes, and positions stay unchanged — and take effect the next time
          narration starts.
        </p>
        <label className="field-label" htmlFor="pronunciation-search">
          Search pronunciations
          <span className="field">
            <input
              id="pronunciation-search"
              type="search"
              value={pronSearch}
              onChange={(event) => setPronSearch(event.target.value)}
              placeholder="Search entries"
            />
          </span>
        </label>
        {pronunciations.length === 0 ? (
          <p className="muted small">
            No pronunciation entries yet. Add a word or phrase, then write how it
            should sound when spoken.
          </p>
        ) : filteredPronunciations.length === 0 ? (
          <p className="muted small">No entries match your search.</p>
        ) : (
          <div className="pronunciation-list">
            {filteredPronunciations.map((entry) => (
              <div className="pronunciation-row" key={entry.id}>
                <Switch
                  label={entry.source}
                  hint={`Spoken as: ${entry.replacement}`}
                  checked={entry.enabled}
                  onChange={(checked) => void togglePronunciation(entry.id, checked)}
                />
                <span className="tag">{entry.enabled ? 'Enabled' : 'Disabled'}</span>
                <div className="settings-inline">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() =>
                      setPronDialog({
                        open: true,
                        editingId: entry.id,
                        source: entry.source,
                        replacement: entry.replacement,
                        error: null,
                        saving: false,
                      })
                    }
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => void deletePronunciation(entry.id)}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="reader-panel-section" aria-labelledby="speech-offline-title">
        <h3 id="speech-offline-title">Offline audio</h3>
        <p className="muted small">
          Pre-synthesize cloud narration for a book or chapter so it can play
          without a connection. Requires network and your provider key; provider
          charges may apply. Downloaded clips are stored in the narration cache
          on this device, never with your key.
        </p>
        <button
          type="button"
          className="btn btn-tonal btn-sm"
          disabled={!canDownloadOffline}
          onClick={() => setOfflineOpen(true)}
        >
          Download audio offline
        </button>
        <p className="muted small">{offlineNote}</p>
        <OfflineJobCard />
      </section>

      <section className="reader-panel-section" aria-labelledby="speech-cache-title">
        <div className="context-section-head">
          <h3 id="speech-cache-title">Narration cache</h3>
          <span className="section-count">
            {formatCacheBytes(speech.cacheBytes)} cached on this device
          </span>
        </div>
        <div className="settings-inline">
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            disabled={speech.cacheBytes <= 0}
            onClick={() => setClearConfirm(true)}
          >
            Clear narration cache
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void pruneNarrationCacheAction()}
          >
            Clean up orphaned clips
          </button>
        </div>
        {speech.cacheByBook.length > 0 ? (
          <>
            <p className="small" style={{ margin: '8px 0 4px' }}>
              Cached audio by book
            </p>
            <div className="cache-list">
              {speech.cacheByBook.map((entry) => (
                <div className="cache-row" key={entry.documentId}>
                  <span>
                    <strong>{entry.bookTitle}</strong>
                    <br />
                    <span className="muted small">
                      {entry.clipCount} clip{entry.clipCount === 1 ? '' : 's'} ·{' '}
                      {formatCacheBytes(entry.bytes)}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() =>
                      setRemoveBookTarget({
                        documentId: entry.documentId,
                        bookTitle: entry.bookTitle,
                        bytes: entry.bytes,
                      })
                    }
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </>
        ) : null}
      </section>

      <Modal
        open={pronDialog.open}
        onClose={() =>
          setPronDialog((prev) => ({ ...prev, open: false }))
        }
        title={pronDialog.editingId ? 'Edit pronunciation' : 'Add pronunciation'}
      >
        <form className="modal-form" onSubmit={(event) => void savePron(event)}>
          <p className="muted small">
            Matching is whole-word and case-insensitive. Multi-word phrases match
            words separated by spaces, and punctuation around a match is kept.
            Only the spoken audio changes.
          </p>
          <label className="field-label">
            Word or phrase
            <span className="field">
              <input
                id="pronunciation-source"
                name="pronunciation-source"
                data-autofocus
                value={pronDialog.source}
                onChange={(event) =>
                  setPronDialog((prev) => ({
                    ...prev,
                    source: event.target.value,
                    error: null,
                  }))
                }
                placeholder="e.g. quay or New York"
              />
            </span>
          </label>
          <label className="field-label">
            Spoken as
            <span className="field-hint">Write it the way it should sound.</span>
            <span className="field">
              <input
                id="pronunciation-replacement"
                name="pronunciation-replacement"
                value={pronDialog.replacement}
                onChange={(event) =>
                  setPronDialog((prev) => ({
                    ...prev,
                    replacement: event.target.value,
                    error: null,
                  }))
                }
              />
            </span>
          </label>
          {pronDialog.error ? (
            <p className="small speech-error" role="alert">
              {pronDialog.error}
            </p>
          ) : null}
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setPronDialog((prev) => ({ ...prev, open: false }))}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={pronDialog.saving}
            >
              {pronDialog.saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      </Modal>

      <OfflineDownloadDialog
        open={offlineOpen}
        onClose={() => setOfflineOpen(false)}
      />

      <Modal
        open={clearConfirm}
        onClose={() => setClearConfirm(false)}
        title="Clear narration cache?"
      >
        <div className="modal-form">
          <p>
            This deletes {formatCacheBytes(speech.cacheBytes)} of cached narration
            audio (including downloaded offline clips) from this device. Documents,
            highlights, annotations, and sync are unchanged. Clips are generated
            again the next time you listen.
          </p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setClearConfirm(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setClearConfirm(false);
                void clearNarrationCacheAction();
              }}
            >
              Clear cache
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={removeBookTarget !== null}
        onClose={() => setRemoveBookTarget(null)}
        title="Remove downloaded audio?"
      >
        {removeBookTarget ? (
          <div className="modal-form">
            <p>
              This deletes {formatCacheBytes(removeBookTarget.bytes)} of cached
              narration audio for “{removeBookTarget.bookTitle}” from this
              device. Your book and annotations stay unchanged; clips are
              downloaded again if you listen later.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setRemoveBookTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  const target = removeBookTarget;
                  setRemoveBookTarget(null);
                  void removeDocumentNarrationCacheAction(target.documentId);
                }}
              >
                Remove audio
              </button>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

