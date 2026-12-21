import { useAppStore } from '../state/store';
import { ReaderSettingsControls } from '../components/ReaderSettingsControls';
import { Icon } from '../components/Icons';

export function SettingsPage() {
  const chromeTheme = useAppStore((s) => s.settings.chromeTheme);
  const setChromeTheme = useAppStore((s) => s.setChromeTheme);
  const narration = useAppStore((s) => s.narration);
  const books = useAppStore((s) => s.books);
  const details = useAppStore((s) => s.details);
  const importSample = useAppStore((s) => s.importSample);
  const importUi = useAppStore((s) => s.importUi);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">
            Preferences are saved on this device. Reader appearance also lives
            in the Reader's Appearance panel.
          </p>
        </div>
      </div>

      <div className="settings-grid">
        <section className="settings-section" aria-labelledby="chrome-theme-title">
          <h2 id="chrome-theme-title">Chrome theme</h2>
          <p>
            Ink &amp; Chalk brand chrome around the reading room. Dark is the
            default Spotify-inspired desktop look.
          </p>
          <div className="settings-row">
            <div className="settings-row-label">
              <strong>Brand chrome</strong>
              <span>Both palettes meet WCAG 2.2 AA contrast.</span>
            </div>
            <div className="segmented" role="group" aria-label="Brand chrome theme">
              <button
                type="button"
                aria-pressed={chromeTheme === 'dark'}
                onClick={() => void setChromeTheme('dark')}
              >
                <Icon name="type" size={16} />
                Dark — Ink
              </button>
              <button
                type="button"
                aria-pressed={chromeTheme === 'light'}
                onClick={() => void setChromeTheme('light')}
              >
                <Icon name="type" size={16} />
                Light — Chalk
              </button>
            </div>
          </div>
        </section>

        <section className="settings-section" aria-labelledby="reading-title">
          <h2 id="reading-title">Reading defaults</h2>
          <p>
            Paper, Sepia and Night reading palettes, typography, layout and
            workspace toggles apply to every book.
          </p>
          <ReaderSettingsControls />
        </section>

        <section className="settings-section" aria-labelledby="voice-title">
          <h2 id="voice-title">Device voice</h2>
          <p>
            W1 narration uses your browser's Web Speech API on this device. No
            text leaves the device.
          </p>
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
              {narration.configured ? 'Device voice · offline' : 'Not configured'}
            </span>
          </div>
          <div className="settings-row">
            <div className="settings-row-label">
              <strong>Cloud voices</strong>
              <span>
                OpenRouter, ElevenLabs, narration cache and offline audio
                downloads arrive in a later ship.
              </span>
            </div>
            <span className="tag">Coming later</span>
          </div>
        </section>

        <section className="settings-section" aria-labelledby="storage-title">
          <h2 id="storage-title">Storage &amp; privacy</h2>
          <p>
            Books, extracted chapters, figures, positions, bookmarks, highlights
            and settings live in this browser's local IndexedDB. Nothing is
            uploaded.
          </p>
          <div className="settings-row">
            <div className="settings-row-label">
              <strong>Local library</strong>
              <span>
                {books.length} book{books.length === 1 ? '' : 's'}
                {details
                  ? ` · ${details.bookmarks.length} bookmark${details.bookmarks.length === 1 ? '' : 's'} · ${details.highlights.length} highlight${details.highlights.length === 1 ? '' : 's'} on the active book`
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
          <div className="settings-row">
            <div className="settings-row-label">
              <strong>Offline app shell</strong>
              <span>
                Fonts, icons, the pdf.js worker and the sample PDF are bundled
                locally; the service worker caches the app shell after first
                load.
              </span>
            </div>
            <span className="tag">Local-first</span>
          </div>
        </section>

        <section className="settings-section" aria-labelledby="shortcuts-title">
          <h2 id="shortcuts-title">Reader keyboard shortcuts</h2>
          <p>
            Focus the reading surface to use these keys. Space never steals
            typing inside notes or fields.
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
              <span>When focus is not inside an editable field</span>
            </div>
            <span className="tag">Space</span>
          </div>
          <div className="settings-row">
            <div className="settings-row-label">
              <strong>Close panels</strong>
              <span>Contents, Appearance, Text Filter and selection menus</span>
            </div>
            <span className="tag">Esc</span>
          </div>
        </section>

        <section className="settings-section" aria-labelledby="about-title">
          <h2 id="about-title">About Goosh web</h2>
          <p>
            Margin — Ink &amp; Chalk reading room. This is the React +
            TypeScript web lead (W1) with a Spotify-style desktop shell. The
            Flutter app stays the Android client.
          </p>
          <div className="settings-inline">
            <span className="tag">Version 0.1.0</span>
            <span className="tag">Literata</span>
            <span className="tag">Atkinson Hyperlegible</span>
            <span className="tag">Roboto Mono</span>
          </div>
        </section>
      </div>
    </div>
  );
}
