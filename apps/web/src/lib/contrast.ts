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
  foreground: string;
  background: string;
  minRatio: number;
}

// Brand chrome pairs from DESIGN.md / lib/ui/theme.dart (Ink & Chalk).
export const BRAND_LIGHT = {
  ink: '#1B2430',
  chalk: '#F0F1EC',
  surface: '#F9FAF7',
  accentText: '#A8341C',
  accentFill: '#B83C22',
  onAccentFill: '#FFFFFF',
  muted: '#5A5F66',
  hairline: '#D5DAD2',
  selected: '#F1E3DD',
  panelHigh: '#ECEEE9',
  success: '#2F6F6A',
  onSuccess: '#FFFFFF',
  outline: '#7A8279',
} as const;

export const BRAND_DARK = {
  ink: '#F0F1EC',
  chalk: '#1B2430',
  surface: '#1B2430',
  scaffold: '#111214',
  panelLow: '#151C26',
  panelHigh: '#232E3C',
  accentText: '#E39A62',
  accentFill: '#E39A62',
  onAccentFill: '#1B2430',
  brightFill: '#D4532E',
  muted: '#B4BBC4',
  hairline: '#34404E',
  selected: '#3B3738',
  success: '#7CC4BC',
  onSuccess: '#10211F',
  outline: '#76879C',
} as const;

export const READER_PALETTES = {
  paper: {
    background: '#FAF8F3',
    ink: '#1D1D1F',
    surface: '#FFFFFF',
    divider: '#E5E1D8',
    accent: '#A8341C',
    onAccent: '#FFFFFF',
    muted: '#6E6A62',
    success: '#2F6F6A',
    onSuccess: '#FFFFFF',
  },
  sepia: {
    background: '#F3EAD8',
    ink: '#3A2F24',
    surface: '#FBF3E4',
    divider: '#E0D2B8',
    accent: '#964016',
    onAccent: '#FFFFFF',
    muted: '#655543',
    success: '#2F6F6A',
    onSuccess: '#FFFFFF',
  },
  night: {
    background: '#111214',
    ink: '#E8E6E1',
    surface: '#1B1D21',
    divider: '#2B2D31',
    accent: '#E39A62',
    onAccent: '#1B2430',
    muted: '#9A9892',
    success: '#7CC4BC',
    onSuccess: '#10211F',
  },
} as const;

export const BOOKPLATE_PALETTES = {
  chalk: {
    background: '#F0F1EC',
    ink: '#1B2430',
    accent: '#A8341C',
    ribbon: '#D4532E',
  },
  ink: {
    background: '#1B2430',
    ink: '#F0F1EC',
    accent: '#E39A62',
    ribbon: '#D4532E',
  },
} as const;

const AA = 4.5;
const NON_TEXT = 3;

