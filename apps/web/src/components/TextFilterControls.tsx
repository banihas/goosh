import { useMemo } from 'react';
import {
  DEFAULT_TEXT_FILTER,
  type Paragraph,
} from '../types';
import { useAppStore } from '../state/store';
import {
  buildNarrationUnits,
  filterParagraphTextOnly,
  filterParagraphTextsBatch,
} from '../lib/core';
import { summarizeTextFilter } from '../lib/textFilter';
import { Switch } from './ui';

export function TextFilterControls({
  previewParagraph = null,
}: {
  previewParagraph?: Paragraph | null;
}) {
  const settings = useAppStore((s) => s.settings);
  const details = useAppStore((s) => s.details);
  const documents = useAppStore((s) => s.documents);
  const updateTextFilter = useAppStore((s) => s.updateTextFilter);
  const resetTextFilter = useAppStore((s) => s.resetTextFilter);
  const activeDocumentId = useAppStore((s) => s.settings.activeDocumentId);
  const book =
    documents.find((item) => item.id === activeDocumentId) ?? documents[0] ?? null;
  const chapters = details?.chapters ?? [];

  const filterSummary = useMemo(
    () => summarizeTextFilter(settings.textFilter),
    [settings.textFilter],
  );
  const filterStats = useMemo(() => {
    const paragraphs = chapters.flatMap((chapter) => chapter.paragraphs);
    const total = paragraphs.length;
    const filteredTexts = filterParagraphTextsBatch(
      paragraphs.map((paragraph) => ({
        text: paragraph.text,
        layout: paragraph.layout ?? {},
      })),
      settings.textFilter,
    );
    let changed = 0;
    let excluded = 0;
    for (let index = 0; index < paragraphs.length; index++) {
      const text = filteredTexts[index] ?? '';
      if (text.trim().length === 0) excluded++;
      else if (text !== paragraphs[index].text) changed++;
    }
    const unitsBefore =
      book && chapters.length > 0
        ? buildNarrationUnits(book.id, chapters, DEFAULT_TEXT_FILTER).length
        : 0;
    const unitsAfter =
      book && chapters.length > 0
        ? buildNarrationUnits(book.id, chapters, settings.textFilter).length
        : 0;
    return { total, changed, excluded, unitsBefore, unitsAfter };
  }, [book, chapters, settings.textFilter]);

  const previewFiltered = useMemo(() => {
    if (!previewParagraph || filterSummary.isDefault) return '';
    return filterParagraphTextOnly(
      previewParagraph.text,
      previewParagraph.layout ?? {},
      settings.textFilter,
    );
  }, [previewParagraph, filterSummary.isDefault, settings.textFilter]);

  const filterActive = !filterSummary.isDefault;

  return (
    <>
      <p className="panel-note">
        Text Filter shapes narration and highlighting only. Displayed text
        stays exactly as extracted.
      </p>

      <section className="reader-panel-section">
        <h3>Skip text</h3>
        <Switch
          label="Round brackets"
          checked={settings.textFilter.skipRoundBrackets}
          onChange={(checked) =>
            void updateTextFilter({ skipRoundBrackets: checked })
          }
        />
        <Switch
          label="Square brackets"
          checked={settings.textFilter.skipSquareBrackets}
          onChange={(checked) =>
            void updateTextFilter({ skipSquareBrackets: checked })
          }
        />
        <Switch
          label="Curly brackets"
          checked={settings.textFilter.skipCurlyBrackets}
          onChange={(checked) =>
            void updateTextFilter({ skipCurlyBrackets: checked })
          }
        />
        <Switch
          label="URLs"
          checked={settings.textFilter.skipUrls}
          onChange={(checked) => void updateTextFilter({ skipUrls: checked })}
        />
        <Switch
          label="Superscripts & subscripts"
          checked={settings.textFilter.skipSuperscriptsSubscripts}
          onChange={(checked) =>
            void updateTextFilter({ skipSuperscriptsSubscripts: checked })
          }
        />
        <Switch
          label="Vertical text"
          checked={settings.textFilter.skipVerticalText}
          onChange={(checked) =>
            void updateTextFilter({ skipVerticalText: checked })
          }
        />
      </section>

      <section className="reader-panel-section">
        <h3>Layout (PDF)</h3>
        <Switch
          label="Headers, footers & footnotes"
          checked={settings.textFilter.skipHeadersFootersFootnotes}
          onChange={(checked) =>
            void updateTextFilter({ skipHeadersFootersFootnotes: checked })
          }
        />
        <Switch
          label="Figures & images"
          checked={settings.textFilter.skipFiguresImages}
          onChange={(checked) =>
            void updateTextFilter({ skipFiguresImages: checked })
          }
        />
        <Switch
          label="Figure captions"
          checked={settings.textFilter.skipFigureCaptions}
          onChange={(checked) =>
            void updateTextFilter({ skipFigureCaptions: checked })
          }
        />
        <Switch
          label="Tables, charts & graphs"
          checked={settings.textFilter.skipTablesChartsGraphs}
          onChange={(checked) =>
            void updateTextFilter({ skipTablesChartsGraphs: checked })
          }
        />
        <Switch
          label="Table & chart captions"
          checked={settings.textFilter.skipTableChartGraphCaptions}
          onChange={(checked) =>
            void updateTextFilter({ skipTableChartGraphCaptions: checked })
          }
        />
        <Switch
          label="Math formulas"
          checked={settings.textFilter.skipMathFormulas}
          onChange={(checked) =>
            void updateTextFilter({ skipMathFormulas: checked })
          }
        />
      </section>

      <section className="reader-panel-section">
        <h3>Margins</h3>
        {(
          [
            ['marginTop', 'Top'],
            ['marginBottom', 'Bottom'],
            ['marginLeft', 'Left'],
            ['marginRight', 'Right'],
          ] as const
        ).map(([key, label]) => (
          <div className="slider-row" key={key}>
            <div className="slider-head">
              <label htmlFor={`filter-${key}`}>{label} margin</label>
              <output htmlFor={`filter-${key}`}>
                {settings.textFilter[key]}%
              </output>
            </div>
            <input
              id={`filter-${key}`}
              name={`filter-${key}`}
              type="range"
              min={0}
              max={45}
              step={1}
              value={settings.textFilter[key]}
              onChange={(event) =>
                void updateTextFilter({ [key]: Number(event.target.value) })
              }
            />
          </div>
        ))}
        <div className="menu-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!filterSummary.hasMargins}
            onClick={() =>
              void updateTextFilter({
                marginTop: 0,
                marginBottom: 0,
                marginLeft: 0,
                marginRight: 0,
              })
            }
          >
            Reset margins
          </button>
        </div>
      </section>

      <div className="filter-preview" aria-live="polite">
        <p>
          <strong>Displayed text stays unchanged.</strong> Filtering applies to
          narration and narration highlighting.
        </p>
        <p>
          {filterStats.unitsAfter} of {filterStats.unitsBefore} sentences
          narrated · {filterStats.excluded} paragraph
          {filterStats.excluded === 1 ? '' : 's'} skipped · {filterStats.changed}{' '}
          paragraph{filterStats.changed === 1 ? '' : 's'} trimmed.
        </p>
        {filterActive && previewParagraph ? (
          <p>
            <strong>Narration preview:</strong>{' '}
            {previewFiltered || 'This paragraph is skipped for narration.'}
          </p>
        ) : null}
      </div>

      <div className="menu-actions" style={{ marginTop: 10 }}>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={!filterActive}
          onClick={() => void resetTextFilter()}
        >
          Reset all filters
        </button>
      </div>
    </>
  );
}
