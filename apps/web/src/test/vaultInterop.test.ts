import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import type { Document, Figure, StoredChapter } from '../types';
import { parseVaultFrontmatter, serializeVaultFrontmatter } from '../lib/interop/frontmatter';
import {
  allocateVaultPath,
  foldVaultPathKey,
  isSafeVaultExportPath,
  normalizeVaultImportPath,
  relativeVaultPath,
  reserveVaultPath,
  resolveVaultLinkPath,
  sanitizeVaultExportPath,
  sanitizeVaultSegment,
} from '../lib/interop/vaultPaths';
import {
  createMemoryVaultSource,
  createZipVaultSource,
  inspectVaultZip,
  type VaultSkippedFile,
} from '../lib/interop/vaultSource';
import {
  executeVaultImport,
  MAX_VAULT_NOTE_BYTES,
  prepareVaultImport,
  type VaultImportRuntime,
} from '../lib/interop/obsidianImport';
import {
  buildObsidianVault,
  createObsidianVaultZip,
  obsidianVaultToFilePayloads,
} from '../lib/interop/obsidianExport';

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const TINY_PNG = Uint8Array.from(atob(TINY_PNG_B64), (ch) => ch.charCodeAt(0));

function makeDoc(id: string, title: string, overrides: Partial<Document> = {}): Document {
  return {
    id,
    format: 'markdown',
    title,
    author: '',
    fileName: `${id}.md`,
    contentHash: '',
    pageCount: 0,
    coverDataUrl: null,
    description: '',
    tags: [],
    collection: null,
    createdAt: 1000,
    updatedAt: 1000,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 10,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    hasLocalPdf: false,
    ...overrides,
  };
}

interface MemoryRuntime extends VaultImportRuntime {
  docs: Map<string, Document>;
  indexed: string[];
  rebuilds: number;
  failTitles: Set<string>;
  onPut?: (doc: Document) => void;
}

function makeRuntime(initial: Document[], options: Partial<MemoryRuntime> = {}): MemoryRuntime {
  const docs = new Map(initial.map((doc) => [doc.id, { ...doc }]));
  const runtime: MemoryRuntime = {
    docs,
    indexed: [],
    rebuilds: 0,
    failTitles: options.failTitles ?? new Set<string>(),
    onPut: options.onPut,
    async getDocument(id: string) {
      return docs.get(id);
    },
    async putDocumentDetails(document: Document, _chapters: StoredChapter[], _figures: Figure[]) {
      if (runtime.failTitles.has(document.title) || document.title.startsWith('FAIL')) {
        throw new Error('disk full');
      }
      docs.set(document.id, document);
      runtime.onPut?.(document);
    },
    async deleteDocumentCascade(id: string) {
      docs.delete(id);
    },
    async indexDocument(id: string) {
      runtime.indexed.push(id);
    },
    async rebuildKnowledge() {
      runtime.rebuilds += 1;
    },
    async updateRetrieval() {
      return undefined;
    },
  };
  return runtime;
}

const VAULT_FILES: Record<string, Uint8Array | string> = {
  'Projects/Welcome.md': [
    '---',
    'title: "Welcome: Home"',
    'aliases:',
    '  - "Start Here"',
    '  - "Welcome"',
    'tags:',
    '  - "#Project"',
    '  - project',
    '  - research',
    'created: 2025-01-02',
    'updated: 2025-02-03T04:05:06Z',
    'cssclasses:',
    '  - wide',
    '---',
    '# Welcome: Home',
    '',
    'Link [[Existing Note|the existing note]] and [[Missing Note]].',
    '',
    'Inline #inline-tag and #café.',
    '',
    '![[Attachments/pixel.png|A pixel]]',
    '',
    '![Second](../assets/second.png)',
    '',
    '![Remote](https://example.com/image.png)',
  ].join('\n'),
  'Attachments/pixel.png': TINY_PNG,
  'assets/second.png': TINY_PNG,
  'Existing Note.md': '# Existing Note\n\nOld vault copy.',
  'Shared Note.md': '# Shared Note\n\nShared title conflict.',
  'Broken.md': '---\ntitle: [broken\n---\nBody',
  'Duplicate.md': '# Duplicate\n\nFirst duplicate.',
  'Other/Duplicate.md': '# Duplicate\n\nSecond duplicate.',
  'Unclosed.md': '---\ntitle: never closed\nBody',
  'Notes/No frontmatter.md': 'Plain **note** body with [[Projects/Welcome]].',
  '.obsidian/app.json': '{"secret":true}',
  '.trash/old.md': 'trashed',
  '.hidden.md': 'hidden',
  'Thumbs.db': 'junk',
};

