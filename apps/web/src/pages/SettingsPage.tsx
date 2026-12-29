import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAppStore } from '../state/store';
import { ReaderSettingsControls } from '../components/ReaderSettingsControls';
import { SpeechSettings } from '../components/SpeechSettings';
import { StudySettings } from '../components/StudySettings';
import { SyncSettings } from '../components/SyncSettings';
import { ProfileSettings } from '../components/ProfileSettings';
import { AccountBilling } from '../components/AccountBilling';
import { DataSettings } from '../components/DataSettings';
import { TextFilterControls } from '../components/TextFilterControls';
import { UpdatesSettings } from '../components/UpdatesSettings';
import { InteropSettings } from '../components/InteropSettings';
import { Icon, type IconName } from '../components/Icons';
import { bundledAppVersion } from '../lib/updates';
import { isTauriRuntime } from '../lib/platform';

type SectionKey =
  | 'sync'
  | 'profile'
  | 'account'
  | 'narration'
  | 'study'
  | 'appearance'
  | 'filter'
  | 'data'
  | 'interop'
  | 'about';

const SECTIONS: Array<{ key: SectionKey; label: string; icon: IconName }> = [
  { key: 'sync', label: 'Sync & Account', icon: 'refresh' },
  { key: 'profile', label: 'Profile', icon: 'user' },
  { key: 'account', label: 'Account & Billing', icon: 'user' },
  { key: 'narration', label: 'Narration', icon: 'headphones' },
  { key: 'study', label: 'Study', icon: 'check' },
  { key: 'appearance', label: 'Appearance', icon: 'type' },
   { key: 'filter', label: 'Text Filter & Margins', icon: 'filter' },
   { key: 'data', label: 'Data', icon: 'file-text' },
   { key: 'interop', label: 'Vault & Capture', icon: 'upload' },
   { key: 'about', label: 'About', icon: 'info' },
];

function isSection(value: string | null): value is SectionKey {
  return SECTIONS.some((section) => section.key === value);
}

