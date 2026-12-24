import { invoke } from '@tauri-apps/api/core';
import type { StudyCodingLanguage } from '../../../types';
import { isTauriRuntime } from '../../platform';
import {
  isCommentLine,
  isLikelyCodeLine,
  textLooksLikeCode,
} from '../../codeDetection';
import type { StudyContext, StudyContextItem } from '../context';

export { textLooksLikeCode };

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
    installHint:
      'Install uv (https://docs.astral.sh/uv/), make sure `uv` is on your PATH, then reopen Settings → Study. Without uv, Python still runs in the built-in sandbox.',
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
  /** Where this language runs in the current build. */
  runtime?: 'worker' | 'native' | 'uv';
  /** Short user-facing explanation of the selected runtime. */
  detail?: string;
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
  uv?: NativeToolchainInfo;
}

function browserAvailability(
  language: StudyCodingLanguage,
): StudyLanguageAvailability {
  const meta = STUDY_CODING_LANGUAGE_META[language];
  if (meta.browserSupported) {
    return {
      language,
      available: true,
      runtime: 'worker',
      detail:
        language === 'python'
          ? 'Runs in the built-in browser sandbox (Pyodide).'
          : 'Runs locally in a Web Worker.',
    };
  }
  return {
    language,
    available: false,
    reason: 'Available in the Goosh desktop app with the toolchain installed.',
    installHint: meta.installHint,
  };
}

function desktopPythonAvailability(
  uv: NativeToolchainInfo | undefined,
): StudyLanguageAvailability {
  const meta = STUDY_CODING_LANGUAGE_META.python;
  if (uv?.available) {
    return {
      language: 'python',
      available: true,
      runtime: 'uv',
      ...(uv.version ? { version: uv.version } : {}),
      detail: 'Runs locally with uv.',
    };
  }
  return {
    language: 'python',
    available: true,
    runtime: 'worker',
    detail:
      'Runs in the built-in Python sandbox because uv was not found. Install uv (https://docs.astral.sh/uv/) to run Python locally with uv.',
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
      runtime: 'native',
      detail: 'Runs locally with the installed toolchain.',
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
      note: 'In the browser and web app, JavaScript, TypeScript, Python (Pyodide), and SQL run locally in Web Workers. Go and Rust require the desktop app and a local toolchain.',
    };
  }

  let native: NativeToolchainStatus | null = null;
  let probeError: string | null = null;
  try {
    native = await invoke<NativeToolchainStatus>('coding_detect_toolchains');
  } catch {
      probeError = 'Could not check the local toolchains in this build.';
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
    if (language === 'python') {
      languages.python = desktopPythonAvailability(native?.uv);
      continue;
    }
    if (STUDY_CODING_LANGUAGE_META[language].browserSupported) {
      languages[language] = {
        language,
        available: true,
        runtime: 'worker',
        detail: 'Runs locally in a Web Worker.',
      };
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
    note: 'JavaScript, TypeScript, and SQL run locally in Web Workers. Go and Rust run locally through the desktop app using your installed toolchains. Python runs with uv when installed, and otherwise falls back to the built-in Pyodide sandbox.',
  };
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
        (text.match(
          /^[ \t]*(?:(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(|class\s+[A-Za-z_]\w*(?:\s*\([^)]*\))?\s*:|import\s+[\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*[ \t]*(?:#.*)?$|from\s+[\w.]+\s+import\s+[^\n]+$|(?:if|elif|for|while|with|try|except|else|finally)\b[^;\n]*:\s*(?:#.*)?$|print\s*\()/gm,
        ) ?? []).length +
        (text.match(/\bself\.[A-Za-z_]\w*/g) ?? []).length
      ),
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
  return rankTypescriptBeforeJavascript(
    scores.map((entry) => entry.language),
  );
}

function rankTypescriptBeforeJavascript(
  languages: StudyCodingLanguage[],
): StudyCodingLanguage[] {
  const tsIndex = languages.indexOf('typescript');
  const jsIndex = languages.indexOf('javascript');
  if (tsIndex < 0 || jsIndex < 0 || tsIndex < jsIndex) return languages;
  const ranked = [...languages];
  ranked.splice(tsIndex, 1);
  ranked.splice(jsIndex, 0, 'typescript');
  return ranked;
}

const STRUCTURAL_CODE_LINE_RE =
  /^(?:SELECT\b|INSERT\s+INTO\b|UPDATE\s+[A-Za-z_]\w*\s+SET\b|DELETE\s+FROM\b|CREATE\s+(?:TABLE|INDEX|VIEW)\b|ALTER\s+TABLE\b|DROP\s+(?:TABLE|INDEX|VIEW)\b|package\s+[A-Za-z_]\w*\b|func\s+(?:\([^)]*\)\s*)?[A-Za-z_]\w*\s*\(|use\s+std::|impl\b|fn\s+[A-Za-z_]\w*\s*\()/i;

/**
 * Extracts only the code-form text from a context item. Parsed code blocks
 * count directly; body paragraphs count only when they contain code-like or
 * structural source lines, never prose that merely mentions a language.
 */
function codeEvidenceForItem(item: StudyContextItem): string | null {
  if (item.kind === 'code') {
    if (item.text.trim().length === 0) return '';
    return item.text
      .split(/\r?\n/)
      .filter((line) => !isCommentLine(line))
      .map((line) => line.replace(/(^|\s)(?:\/\/|#|--).*$/, '$1').trimEnd())
      .filter((line) => line.trim().length > 0)
      .join('\n');
  }
  const sourceLines = item.text
    .split(/\r?\n/)
    .filter(
      (line) =>
        !isCommentLine(line) &&
        (isLikelyCodeLine(line) ||
          STRUCTURAL_CODE_LINE_RE.test(line.trim())),
    )
    .map((line) => line.replace(/(^|\s)(?:\/\/|#|--).*$/, '$1').trimEnd())
    .filter((line) => line.trim().length > 0);
  return sourceLines.length > 0 ? sourceLines.join('\n') : null;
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
    const evidence = codeEvidenceForItem(item);
    if (evidence === null) continue;
    codeItemCount += 1;
    if (evidence.trim().length === 0) continue;
    const languages = detectCodingLanguages(evidence);
    const itemWeight = item.kind === 'code' ? 3 : 1;
    languages.forEach((language, rank) => {
      const rankWeight = languages.length - rank;
      weights.set(
        language,
        (weights.get(language) ?? 0) + itemWeight * rankWeight,
      );
    });
  }
  const detectedLanguages = rankTypescriptBeforeJavascript(
    [...weights.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([language]) => language),
  );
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
  const allowed: StudyCodingLanguage[] = [];
  for (const language of analysis.detectedLanguages) {
    if (available.includes(language) && !allowed.includes(language)) {
      allowed.push(language);
    }
  }
  // Never substitute an unrelated runtime language: if the material's code
  // only uses languages this build cannot run, no coding exercise is asked.
  return rankTypescriptBeforeJavascript(allowed);
}

export function codingTargetForCount(count: number): number {
  if (count <= 0) return 0;
  return Math.ceil(count / 2);
}
