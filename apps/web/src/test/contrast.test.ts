import { describe, expect, it } from 'vitest';
import {
  AUDIT_PAIRS,
  BOOKPLATE_PALETTES,
  BRAND_PALETTES,
  HIGHLIGHT_ALPHA,
  NARRATION_ALPHA,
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
  it('passes every Rosé Pine chrome, reading-theme and bookplate pair', () => {
    const results = runContrastAudit();
    const failures = results.filter((result) => !result.pass);
    expect(failures, JSON.stringify(failures, null, 2)).toEqual([]);
    expect(results.length).toBe(AUDIT_PAIRS.length);
    expect(AUDIT_PAIRS.length).toBeGreaterThan(100);
  });

  it('keeps every audited colour mirrored in tokens.css', () => {
    const css = tokensCss.toLowerCase();
    const colors = new Set<string>();
    for (const pair of AUDIT_PAIRS) {
      if (typeof pair.foreground === 'string') {
        colors.add(pair.foreground.toLowerCase());
      }
      if (typeof pair.background === 'string') {
        colors.add(pair.background.toLowerCase());
      }
    }
    for (const palette of Object.values(READER_PALETTES)) {
      for (const value of Object.values(palette)) colors.add(value.toLowerCase());
    }
    for (const palette of Object.values(BOOKPLATE_PALETTES)) {
      for (const value of Object.values(palette)) colors.add(value.toLowerCase());
    }
    for (const palette of Object.values(BRAND_PALETTES)) {
      for (const value of Object.values(palette)) colors.add(value.toLowerCase());
    }
    const missing = [...colors].filter((hex) => !css.includes(hex));
    expect(missing, `Missing from tokens.css: ${missing.join(', ')}`).toEqual([]);
  });

  it('keeps narration, word and user-highlight text readable on every reader theme', () => {
    for (const palette of Object.values(READER_PALETTES)) {
      const highlight = blend(
        palette.highlight,
        HIGHLIGHT_ALPHA,
        palette.background,
      );
      expect(contrastRatio(palette.ink, highlight)).toBeGreaterThanOrEqual(4.5);
      const narration = blend(
        palette.narration,
        NARRATION_ALPHA,
        palette.background,
      );
      expect(contrastRatio(palette.ink, narration)).toBeGreaterThanOrEqual(4.5);
      const word = blend(palette.accent, 0.38, palette.background);
      expect(contrastRatio(palette.ink, word)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps semantic chrome CSS variables at WCAG AA contrast in every theme', () => {
    const blocks = new Map<string, Record<string, string>>();
    const pattern =
      /(:root,\s*\[data-app-theme='rose-pine'\]|\[data-app-theme='rose-pine-moon'\]|\[data-app-theme='rose-pine-dawn'\])\s*\{([\s\S]*?)\n\}/g;
    for (const match of tokensCss.matchAll(pattern)) {
      const name = match[1].includes('dawn')
        ? 'dawn'
        : match[1].includes('moon')
          ? 'moon'
          : 'rose-pine';
      const variables: Record<string, string> = {};
      for (const variable of match[2].matchAll(
        /--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g,
      )) {
        variables[variable[1]] = variable[2];
      }
      blocks.set(name, variables);
    }
    expect([...blocks.keys()].sort()).toEqual(['dawn', 'moon', 'rose-pine']);

    const textPairs: Array<[string, string]> = [
      ['text', 'bg'],
      ['text', 'panel'],
      ['text', 'panel-high'],
      ['text', 'panel-hover'],
      ['text', 'selected'],
      ['muted', 'bg'],
      ['muted', 'panel'],
      ['muted', 'panel-high'],
      ['muted', 'panel-hover'],
      ['muted', 'selected'],
      ['muted', 'chip-bg'],
      ['muted', 'code-bg'],
      ['accent-text', 'bg'],
      ['accent-text', 'panel'],
      ['accent-text', 'panel-high'],
      ['accent-text', 'panel-hover'],
      ['accent-text', 'selected'],
      ['danger', 'panel'],
      ['danger', 'panel-high'],
      ['danger', 'selected'],
      ['danger', 'danger-bg'],
      ['on-accent', 'accent-fill'],
      ['warning', 'panel'],
      ['warning', 'bg'],
      ['warning', 'panel-high'],
      ['warning', 'selected'],
      ['success', 'panel'],
      ['success', 'bg'],
      ['success', 'selected'],
      ['info', 'panel'],
    ];
    const nonTextPairs: Array<[string, string]> = [
      ['focus-ring', 'bg'],
      ['focus-ring', 'panel'],
      ['focus-ring', 'panel-high'],
      ['focus-ring', 'selected'],
      ['outline', 'bg'],
      ['outline', 'panel'],
      ['outline', 'panel-high'],
      ['outline', 'selected'],
    ];
    for (const [theme, variables] of blocks) {
      for (const [foreground, background] of textPairs) {
        expect(variables[foreground], `${theme} --${foreground}`).toBeTruthy();
        expect(variables[background], `${theme} --${background}`).toBeTruthy();
        const ratio = contrastRatio(
          variables[foreground],
          variables[background],
        );
        expect(
          ratio,
          `${theme} --${foreground} on --${background} is ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      for (const [foreground, background] of nonTextPairs) {
        const ratio = contrastRatio(
          variables[foreground],
          variables[background],
        );
        expect(
          ratio,
          `${theme} --${foreground} on --${background} is ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('parses hex and computes known ratios', () => {
    expect(parseHex('#fff')).toEqual({ r: 255, g: 255, b: 255 });
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 1);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
  });
});
