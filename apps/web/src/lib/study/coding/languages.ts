import { invoke } from '@tauri-apps/api/core';
import type { StudyCodingLanguage } from '../../../types';
import { isTauriRuntime } from '../../platform';
import {
  findInlineCodeRuns,
  isLikelyCodeBlock,
  isLikelyCodeLine,
} from '../../codeDetection';
import type { StudyContext } from '../context';

export interface StudyCodingLanguageMeta {
  label: string;
  shortLabel: string;
  extension: string;
  browserSupported: boolean;
  installHint: string;
  editorHint: string;
}

export const STUDY_CODING_LANGUAGE_META: Record<
  StudyCodingLanguage,
  StudyCodingLanguageMeta
> = {
  javascript: {
    label: 'JavaScript',
    shortLabel: 'JS',
    extension: 'js',
    browserSupported: true,
    installHint: '',
    editorHint:
      'Read all input from the global `input` string and write output with `console.log` (or `print`).',
  },
  typescript: {
    label: 'TypeScript',
    shortLabel: 'TS',
    extension: 'ts',
    browserSupported: true,
    installHint: '',
    editorHint:
      'Read all input from the global `input` string and write output with `console.log` (or `print`). TypeScript is transpiled locally.',
  },
  python: {
    label: 'Python',
    shortLabel: 'Python',
    extension: 'py',
    browserSupported: true,
    installHint: '',
    editorHint:
      'Read standard input with `input()` or `sys.stdin`, and write output with `print`. Python standard library only.',
  },
  go: {
    label: 'Go',
    shortLabel: 'Go',
    extension: 'go',
    browserSupported: false,
    installHint:
      'Install Go 1.20 or newer, make sure `go` is on your PATH, then reopen Settings → Study.',
    editorHint:
      'Read standard input with `fmt` or `bufio` on `os.Stdin`, and write output with `fmt.Println`.',
  },
  rust: {
    label: 'Rust',
    shortLabel: 'Rust',
    extension: 'rs',
    browserSupported: false,
    installHint:
      'Install Rust with rustup (rustc 1.80 or newer), make sure `rustc` is on your PATH, then reopen Settings → Study.',
    editorHint:
      'Read standard input from `std::io::stdin()` and write output with `println!`.',
  },
  sql: {
    label: 'SQL',
    shortLabel: 'SQL',
    extension: 'sql',
    browserSupported: true,
    installHint: '',
    editorHint:
      'Write one SQLite query. It runs against a fresh in-memory copy of the exercise database.',
  },
};

export const BROWSER_STUDY_CODING_LANGUAGES: StudyCodingLanguage[] = [
  'javascript',
  'typescript',
  'python',
  'sql',
];

export interface StudyLanguageAvailability {
  language: StudyCodingLanguage;
  available: boolean;
  reason?: string;
  installHint?: string;
  version?: string;
}

export interface StudyRuntimeCapabilities {
  platform: 'browser' | 'desktop';
  languages: Record<StudyCodingLanguage, StudyLanguageAvailability>;
  availableLanguages: StudyCodingLanguage[];
  note: string;
}

export interface NativeToolchainInfo {
  available: boolean;
  version?: string | null;
  hint?: string | null;
}

export interface NativeToolchainStatus {
  go?: NativeToolchainInfo;
  rust?: NativeToolchainInfo;
}

function browserAvailability(
  language: StudyCodingLanguage,
): StudyLanguageAvailability {
  const meta = STUDY_CODING_LANGUAGE_META[language];
  if (meta.browserSupported) {
    return { language, available: true };
  }
  return {
    language,
    available: false,
    reason: 'Available in the Goosh desktop app with the toolchain installed.',
    installHint: meta.installHint,
  };
}

function nativeAvailability(
  language: StudyCodingLanguage,
  info: NativeToolchainInfo | undefined,
  fallbackReason: string,
): StudyLanguageAvailability {
  const meta = STUDY_CODING_LANGUAGE_META[language];
  if (info?.available) {
    return {
      language,
      available: true,
      ...(info.version ? { version: info.version } : {}),
    };
  }
  return {
    language,
    available: false,
    reason: info?.hint?.trim() || fallbackReason,
    installHint: meta.installHint,
  };
}

