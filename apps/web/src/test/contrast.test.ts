import { describe, expect, it } from 'vitest';
import {
  AUDIT_PAIRS,
  READER_PALETTES,
  blend,
  contrastRatio,
  parseHex,
  runContrastAudit,
} from '../lib/contrast';
import { readFileSync } from 'node:fs';

const tokensCss = readFileSync(
  new URL('../styles/tokens.css', import.meta.url),
  'utf8',
);

describe('WCAG 2.2 AA contrast audit', () => {
  it('passes every brand-chrome, reading-theme and bookplate text pair', () => {
    const results = runContrastAudit();
    const failures = results.filter((result) => !result.pass);
    expect(failures, JSON.stringify(failures, null, 2)).toEqual([]);
    expect(results.length).toBe(AUDIT_PAIRS.length);
    expect(AUDIT_PAIRS.length).toBeGreaterThan(35);
  });

  it('keeps every audited colour mirrored in tokens.css', () => {
    const css = tokensCss.toLowerCase();
    const colors = new Set<string>();
    for (const pair of AUDIT_PAIRS) {
      colors.add(pair.foreground.toLowerCase());
      colors.add(pair.background.toLowerCase());
    }
    for (const palette of Object.values(READER_PALETTES)) {
      for (const value of Object.values(palette)) colors.add(value.toLowerCase());
    }
    const missing = [...colors].filter((hex) => !css.includes(hex));
    expect(missing, `Missing from tokens.css: ${missing.join(', ')}`).toEqual([]);
  });

  it('keeps narration and user-highlight text readable on every reader theme', () => {
    for (const palette of Object.values(READER_PALETTES)) {
      const highlight = blend('#F2C14E', 0.42, palette.background);
      expect(contrastRatio(palette.ink, highlight)).toBeGreaterThanOrEqual(4.5);
      const narration = blend(palette.accent, 0.16, palette.background);
      expect(contrastRatio(palette.ink, narration)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('parses hex and computes known ratios', () => {
    expect(parseHex('#fff')).toEqual({ r: 255, g: 255, b: 255 });
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 1);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
  });
});