const EXISTING_DOCS: Document[] = [
  makeDoc('existing-1', 'Existing Note', {
    content: '# Existing Note\n\nOriginal personal content.',
    fileName: 'existing-note.md',
  }),
  makeDoc('pdf-1', 'Shared Note', {
    format: 'pdf',
    fileName: 'shared.pdf',
    content: undefined,
  }),
];

describe('vault frontmatter', () => {
  it('parses arrays, strings, dates, unknown keys, and malformed YAML fail closed', () => {
    const parsed = parseVaultFrontmatter(
      [
        '---',
        'title: "My: Note"',
        'aliases: Alias One',
        'tags: "#One #two, two three"',
        'created: 2025-01-02T03:04:05Z',
        'updated: not-a-date',
        'author: Ada',
        'lang: en',
        'nested:',
        '  value: 1',
        '---',
        '',
        '# Body',
      ].join('\n'),
    );
    expect(parsed.title).toBe('My: Note');
    expect(parsed.aliases).toEqual(['Alias One']);
    expect(parsed.tags).toEqual(['One', 'two', 'three']);
    expect(parsed.created).toBe(Date.parse('2025-01-02T03:04:05Z'));
    expect(parsed.updated).toBeUndefined();
    expect(parsed.warnings).toContain('Ignored invalid updated date.');
    expect(parsed.unknownKeys).toEqual(['nested']);
    expect(parsed.author).toBe('Ada');
    expect(parsed.language).toBe('en');
    expect(parsed.body).toBe('# Body');

    const noFrontmatter = parseVaultFrontmatter('\uFEFF# Plain\r\nBody');
    expect(noFrontmatter.hasFrontmatter).toBe(false);
    expect(noFrontmatter.body).toBe('# Plain\nBody');
    expect(noFrontmatter.aliases).toEqual([]);

    expect(() => parseVaultFrontmatter('---\ntitle: [broken\n---\nBody')).toThrow(
      /frontmatter is invalid/i,
    );
    expect(() => parseVaultFrontmatter('---\ntitle: unclosed\nBody')).toThrow(
      /not closed/i,
    );
    expect(() => parseVaultFrontmatter('---\n- just\n- a list\n---\nBody')).toThrow(
      /key\/value mapping/i,
    );
  });

  it('serializes deterministic YAML that round-trips titles, aliases and tags', () => {
    const frontmatter = serializeVaultFrontmatter({
      title: 'A "quoted": title #hash',
      aliases: ['One', 'Two: 2'],
      tags: ['project', 'café'],
      created: Date.parse('2025-01-02T03:04:05.000Z'),
      updated: Date.parse('2025-02-03T04:05:06.000Z'),
      author: 'Ada',
      language: 'en',
      description: 'Line one\nLine two',
    });
    expect(frontmatter.startsWith('---\ntitle: ')).toBe(true);
    const parsed = parseVaultFrontmatter(`${frontmatter}\nBody`);
    expect(parsed.title).toBe('A "quoted": title #hash');
    expect(parsed.aliases).toEqual(['One', 'Two: 2']);
    expect(parsed.tags).toEqual(['project', 'café']);
    expect(parsed.created).toBe(Date.parse('2025-01-02T03:04:05.000Z'));
    expect(parsed.updated).toBe(Date.parse('2025-02-03T04:05:06.000Z'));
    expect(parsed.author).toBe('Ada');
    expect(parsed.description).toBe('Line one Line two');
    expect(parsed.body).toBe('Body');
    expect(serializeVaultFrontmatter({ title: 'Same' })).toBe(
      serializeVaultFrontmatter({ title: 'Same' }),
    );
  });
});