/**
 * Availability matrix for the current build. Browser builds support JS, TS,
 * Python and SQL in Web Workers; the desktop shell additionally probes the
 * locally installed Go and Rust toolchains.
 */
export async function getStudyRuntimeCapabilities(): Promise<StudyRuntimeCapabilities> {
  if (!isTauriRuntime()) {
    const languages = Object.fromEntries(
      Object.keys(STUDY_CODING_LANGUAGE_META).map((language) => [
        language,
        browserAvailability(language as StudyCodingLanguage),
      ]),
    ) as Record<StudyCodingLanguage, StudyLanguageAvailability>;
    return {
      platform: 'browser',
      languages,
      availableLanguages: BROWSER_STUDY_CODING_LANGUAGES,
      note: 'In the browser and web app, JavaScript, TypeScript, Python, and SQL run locally in Web Workers. Go and Rust require the desktop app and a local toolchain.',
    };
  }

  let native: NativeToolchainStatus | null = null;
  let probeError: string | null = null;
  try {
    native = await invoke<NativeToolchainStatus>('coding_detect_toolchains');
  } catch {
    probeError = 'Could not check the local Go and Rust toolchains in this build.';
  }
  return buildDesktopRuntimeCapabilities(native, probeError);
}

/**
 * Maps the desktop toolchain probe into the shared capability matrix. Missing
 * toolchains keep their install hint so Settings → Study and the launcher can
 * explain why Go/Rust are excluded.
 */
export function buildDesktopRuntimeCapabilities(
  native: NativeToolchainStatus | null,
  probeError: string | null = null,
): StudyRuntimeCapabilities {
  const languages = {} as Record<StudyCodingLanguage, StudyLanguageAvailability>;
  for (const language of Object.keys(STUDY_CODING_LANGUAGE_META) as StudyCodingLanguage[]) {
    if (STUDY_CODING_LANGUAGE_META[language].browserSupported) {
      languages[language] = { language, available: true };
      continue;
    }
    if (language === 'go') {
      languages.go = nativeAvailability(
        'go',
        native?.go,
        probeError ?? 'Go was not found on this device.',
      );
    } else if (language === 'rust') {
      languages.rust = nativeAvailability(
        'rust',
        native?.rust,
        probeError ?? 'Rust was not found on this device.',
      );
    } else {
      languages[language] = browserAvailability(language);
    }
  }

  return {
    platform: 'desktop',
    languages,
    availableLanguages: (Object.keys(languages) as StudyCodingLanguage[]).filter(
      (language) => languages[language].available,
    ),
    note: 'JavaScript, TypeScript, Python, and SQL run locally in Web Workers; Go and Rust run locally through the desktop app using your installed toolchains.',
  };
}

