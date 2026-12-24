import { useEffect, useState, type FormEvent } from 'react';
import { useAppStore } from '../state/store';
import {
  DEFAULT_STUDY_PROVIDER_BASE_URL,
  type StudySettings as StudySettingsValues,
} from '../types';
import {
  hasStudyApiKey,
  removeStudyApiKey,
  saveStudyApiKey,
} from '../lib/study/credentials';
import {
  normalizeStudySettings,
  validateStudyBaseUrl,
} from '../lib/study/settings';
import {
  getStudyRuntimeCapabilities,
  STUDY_CODING_LANGUAGE_META,
  type StudyRuntimeCapabilities,
} from '../lib/study/coding/languages';

type KeyState = 'checking' | 'saved' | 'none';

export function StudySettings() {
  const study = useAppStore((s) => s.settings.study);
  const applySettings = useAppStore((s) => s.applySettings);
  const [baseUrlDraft, setBaseUrlDraft] = useState(study.providerBaseUrl);
  const [modelDraft, setModelDraft] = useState(study.model);
  const [providerMessage, setProviderMessage] = useState<{
    tone: 'error' | 'status';
    text: string;
  } | null>(null);
  const [keyState, setKeyState] = useState<KeyState>('checking');
  const [keyDraft, setKeyDraft] = useState('');
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyMessage, setKeyMessage] = useState<{
    tone: 'error' | 'status';
    text: string;
  } | null>(null);
  const [capabilities, setCapabilities] = useState<StudyRuntimeCapabilities | null>(
    null,
  );
  const [capabilitiesFailed, setCapabilitiesFailed] = useState(false);

  useEffect(() => {
    setBaseUrlDraft(study.providerBaseUrl);
    setModelDraft(study.model);
  }, [study.providerBaseUrl, study.model]);

  useEffect(() => {
    let cancelled = false;
    void hasStudyApiKey()
      .then((present) => {
        if (!cancelled) setKeyState(present ? 'saved' : 'none');
      })
      .catch(() => {
        if (!cancelled) setKeyState('none');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void getStudyRuntimeCapabilities()
      .then((result) => {
        if (!cancelled) setCapabilities(result);
      })
      .catch(() => {
        if (!cancelled) setCapabilitiesFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const saveProvider = async (event: FormEvent) => {
    event.preventDefault();
    setProviderMessage(null);
    const urlError = validateStudyBaseUrl(baseUrlDraft);
    if (urlError) {
      setProviderMessage({ tone: 'error', text: urlError });
      return;
    }
    if (!modelDraft.trim()) {
      setProviderMessage({
        tone: 'error',
        text: 'Enter a model name, such as openai/gpt-4o-mini.',
      });
      return;
    }
    const next: StudySettingsValues = normalizeStudySettings({
      providerBaseUrl: baseUrlDraft,
      model: modelDraft,
    });
    try {
      await applySettings({ study: next });
      setBaseUrlDraft(next.providerBaseUrl);
      setModelDraft(next.model);
      setProviderMessage({
        tone: 'status',
        text: 'Provider settings saved on this device.',
      });
    } catch {
      setProviderMessage({
        tone: 'error',
        text: 'Could not save provider settings. Try again.',
      });
    }
  };

  const saveKey = async () => {
    if (!keyDraft.trim() || keyBusy) return;
    setKeyBusy(true);
    setKeyMessage(null);
    try {
      const ok = await saveStudyApiKey(keyDraft);
      if (ok) {
        setKeyDraft('');
        setKeyState('saved');
        setKeyMessage({
          tone: 'status',
          text: 'API key saved on this device.',
        });
      } else {
        setKeyMessage({
          tone: 'error',
          text: 'Could not save the key. Check that this browser or device allows local storage.',
        });
      }
    } catch {
      setKeyMessage({
        tone: 'error',
        text: 'Could not save the key. Try again.',
      });
    } finally {
      setKeyBusy(false);
    }
  };

  const removeKey = async () => {
    if (keyBusy) return;
    setKeyBusy(true);
    setKeyMessage(null);
    try {
      await removeStudyApiKey();
      setKeyDraft('');
      setKeyState('none');
      setKeyMessage({
        tone: 'status',
        text: 'API key removed from this device.',
      });
    } catch {
      setKeyMessage({
        tone: 'error',
        text: 'Could not remove the key. Try again.',
      });
    } finally {
      setKeyBusy(false);
    }
  };

  return (
    <div className="settings-grid">
      <section className="settings-section" aria-labelledby="study-provider-title">
        <h2 id="study-provider-title">Chapter Check provider</h2>
        <p>
          Chapter checks ask a model to write questions from the chapter you are
          reading. OpenRouter is the default; any service with an
          OpenAI-compatible chat endpoint works, including a local or proxy
          address.
        </p>
        <form className="study-settings-form" onSubmit={(event) => void saveProvider(event)}>
          <label className="field-label" htmlFor="study-base-url">
            Provider address
            <span className="field">
              <input
                id="study-base-url"
                name="study-base-url"
                type="text"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                value={baseUrlDraft}
                placeholder={DEFAULT_STUDY_PROVIDER_BASE_URL}
                onChange={(event) => setBaseUrlDraft(event.target.value)}
              />
            </span>
            <span className="field-hint">
              The app adds /chat/completions to this address.
            </span>
          </label>
          <label className="field-label" htmlFor="study-model">
            Model
            <span className="field">
              <input
                id="study-model"
                name="study-model"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={modelDraft}
                placeholder="openai/gpt-4o-mini"
                onChange={(event) => setModelDraft(event.target.value)}
              />
            </span>
            <span className="field-hint">
              Use the exact model name your provider expects.
            </span>
          </label>
          <div className="settings-inline">
            <button type="submit" className="btn btn-tonal btn-sm">
              Save provider
            </button>
            {providerMessage ? (
              <p
                className="study-message"
                data-tone={providerMessage.tone}
                role={providerMessage.tone === 'error' ? 'alert' : 'status'}
                aria-live="polite"
              >
                {providerMessage.text}
              </p>
            ) : null}
          </div>
        </form>
      </section>

      <section className="settings-section" aria-labelledby="study-key-title">
        <div className="context-section-head">
          <h2 id="study-key-title">API key</h2>
          <span className="tag">
            {keyState === 'saved'
              ? 'Key saved'
              : keyState === 'none'
                ? 'No key saved'
                : 'Checking…'}
          </span>
        </div>
        <p id="study-key-hint">
          Stored encrypted on this device only. Keys never enter the library
          database, backups, sync, exports, or logs, and are not shown again
          after saving.
        </p>
        <label className="field-label" htmlFor="study-api-key">
          {keyState === 'saved' ? 'Replace API key' : 'API key'}
          <span className="field">
            <input
              id="study-api-key"
              name="study-api-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={keyDraft}
              aria-describedby="study-key-hint"
              placeholder="Paste your key"
              onChange={(event) => setKeyDraft(event.target.value)}
            />
          </span>
        </label>
        <div className="settings-inline">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={!keyDraft.trim() || keyBusy}
            onClick={() => void saveKey()}
          >
            Save key
          </button>
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            disabled={keyState !== 'saved' || keyBusy}
            onClick={() => void removeKey()}
          >
            Remove key
          </button>
        </div>
        {keyMessage ? (
          <p
            className="study-message"
            data-tone={keyMessage.tone}
            role={keyMessage.tone === 'error' ? 'alert' : 'status'}
            aria-live="polite"
          >
            {keyMessage.text}
          </p>
        ) : null}
      </section>

      <section className="settings-section" aria-labelledby="study-runners-title">
        <div className="context-section-head">
          <h2 id="study-runners-title">Code runners</h2>
          <span className="tag">
            {capabilities
              ? capabilities.platform === 'desktop'
                ? 'Desktop build'
                : 'Browser build'
              : 'Checking…'}
          </span>
        </div>
        <p>
          Hands-on coding exercises run locally on this device. The provider above
          is used only to write questions, explain answers, and review code when
          you explicitly ask. No API key is sent to a code runner.
        </p>
        {capabilities ? (
          <>
            <p className="muted small">{capabilities.note}</p>
            <ul className="study-runner-list">
              {Object.values(capabilities.languages).map((status) => {
                const meta = STUDY_CODING_LANGUAGE_META[status.language];
                return (
                  <li key={status.language} className="study-runner-item">
                    <div className="study-runner-head">
                      <span className="study-runner-name">{meta.label}</span>
                      <span
                        className="study-status-badge"
                        data-status={status.available ? 'correct' : 'unanswered'}
                      >
                        {status.available
                          ? status.version
                            ? status.version
                            : 'Ready'
                          : 'Unavailable'}
                      </span>
                    </div>
                    {!status.available ? (
                      <p className="muted small">
                        {status.reason}
                        {status.installHint && status.installHint !== status.reason
                          ? ` ${status.installHint}`
                          : ''}
                      </p>
                    ) : status.detail ? (
                      <p className="muted small">{status.detail}</p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </>
        ) : capabilitiesFailed ? (
          <p className="muted small" role="alert">
            Could not check which code runners are available in this build.
          </p>
        ) : (
          <p className="muted small" role="status">
            Checking which code runners are available…
          </p>
        )}
        <p className="muted small">
          These runners are a local learning aid, not an adversarial proctored
          sandbox. A plain browser cannot run Go or Rust; the desktop app uses
          locally installed toolchains for those languages. In the desktop app,
          Python uses uv when it is installed and falls back to the built-in
          Pyodide sandbox otherwise.
        </p>
      </section>

      <section className="settings-section" aria-labelledby="study-privacy-title">
        <h2 id="study-privacy-title">What gets sent</h2>
        <p>
          Chapter text is sent to the provider you configure only when you start
          a check, ask for feedback, or request a code review. An API key is
          required. Questions, answers, run results, and feedback stay on this
          device and are not included in backups or sync.
        </p>
      </section>
    </div>
  );
}