describe('vault paths', () => {
  it('rejects traversal, absolute, drive, backslash and control paths', () => {
    expect(normalizeVaultImportPath('Notes/My Note.md')).toBe('Notes/My Note.md');
    expect(normalizeVaultImportPath('笔记/東京.md')).toBe('笔记/東京.md');
    expect(normalizeVaultImportPath('Notes\\x.md')).toBe('Notes/x.md');
    expect(normalizeVaultImportPath('..\\evil.md')).toBeNull();
    for (const bad of [
      '',
      '../evil.md',
      'Notes/../../evil.md',
      '/etc/passwd',
      'C:/Windows/x.md',
      'Notes/\u0000x.md',
      'Notes/line\nbreak.md',
    ]) {
      expect(normalizeVaultImportPath(bad)).toBeNull();
    }
    expect(resolveVaultLinkPath('Projects/Note.md', '../Attachments/img.png')).toEqual({
      ok: true,
      path: 'Attachments/img.png',
    });
    expect(resolveVaultLinkPath('Note.md', '../../outside.png')).toMatchObject({ ok: false });
    expect(resolveVaultLinkPath('Note.md', '/abs.png')).toMatchObject({ ok: false });
    expect(resolveVaultLinkPath('Note.md', 'folder/my%20image.png')).toEqual({
      ok: true,
      path: 'folder/my image.png',
    });
  });

  it('sanitizes cross-platform names and resolves collisions deterministically', () => {
    expect(sanitizeVaultSegment('Bad/Name: "Q"?  ')).toBe('Bad-Name- -Q--');
    expect(sanitizeVaultSegment('CON')).toBe('_CON');
    expect(sanitizeVaultSegment('...')).toBe('Untitled');
    expect(sanitizeVaultSegment('café 笔记.md')).toBe('café 笔记.md');
    expect(sanitizeVaultExportPath('../../etc/passwd')).toBe('etc/passwd');
    expect(sanitizeVaultExportPath('/absolute/folder/Note.md')).toBe('absolute/folder/Note.md');
    expect(isSafeVaultExportPath('Folder/My Note.md')).toBe(true);
    expect(isSafeVaultExportPath('../escape.md')).toBe(false);
    expect(isSafeVaultExportPath('Folder/CON.md')).toBe(false);
    expect(isSafeVaultExportPath('Folder/trailing.md ')).toBe(false);
    expect(isSafeVaultExportPath('Folder/trailing.')).toBe(false);
    const used = new Set<string>();
    const first = reserveVaultPath('Folder/Note.md', used);
    const second = reserveVaultPath('folder/note.md', used);
    const third = reserveVaultPath('Folder/Note.md', used);
    expect(first).toBe('Folder/Note.md');
    expect(second).toBe('folder/note (2).md');
    expect(third).toBe('Folder/Note (3).md');
    expect(foldVaultPathKey('Café/Note.md')).toBe(foldVaultPathKey('cafe/note.md'));
    expect(allocateVaultPath('A.md', new Set([foldVaultPathKey('a.md')]))).toBe('A (2).md');
    expect(relativeVaultPath('Projects/Sub/Note.md', 'Attachments/img.png')).toBe(
      '../../Attachments/img.png',
    );
    expect(relativeVaultPath('Note.md', 'attachments/img.png')).toBe('attachments/img.png');
  });
});

