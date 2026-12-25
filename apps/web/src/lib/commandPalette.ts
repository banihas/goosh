export const PALETTE_GROUP_ORDER = ['Go to', 'Reader', 'Documents', 'Library', 'Help'];

export interface PaletteCommand {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  keywords?: string[];
  shortcut?: string;
  icon?: string;
  onRun: () => void;
}

export function filterPaletteCommands(
  commands: PaletteCommand[],
  query: string,
): PaletteCommand[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const filtered =
    tokens.length === 0
      ? [...commands]
      : commands.filter((command) => {
          const haystack = [
            command.group,
            command.label,
            command.subtitle ?? '',
            command.shortcut ?? '',
            ...(command.keywords ?? []),
          ]
            .join(' ')
            .toLowerCase();
          return tokens.every((token) => haystack.includes(token));
        });
  return filtered
    .map((command, index) => ({ command, index }))
    .sort((a, b) => {
      const ga = PALETTE_GROUP_ORDER.indexOf(a.command.group);
      const gb = PALETTE_GROUP_ORDER.indexOf(b.command.group);
      const orderA = ga < 0 ? PALETTE_GROUP_ORDER.length : ga;
      const orderB = gb < 0 ? PALETTE_GROUP_ORDER.length : gb;
      return orderA - orderB || a.index - b.index;
    })
    .map((entry) => entry.command);
}

export interface ShortcutHelpEntry {
  group: 'Global' | 'Reader' | 'General';
  keys: string[];
  description: string;
}

export const SHORTCUT_HELP_ENTRIES: ShortcutHelpEntry[] = [
  {
    group: 'Global',
    keys: ['Ctrl/Cmd', 'K'],
    description: 'Open the command palette from anywhere',
  },
  { group: 'Global', keys: ['?'], description: 'Show this keyboard shortcuts help' },
  {
    group: 'Global',
    keys: ['Esc'],
    description: 'Close a dialog, sheet, or the command palette',
  },
  { group: 'Reader', keys: ['Space'], description: 'Play or pause narration' },
  {
    group: 'Reader',
    keys: ['J'],
    description: 'Move narration to the previous sentence',
  },
  { group: 'Reader', keys: ['K'], description: 'Move narration to the next sentence' },
  {
    group: 'Reader',
    keys: ['F'],
    description: 'Toggle Zen mode (distraction-free reading, hides chrome)',
  },
  { group: 'Reader', keys: ['T'], description: 'Open or close Contents' },
  { group: 'Reader', keys: ['A'], description: 'Open Appearance settings' },
  { group: 'Reader', keys: ['/'], description: 'Search in this book' },
  { group: 'Reader', keys: ['+', '='], description: 'Increase text size' },
  { group: 'Reader', keys: ['-'], description: 'Decrease text size' },
  {
    group: 'Reader',
    keys: ['←', '→', '↑', '↓', 'Page Up', 'Page Down'],
    description: 'Previous or next page',
  },
  {
    group: 'Reader',
    keys: ['Esc'],
    description: 'Exit Zen mode or close Contents',
  },
  {
    group: 'General',
    keys: ['Tab', 'Shift+Tab'],
    description: 'Move focus between controls',
  },
  {
    group: 'General',
    keys: ['Ctrl/Cmd', 'Enter'],
    description: 'Save the quick-capture note',
  },
  {
    group: 'General',
    keys: ['Esc'],
    description: 'Hide Quick capture and keep its draft',
  },
  {
    group: 'General',
    keys: ['Enter', 'Space'],
    description: 'Activate the focused button or control',
  },
];

export function shortcutKeycapLabel(keys: string[]): string {
  return keys.join(' + ');
}
