import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TEXT_FILTER,
  type Paragraph,
  type StoredChapter,
} from '../types';
import {
  decodeTextFilter,
  filterParagraphText,
  normalizeTextFilter,
  originalRange,
  summarizeTextFilter,
} from '../lib/textFilter';
import { buildNarrationUnits } from '../lib/narration';

describe('TextFilterSettings', () => {
  it('defaults are all off and zero margins', () => {
    const defaults = DEFAULT_TEXT_FILTER;
    expect(Object.entries(defaults).filter(([key]) => key.startsWith('skip')).every(([, value]) => value === false)).toBe(true);
    expect(defaults.marginTop).toBe(0);
    expect(defaults.marginBottom).toBe(0);
    expect(defaults.marginLeft).toBe(0);
    expect(defaults.marginRight).toBe(0);
    expect(summarizeTextFilter(defaults).isDefault).toBe(true);
  });

  it('clamps margins to 0-45 and decodes malformed input safely', () => {
    const clamped = normalizeTextFilter({
      ...DEFAULT_TEXT_FILTER,
      marginTop: 90,
      marginLeft: -5,
      marginRight: 12.5,
    });
    expect(clamped.marginTop).toBe(45);
    expect(clamped.marginLeft).toBe(0);
    expect(clamped.marginRight).toBe(12.5);
    expect(decodeTextFilter({ marginTop: 200, skipUrls: true }).marginTop).toBe(45);
    expect(decodeTextFilter({ marginTop: 200, skipUrls: true }).skipUrls).toBe(true);
    expect(decodeTextFilter('nonsense')).toEqual(DEFAULT_TEXT_FILTER);
  });
});

describe('filterParagraphText — skip text', () => {
  it('skips nested round brackets and keeps unmatched delimiters', () => {
    const text = 'Alpha (outer (inner) still) omega [keep] unmatched ( open.';
    const result = filterParagraphText(text, {}, {
      ...DEFAULT_TEXT_FILTER,
      skipRoundBrackets: true,
    });
    expect(result.text).toBe('Alpha omega [keep] unmatched ( open.');
  });

  it('skips brackets across line/sentence boundaries and supports square/curly', () => {
    const text =
      'Before (across\nlines. And sentence) after [square {nested} ok] done.';
    const round = filterParagraphText(text, {}, {
      ...DEFAULT_TEXT_FILTER,
      skipRoundBrackets: true,
    });
    expect(round.text).toBe('Before after [square {nested} ok] done.');
    const all = filterParagraphText(text, {}, {
      ...DEFAULT_TEXT_FILTER,
      skipRoundBrackets: true,
      skipSquareBrackets: true,
      skipCurlyBrackets: true,
    });
    expect(all.text).toBe('Before after done.');
  });

  it('skips complete URLs without trailing punctuation or adjacent words', () => {
    const text =
      'Read https://example.com/a/b?x=1, or visit www.example.org/test. Then continue.';
    const result = filterParagraphText(text, {}, {
      ...DEFAULT_TEXT_FILTER,
      skipUrls: true,
    });
    expect(result.text).not.toContain('http');
    expect(result.text).not.toContain('www.');
    expect(result.text).toBe('Read, or visit. Then continue.');
  });

  it('skips Unicode and geometry superscript/subscript runs', () => {
    const text = 'Water H₂O and x2 end.';
    const result = filterParagraphText(
      text,
      { superSubRuns: [{ start: 15, end: 16, kind: 1 }] },
      { ...DEFAULT_TEXT_FILTER, skipSuperscriptsSubscripts: true },
    );
    expect(result.text).toBe('Water HO and x end.');
  });

  it('skips vertical spans and vertical blocks', () => {
    const text = 'Normal text vertical part end.';
    const spans = filterParagraphText(
      text,
      { verticalRuns: [{ start: 12, end: 20, kind: 1 }] },
      { ...DEFAULT_TEXT_FILTER, skipVerticalText: true },
    );
    expect(spans.text).toBe('Normal text part end.');
    const block = filterParagraphText(
      text,
      { vertical: true },
      { ...DEFAULT_TEXT_FILTER, skipVerticalText: true },
    );
    expect(block.text).toBe('');
  });

  it('cleans whitespace and reports empty filtered paragraphs', () => {
    const text = 'Keep (remove) this.';
    const cleaned = filterParagraphText(text, {}, {
      ...DEFAULT_TEXT_FILTER,
      skipRoundBrackets: true,
    });
    expect(cleaned.text).toBe('Keep this.');
    expect(cleaned.text).not.toContain('  ');
    const empty = filterParagraphText(' (only brackets) ', {}, {
      ...DEFAULT_TEXT_FILTER,
      skipRoundBrackets: true,
    });
    expect(empty.text).toBe('');
  });

  it('excludes paragraphs by AI Filter structural categories', () => {
    expect(
      filterParagraphText('Figure 1: Harbor map.', { structural: ['figureCaption'] }, {
        ...DEFAULT_TEXT_FILTER,
        skipFigureCaptions: true,
      }).text,
    ).toBe('');
    expect(
      filterParagraphText('x^2 + y^2 = z^2', { structural: ['mathFormula'] }, {
        ...DEFAULT_TEXT_FILTER,
        skipMathFormulas: true,
      }).text,
    ).toBe('');
    expect(
      filterParagraphText('Body text with a note.', {
        structural: ['headerFooterFootnote'],
      }, {
        ...DEFAULT_TEXT_FILTER,
        skipHeadersFootersFootnotes: true,
      }).text,
    ).toBe('');
    // Independent toggles: enabling another category keeps this paragraph.
    expect(
      filterParagraphText('Figure 1: Harbor map.', { structural: ['figureCaption'] }, {
        ...DEFAULT_TEXT_FILTER,
        skipMathFormulas: true,
      }).text,
    ).toBe('Figure 1: Harbor map.');
  });

  it('applies page margins using centers of layout spans or bounds', () => {
    const text = 'Header line Body line Footer line';
    const spans = [
      { start: 0, end: 11, left: 0.1, top: 0.02, right: 0.9, bottom: 0.06 },
      { start: 12, end: 22, left: 0.1, top: 0.4, right: 0.9, bottom: 0.45 },
      { start: 22, end: 34, left: 0.1, top: 0.95, right: 0.9, bottom: 0.99 },
    ];
    const result = filterParagraphText(text, { spans }, {
      ...DEFAULT_TEXT_FILTER,
      marginTop: 10,
      marginBottom: 10,
    });
    expect(result.text).toBe('Body line');
    const bounds = filterParagraphText('Whole paragraph', {
      bounds: [0.1, 0.01, 0.9, 0.05],
    }, { ...DEFAULT_TEXT_FILTER, marginTop: 10 });
    expect(bounds.text).toBe('');
  });

  it('maps filtered ranges back to original offsets', () => {
    const text = 'Alpha (skip) omega.';
    const filtered = filterParagraphText(text, {}, {
      ...DEFAULT_TEXT_FILTER,
      skipRoundBrackets: true,
    });
    expect(filtered.text).toBe('Alpha omega.');
    const startIdx = filtered.text.indexOf('omega');
    const range = originalRange(filtered, startIdx, startIdx + 5);
    expect(range).not.toBeNull();
    expect(text.slice(range!.start, range!.start + 5)).toBe('omega');
  });
});

