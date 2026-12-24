/**
 * Deterministic, on-device lexical/structural heuristics for recognizing code
 * blocks and inline code in reflowed PDF paragraphs. Ported from
 * lib/features/extraction/code_detection.dart with the same conservative
 * thresholds so prose, acronyms, URLs and plain numbers stay calm.
 */

export interface CodeLineInfo {
  text: string;
  indented?: boolean;
}

export interface TextRange {
  start: number;
  end: number;
}

const PROSE_STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'in', 'and', 'or', 'is', 'are', 'was', 'were',
  'be', 'been', 'being', 'that', 'this', 'these', 'those', 'with', 'for', 'on',
  'as', 'by', 'it', 'its', 'at', 'from', 'but', 'not', 'have', 'has', 'had',
  'will', 'would', 'can', 'could', 'should', 'we', 'you', 'they', 'he', 'she',
  'i', 'their', 'our', 'your', 'there', 'which', 'when', 'then', 'than', 'so',
  'very', 'also', 'into', 'about', 'more', 'most', 'such', 'over', 'per',
  'each', 'any', 'all', 'some', 'no', 'do', 'does', 'did', 'how', 'what',
  'who', 'why', 'where', 'use', 'using', 'used', 'example', 'note', 'see',
  'following', 'below', 'above',
]);

const KNOWN_FUNCTIONS = new Set([
  'print', 'len', 'range', 'str', 'int', 'float', 'list', 'dict', 'set',
  'tuple', 'open', 'type', 'isinstance', 'bool', 'sum', 'min', 'max', 'sorted',
  'enumerate', 'zip', 'map', 'filter', 'input', 'format', 'repr', 'super',
  'main', 'log', 'console', 'require', 'append', 'join', 'split', 'replace',
  'strip', 'lower', 'upper', 'keys', 'values', 'items', 'get',
]);

const COMMAND_SUBCOMMANDS: Record<string, Set<string>> = {
  git: new Set(['status', 'log', 'diff', 'show', 'branch', 'checkout', 'switch', 'commit', 'push', 'pull', 'fetch', 'clone', 'add', 'restore', 'reset', 'rebase', 'merge', 'stash', 'tag', 'remote', 'init', 'config']),
  pip: new Set(['install', 'uninstall', 'freeze', 'list', 'show', 'search']),
  pip3: new Set(['install', 'uninstall', 'freeze', 'list', 'show', 'search']),
  npm: new Set(['install', 'run', 'test', 'start', 'build', 'ci', 'publish', 'init', 'uninstall', 'update', 'list']),
  npx: new Set(['create', 'run', 'install']),
  yarn: new Set(['install', 'run', 'build', 'test', 'add', 'dev']),
  pnpm: new Set(['install', 'run', 'build', 'test', 'add']),
  docker: new Set(['run', 'build', 'pull', 'push', 'ps', 'exec', 'compose', 'images', 'rm', 'stop', 'start', 'logs']),
  flutter: new Set(['run', 'build', 'test', 'pub', 'get', 'analyze', 'doctor']),
  dart: new Set(['run', 'test', 'analyze', 'format', 'compile', 'pub']),
  brew: new Set(['install', 'upgrade', 'list', 'search', 'info', 'tap']),
  apt: new Set(['install', 'update', 'upgrade', 'remove', 'search']),
  'apt-get': new Set(['install', 'update', 'upgrade', 'remove', 'search']),
  cargo: new Set(['build', 'run', 'test', 'check', 'new', 'add']),
  go: new Set(['build', 'run', 'test', 'get', 'mod', 'fmt', 'vet']),
  kubectl: new Set(['get', 'apply', 'delete', 'describe', 'logs', 'create']),
};

const PLAIN_COMMANDS = new Set([
  'python', 'python2', 'python3', 'node', 'deno', 'bun', 'curl', 'wget', 'cd',
  'ls', 'cat', 'mkdir', 'rmdir', 'rm', 'cp', 'mv', 'chmod', 'make', 'cmake',
  'gradle', 'mvn', 'java', 'javac', 'ssh', 'scp', 'rsync', 'tar', 'zip',
  'unzip', 'grep', 'sed', 'awk', 'find', 'echo', 'export', 'source', 'sudo',
  'sh', 'bash',
]);