export function SettingsPage() {
  const desktopRuntime = isTauriRuntime();
  const [searchParams, setSearchParams] = useSearchParams();
  const paramSection = searchParams.get('section');
  const [section, setSection] = useState<SectionKey>(() => {
    if (!isSection(paramSection)) return 'sync';
    if (
      paramSection === 'account' &&
      !useAppStore.getState().syncUi.hostedCloud
    ) {
      return 'sync';
    }
    return paramSection;
  });
  const narration = useAppStore((s) => s.narration);
  const importSample = useAppStore((s) => s.importSample);
  const importUi = useAppStore((s) => s.importUi);
  const documents = useAppStore((s) => s.documents);
  const details = useAppStore((s) => s.details);
  const hostedCloud = useAppStore((s) => s.syncUi.hostedCloud);

  // Hosted cloud billing is deferred and not surfaced in default test builds;
  // the section only appears when explicitly built with VITE_GOOSH_HOSTED=true.
  const sections = useMemo(
    () =>
      SECTIONS.filter(
        (item) => item.key !== 'account' || hostedCloud,
      ),
    [hostedCloud],
  );

  useEffect(() => {
    if (
      isSection(paramSection) &&
      paramSection !== section &&
      (paramSection !== 'account' || hostedCloud)
    ) {
      setSection(paramSection);
    }
  }, [paramSection, section, hostedCloud]);

  useEffect(() => {
    if (section === 'account' && !hostedCloud) setSection('sync');
  }, [section, hostedCloud]);

  const selectSection = (key: SectionKey) => {
    setSection(key);
    const next = new URLSearchParams(searchParams);
    next.set('section', key);
    setSearchParams(next, { replace: true });
  };

  const active = useMemo(
    () => sections.find((item) => item.key === section) ?? sections[0],
    [section, sections],
  );

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">
            Preferences stored on this device. Cloud narration and sync only
            use keys and an account you configure.
          </p>
        </div>
      </div>

      <nav className="settings-tabs" aria-label="Settings sections">
        {sections.map((item) => (
          <button
            key={item.key}
            type="button"
            className={`settings-tab ${section === item.key ? 'is-active' : ''}`}
            aria-current={section === item.key ? 'page' : undefined}
            onClick={() => selectSection(item.key)}
          >
            <Icon name={item.icon} size={16} />
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      <div className="settings-panel" role="region" aria-label={active.label}>
        <h2 className="sr-only">{active.label}</h2>
        {section === 'sync' ? <SyncSettings /> : null}

        {section === 'profile' ? <ProfileSettings /> : null}

        {section === 'account' && hostedCloud ? <AccountBilling /> : null}

        {section === 'narration' ? <SpeechSettings /> : null}

        {section === 'study' ? <StudySettings /> : null}

        {section === 'appearance' ? (
          <div className="settings-grid">
            <section className="settings-section settings-single" aria-labelledby="reading-title">
              <h2 id="reading-title">Reading defaults</h2>
              <p>
                Rosé Pine, Rosé Pine Moon, and Rosé Pine Dawn style both the
                reading surface and the app chrome. Rosé Pine and Moon are dark;
                Dawn is light. Typography, layout, and workspace toggles apply to
                every book. Device-local layout preferences stay on this device
                when syncing.
              </p>
              <ReaderSettingsControls />
            </section>
          </div>
        ) : null}

        {section === 'filter' ? (
          <section className="settings-section settings-single">
            <h2>Text Filter &amp; Margins</h2>
            <p>
              Filter words for narration and narration highlighting, and trim
              page margins using layout metadata. Displayed text never changes.
            </p>
            <TextFilterControls />
          </section>
        ) : null}

         {section === 'data' ? <DataSettings /> : null}

         {section === 'interop' ? <InteropSettings /> : null}

        {section === 'about' ? (
          <div className="settings-grid">
            <section className="settings-section" aria-labelledby="about-title">
              <h2 id="about-title">About Goosh web</h2>
              <p>
                Margin — Rosé Pine reading room. Goosh is a local-first PDF
                reading room with reflowed chapters, highlights, and text-synced
                narration. This React + TypeScript app is the web lead; the
                Flutter app remains the Android client.
              </p>
              <div className="settings-inline">
                <span className="tag">Version {bundledAppVersion()}</span>
                <span className="tag">Literata</span>
                <span className="tag">Atkinson Hyperlegible</span>
                <span className="tag">Roboto Mono</span>
              </div>
            </section>

            <section className="settings-section" aria-labelledby="downloads-title">
              <h2 id="downloads-title">Downloads</h2>
              <p>
                {desktopRuntime
                  ? 'Get the Android app or download another desktop release from GitHub.'
                  : 'Get the desktop and Android apps, or install this web app as a PWA for offline use.'}
              </p>
              <ul className="about-list">
                <li>
                  <a
                    href="https://github.com/banihas/goosh/releases/latest"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Download Goosh for macOS, Windows, and Android
                  </a>{' '}
                  — installers, the Android APK, the self-hosted web zip, and
                  SHA256SUMS.txt are published on GitHub Releases.
                </li>
                {desktopRuntime ? null : (
                  <li>
                    Web app: choose <strong>Install app</strong> in the Settings
                    menu (or your browser&apos;s Install app / Add to Home
                    Screen menu) to install Goosh as a PWA.
                  </li>
                )}
                <li>
                  Self-host: serve the release web zip or build{' '}
                  <code>apps/web/dist</code> over HTTPS; see{' '}
                  <code>docs/self-hosting.md</code> in the repository.
                </li>
              </ul>
            </section>

            <UpdatesSettings />

            <section className="settings-section" aria-labelledby="privacy-title">
              <h2 id="privacy-title">Privacy &amp; local-first</h2>
              <ul className="about-list">
                <li>
                  PDFs, extracted chapters, figures, highlights, bookmarks,
                  positions, settings, and narration caches live on this device.
                </li>
                <li>
                  Optional cloud narration sends only the selected passage to your
                  configured OpenRouter or ElevenLabs endpoint with your API key.
                  Keys stay encrypted on this device and are never synced or
                  exported.
                </li>
                <li>
                  Optional cloud sync is invite-only when a Supabase backend is
                  configured: only invited/admin accounts sync library and
                  reading data (metadata, progress, highlights, notes,
                  collections, covers, and preferences). PDF/EPUB bytes,
                  bookmarks, queue, listening positions, extracted text, and API
                  keys stay local. Uninvited accounts keep working locally.
                </li>
                <li>
                  Goosh Ask and hosted sync/billing are deferred and disabled
                  in this build; when a self-hosted Ask backend is enabled,
                  only documents you explicitly index have their extracted chapter
                  text sent to the configured AI provider. PDFs stay on this
                  device.
                </li>
                <li>
                  On-device OCR runs locally with bundled Tesseract.js assets and
                  never uploads page images.
                </li>
              </ul>
            </section>

            <section className="settings-section" aria-labelledby="voices-title">
              <h2 id="voices-title">Narration status</h2>
              <div className="settings-row">
                <div className="settings-row-label">
                  <strong>Voice source</strong>
                  <span>{narration.statusMessage}</span>
                </div>
                <span
                  className="voice-chip"
                  data-state={narration.configured ? 'ready' : 'not-configured'}
                  role="status"
                >
                  <span className="voice-dot" aria-hidden="true" />
                  {narration.configured ? 'Configured' : 'Not configured'}
                </span>
              </div>
              <div className="settings-row">
                <div className="settings-row-label">
                  <strong>Local library</strong>
                  <span>
                    {documents.length} document{documents.length === 1 ? '' : 's'}
                    {details
                      ? ` · ${details.bookmarks.length} bookmark${details.bookmarks.length === 1 ? '' : 's'} · ${details.highlights.length} highlight${details.highlights.length === 1 ? '' : 's'} on the active document`
                      : ''}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-tonal btn-sm"
                  disabled={importUi.active}
                  onClick={() => void importSample()}
                >
                  Try sample PDF
                </button>
              </div>
            </section>

            <section className="settings-section" aria-labelledby="licenses-title">
              <h2 id="licenses-title">Open-source &amp; licenses</h2>
              <p className="muted small">
                {hostedCloud
                  ? 'Local use and self-hosted sync are free; hosted Goosh Cloud plans are opt-in for builds configured with VITE_GOOSH_HOSTED=true.'
                  : 'Local-first and free to run yourself. Optional self-hosted sync and Ask remain opt-in and off in this build; see docs/self-hosting.md in the repository.'}
              </p>
              <ul className="about-list">
                <li>Goosh — AGPL-3.0-only (GNU Affero General Public License v3.0)</li>
                <li>Literata — SIL Open Font License 1.1</li>
                <li>Atkinson Hyperlegible — SIL Open Font License 1.1</li>
                <li>Roboto Mono — Apache License 2.0</li>
                <li>pdf.js — Apache License 2.0</li>
                <li>Tesseract.js and tesseract.js-core — Apache License 2.0</li>
                <li>React, Vite, Zustand, idb, Supabase JS — MIT / Apache 2.0</li>
              </ul>
            </section>

            <section className="settings-section" aria-labelledby="shortcuts-title">
              <h2 id="shortcuts-title">Keyboard shortcuts</h2>
              <p>
                Press <kbd className="keycap">?</kbd> anywhere outside a text
                field for the full shortcut sheet, or{' '}
                <kbd className="keycap">Ctrl/Cmd</kbd>{' '}
                <kbd className="keycap">K</kbd> for the command palette.
              </p>
              <div className="settings-row">
                <div className="settings-row-label">
                  <strong>Page &amp; chapter navigation</strong>
                  <span>Single and two-page layouts</span>
                </div>
                <span className="tag">← / → · PageUp / PageDown</span>
              </div>
              <div className="settings-row">
                <div className="settings-row-label">
                  <strong>Narration</strong>
                  <span>Space plays or pauses; J / K step sentences</span>
                </div>
                <span className="tag">Space · J · K</span>
              </div>
              <div className="settings-row">
                <div className="settings-row-label">
                  <strong>Reader panels</strong>
                  <span>Contents, search, appearance, and Text Filter</span>
                </div>
                <span className="tag">T · / · A · Esc</span>
              </div>
            </section>
          </div>
        ) : null}
      </div>
    </div>
  );
}