describe('vault ZIP source caps and validation', () => {
  it('reads entries, skips hidden files, and rejects unsafe zip-slip paths', async () => {
    const zip = new JSZip();
    zip.file('Notes/Note.md', '# Note');
    zip.file('Attachments/img.png', TINY_PNG);
    zip.file('.obsidian/app.json', '{}');
    zip.file('.trash/old.md', 'old');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const source = await createZipVaultSource(bytes);
    expect(source.entries.map((entry) => entry.path)).toEqual([
      'Attachments/img.png',
      'Notes/Note.md',
    ]);
    expect(source.skipped.some((entry) => entry.path === '.obsidian/app.json')).toBe(true);
    expect(new TextDecoder().decode(await source.read('Notes/Note.md'))).toBe('# Note');

    const evil = new JSZip();
    evil.file('../evil.md', 'escape');
    const evilBytes = await evil.generateAsync({ type: 'uint8array' });
    await expect(createZipVaultSource(evilBytes)).rejects.toThrow(/unsafe path/i);

    await expect(createZipVaultSource(new Uint8Array([1, 2, 3]))).rejects.toThrow(
      /ZIP/i,
    );
  });

  it('rejects too many entries, encrypted entries and decompression bombs', async () => {
    const zip = new JSZip();
    zip.file('a.md', 'a');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const eocd = bytes.length - 22;
    expect(view.getUint32(eocd, true)).toBe(0x06054b50);
    const tooMany = new Uint8Array(bytes);
    new DataView(tooMany.buffer).setUint16(eocd + 10, 20_001, true);
    expect(() => inspectVaultZip(tooMany)).toThrow(/limited/i);

    const bomb = new Uint8Array(bytes);
    const bombView = new DataView(bomb.buffer);
    // Locate the central directory entry and inflate its uncompressed size.
    const centralOffset = bombView.getUint32(eocd + 16, true);
    bombView.setUint32(centralOffset + 24, 600 * 1024 * 1024, true);
    expect(() => inspectVaultZip(bomb)).toThrow(/expands/i);

    const encrypted = new Uint8Array(bytes);
    const encryptedView = new DataView(encrypted.buffer);
    encryptedView.setUint16(centralOffset + 8, 1, true);
    expect(() => inspectVaultZip(encrypted)).toThrow(/encrypted/i);
  });
});

