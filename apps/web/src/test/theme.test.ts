import { describe, expect, it } from 'vitest';
import {
  chromeThemeFor,
  normalizeReaderTheme,
  parseReaderTheme,
  READER_THEMES,
  themeColorFor,
} from '../lib/theme';
import { mergeLocalReaderSettings } from '../lib/sync/repository';
import { DEFAULT_READER_SETTINGS } from '../types';

describe('Rosé Pine theme model', () => {
  it('offers Rosé Pine Moon (default), Rosé Pine, and Dawn with paired chrome', () => {
    expect(READER_THEMES.map((theme) => theme.key)).toEqual([
      'rose-pine',
      'rose-pine-moon',
      'rose-pine-dawn',
    ]);
    expect(DEFAULT_READER_SETTINGS.theme).toBe('rose-pine-moon');
    expect(chromeThemeFor('rose-pine')).toBe('dark');
    expect(chromeThemeFor('rose-pine-moon')).toBe('dark');
    expect(chromeThemeFor('rose-pine-dawn')).toBe('light');
    expect(themeColorFor('rose-pine')).toBe('#191724');
    expect(themeColorFor('rose-pine-moon')).toBe('#232136');
    expect(themeColorFor('rose-pine-dawn')).toBe('#faf4ed');
  });

  it('migrates legacy Paper/Sepia/Night values and defaults unknown values', () => {
    expect(normalizeReaderTheme('night')).toBe('rose-pine');
    expect(normalizeReaderTheme('paper')).toBe('rose-pine-dawn');
    expect(normalizeReaderTheme('sepia')).toBe('rose-pine-dawn');
    expect(normalizeReaderTheme('rose-pine-moon')).toBe('rose-pine-moon');
    expect(normalizeReaderTheme('mystery')).toBe('rose-pine-moon');
    expect(normalizeReaderTheme(undefined)).toBe('rose-pine-moon');
    expect(parseReaderTheme('night')).toBe('rose-pine');
    expect(parseReaderTheme('mystery')).toBeNull();
  });

  it('migrates synced legacy values without losing local preferences', () => {
    const local = {
      ...DEFAULT_READER_SETTINGS,
      theme: 'rose-pine-moon' as const,
      layout: 'two-page' as const,
      ruler: true,
    };
    const night = mergeLocalReaderSettings(
      JSON.stringify({ theme: 'night', fontSize: 22 }),
      local,
    );
    expect(night.theme).toBe('rose-pine');
    expect(night.fontSize).toBe(22);
    expect(night.layout).toBe('two-page');
    expect(night.ruler).toBe(true);
    const paper = mergeLocalReaderSettings(
      JSON.stringify({ theme: 'paper', lineHeight: 1.8 }),
      local,
    );
    expect(paper.theme).toBe('rose-pine-dawn');
    expect(paper.lineHeight).toBe(1.8);
    const missing = mergeLocalReaderSettings(
      JSON.stringify({ fontSize: 18 }),
      local,
    );
    expect(missing.theme).toBe('rose-pine-moon');
  });
});
