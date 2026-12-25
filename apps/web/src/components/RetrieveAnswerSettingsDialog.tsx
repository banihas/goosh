import { useEffect, useState, type FormEvent } from 'react';
import { Modal } from './ui';
import {
  DEFAULT_ANSWER_PROVIDER_SETTINGS,
  answerSettingsIssue,
  disableAnswerSettings,
  getAnswerApiKey,
  removeAnswerApiKey,
  saveAnswerApiKey,
  saveAnswerSettings,
  testAnswerConnection,
  validateAnswerBaseUrl,
  type AnswerProviderKind,
  type AnswerProviderSettings,
} from '../lib/retrieval/answer';

interface SettingsMessage {
  tone: 'success' | 'error' | 'info';
  text: string;
}

export function RetrieveAnswerSettingsDialog({
  open,
  onClose,
  settings,
  keyPresent,
  onSaved,
  onKeyPresenceChange,
}: {
  open: boolean;
  onClose: () => void;
  settings: AnswerProviderSettings;
  keyPresent: boolean;
  onSaved: (settings: AnswerProviderSettings, keyPresent: boolean) => void;
  onKeyPresenceChange: (present: boolean) => void;
}) {
  const [kind, setKind] = useState<AnswerProviderKind>(settings.kind);
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl);
  const [model, setModel] = useState(settings.model);
  const [keyDraft, setKeyDraft] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | 'key' | 'disable' | null>(null);
  const [message, setMessage] = useState<SettingsMessage | null>(null);

  useEffect(() => {
    if (!open) return;
    setKind(settings.kind);
    setBaseUrl(settings.baseUrl);
    setModel(settings.model);
    setKeyDraft('');
    setMessage(null);
    // Only reset drafts when the dialog opens; saves update `settings`
    // through the parent without clobbering a just-shown status message.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const localPlaceholder = 'http://localhost:11434/v1';
  const hostedPlaceholder = 'https://api.openai.com/v1';

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const draft: AnswerProviderSettings = {
      kind,
      baseUrl: baseUrl.trim().replace(/\/+$/, ''),
      model: model.trim(),
      enabled: true,
    };
    const issue = answerSettingsIssue(draft);
    if (issue) {
      setMessage({ tone: 'error', text: issue });
      return;
    }
    setBusy('save');
    try {
      const saved = await saveAnswerSettings(draft);
      let keySaved = keyPresent;
      if (keyDraft.trim()) {
        const ok = await saveAnswerApiKey(keyDraft);
        if (!ok) {
          setMessage({
            tone: 'error',
            text: 'Couldn’t save the API key on this device. Generation was still enabled without a key.',
          });
          setKeyDraft('');
          onSaved(saved, keyPresent);
          setBusy(null);
          return;
        }
        keySaved = true;
        onKeyPresenceChange(true);
      }
      setKeyDraft('');
      onSaved(saved, keySaved);
      setMessage({
        tone: 'success',
        text: 'Answer settings saved. Nothing is generated until you click Generate answer.',
      });
    } catch {
      setMessage({
        tone: 'error',
        text: 'Couldn’t save answer settings. Try again.',
      });
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    const draft: AnswerProviderSettings = {
      kind,
      baseUrl: baseUrl.trim().replace(/\/+$/, ''),
      model: model.trim(),
      enabled: true,
    };
    const issue = validateAnswerBaseUrl(draft.baseUrl);
    if (issue) {
      setMessage({ tone: 'error', text: issue });
      return;
    }
    setBusy('test');
    setMessage({ tone: 'info', text: 'Testing connection…' });
    try {
      const key = keyDraft.trim() || (await getAnswerApiKey()) || undefined;
      const result = await testAnswerConnection(draft, key);
      setMessage({ tone: result.ok ? 'success' : 'error', text: result.message });
    } catch {
      setMessage({ tone: 'error', text: 'Connection test failed. Try again.' });
    } finally {
      setBusy(null);
    }
  };

  const removeKey = async () => {
    setBusy('key');
    try {
      await removeAnswerApiKey();
      onKeyPresenceChange(false);
      setKeyDraft('');
      setMessage({ tone: 'success', text: 'API key removed from this device.' });
    } finally {
      setBusy(null);
    }
  };

  const turnOff = async () => {
    setBusy('disable');
    try {
      await disableAnswerSettings();
      const next = { ...settings, enabled: false };
      onSaved(next, keyPresent);
      setMessage({
        tone: 'success',
        text: 'Answer generation is off. Nothing will be sent to this endpoint.',
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Answer generation settings">
      <form className="modal-form retrieve-answer-form" onSubmit={(event) => void save(event)}>
        <p className="retrieve-answer-form-note">
          Optional. Answers are generated only when you retrieve passages and click
          Generate answer. The request sends your question and the selected top
          passages to the endpoint below — never your library, index, or graph.
        </p>

        <fieldset className="retrieve-kind">
          <legend>Endpoint type</legend>
          <label className="retrieve-kind-option">
            <input
              type="radio"
              name="answer-kind"
              value="local"
              checked={kind === 'local'}
              onChange={() => setKind('local')}
            />
            <span>
              <strong>Local model server</strong>
              <span className="field-hint">
                Ollama, llama.cpp, LM Studio, or any OpenAI-compatible server on
                this machine or LAN.
              </span>
            </span>
          </label>
          <label className="retrieve-kind-option">
            <input
              type="radio"
              name="answer-kind"
              value="hosted"
              checked={kind === 'hosted'}
              onChange={() => setKind('hosted')}
            />
            <span>
              <strong>Hosted OpenAI-compatible endpoint</strong>
              <span className="field-hint">
                Requires HTTPS and usually an API key. Only the question and
                selected passages are sent.
              </span>
            </span>
          </label>
        </fieldset>

        <label className="field-label" htmlFor="retrieve-answer-base-url">
          Endpoint base URL
          <span className="field">
            <input
              id="retrieve-answer-base-url"
              name="answer-base-url"
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              value={baseUrl}
              placeholder={kind === 'local' ? localPlaceholder : hostedPlaceholder}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </span>
          <span className="field-hint">
            The app appends <code>/chat/completions</code> for answers and{' '}
            <code>/models</code> for connection tests.
          </span>
        </label>

        <label className="field-label" htmlFor="retrieve-answer-model">
          Model
          <span className="field">
            <input
              id="retrieve-answer-model"
              name="answer-model"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={model}
              placeholder={kind === 'local' ? 'llama3.2' : 'gpt-4o-mini'}
              onChange={(event) => setModel(event.target.value)}
            />
          </span>
          <span className="field-hint">The exact model name your endpoint serves.</span>
        </label>

        <label className="field-label" htmlFor="retrieve-answer-key">
          API key (optional)
          <span className="field">
            <input
              id="retrieve-answer-key"
              name="answer-api-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={keyDraft}
              placeholder={
                keyPresent
                  ? 'Key saved — type to replace'
                  : 'Not needed for local models'
              }
              onChange={(event) => setKeyDraft(event.target.value)}
            />
          </span>
          <span className="field-hint">
            Stored encrypted on this device only (OS keychain inside the desktop
            app). Keys never enter settings, backups, exports, URLs, or logs.
          </span>
        </label>

        {message ? (
          <p
            className="retrieve-answer-form-message"
            data-tone={message.tone}
            role={message.tone === 'error' ? 'alert' : 'status'}
            aria-live="polite"
          >
            {message.text}
          </p>
        ) : null}

        <div className="modal-actions retrieve-answer-form-actions">
          {settings.enabled || keyPresent ? (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy !== null}
              onClick={() => void turnOff()}
            >
              Turn off answers
            </button>
          ) : null}
          {keyPresent ? (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy !== null}
              onClick={() => void removeKey()}
            >
              Remove saved key
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy !== null}
            onClick={() => void test()}
          >
            {busy === 'test' ? 'Testing…' : 'Test connection'}
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy !== null}>
            {busy === 'save' ? 'Saving…' : 'Save answer settings'}
          </button>
        </div>
        <p className="retrieve-answer-form-footnote">
          {settings.enabled
            ? 'Answer generation is configured. Generation still requires an explicit click.'
            : `Answers are off. Saved defaults: ${
                DEFAULT_ANSWER_PROVIDER_SETTINGS.kind === 'local' ? 'local model server' : 'hosted endpoint'
              }.`}
        </p>
      </form>
    </Modal>
  );
}