describe('Obsidian vault import planning', () => {
  const source = createMemoryVaultSource(VAULT_FILES);

  it('prepares notes, frontmatter, attachments, conflicts, skips and errors without writing', async () => {
    const plan = await prepareVaultImport(source, {
      now: 10_000,
      existingDocuments: EXISTING_DOCS,
      sharedNoteTitles: ['Shared Note'],
    });
    expect(plan.notesFound).toBe(6);
    expect(plan.errors.map((item) => item.path).sort()).toEqual(['Broken.md', 'Unclosed.md']);
    expect(plan.skipped.some((item) => item.path === '.obsidian/app.json')).toBe(true);
    expect(plan.skipped.some((item) => item.path === '.trash/old.md')).toBe(true);
    expect(plan.skipped.some((item) => item.path === '.hidden.md')).toBe(true);
    expect(plan.attachmentsFound).toEqual(['Attachments/pixel.png', 'assets/second.png']);

    const welcome = plan.notes.find((note) => note.sourcePath === 'Projects/Welcome.md');
    expect(welcome).toBeTruthy();
    expect(welcome?.title).toBe('Welcome: Home');
    expect(welcome?.aliases).toEqual(['Start Here', 'Welcome']);
    expect(welcome?.tags).toEqual(['Project', 'research']);
    expect(welcome?.createdAt).toBe(Date.parse('2025-01-02'));
    expect(welcome?.updatedAt).toBe(Date.parse('2025-02-03T04:05:06Z'));
    expect(welcome?.unknownFrontmatterKeys).toEqual(['cssclasses']);
    expect(welcome?.warnings.some((item) => item.message.includes('cssclasses'))).toBe(true);
    expect(welcome?.warnings.some((item) => item.message.includes('Remote image'))).toBe(true);
    expect(welcome?.content).toContain('[[Existing Note|the existing note]]');
    expect(welcome?.content).toContain('[[Missing Note]]');
    expect(welcome?.content).toContain('#inline-tag');
    expect(welcome?.content).toContain('![A pixel](data:image/png;base64,');
    expect(welcome?.content).toContain('"Attachments/pixel.png"');
    expect(welcome?.content).toContain('![Second](data:image/png;base64,');
    expect(welcome?.content).toContain('"assets/second.png"');
    expect(welcome?.content).toContain('![Remote](https://example.com/image.png)');
    expect(welcome?.attachmentPaths).toEqual([
      'Attachments/pixel.png',
      'assets/second.png',
    ]);

    // Duplicate titles inside the vault are suffixed deterministically.
    const duplicateTitles = plan.notes
      .filter((note) => note.sourcePath.includes('Duplicate.md'))
      .map((note) => note.title)
      .sort();
    expect(duplicateTitles).toEqual(['Duplicate', 'Duplicate (2)']);

    const conflicts = plan.conflicts;
    expect(conflicts.find((item) => item.path === 'Existing Note.md')).toMatchObject({
      kind: 'personal',
      existingId: 'existing-1',
      existingFormat: 'markdown',
      canOverwrite: true,
    });
    expect(conflicts.find((item) => item.path === 'Shared Note.md')).toMatchObject({
      kind: 'personal',
      existingId: 'pdf-1',
      existingFormat: 'pdf',
      canOverwrite: false,
    });
    // Shared notes are only consulted when no personal document matched; add a pure shared case.
    const sharedOnly = await prepareVaultImport(
      createMemoryVaultSource({ 'Shared Note.md': '# Shared Note\n\nFrom vault.' }),
      { now: 10_000, existingDocuments: [], sharedNoteTitles: ['shared note'] },
    );
    expect(sharedOnly.conflicts[0]).toMatchObject({
      kind: 'shared',
      canOverwrite: false,
    });
  });

  it('skips oversized notes and reports them', async () => {
    const source = createMemoryVaultSource({
      'Huge.md': 'x'.repeat(MAX_VAULT_NOTE_BYTES + 1),
      'Ok.md': '# Ok',
    });
    const plan = await prepareVaultImport(source, {
      now: 1000,
      existingDocuments: [],
    });
    expect(plan.notesFound).toBe(1);
    expect(plan.skipped).toContainEqual({
      path: 'Huge.md',
      reason: 'Markdown file exceeds the 5 MB note limit',
    });
  });

  it('applies skip (default), copy, and explicit overwrite policies with shared protection', async () => {
    const plan = await prepareVaultImport(source, {
      now: 10_000,
      existingDocuments: EXISTING_DOCS,
      sharedNoteTitles: ['Shared Note'],
    });
    const skipRuntime = makeRuntime(EXISTING_DOCS);
    const skipped = await executeVaultImport(plan, { runtime: skipRuntime });
    expect(skipped.notesSkipped).toBe(2);
    expect(skipped.notesImported).toBe(4);
    expect(skipRuntime.docs.get('existing-1')?.content).toContain('Original personal content');
    expect(skipRuntime.indexed).toHaveLength(4);
    expect(skipRuntime.rebuilds).toBe(1);
    const welcomeDoc = [...skipRuntime.docs.values()].find((doc) => doc.title === 'Welcome: Home');
    expect(welcomeDoc?.aliases).toEqual(['Start Here', 'Welcome']);
    expect(welcomeDoc?.tags).toEqual(['Project', 'research']);
    expect(welcomeDoc?.fileName).toBe('Projects/Welcome.md');
    expect(welcomeDoc?.content).toContain('data:image/png;base64,');
    expect(skipped.attachmentsImported).toBe(2);
    expect(skipped.errors.map((item) => item.path).sort()).toEqual(['Broken.md', 'Unclosed.md']);

    const copyRuntime = makeRuntime(EXISTING_DOCS);
    const copied = await executeVaultImport(plan, { policy: 'copy', runtime: copyRuntime });
    expect(copied.notesCopied).toBe(2);
    expect(copied.notesSkipped).toBe(0);
    const copiedTitles = [...copyRuntime.docs.values()].map((doc) => doc.title);
    expect(copiedTitles).toContain('Existing Note (2)');
    expect(copiedTitles).toContain('Shared Note (2)');
    const copyFileName = [...copyRuntime.docs.values()].find((doc) => doc.title === 'Existing Note (2)')?.fileName;
    expect(copyFileName).toBe('Existing Note.md');
    expect(copyRuntime.docs.get('existing-1')?.content).toContain('Original personal content');

    const overwriteRuntime = makeRuntime(EXISTING_DOCS);
    const overwritten = await executeVaultImport(plan, {
      policy: 'overwrite',
      runtime: overwriteRuntime,
    });
    expect(overwritten.notesOverwritten).toBe(1);
    expect(overwritten.notesCopied).toBe(1);
    expect(overwritten.warnings.some((item) => item.message.includes('non-Markdown'))).toBe(true);
    expect(overwriteRuntime.docs.get('existing-1')?.content).toContain('Old vault copy');
    expect(overwriteRuntime.docs.get('pdf-1')?.title).toBe('Shared Note');
    const sharedCopy = [...overwriteRuntime.docs.values()].find((doc) => doc.title === 'Shared Note (2)');
    expect(sharedCopy).toBeTruthy();
  });

  it('never overwrites a title colliding with a shared note even with overwrite selected', async () => {
    const plan = await prepareVaultImport(
      createMemoryVaultSource({ 'Shared Note.md': '# Shared Note\n\nVault body.' }),
      { now: 1000, existingDocuments: [], sharedNoteTitles: ['Shared Note'] },
    );
    const runtime = makeRuntime([]);
    const summary = await executeVaultImport(plan, { policy: 'overwrite', runtime });
    expect(summary.notesOverwritten).toBe(0);
    expect(summary.notesCopied).toBe(1);
    expect([...runtime.docs.values()][0].title).toBe('Shared Note (2)');
  });

  it('leaves no partial record on per-note write failure and continues', async () => {
    const plan = await prepareVaultImport(
      createMemoryVaultSource({
        'Good.md': '# Good\n\nBody.',
        'FAIL.md': '# FAIL note\n\nBody.',
        'Also Good.md': '# Also Good\n\nBody.',
      }),
      { now: 1000, existingDocuments: [] },
    );
    const runtime = makeRuntime([]);
    const summary = await executeVaultImport(plan, { runtime });
    expect(summary.notesImported).toBe(2);
    expect(summary.errors).toHaveLength(1);
    expect(summary.errors[0].path).toBe('FAIL.md');
    expect(summary.errors[0].message).toContain('disk full');
    expect([...runtime.docs.values()].map((doc) => doc.title)).not.toContain('FAIL note');
  });

  it('cancels between notes and leaves already-written notes intact', async () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 12; index += 1) {
      files[`Note ${index}.md`] = `# Note ${index}\n\nBody ${index}.`;
    }
    const plan = await prepareVaultImport(createMemoryVaultSource(files), {
      now: 1000,
      existingDocuments: [],
    });
    const controller = new AbortController();
    const runtime = makeRuntime([]);
    let written = 0;
    runtime.onPut = () => {
      written += 1;
      if (written === 1) controller.abort();
    };
    const summary = await executeVaultImport(plan, {
      runtime,
      signal: controller.signal,
    });
    expect(summary.cancelled).toBe(true);
    expect(summary.notesImported).toBe(1);
    expect(runtime.docs.size).toBe(1);
    expect(runtime.indexed).toHaveLength(1);
  });
});