const COMMAND_START_RE =
  /(?<![A-Za-z0-9_/-])(?:git|pip3?|npm|npx|yarn|pnpm|python3?|node|deno|bun|flutter|dart|docker|kubectl|curl|wget|cd|ls|cat|mkdir|rmdir|rm|cp|mv|chmod|brew|apt-get|apt|cargo|go|make|cmake|gradle|mvn|java|javac|ssh|scp|rsync|tar|zip|unzip|grep|sed|awk|find)\b/g;

const DEF_RE = /^(?:async\s+)?def\s+[A-Za-z_]\w*\s*\([^)]*\)\s*(?:->\s*[^:#]+)?:\s*(?:#.*)?$/;
const CLASS_RE = /^class\s+[A-Za-z_]\w*\s*(?:\([^)]*\))?\s*:\s*(?:#.*)?$/;
const IMPORT_RE = /^import\s+[A-Za-z_][\w.]*(?:\s+as\s+[A-Za-z_]\w*)?(?:\s*,\s*[A-Za-z_][\w.]*(?:\s+as\s+[A-Za-z_]\w*)?)*\s*$/;
const FROM_IMPORT_RE = /^from\s+[\w.]+\s+import\s+[A-Za-z_*][\w*]*(?:\s+as\s+[A-Za-z_]\w*)?(?:\s*,\s*[A-Za-z_*][\w*]*(?:\s+as\s+[A-Za-z_]\w*)?)*\s*$/;
const DECORATOR_RE = /^@[A-Za-z_][\w.]*(?:\([^)]*\))?\s*$/;
const SIMPLE_BLOCK_RE = /^(?:else|try|finally)\s*:\s*(?:#.*)?$/;
const PREPROCESSOR_RE = /^#(?:include|define|ifn?def|endif|else|elif|pragma|undef|error)\b/;
const BRACE_KEYWORD_RE = /^(?:if|else\s+if|elif|for|while|switch|catch|function|class|struct|interface|namespace)\b[^;{}]*\{\s*$/;
const FOR_IN_RE = /^(?:async\s+)?for\s+[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)?\s+in\s+[A-Za-z_][\w.\[\]]*\s*:\s*(?:#.*)?$/;
const CONTROL_RE = /^(?:if|elif|while|with|except)\b(.+):\s*(?:#.*)?$/;
const RETURN_RE = /^return(?:\s.*)?$/;
const SIMPLE_STATEMENT_RE = /^(?:pass|break|continue|raise|yield)(?:\s+.*)?$/;
const SHELL_PROMPT_RE = /^\$\s+\S/;
const COMMENT_RE = /^(?:#(?:!|\s|$)|\/\/|\/\*|\*\/)/;
const ASSIGNMENT_RE = /^[A-Za-z_][\w.\[\]]*\s*(?::\s*[A-Za-z_][\w\[\], .]*)?=(?!=)\s*\S/;
const JS_DECL_RE = /^(?:const|let|var|final|static|val|auto)\s+[A-Za-z_]\w*\s*(?::\s*[A-Za-z_][\w\[\], .<>]*)?=\s*\S/;
const AUGMENTED_ASSIGN_RE = /^[A-Za-z_][\w.\[\]]*\s*(?:[-+*/%]=|:=)\s*\S/;
const CALL_STATEMENT_RE = /^([A-Za-z_][\w.]*)\s*\(([^()]*)\)\s*(?:[;:])?\s*$/;
const BRACE_ONLY_RE = /^[}\]\)]+[;,)]*$/;
const CODE_TERMINATOR_RE = /^(?:.*[\{;]|\}\s*\)?;?|\{\s*)$/;
const JSON_LIKE_RE = /^(?:\{.*\}|\[.*\])\s*[,;]?$/;
const YAML_LIKE_RE = /^[A-Za-z_][\w.-]*\s*:\s*[^\s].*$/;
const OPERATOR_CHARS_RE = /[=+\-*/%<>!&|\[\]{}();:]/g;

function wordTokens(text: string): string[] {
  return Array.from(text.matchAll(/[A-Za-z]+(?:'[A-Za-z]+)?/g), (m) =>
    m[0].toLowerCase(),
  );
}

function stopwordRatio(text: string): number {
  const tokens = wordTokens(text);
  if (tokens.length === 0) return 0;
  let hits = 0;
  for (const token of tokens) {
    if (PROSE_STOPWORDS.has(token)) hits++;
  }
  return hits / tokens.length;
}

export function isCommentLine(text: string): boolean {
  const trimmed = text.trim();
  if (PREPROCESSOR_RE.test(trimmed)) return false;
  return COMMENT_RE.test(trimmed);
}

function looksLikeProseSentence(trimmed: string): boolean {
  if (trimmed.length < 24) return false;
  if (!/[.!?]["')\]]?$/.test(trimmed)) return false;
  const tokens = wordTokens(trimmed);
  if (tokens.length < 4) return false;
  return stopwordRatio(trimmed) >= 0.2;
}

function looksLikeCodeExpression(expression: string): boolean {
  const trimmed = expression.trim();
  if (trimmed.length === 0) return false;
  if (trimmed.includes(',') && stopwordRatio(trimmed) >= 0.3) return false;
  if (/[=<>!+\-*/%()\[\]{}._0-9]/.test(trimmed)) {
    return stopwordRatio(trimmed) <= 0.34;
  }
  return false;
}

function looksLikeCall(callee: string, args: string): boolean {
  if (PROSE_STOPWORDS.has(callee.toLowerCase())) return false;
  if (KNOWN_FUNCTIONS.has(callee)) return true;
  if (callee.includes('.') || callee.includes('::')) return true;
  const trimmedArgs = args.trim();
  if (trimmedArgs.length === 0) return callee.includes('_');
  if (/["'_=+\-*/<>\[\]{}:0-9,.()]/.test(trimmedArgs)) {
    return stopwordRatio(trimmedArgs) < 0.34;
  }
  return false;
}

function callHasCodeEvidence(callee: string, args: string): boolean {
  const trimmedArgs = args.trim();
  if (callee.includes('.') || callee.includes('::')) return true;
  if (KNOWN_FUNCTIONS.has(callee)) return true;
  if (trimmedArgs.length === 0) return false;
  return /["'_=+\-*/<>\[\]{}:0-9,.()]/.test(trimmedArgs);
}

function looksLikeShellCommand(trimmed: string): boolean {
  if (trimmed.includes('|') && trimmed.split(' ').length > 8) return false;
  const parts = trimmed.split(/\s+/);
  if (parts.length < 2 || parts.length > 7) return false;
  const command = parts[0];
  const subcommands = COMMAND_SUBCOMMANDS[command];
  if (!subcommands && !PLAIN_COMMANDS.has(command)) return false;
  for (const part of parts.slice(1)) {
    const cleaned = part.toLowerCase().replace(/[^a-z]/g, '');
    if (PROSE_STOPWORDS.has(cleaned)) return false;
  }
  if (/[.!?]$/.test(trimmed)) return false;
  const firstArg = parts[1];
  if (firstArg.startsWith('-') && firstArg.length > 1) return true;
  if (subcommands?.has(firstArg)) return true;
  return /[/.=_:\d]/.test(firstArg);
}

/** Heuristic score for one visual line being source code (>= 2.0 is code). */
export function lineScore(text: string, indented = false): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return 0;
  // Bare URLs are links, not code: do not let their "scheme:" read as YAML.
  if (/^(?:https?:\/\/|www\.)\S+$/i.test(trimmed)) return 0;
  const effectivelyIndented = indented || /^\s{2,}/.test(text);
  const stopRatio = stopwordRatio(trimmed);
  let score = 0;
  let strong = false;

  if (
    DEF_RE.test(trimmed) ||
    CLASS_RE.test(trimmed) ||
    IMPORT_RE.test(trimmed) ||
    FROM_IMPORT_RE.test(trimmed) ||
    DECORATOR_RE.test(trimmed) ||
    SIMPLE_BLOCK_RE.test(trimmed) ||
    FOR_IN_RE.test(trimmed) ||
    PREPROCESSOR_RE.test(trimmed)
  ) {
    score += 3.5;
    strong = true;
  } else if (BRACE_KEYWORD_RE.test(trimmed)) {
    score += 3.0;
    strong = true;
  } else {
    const control = CONTROL_RE.exec(trimmed);
    if (control) {
      const body = control[1];
      if (/^(?:if|elif|while|with|except)/.test(trimmed)) {
        if (
          looksLikeCodeExpression(body) ||
          /^[A-Za-z_]\w*(?:\s+as\s+[A-Za-z_]\w*)?$/.test(body.trim())
        ) {
          score += 3.0;
          strong = true;
        }
      }
    }
  }

  if (RETURN_RE.test(trimmed)) {
    if (
      trimmed === 'return' ||
      (stopRatio <= 0.34 && !/[.!?]$/.test(trimmed))
    ) {
      score += 2.6;
      strong = true;
    }
  }
  if (SIMPLE_STATEMENT_RE.test(trimmed)) {
    score += 2.2;
    strong = true;
  }
  if (SHELL_PROMPT_RE.test(trimmed)) {
    score += 3.5;
    strong = true;
  } else if (looksLikeShellCommand(trimmed)) {
    score += 3.0;
    strong = true;
  }

  const comment = COMMENT_RE.test(trimmed);
  if (comment) score += 1.6;

  if (
    ASSIGNMENT_RE.test(trimmed) ||
    JS_DECL_RE.test(trimmed) ||
    AUGMENTED_ASSIGN_RE.test(trimmed)
  ) {
    if (stopRatio <= 0.34 && !/[.!?]["')\]]?$/.test(trimmed)) {
      score += 2.4;
    }
  } else {
    const call = CALL_STATEMENT_RE.exec(trimmed);
    if (call && looksLikeCall(call[1], call[2])) score += 1.9;
  }

  if (BRACE_ONLY_RE.test(trimmed) || CODE_TERMINATOR_RE.test(trimmed)) {
    score += 1.2;
  }
  if (JSON_LIKE_RE.test(trimmed) || YAML_LIKE_RE.test(trimmed)) {
    if (stopRatio <= 0.3 && !/[.!?]["')\]]?$/.test(trimmed)) score += 2.4;
  }
  const nonSpace = trimmed.replace(/\s+/g, '');
  if (nonSpace.length > 0) {
    const operatorCount = (nonSpace.match(OPERATOR_CHARS_RE) ?? []).length;
    if (
      nonSpace.length >= 4 &&
      operatorCount >= 2 &&
      operatorCount / nonSpace.length >= 0.16
    ) {
      score += 0.9;
    }
  }
  if (effectivelyIndented) score += 1.0;

  if (!strong && !comment) {
    if (looksLikeProseSentence(trimmed)) score -= 2.6;
    if (stopRatio >= 0.34) score -= 1.8;
    if (trimmed.length > 150) score -= 1.0;
  }
  return score;
}

export function isLikelyCodeLine(text: string, indented = false): boolean {
  return lineScore(text, indented) >= 2.0;
}

/** Conservative threshold for a contiguous group of lines to be code. */
export function isLikelyCodeBlock(lines: CodeLineInfo[]): boolean {
  if (lines.length === 0) return false;
  let nonCommentCodeLines = 0;
  let evidence = 0;
  let maxScore = 0;
  let proseLines = 0;
  for (const line of lines) {
    const trimmed = line.text.trim();
    if (trimmed.length === 0) continue;
    const score = lineScore(line.text, line.indented);
    if (score > maxScore) maxScore = score;
    if (!isCommentLine(trimmed) && score >= 2.0) {
      nonCommentCodeLines++;
      evidence += score;
    }
    if (looksLikeProseSentence(trimmed)) proseLines++;
  }
  if (lines.length === 1) {
    return (
      maxScore >= 3.5 &&
      nonCommentCodeLines === 1 &&
      proseLines === 0 &&
      !looksLikeProseSentence(lines[0].text.trim())
    );
  }
  if (lines.length < 2 || nonCommentCodeLines === 0) return false;
  if (proseLines * 2 > lines.length) return false;
  if (nonCommentCodeLines === 1 && evidence < 3.5) return false;
  return evidence >= 4.0 || nonCommentCodeLines >= 2;
}

export function codeBlocksContinueAcrossPages(
  previousText: string,
  nextText: string,
  alignedLeft: boolean,
): boolean {
  if (!alignedLeft) return false;
  const prevLines = previousText.split('\n');
  const nextLines = nextText.split('\n');
  if (prevLines.length === 0 || nextLines.length === 0) return false;
  const prevLast = prevLines[prevLines.length - 1];
  const nextFirst = nextLines[0];
  const prevTrimmed = prevLast.trimEnd();
  const nextTrimmed = nextFirst.trim();
  if (prevTrimmed.length === 0 || nextTrimmed.length === 0) return false;
  if (/^\s+/.test(prevLast) || /^\s+/.test(nextFirst)) return true;
  const lastChar = prevTrimmed[prevTrimmed.length - 1];
  if (':,\\('.includes(lastChar) || '[,{'.includes(lastChar)) return true;
  return /^(?:\]|\)|\}|else\b|elif\b|except\b|finally\b|\.)/.test(nextFirst);
}

function isWordChar(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x5f
  );
}

function isBoundary(text: string, start: number, end: number): boolean {
  if (start > 0 && isWordChar(text.charCodeAt(start - 1))) return false;
  if (end < text.length && isWordChar(text.charCodeAt(end))) return false;
  return true;
}

function insideRange(start: number, end: number, ranges: TextRange[]): boolean {
  return ranges.some(
    (range) =>
      (start >= range.start && end <= range.end) ||
      (start < range.end && end > range.start),
  );
}

/** Inline code spans inside ordinary prose; offsets never alter stored text. */
export function findInlineCodeRuns(text: string): TextRange[] {
  if (text.trim().length === 0) return [];
  const runs: TextRange[] = [];
  const blocked: TextRange[] = [];

  for (const match of text.matchAll(/[\w.+-]+@[\w-]+\.[\w.-]+/gi)) {
    const start = match.index ?? 0;
    blocked.push({ start, end: start + match[0].length });
  }
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const start = (match.index ?? 0) + 1;
    const end = start + match[1].length;
    if (end > start && !insideRange(start, end, blocked)) {
      runs.push({ start, end });
    }
  }

  const addMatch = (start: number, end: number, validateBoundary = true) => {
    if (validateBoundary && !isBoundary(text, start, end)) return;
    if (end <= start) return;
    if (insideRange(start, end, blocked)) return;
    runs.push({ start, end });
  };

  for (const match of text.matchAll(
    /\b[A-Za-z_]\w*(?:::[A-Za-z_~]\w*)+(?:\([^()\n]*\))?/g,
  )) {
    const start = match.index ?? 0;
    addMatch(start, start + match[0].length);
  }

  for (const match of text.matchAll(/\b[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+\b/g)) {
    const token = match[0];
    const parts = token.split('.');
    const allSingleLetter = parts.every((p) => p.length === 1);
    const acronymOnly = parts.every(
      (p) => p.length === 1 || /^[A-Z]+$/.test(p),
    );
    if (allSingleLetter || acronymOnly) continue;
    if (parts.every((p) => p.length <= 2 && p === p.toUpperCase())) continue;
    const start = match.index ?? 0;
    addMatch(start, start + token.length);
  }

  for (const match of text.matchAll(
    /\b([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\(([^()\n]{0,80})\)/g,
  )) {
    const callee = match[1];
    const args = match[2];
    if (!looksLikeCall(callee, args)) continue;
    if (!callHasCodeEvidence(callee, args)) continue;
    const start = match.index ?? 0;
    addMatch(start, start + match[0].length);
  }

  for (const match of text.matchAll(/(?:https?:\/\/|www\.)\S+/gi)) {
    const start = match.index ?? 0;
    let end = start + match[0].length;
    while (end > start && /[.,;:!?)\]}'"]/.test(text[end - 1])) end--;
    if (end > start) runs.push({ start, end });
    blocked.push({ start, end: start + match[0].length });
  }

  for (const match of text.matchAll(
    /(?<![\w/.-])(?:\.{0,2}\/)?(?:[\w.-]+\/)+[\w.-]+|(?<![\w.])[\w-]+\.(?:dart|py|js|ts|tsx|jsx|json|yaml|yml|toml|md|txt|pdf|html|css|xml|sh|zsh|bash|java|kt|kts|go|rs|cpp|hpp|rb|php|sql|env|ini|cfg|conf|lock|gradle|swift|m|mm)\b|[A-Za-z]:\\[^\s]+/g,
  )) {
    const start = match.index ?? 0;
    addMatch(start, start + match[0].length);
  }

  for (const match of text.matchAll(
    /(?<![A-Za-z0-9_/.-])[A-Za-z_][\w.]*\s*(?:==|!=|<=|>=|\+=|-=|\*=|:=|=|<|>)\s*[A-Za-z0-9_][\w.]*/g,
  )) {
    if (/\s[-<>]=?\s/.test(match[0])) continue;
    const start = match.index ?? 0;
    addMatch(start, start + match[0].length, false);
  }

  COMMAND_START_RE.lastIndex = 0;
  for (const match of text.matchAll(COMMAND_START_RE)) {
    const command = match[0];
    const subcommands = COMMAND_SUBCOMMANDS[command];
    const argEnds: number[] = [];
    let cursor = (match.index ?? 0) + command.length;
    while (argEnds.length < 5 && cursor < text.length) {
      if (!/\s/.test(text[cursor])) break;
      while (cursor < text.length && /\s/.test(text[cursor])) cursor++;
      if (cursor >= text.length) break;
      const tokenStart = cursor;
      while (cursor < text.length && !/\s/.test(text[cursor])) cursor++;
      const rawToken = text.slice(tokenStart, cursor);
      const token = rawToken.replace(/[.!?,;:]+$/, '');
      if (token.length === 0) break;
      if (!/^(?:--?[A-Za-z][\w-]*(?:=\S+)?|[A-Za-z_][\w./:=-]*|\d+)$/.test(token)) {
        break;
      }
      const lowerWord = token.toLowerCase().replace(/[^a-z]/g, '');
      if (PROSE_STOPWORDS.has(lowerWord)) break;
      if (argEnds.length === 0) {
        const validFirstArg =
          (token.startsWith('-') && token.length > 1) ||
          (subcommands?.has(token.toLowerCase()) ?? false) ||
          /[/.=_:\d]/.test(token);
        if (!validFirstArg) break;
      }
      const trailing = rawToken.length - token.length;
      argEnds.push(cursor - trailing);
      if (trailing > 0) break;
    }
    if (argEnds.length === 0) continue;
    const start = match.index ?? 0;
    const end = argEnds[argEnds.length - 1];
    if (insideRange(start, end, blocked)) continue;
    if (start > 0 && text.charCodeAt(start - 1) === 0x2d) continue;
    runs.push({ start, end });
  }

  if (runs.length === 0) return [];
  runs.sort((a, b) =>
    a.start !== b.start ? a.start - b.start : b.end - a.end,
  );
  const merged: TextRange[] = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (last && run.start < last.end) {
      last.end = Math.max(last.end, run.end);
    } else {
      merged.push({ ...run });
    }
  }
  return merged;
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

/**
 * True when text carries source-code or programming-instruction signals:
 * a parsed code block kind, a code-like line, a code block, or inline code.
 */
export function textLooksLikeCode(text: string, kind?: string): boolean {
  if (kind === 'code') return true;
  const lines = text.split(/\r?\n/);
  if (lines.length >= 2 && isLikelyCodeBlock(lines.map((line) => ({ text: line })))) {
    return true;
  }
  if (lines.some((line) => isLikelyCodeLine(line))) return true;
  return hasInlineCode(text);
}
