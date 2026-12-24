import type { ChromeTheme, ReaderTheme } from '../types';

export interface ReaderThemeOption {
  key: ReaderTheme;
  label: string;
  /** Chrome brightness paired with the reading palette. */
  chrome: ChromeTheme;
  /** Browser/PWA theme-color for this theme's base surface. */
  themeColor: string;
  /** Short description shown in settings. */
  description: string;
}

export const READER_THEMES: ReaderThemeOption[] = [
  {
    key: 'rose-pine',
    label: 'Rosé Pine',
    chrome: 'dark',
    themeColor: '#191724',
    description: 'The original Rosé Pine dark reading room.',
  },
  {
    key: 'rose-pine-moon',
    label: 'Rosé Pine Moon',
    chrome: 'dark',
    themeColor: '#232136',
    description: 'A softer, moonlit Rosé Pine dark palette.',
  },
  {
    key: 'rose-pine-dawn',
    label: 'Rosé Pine Dawn',
    chrome: 'light',
    themeColor: '#faf4ed',
    description: 'Rosé Pine’s warm, light reading palette.',
  },
];

export const DEFAULT_READER_THEME: ReaderTheme = 'rose-pine-moon';

/**
 * Legacy theme keys from the Paper/Sepia/Night theme model, plus Flutter enum
 * names that may appear in older exported/synced settings.
 * - night -> Rosé Pine (closest dark default)
 * - paper -> Rosé Pine Dawn (warm light page)
 * - sepia -> Rosé Pine Dawn (warm light page)
 */
const LEGACY_THEME_ALIASES: Record<string, ReaderTheme> = {
  night: 'rose-pine',
  paper: 'rose-pine-dawn',
  sepia: 'rose-pine-dawn',
  rosePine: 'rose-pine',
  rosePineMoon: 'rose-pine-moon',
  rosePineDawn: 'rose-pine-dawn',
};

export function isReaderTheme(value: unknown): value is ReaderTheme {
  return (
    value === 'rose-pine' ||
    value === 'rose-pine-moon' ||
    value === 'rose-pine-dawn'
  );
}

/** Returns null for absent/unknown values so merge code can keep local state. */
export function parseReaderTheme(value: unknown): ReaderTheme | null {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (isReaderTheme(key)) return key;
  return LEGACY_THEME_ALIASES[key] ?? null;
}

/** Accepts current keys and legacy Paper/Sepia/Night values gracefully. */
export function normalizeReaderTheme(value: unknown): ReaderTheme {
  return parseReaderTheme(value) ?? DEFAULT_READER_THEME;
}

export function readerThemeOption(theme: ReaderTheme): ReaderThemeOption {
  return READER_THEMES.find((option) => option.key === theme) ?? READER_THEMES[0];
}

/** App chrome follows the selected reading theme (Dawn is light; Main/Moon dark). */
export function chromeThemeFor(theme: ReaderTheme): ChromeTheme {
  return theme === 'rose-pine-dawn' ? 'light' : 'dark';
}

export function themeColorFor(theme: ReaderTheme): string {
  return readerThemeOption(theme).themeColor;
}
