/**
 * Safe YAML frontmatter parsing and deterministic serialization for
 * Obsidian-compatible vault import/export. Uses the repository's `yaml`
 * parser (no eval, merge keys disabled) and never resolves custom tags.
 */

import { parse as parseYaml } from 'yaml';
import { normalizeTag } from '../knowledge/tags';

export const MAX_FRONTMATTER_CHARS = 128 * 1024;
export const MAX_ALIASES = 100;
export const MAX_TAGS = 100;

const KNOWN_KEYS = new Set([
  'title',
  'aliases',
  'tags',
  'created',
  'updated',
  'author',
  'language',
  'lang',
  'description',
]);

export class VaultFrontmatterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultFrontmatterError';
  }
}

export interface ParsedVaultFrontmatter {
  body: string;
  title?: string;
  aliases: string[];
  tags: string[];
  created?: number;
  updated?: number;
  author?: string;
  language?: string;
  description?: string;
  /** Frontmatter keys Goosh does not store (dropped safely, reported as a warning). */
  unknownKeys: string[];
  warnings: string[];
  hasFrontmatter: boolean;
}

export interface VaultFrontmatterInput {
  title: string;
  aliases?: string[];
  tags?: string[];
  created?: number;
  updated?: number;
  author?: string;
  language?: string;
  description?: string;
}

const FRONTMATTER_OPEN = /^---[ \t]*\n/;

function scalarText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const cleaned = value.replace(/\s+/g, ' ').trim();
    return cleaned || undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return undefined;
}

function cleanAliasList(value: unknown): string[] {
  const raw: string[] = [];
  const push = (item: unknown) => {
    const text = typeof item === 'string' ? item.trim() : scalarText(item);
    if (!text) return;
    for (const line of text.split(/\r?\n/)) {
      const alias = line.trim();
      if (alias) raw.push(alias.slice(0, 200));
    }
  };
  if (Array.isArray(value)) {
    for (const item of value) push(item);
  } else if (typeof value === 'string') {
    push(value);
  } else {
    push(value);
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const alias of raw) {
    const key = normalizeTag(alias);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(alias);
    if (result.length >= MAX_ALIASES) break;
  }
  return result;
}

function cleanTagList(value: unknown): string[] {
  const raw: string[] = [];
  const push = (item: unknown) => {
    const text = typeof item === 'string' ? item : scalarText(item);
    if (!text) return;
    for (const part of text.split(/[,\s]+/)) {
      const tag = part.trim().replace(/^#+/, '');
      if (tag) raw.push(tag.slice(0, 100));
    }
  };
  if (Array.isArray(value)) {
    for (const item of value) push(item);
  } else if (value !== null && value !== undefined) {
    push(value);
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const tag of raw) {
    const key = normalizeTag(tag);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(tag);
    if (result.length >= MAX_TAGS) break;
  }
  return result;
}

function parseDateValue(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    const ms = value < 1e12 ? value * 1000 : value;
    return Number.isFinite(ms) && ms > 0 ? Math.round(ms) : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      return parseDateValue(Number(trimmed));
    }
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  return null;
}

/**
 * Splits optional YAML frontmatter from a Markdown document.
 * Throws VaultFrontmatterError for unclosed or invalid YAML so the caller can
 * fail that single item without creating a partial note.
 */
export function parseVaultFrontmatter(source: string): ParsedVaultFrontmatter {
  const normalized = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!FRONTMATTER_OPEN.test(normalized)) {
    return {
      body: normalized,
      aliases: [],
      tags: [],
      unknownKeys: [],
      warnings: [],
      hasFrontmatter: false,
    };
  }
  const lines = normalized.split('\n');
  let closeIndex = -1;
  for (let index = 1; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (trimmed === '---' || trimmed === '...') {
      closeIndex = index;
      break;
    }
  }
  if (closeIndex === -1) {
    throw new VaultFrontmatterError('YAML frontmatter is not closed with ---.');
  }
  const rawFrontmatter = lines.slice(1, closeIndex).join('\n');
  if (rawFrontmatter.length > MAX_FRONTMATTER_CHARS) {
    throw new VaultFrontmatterError('YAML frontmatter is too large.');
  }
  let parsed: unknown;
  try {
    parsed = parseYaml(rawFrontmatter, { merge: false });
  } catch {
    throw new VaultFrontmatterError('YAML frontmatter is invalid.');
  }
  if (parsed === null || parsed === undefined) parsed = {};
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new VaultFrontmatterError('YAML frontmatter must be a key/value mapping.');
  }
  const record = parsed as Record<string, unknown>;
  const warnings: string[] = [];
  const unknownKeys = Object.keys(record)
    .filter((key) => !KNOWN_KEYS.has(key))
    .sort();
  const title = scalarText(record.title);
  const author = scalarText(record.author);
  const language = scalarText(record.language) ?? scalarText(record.lang);
  const description = scalarText(record.description);
  let created: number | undefined;
  let updated: number | undefined;
  if (record.created !== undefined && record.created !== null) {
    const parsedCreated = parseDateValue(record.created);
    if (parsedCreated === null) warnings.push('Ignored invalid created date.');
    else created = parsedCreated;
  }
  if (record.updated !== undefined && record.updated !== null) {
    const parsedUpdated = parseDateValue(record.updated);
    if (parsedUpdated === null) warnings.push('Ignored invalid updated date.');
    else updated = parsedUpdated;
  }
  const body = lines.slice(closeIndex + 1).join('\n').replace(/^\n+/, '');
  return {
    body,
    ...(title ? { title } : {}),
    aliases: cleanAliasList(record.aliases),
    tags: cleanTagList(record.tags),
    ...(created !== undefined ? { created } : {}),
    ...(updated !== undefined ? { updated } : {}),
    ...(author ? { author } : {}),
    ...(language ? { language } : {}),
    ...(description ? { description } : {}),
    unknownKeys,
    warnings,
    hasFrontmatter: true,
  };
}

function dateValue(timestamp: number | undefined): string | undefined {
  if (timestamp === undefined || !Number.isFinite(timestamp) || timestamp <= 0) {
    return undefined;
  }
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function arrayBlock(key: string, values: string[]): string[] {
  if (values.length === 0) return [];
  return [`${key}:`, ...values.map((value) => `  - ${JSON.stringify(value)}`)];
}

/**
 * Serializes deterministic YAML frontmatter with a fixed key order. All
 * strings are JSON double-quoted, which is valid YAML, so titles/tags with
 * colons, quotes, `#` or Unicode never change structure.
 */
export function serializeVaultFrontmatter(input: VaultFrontmatterInput): string {
  const lines: string[] = ['---'];
  lines.push(`title: ${JSON.stringify(input.title)}`);
  const aliases = (input.aliases ?? []).filter((item) => item.trim());
  lines.push(...arrayBlock('aliases', aliases));
  const tags = (input.tags ?? []).filter((item) => item.trim());
  lines.push(...arrayBlock('tags', tags));
  const created = dateValue(input.created);
  if (created) lines.push(`created: ${JSON.stringify(created)}`);
  const updated = dateValue(input.updated);
  if (updated) lines.push(`updated: ${JSON.stringify(updated)}`);
  if (input.author?.trim()) lines.push(`author: ${JSON.stringify(input.author.trim())}`);
  if (input.language?.trim()) {
    lines.push(`language: ${JSON.stringify(input.language.trim())}`);
  }
  if (input.description?.trim()) {
    lines.push(`description: ${JSON.stringify(input.description.trim())}`);
  }
  lines.push('---');
  return `${lines.join('\n')}\n`;
}
