export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function parseHex(hex: string): Rgb {
  const cleaned = hex.trim().replace(/^#/, '');
  if (cleaned.length === 3) {
    return {
      r: parseInt(cleaned[0] + cleaned[0], 16),
      g: parseInt(cleaned[1] + cleaned[1], 16),
      b: parseInt(cleaned[2] + cleaned[2], 16),
    };
  }
  if (cleaned.length !== 6) {
    throw new Error(`Unsupported hex color: ${hex}`);
  }
  return {
    r: parseInt(cleaned.slice(0, 2), 16),
    g: parseInt(cleaned.slice(2, 4), 16),
    b: parseInt(cleaned.slice(4, 6), 16),
  };
}

function channel(value: number): number {
  const s = value / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(color: string | Rgb): number {
  const rgb = typeof color === 'string' ? parseHex(color) : color;
  return (
    0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b)
  );
}

export function contrastRatio(a: string | Rgb, b: string | Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Flattens a translucent foreground over an opaque background. */
export function blend(foreground: string, alpha: number, background: string): Rgb {
  const fg = parseHex(foreground);
  const bg = parseHex(background);
  return {
    r: Math.round(fg.r * alpha + bg.r * (1 - alpha)),
    g: Math.round(fg.g * alpha + bg.g * (1 - alpha)),
    b: Math.round(fg.b * alpha + bg.b * (1 - alpha)),
  };
}

export interface AuditPair {
  label: string;
  foreground: string | Rgb;
  background: string | Rgb;
  minRatio: number;
}

// Brand chrome pairs from DESIGN.md / lib/ui/theme.dart (Rosé Pine).
export const BRAND_PALETTES = {
  'rose-pine': {
    bg: '#191724',
    panel: '#1F1D2E',
    panelLow: '#191724',
    panelHigh: '#26233A',
    panelHover: '#302D45',
    selected: '#302D45',
    text: '#E0DEF4',
    muted: '#B8B5CD',
    accentText: '#EBBCBA',
    accentFill: '#EBBCBA',
    onAccentFill: '#191724',
    accentBright: '#EBBCBA',
    success: '#9CCFD8',
    onSuccess: '#191724',
    info: '#9CCFD8',
    warning: '#F6C177',
    focusRing: '#C4A7E7',
    danger: '#EB6F92',
    dangerBg: '#3B2536',
    outline: '#908CAA',
    chipBg: '#26233A',
    chipActiveBg: '#EBBCBA',
    chipActiveText: '#191724',
    codeBg: '#191724',
  },
  'rose-pine-moon': {
    bg: '#232136',
    panel: '#2A273F',
    panelLow: '#232136',
    panelHigh: '#393552',
    panelHover: '#2F2C44',
    selected: '#3A3751',
    text: '#E0DEF4',
    muted: '#B8B5CD',
    accentText: '#EA9A97',
    accentFill: '#EA9A97',
    onAccentFill: '#232136',
    accentBright: '#EA9A97',
    success: '#9CCFD8',
    onSuccess: '#232136',
    info: '#9CCFD8',
    warning: '#F6C177',
    focusRing: '#C4A7E7',
    danger: '#F091AD',
    dangerBg: '#3B2A41',
    outline: '#908CAA',
    chipBg: '#393552',
    chipActiveBg: '#EA9A97',
    chipActiveText: '#232136',
    codeBg: '#232136',
  },
  'rose-pine-dawn': {
    bg: '#FAF4ED',
    panel: '#FFFAF3',
    panelLow: '#F4EDE8',
    panelHigh: '#F2E9E1',
    panelHover: '#EFE6DE',
    selected: '#F2E9E1',
    text: '#464261',
    muted: '#6F6189',
    accentText: '#79586B',
    accentFill: '#79586B',
    onAccentFill: '#FFFAF3',
    accentBright: '#B4637A',
    success: '#286983',
    onSuccess: '#FFFAF3',
    info: '#286983',
    warning: '#775D53',
    focusRing: '#6F6189',
    danger: '#78516C',
    dangerBg: '#E9DFDD',
    outline: '#797593',
    chipBg: '#F2E9E1',
    chipActiveBg: '#79586B',
    chipActiveText: '#FFFAF3',
    codeBg: '#F4EDE8',
  },
} as const;

export const READER_PALETTES = {
  'rose-pine': {
    background: '#191724',
    ink: '#E0DEF4',
    surface: '#1F1D2E',
    divider: '#403D52',
    accent: '#EBBCBA',
    onAccent: '#191724',
    muted: '#908CAA',
    success: '#9CCFD8',
    onSuccess: '#191724',
    highlight: '#F6C177',
    narration: '#C4A7E7',
    ruler: '#EBBCBA',
  },
  'rose-pine-moon': {
    background: '#232136',
    ink: '#E0DEF4',
    surface: '#2A273F',
    divider: '#44415A',
    accent: '#EA9A97',
    onAccent: '#232136',
    muted: '#B8B5CD',
    success: '#9CCFD8',
    onSuccess: '#232136',
    highlight: '#F6C177',
    narration: '#C4A7E7',
    ruler: '#EA9A97',
  },
  'rose-pine-dawn': {
    background: '#FAF4ED',
    ink: '#464261',
    surface: '#FFFAF3',
    divider: '#DFDAD9',
    accent: '#286983',
    onAccent: '#FFFAF3',
    muted: '#6F6189',
    success: '#286983',
    onSuccess: '#FFFAF3',
    highlight: '#F6C177',
    narration: '#286983',
    ruler: '#286983',
  },
} as const;

export const BOOKPLATE_PALETTES = {
  dawn: {
    background: '#FAF4ED',
    ink: '#464261',
    accent: '#286983',
    ribbon: '#B4637A',
  },
  main: {
    background: '#1F1D2E',
    ink: '#E0DEF4',
    accent: '#EBBCBA',
    ribbon: '#EB6F92',
  },
} as const;

export const HIGHLIGHT_ALPHA = 0.38;
export const NARRATION_ALPHA = 0.18;
export const WORD_ALPHA = 0.38;
export const SEARCH_ALPHA = 0.28;

const AA = 4.5;
const NON_TEXT = 3;

type BrandPalette = (typeof BRAND_PALETTES)[keyof typeof BRAND_PALETTES];

function brandPairs(name: string, p: BrandPalette): AuditPair[] {
  const pairs: AuditPair[] = [];
  const textSurfaces: Array<[string, string]> = [
    ['bg', p.bg],
    ['panel', p.panel],
    ['panel low', p.panelLow],
    ['panel high', p.panelHigh],
    ['panel hover', p.panelHover],
    ['selected', p.selected],
    ['code', p.codeBg],
    ['chip', p.chipBg],
  ];
  for (const [surface, color] of textSurfaces) {
    pairs.push(
      { label: `${name} text on ${surface}`, foreground: p.text, background: color, minRatio: AA },
      { label: `${name} muted on ${surface}`, foreground: p.muted, background: color, minRatio: AA },
    );
  }
  for (const [surface, color] of textSurfaces) {
    if (surface === 'code' || surface === 'chip') continue;
    pairs.push({
      label: `${name} accent text on ${surface}`,
      foreground: p.accentText,
      background: color,
      minRatio: AA,
    });
    pairs.push({
      label: `${name} success on ${surface}`,
      foreground: p.success,
      background: color,
      minRatio: AA,
    });
    pairs.push({
      label: `${name} warning on ${surface}`,
      foreground: p.warning,
      background: color,
      minRatio: AA,
    });
    pairs.push({
      label: `${name} danger on ${surface}`,
      foreground: p.danger,
      background: color,
      minRatio: AA,
    });
    pairs.push({
      label: `${name} info on ${surface}`,
      foreground: p.info,
      background: color,
      minRatio: AA,
    });
  }
  pairs.push(
    { label: `${name} onAccent on accentFill`, foreground: p.onAccentFill, background: p.accentFill, minRatio: AA },
    { label: `${name} onSuccess on success`, foreground: p.onSuccess, background: p.success, minRatio: AA },
    { label: `${name} danger on dangerBg`, foreground: p.danger, background: p.dangerBg, minRatio: AA },
    { label: `${name} chipActiveText on chipActiveBg`, foreground: p.chipActiveText, background: p.chipActiveBg, minRatio: AA },
    { label: `${name} accentBright non-text on bg`, foreground: p.accentBright, background: p.bg, minRatio: NON_TEXT },
    { label: `${name} warning non-text on panel`, foreground: p.warning, background: p.panel, minRatio: NON_TEXT },
  );
  for (const [surface, color] of [
    ['bg', p.bg],
    ['panel', p.panel],
    ['panel high', p.panelHigh],
    ['selected', p.selected],
  ] as Array<[string, string]>) {
    pairs.push(
      { label: `${name} focusRing on ${surface} (non-text)`, foreground: p.focusRing, background: color, minRatio: NON_TEXT },
      { label: `${name} outline on ${surface} (non-text)`, foreground: p.outline, background: color, minRatio: NON_TEXT },
    );
  }
  return pairs;
}

export const AUDIT_PAIRS: AuditPair[] = [
  ...Object.entries(BRAND_PALETTES).flatMap(([name, p]) => brandPairs(name, p)),
  // Reading themes
  ...Object.entries(READER_PALETTES).flatMap(([name, p]): AuditPair[] => {
    const highlight = blend(p.highlight, HIGHLIGHT_ALPHA, p.background);
    const narration = blend(p.narration, NARRATION_ALPHA, p.background);
    const word = blend(p.accent, WORD_ALPHA, p.background);
    const search = blend(p.success, SEARCH_ALPHA, p.background);
    return [
      { label: `${name} ink on background`, foreground: p.ink, background: p.background, minRatio: AA },
      { label: `${name} ink on surface`, foreground: p.ink, background: p.surface, minRatio: AA },
      { label: `${name} muted on background`, foreground: p.muted, background: p.background, minRatio: AA },
      { label: `${name} muted on surface`, foreground: p.muted, background: p.surface, minRatio: AA },
      { label: `${name} accent on background`, foreground: p.accent, background: p.background, minRatio: AA },
      { label: `${name} accent on surface`, foreground: p.accent, background: p.surface, minRatio: AA },
      { label: `${name} accent on selected tint`, foreground: p.accent, background: blend(p.accent, 0.12, p.background), minRatio: AA },
      { label: `${name} accent on selected surface tint`, foreground: p.accent, background: blend(p.accent, 0.12, p.surface), minRatio: AA },
      { label: `${name} on-accent on accent`, foreground: p.onAccent, background: p.accent, minRatio: AA },
      { label: `${name} success on background`, foreground: p.success, background: p.background, minRatio: AA },
      { label: `${name} success on surface`, foreground: p.success, background: p.surface, minRatio: AA },
      { label: `${name} on-success on success`, foreground: p.onSuccess, background: p.success, minRatio: AA },
      { label: `${name} ink on highlight`, foreground: p.ink, background: highlight, minRatio: AA },
      { label: `${name} ink on narration highlight`, foreground: p.ink, background: narration, minRatio: AA },
      { label: `${name} ink on word narration highlight`, foreground: p.ink, background: word, minRatio: AA },
      { label: `${name} ink on search highlight`, foreground: p.ink, background: search, minRatio: AA },
      { label: `${name} accent focus ring on background (non-text)`, foreground: p.accent, background: p.background, minRatio: NON_TEXT },
      { label: `${name} muted control track on surface (non-text)`, foreground: p.muted, background: p.surface, minRatio: NON_TEXT },
    ];
  }),
  // Bookplates
  ...Object.entries(BOOKPLATE_PALETTES).flatMap(([name, p]): AuditPair[] => [
    { label: `bookplate ${name} ink on background`, foreground: p.ink, background: p.background, minRatio: AA },
    { label: `bookplate ${name} accent on background`, foreground: p.accent, background: p.background, minRatio: AA },
    { label: `bookplate ${name} ribbon on background (non-text)`, foreground: p.ribbon, background: p.background, minRatio: NON_TEXT },
  ]),
];

export function runContrastAudit(): Array<AuditPair & { ratio: number; pass: boolean }> {
  return AUDIT_PAIRS.map((pair) => {
    const ratio = contrastRatio(pair.foreground, pair.background);
    return { ...pair, ratio, pass: ratio >= pair.minRatio };
  });
}