function hasInlineCode(text: string): boolean {
  const runs = findInlineCodeRuns(text);
  for (const run of runs) {
    const slice = text.slice(run.start, run.end).trim();
    if (!slice) continue;
    if (/^(?:https?:\/\/|www\.)\S+$/i.test(slice)) continue;
    if (slice.includes('.') || slice.includes('(') || slice.includes('=')) {
      return true;
    }
    if (/[/\\]|::|`/.test(slice)) return true;
  }
  return false;
}

export function textLooksLikeCode(text: string, kind?: string): boolean {
  if (kind === 'code') return true;
  const lines = text.split(/\r?\n/);
  if (lines.length >= 2 && isLikelyCodeBlock(lines.map((line) => ({ text: line })))) {
    return true;
  }
  if (lines.some((line) => isLikelyCodeLine(line))) return true;
  return hasInlineCode(text);
}

const LANGUAGE_HINTS: Array<{
  language: StudyCodingLanguage;
  score: (text: string) => number;
}> = [
  {
    language: 'sql',
    score: (text) =>
      (
        text.match(
          /\b(?:SELECT\s+[\w*.,\s`"()]+\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE|JOIN\s+\w+\s+ON|GROUP\s+BY|ORDER\s+BY)\b/gi,
        ) ?? []
      ).length,
  },
  {
    language: 'python',
    score: (text) =>
      (
        text.match(
          /(?:^|\n)\s*(?:def\s+\w+\s*\(|class\s+\w+\s*(?:\([^)]*\))?\s*:|from\s+[\w.]+\s+import\s+|import\s+\w+|elif\b)|print\s*\(|\bself\b|:\s*(?:#.*)?$/gm,
        ) ?? []
      ).length,
  },
  {
    language: 'typescript',
    score: (text) =>
      (
        text.match(
          /\b(?:interface\s+\w+|type\s+\w+\s*=|enum\s+\w+|implements\s+\w+|as\s+const|readonly\s+\w+|private\s+\w+|public\s+\w+)|:\s*(?:string|number|boolean|void|unknown|any|never)\b|<\w+(?:,\s*\w+)*>\s*\(/g,
        ) ?? []
      ).length,
  },
  {
    language: 'javascript',
    score: (text) =>
      (
        text.match(
          /\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=|=>|console\.log\s*\(|function\s+\w+\s*\(|document\.|window\.|module\.exports|require\s*\(/g,
        ) ?? []
      ).length,
  },
  {
    language: 'go',
    score: (text) =>
      (
        text.match(
          /(?:^|\n)\s*package\s+\w+|func\s+(?:\([^)]*\)\s*)?\w+\s*\(|:=|fmt\.\w+\s*\(|\bgo\s+func\b|\bchan\s+\w+|defer\s+\w+/g,
        ) ?? []
      ).length,
  },
  {
    language: 'rust',
    score: (text) =>
      (
        text.match(
          /\bfn\s+\w+\s*(?:<[^>]*>)?\s*\(|\blet\s+mut\b|println!\s*\(|print!\s*\(|\bimpl\b|\btrait\s+\w+|\bmatch\s+\w+|\buse\s+std::|&mut\s|\bString::from\b|->\s*(?:Result|Option|i\d+|u\d+|f\d+|String|bool|Vec)/g,
        ) ?? []
      ).length,
  },
];

/** Ranks likely languages mentioned or used in a snippet, strongest first. */
export function detectCodingLanguages(text: string): StudyCodingLanguage[] {
  const scores: Array<{ language: StudyCodingLanguage; score: number }> = [];
  for (const hint of LANGUAGE_HINTS) {
    const score = hint.score(text);
    if (score > 0) scores.push({ language: hint.language, score });
  }
  scores.sort((a, b) => b.score - a.score);
  return scores.map((entry) => entry.language);
}

export interface StudyCodeContextAnalysis {
  hasCode: boolean;
  detectedLanguages: StudyCodingLanguage[];
  codeItemCount: number;
}

/**
 * Detects whether the material actually contains code or programming
 * instruction, and which languages it appears to use. Narrative or purely
 * conceptual material returns `hasCode: false` so no coding exercise is asked.
 */
export function analyzeStudyContextCode(
  context: StudyContext,
): StudyCodeContextAnalysis {
  let codeItemCount = 0;
  const weights = new Map<StudyCodingLanguage, number>();
  for (const item of context.items) {
    const codeLike = textLooksLikeCode(item.text, item.kind);
    if (!codeLike) continue;
    codeItemCount += 1;
    const languages = detectCodingLanguages(item.text);
    for (const language of languages) {
      weights.set(language, (weights.get(language) ?? 0) + (item.kind === 'code' ? 2 : 1));
    }
  }
  const detectedLanguages = [...weights.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([language]) => language);
  return {
    hasCode: codeItemCount > 0,
    detectedLanguages,
    codeItemCount,
  };
}

/** Coding languages to pass to the model for a scope. */
export function allowedCodingLanguagesForScope(
  availableLanguages: StudyCodingLanguage[],
  analysis: StudyCodeContextAnalysis,
): StudyCodingLanguage[] {
  if (!analysis.hasCode) return [];
  const available = availableLanguages.filter((language) =>
    Object.prototype.hasOwnProperty.call(STUDY_CODING_LANGUAGE_META, language),
  );
  if (available.length === 0) return [];
  if (analysis.detectedLanguages.length === 0) return available;
  const matching = analysis.detectedLanguages.filter((language) =>
    available.includes(language),
  );
  if (matching.length > 0) {
    return [
      ...matching,
      ...available.filter((language) => !matching.includes(language)),
    ];
  }
  // The material is clearly Go/Rust while this build cannot run it: do not
  // force an unrelated language exercise onto it.
  return [];
}

export function codingTargetForCount(count: number): number {
  return count >= 8 ? 2 : 1;
}