describe('Obsidian vault export and round-trip', () => {
  const noteWithImage = makeDoc('note-a', 'Alpha Note', {
    content: [
      '# Alpha Note',
      '',
      'Links [[Beta Note]] and [[Missing]]. #inline',
      '',
      `![Pixel](data:image/png;base64,${TINY_PNG_B64} "Attachments/pixel.png")`,
    ].join('\n'),
    aliases: ['First'],
    tags: ['ideas', 'Research'],
    fileName: 'Projects/Alpha Note.md',
    contentHash: 'hash-alpha',
    createdAt: Date.parse('2025-01-02T03:04:05Z'),
    updatedAt: Date.parse('2025-02-03T04:05:06Z'),
  });
  const betaNote = makeDoc('note-b', 'Beta Note', {
    content: '# Beta Note\n\nBeta body.',
    tags: ['ideas'],
    fileName: 'Beta Note.md',
    contentHash: 'hash-beta',
  });
  const secretNote = makeDoc('note-secret', 'Secret Note', {
    content: '# Secret Note\n\nTOP SECRET PRIVATE TEXT.',
    fileName: 'Secret Note.md',
  });
  const pdfDoc = makeDoc('pdf-1', 'Field PDF', {
    format: 'pdf',
    fileName: 'field.pdf',
    content: undefined,
    sizeBytes: 100,
  });

  it('exports selected Markdown notes with frontmatter, attachments, folder paths and exclusions', async () => {
    const vault = await buildObsidianVault({
      selectedDocumentIds: ['note-a', 'pdf-1'],
      documents: [noteWithImage, betaNote, secretNote, pdfDoc],
    });
    expect(vault.summary.noteCount).toBe(1);
    expect(vault.summary.attachmentCount).toBe(1);
    expect(vault.summary.skippedCount).toBe(1);
    expect(vault.summary.skipped[0]).toMatchObject({ title: 'Field PDF', format: 'pdf' });
    expect(vault.summary.warnings.some((item) => item.code === 'unsupported-format')).toBe(true);
    const paths = [...vault.files.keys()];
    expect(paths).toEqual([
      'Attachments/pixel.png',
      'Projects/Alpha Note.md',
    ]);
    expect(paths.every((path) => isSafeVaultExportPath(path))).toBe(true);
    const note = new TextDecoder().decode(vault.files.get('Projects/Alpha Note.md'));
    expect(note).toContain('title: "Alpha Note"');
    expect(note).toContain('aliases:');
    expect(note).toContain('tags:');
    expect(note).toContain('[[Beta Note]]');
    expect(note).toContain('![Pixel](../Attachments/pixel.png)');
    expect(note).not.toContain('TOP SECRET');
    expect(note).not.toContain('note-a');
    expect(note).not.toContain('Beta body');
    for (const [path, bytes] of vault.files) {
      const text = new TextDecoder().decode(bytes);
      expect(text).not.toContain('TOP SECRET PRIVATE TEXT');
      expect(path).not.toContain('Secret');
    }
    const payloads = obsidianVaultToFilePayloads(vault);
    expect(payloads.find((item) => item.path === 'Projects/Alpha Note.md')?.encoding).toBe('utf8');
    expect(payloads.find((item) => item.path === 'Attachments/pixel.png')?.encoding).toBe('base64');
    expect(() =>
      obsidianVaultToFilePayloads({
        files: new Map([['../evil.md', new Uint8Array([1])]]),
        summary: {
          noteCount: 1,
          attachmentCount: 0,
          skippedCount: 0,
          fileCount: 1,
          totalBytes: 1,
          files: [{ path: '../evil.md', kind: 'note', bytes: 1 }],
          skipped: [],
          warnings: [],
        },
      }),
    ).toThrow(/unsafe vault path/i);
  });

  it('sanitizes special characters, unicode, reserved names and absolute/traversal source paths', async () => {
    const docs = [
      makeDoc('n1', 'Bad/Name: "Quote"?', { content: '# One', fileName: '../../evil.md', contentHash: 'x' }),
      makeDoc('n2', 'CON', { content: '# Two', fileName: '/etc/CON.md', contentHash: 'y' }),
      makeDoc('n3', '笔记: 标题', { content: '# Three', fileName: '笔记/图 1.md' }),
      makeDoc('n4', 'Duplicate', { content: '# Four', fileName: 'Notes/Same.md' }),
      makeDoc('n5', 'Duplicate 2', { content: '# Five', fileName: 'notes/same.md' }),
    ];
    const vault = await buildObsidianVault({
      selectedDocumentIds: docs.map((doc) => doc.id),
      documents: docs,
    });
    const paths = [...vault.files.keys()];
    expect(paths).toHaveLength(5);
    for (const path of paths) {
      expect(isSafeVaultExportPath(path)).toBe(true);
      expect(path.startsWith('/')).toBe(false);
      expect(path.split('/')).not.toContain('..');
    }
    expect(paths).toContain('evil.md');
    expect(paths).toContain('etc/_CON.md');
    expect(paths).toContain('笔记/图 1.md');
    expect(paths.some((path) => path.includes(' (2).md'))).toBe(true);
  });

  it('produces deterministic ZIP output and re-imports the vault round-trip', async () => {
    const input = {
      selectedDocumentIds: ['note-a', 'note-b'],
      documents: [noteWithImage, betaNote, secretNote, pdfDoc],
    };
    const first = await buildObsidianVault(input);
    const second = await buildObsidianVault(input);
    expect([...first.files.keys()]).toEqual([...second.files.keys()]);
    for (const [path, bytes] of first.files) {
      expect(Array.from(bytes)).toEqual(Array.from(second.files.get(path) ?? new Uint8Array()));
    }
    const zipOne = await createObsidianVaultZip(first);
    const zipTwo = await createObsidianVaultZip(second);
    expect(Array.from(zipOne)).toEqual(Array.from(zipTwo));

    // Re-import the exported ZIP into an empty library.
    const source = await createZipVaultSource(zipOne);
    const plan = await prepareVaultImport(source, { now: 20_000, existingDocuments: [] });
    expect(plan.notesFound).toBe(2);
    expect(plan.errors).toEqual([]);
    const runtime = makeRuntime([]);
    const summary = await executeVaultImport(plan, { runtime });
    expect(summary.notesImported).toBe(2);
    expect(summary.attachmentsImported).toBe(1);
    const reimported = [...runtime.docs.values()];
    const alpha = reimported.find((doc) => doc.title === 'Alpha Note');
    const beta = reimported.find((doc) => doc.title === 'Beta Note');
    expect(alpha).toBeTruthy();
    expect(beta).toBeTruthy();
    expect(alpha?.aliases).toEqual(['First']);
    expect(alpha?.tags).toEqual(['ideas', 'Research']);
    expect(alpha?.fileName).toBe('Projects/Alpha Note.md');
    expect(alpha?.content).toContain('[[Beta Note]]');
    expect(alpha?.content).toContain('[[Missing]]');
    expect(alpha?.content).toContain('data:image/png;base64,');
    expect(alpha?.content).toContain('"Attachments/pixel.png"');
    expect(beta?.fileName).toBe('Beta Note.md');
    expect(beta?.content).toContain('# Beta Note');
  });

  it('throws on empty selection and exports non-Markdown selections only as skipped warnings', async () => {
    await expect(
      buildObsidianVault({ selectedDocumentIds: [], documents: [betaNote] }),
    ).rejects.toThrow(/Select at least one/i);
    const vault = await buildObsidianVault({
      selectedDocumentIds: ['pdf-1'],
      documents: [pdfDoc],
    }).catch((error) => error);
    expect(vault).toBeInstanceOf(Error);
    expect(String(vault)).toMatch(/Select at least one/i);
    const mixed = await buildObsidianVault({
      selectedDocumentIds: ['note-b', 'pdf-1'],
      documents: [betaNote, pdfDoc],
    });
    expect(mixed.summary.noteCount).toBe(1);
    expect(mixed.summary.skippedCount).toBe(1);
  });
});

describe('memory vault source skipped reporting', () => {
  it('reports hidden files as skipped', () => {
    const source = createMemoryVaultSource({
      'Visible.md': '# Visible',
      '.config/hidden.json': '{}',
    });
    const skipped: VaultSkippedFile[] = source.skipped;
    expect(skipped).toContainEqual({
      path: '.config/hidden.json',
      reason: 'Ignored hidden/configuration file',
    });
  });
});
