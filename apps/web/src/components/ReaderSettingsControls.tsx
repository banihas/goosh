import { useId } from 'react';
import type { ReaderLayout, ReaderOrientation } from '../types';
import { READER_PALETTES } from '../lib/contrast';
import { READER_THEMES } from '../lib/theme';
import { useMediaQuery } from '../lib/useMediaQuery';
import { useAppStore } from '../state/store';
import { Switch } from './ui';

const LAYOUTS: Array<{ key: ReaderLayout; label: string }> = [
  { key: 'single', label: 'Single' },
  { key: 'two-page', label: 'Two-page' },
  { key: 'continuous', label: 'Continuous' },
];

const ORIENTATIONS: Array<{ key: ReaderOrientation; label: string }> = [
  { key: 'auto', label: 'Auto' },
  { key: 'portrait', label: 'Portrait' },
  { key: 'landscape', label: 'Landscape' },
];

export function ReaderSettingsControls() {
  const reader = useAppStore((s) => s.settings.reader);
  const update = useAppStore((s) => s.updateReaderSettings);
  const isNarrow = useMediaQuery('(max-width: 899px)');
  const reasonId = useId();
  const twoPageDisabled = isNarrow || reader.showOriginal;
  const twoPageReason = reader.showOriginal
    ? 'Turn off Original page to use a two-page spread.'
    : isNarrow
      ? 'Two-page spread needs a wider window (900 px or more).'
      : null;

  return (
    <div>
      <section className="reader-panel-section">
        <h3>Rosé Pine theme</h3>
        <p className="panel-note">
          Rosé Pine and Rosé Pine Moon use a dark app chrome; Rosé Pine Dawn uses
          a light one. The reading page and chrome switch together.
        </p>
        <div className="theme-swatches" role="group" aria-label="Rosé Pine theme">
          {READER_THEMES.map((theme) => {
            const palette = READER_PALETTES[theme.key];
            return (
              <button
                key={theme.key}
                type="button"
                className="theme-swatch"
                aria-pressed={reader.theme === theme.key}
                title={theme.description}
                onClick={() => void update({ theme: theme.key })}
              >
                <span
                  className="theme-swatch-preview"
                  style={{
                    background: palette.background,
                    color: palette.ink,
                    border: `1px solid ${palette.divider}`,
                  }}
                  aria-hidden="true"
                >
                  Aa
                </span>
                {theme.label}
              </button>
            );
          })}
        </div>
      </section>

      <section className="reader-panel-section">
        <h3>Type &amp; measure</h3>
        <div className="slider-row">
          <div className="slider-head">
            <label htmlFor="reader-font-size">Font size</label>
            <output htmlFor="reader-font-size">{reader.fontSize} px</output>
          </div>
          <input
            id="reader-font-size"
            name="reader-font-size"
            type="range"
            min={16}
            max={30}
            step={1}
            value={reader.fontSize}
            onChange={(event) =>
              void update({ fontSize: Number(event.target.value) })
            }
          />
        </div>
        <div className="slider-row">
          <div className="slider-head">
            <label htmlFor="reader-line-height">Line height</label>
            <output htmlFor="reader-line-height">
              {reader.lineHeight.toFixed(2)}
            </output>
          </div>
          <input
            id="reader-line-height"
            name="reader-line-height"
            type="range"
            min={1.35}
            max={2.05}
            step={0.05}
            value={reader.lineHeight}
            onChange={(event) =>
              void update({ lineHeight: Number(event.target.value) })
            }
          />
        </div>
        <div className="slider-row">
          <div className="slider-head">
            <label htmlFor="reader-measure">Line length</label>
            <output htmlFor="reader-measure">{reader.measure} ch</output>
          </div>
          <input
            id="reader-measure"
            name="reader-measure"
            type="range"
            min={44}
            max={88}
            step={2}
            value={reader.measure}
            onChange={(event) =>
              void update({ measure: Number(event.target.value) })
            }
          />
        </div>
      </section>

      <section className="reader-panel-section">
        <h3>Layout</h3>
        <div className="segmented" role="group" aria-label="Reader layout">
          {LAYOUTS.map((layout) => {
            const disabled = layout.key === 'two-page' && twoPageDisabled;
            return (
              <button
                key={layout.key}
                type="button"
                aria-pressed={
                  reader.layout === layout.key ||
                  (layout.key === 'two-page' && reader.layout === 'two-page')
                }
                disabled={disabled}
                aria-describedby={disabled ? reasonId : undefined}
                onClick={() => void update({ layout: layout.key })}
              >
                {layout.label}
              </button>
            );
          })}
        </div>
        {twoPageReason ? (
          <p className="panel-note" id={reasonId}>
            {twoPageReason}
          </p>
        ) : null}
      </section>

      <section className="reader-panel-section">
        <h3>Orientation</h3>
        <div
          className="segmented"
          role="group"
          aria-label="Original page orientation"
        >
          {ORIENTATIONS.map((orientation) => (
            <button
              key={orientation.key}
              type="button"
              aria-pressed={reader.orientation === orientation.key}
              onClick={() => void update({ orientation: orientation.key })}
            >
              {orientation.label}
            </button>
          ))}
        </div>
        <p className="panel-note">
          Landscape rotates the original page view; portrait keeps it upright.
        </p>
      </section>

      <section className="reader-panel-section">
        <h3>Reading aloud</h3>
        <Switch
          label="Highlight spoken line"
          hint="Highlight and underline the sentence being read aloud."
          checked={reader.showNarrationHighlight}
          onChange={(checked) =>
            void update({ showNarrationHighlight: checked })
          }
        />
      </section>

      <section className="reader-panel-section">
        <h3>Workspace</h3>
        <Switch
          label="Pin contents panel"
          hint="Dock the contents tree beside the page on wide windows."
          checked={reader.fixedContents}
          onChange={(checked) => void update({ fixedContents: checked })}
        />
        <Switch
          label="Reading ruler"
          hint="A tinted focus band follows the pointer in the reader."
          checked={reader.ruler}
          onChange={(checked) => void update({ ruler: checked })}
        />
        <Switch
          label="Original page"
          hint="Side-by-side PDF page on wide screens; toggle on narrow screens."
          checked={reader.showOriginal}
          onChange={(checked) => void update({ showOriginal: checked })}
        />
      </section>
    </div>
  );
}