describe('narration units with Text Filter', () => {
  const paragraph = (
    id: string,
    text: string,
    structural?: Paragraph['layout'],
  ): Paragraph => ({
    id,
    documentId: 'book1',
    chapterId: 'c1',
    orderIndex: 0,
    kind: 'body',
    text,
    sourcePage: 1,
    layout: structural,
  });

  const chapters: StoredChapter[] = [
    {
      id: 'c1',
      documentId: 'book1',
      title: 'One',
      orderIndex: 0,
      startPage: 1,
      paragraphs: [
        paragraph('p1', 'First sentence (aside skip) here. Second sentence.'),
        paragraph('p2', 'Figure 1: A caption.', {
          structural: ['figureCaption'],
        }),
        paragraph('p3', 'Visit https://example.com/demo for more. Done.'),
      ],
    },
  ];

  it('filters narration sentence text while keeping original offsets', () => {
    const units = buildNarrationUnits('book1', chapters, {
      ...DEFAULT_TEXT_FILTER,
      skipRoundBrackets: true,
      skipUrls: true,
      skipFigureCaptions: true,
    });
    expect(units.map((unit) => unit.speakText)).toEqual([
      'First sentence here.',
      'Second sentence.',
      'Visit https://example.com/demo for more.'.replace(
        'https://example.com/demo ',
        '',
      ),
      'Done.',
    ]);
    expect(units.some((unit) => unit.paragraphId === 'p2')).toBe(false);
    const first = units[0];
    expect(first.speakText).not.toContain('aside');
    expect(chapters[0].paragraphs[0].text).toContain('(aside skip)');
    expect(first.speakText).toBe(
      chapters[0].paragraphs[0].text
        .slice(first.originalStart, first.originalEnd)
        .replace(/\s*\(.*?\)\s*/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    );
  });

  it('returns every sentence when filters are default', () => {
    const units = buildNarrationUnits('book1', chapters, DEFAULT_TEXT_FILTER);
    expect(units.length).toBeGreaterThanOrEqual(5);
    expect(units.some((unit) => unit.speakText.includes('(aside skip)'))).toBe(true);
  });
});