export const AUDIT_PAIRS: AuditPair[] = [
  // Light brand chrome
  { label: 'light text on scaffold', foreground: BRAND_LIGHT.ink, background: BRAND_LIGHT.chalk, minRatio: AA },
  { label: 'light text on surface', foreground: BRAND_LIGHT.ink, background: BRAND_LIGHT.surface, minRatio: AA },
  { label: 'light accent text on scaffold', foreground: BRAND_LIGHT.accentText, background: BRAND_LIGHT.chalk, minRatio: AA },
  { label: 'light accent text on surface', foreground: BRAND_LIGHT.accentText, background: BRAND_LIGHT.surface, minRatio: AA },
  { label: 'light accent text on selected', foreground: BRAND_LIGHT.accentText, background: BRAND_LIGHT.selected, minRatio: AA },
  { label: 'light text on panel high', foreground: BRAND_LIGHT.ink, background: BRAND_LIGHT.panelHigh, minRatio: AA },
  { label: 'light muted on panel high', foreground: BRAND_LIGHT.muted, background: BRAND_LIGHT.panelHigh, minRatio: AA },
  { label: 'light accent text on panel high', foreground: BRAND_LIGHT.accentText, background: BRAND_LIGHT.panelHigh, minRatio: AA },
  { label: 'light on-accent on accent fill', foreground: BRAND_LIGHT.onAccentFill, background: BRAND_LIGHT.accentFill, minRatio: AA },
  { label: 'light muted on scaffold', foreground: BRAND_LIGHT.muted, background: BRAND_LIGHT.chalk, minRatio: AA },
  { label: 'light muted on surface', foreground: BRAND_LIGHT.muted, background: BRAND_LIGHT.surface, minRatio: AA },
  { label: 'light success on scaffold', foreground: BRAND_LIGHT.success, background: BRAND_LIGHT.chalk, minRatio: AA },
  { label: 'light on-success on success', foreground: BRAND_LIGHT.onSuccess, background: BRAND_LIGHT.success, minRatio: AA },
  { label: 'light outline on surface (non-text)', foreground: BRAND_LIGHT.outline, background: BRAND_LIGHT.surface, minRatio: NON_TEXT },
  // Dark brand chrome
  { label: 'dark text on scaffold', foreground: BRAND_DARK.ink, background: BRAND_DARK.scaffold, minRatio: AA },
  { label: 'dark text on panel', foreground: BRAND_DARK.ink, background: BRAND_DARK.surface, minRatio: AA },
  { label: 'dark text on panel low', foreground: BRAND_DARK.ink, background: BRAND_DARK.panelLow, minRatio: AA },
  { label: 'dark text on panel high', foreground: BRAND_DARK.ink, background: BRAND_DARK.panelHigh, minRatio: AA },
  { label: 'dark accent text on scaffold', foreground: BRAND_DARK.accentText, background: BRAND_DARK.scaffold, minRatio: AA },
  { label: 'dark accent text on panel', foreground: BRAND_DARK.accentText, background: BRAND_DARK.surface, minRatio: AA },
  { label: 'dark accent text on panel high', foreground: BRAND_DARK.accentText, background: BRAND_DARK.panelHigh, minRatio: AA },
  { label: 'dark accent text on panel low', foreground: BRAND_DARK.accentText, background: BRAND_DARK.panelLow, minRatio: AA },
  { label: 'dark muted on panel low', foreground: BRAND_DARK.muted, background: BRAND_DARK.panelLow, minRatio: AA },
  { label: 'dark accent text on selected', foreground: BRAND_DARK.accentText, background: BRAND_DARK.selected, minRatio: AA },
  { label: 'dark on-accent on accent fill', foreground: BRAND_DARK.onAccentFill, background: BRAND_DARK.accentFill, minRatio: AA },
  { label: 'dark muted on scaffold', foreground: BRAND_DARK.muted, background: BRAND_DARK.scaffold, minRatio: AA },
  { label: 'dark muted on panel', foreground: BRAND_DARK.muted, background: BRAND_DARK.surface, minRatio: AA },
  { label: 'dark muted on panel high', foreground: BRAND_DARK.muted, background: BRAND_DARK.panelHigh, minRatio: AA },
  { label: 'dark success on scaffold', foreground: BRAND_DARK.success, background: BRAND_DARK.scaffold, minRatio: AA },
  { label: 'dark on-success on success', foreground: BRAND_DARK.onSuccess, background: BRAND_DARK.success, minRatio: AA },
  { label: 'dark outline on panel (non-text)', foreground: BRAND_DARK.outline, background: BRAND_DARK.surface, minRatio: NON_TEXT },
  // Reading themes
  ...Object.entries(READER_PALETTES).flatMap(([name, p]): AuditPair[] => [
    { label: `${name} ink on background`, foreground: p.ink, background: p.background, minRatio: AA },
    { label: `${name} ink on surface`, foreground: p.ink, background: p.surface, minRatio: AA },
    { label: `${name} muted on background`, foreground: p.muted, background: p.background, minRatio: AA },
    { label: `${name} muted on surface`, foreground: p.muted, background: p.surface, minRatio: AA },
    { label: `${name} accent on background`, foreground: p.accent, background: p.background, minRatio: AA },
    { label: `${name} accent on surface`, foreground: p.accent, background: p.surface, minRatio: AA },
    { label: `${name} on-accent on accent`, foreground: p.onAccent, background: p.accent, minRatio: AA },
    { label: `${name} success on background`, foreground: p.success, background: p.background, minRatio: AA },
    { label: `${name} on-success on success`, foreground: p.onSuccess, background: p.success, minRatio: AA },
  ]),
  // Bookplates
  { label: 'bookplate chalk ink on background', foreground: BOOKPLATE_PALETTES.chalk.ink, background: BOOKPLATE_PALETTES.chalk.background, minRatio: AA },
  { label: 'bookplate chalk accent on background', foreground: BOOKPLATE_PALETTES.chalk.accent, background: BOOKPLATE_PALETTES.chalk.background, minRatio: AA },
  { label: 'bookplate ink ink on background', foreground: BOOKPLATE_PALETTES.ink.ink, background: BOOKPLATE_PALETTES.ink.background, minRatio: AA },
  { label: 'bookplate ink accent on background', foreground: BOOKPLATE_PALETTES.ink.accent, background: BOOKPLATE_PALETTES.ink.background, minRatio: AA },
];

export function runContrastAudit(): Array<AuditPair & { ratio: number; pass: boolean }> {
  return AUDIT_PAIRS.map((pair) => {
    const ratio = contrastRatio(pair.foreground, pair.background);
    return { ...pair, ratio, pass: ratio >= pair.minRatio };
  });
}
