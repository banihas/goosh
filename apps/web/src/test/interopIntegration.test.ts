// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  listDocuments,
  putDocumentDetails,
  resetGooshDb,
} from '../lib/storage';
import { resetSearchIndexForTests, searchLibrary } from '../lib/search/api';
import {
  clearKnowledgeForTests,
  getBacklinks,
  listTags,
  rebuildGraph,
} from '../lib/knowledge';
import { deriveNoteChapters } from '../lib/notes';
import { createMemoryVaultSource, createZipVaultSource } from '../lib/interop/vaultSource';
import {
  executeVaultImport,
  prepareVaultImport,
} from '../lib/interop/obsidianImport';
import {
  buildObsidianVault,
  createObsidianVaultZip,
} from '../lib/interop/obsidianExport';
import { createNoteDocument } from '../lib/notes';

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const TINY_PNG = Uint8Array.from(atob(TINY_PNG_B64), (ch) => ch.charCodeAt(0));

beforeEach(async () => {
  await clearKnowledgeForTests();
  await resetGooshDb();
  resetSearchIndexForTests();
});

describe('vault import through the normal document pipeline', () => {
  it('indexes imported notes for search, tags, wikilinks and backlinks', async () => {
    const existing = createNoteDocument({
      title: 'Existing Note',
      content: '# Existing Note\n\nKeep me.',
      fileName: 'existing.md',
      now: 1000,
    });
    await putDocumentDetails(
      existing,
      deriveNoteChapters(existing.id, existing.content ?? '', existing.title),
      [],
    );
    const source = createMemoryVaultSource({
      'Projects/Welcome.md': [
        '---',
        'title: Welcome Home',
        'aliases: [Start]',
        'tags: [project]',
        '---',
        '# Welcome Home',
        '',
        'A unique searchable falcon phrase links [[Second Brain|Brain]] and #inline-tag.',
        '',
        '![[Attachments/pixel.png]]',
      ].join('\n'),
      'Second Brain.md': '# Second Brain\n\nTarget note body.',
      'Existing Note.md': '# Existing Note\n\nVault duplicate.',
      'Attachments/pixel.png': TINY_PNG,
    });
    const existingDocs = await listDocuments();
    const plan = await prepareVaultImport(source, {
      now: 2000,
      existingDocuments: existingDocs,
    });
    expect(plan.conflicts).toHaveLength(1);
    const summary = await executeVaultImport(plan, { policy: 'skip' });
    expect(summary.notesImported).toBe(2);
    expect(summary.notesSkipped).toBe(1);
    expect(summary.attachmentsImported).toBe(1);
    expect(summary.errors).toEqual([]);

    const docs = await listDocuments();
    const welcome = docs.find((doc) => doc.title === 'Welcome Home');
    const second = docs.find((doc) => doc.title === 'Second Brain');
    expect(welcome).toBeTruthy();
    expect(second).toBeTruthy();
    expect(welcome?.aliases).toEqual(['Start']);
    expect(welcome?.tags).toContain('project');
    expect(welcome?.fileName).toBe('Projects/Welcome.md');
    expect(welcome?.content).toContain('data:image/png;base64,');
    expect(docs.find((doc) => doc.id === existing.id)?.content).toContain('Keep me.');

    const search = await searchLibrary('unique searchable falcon');
    expect(search.items.some((item) => item.documentId === welcome?.id)).toBe(true);
    const searchSecond = await searchLibrary('Target note body');
    expect(searchSecond.items.some((item) => item.documentId === second?.id)).toBe(true);

    const tags = await listTags();
    const tagNames = tags.map((tag) => tag.name.toLowerCase());
    expect(tagNames).toContain('project');
    expect(tagNames).toContain('inline-tag');

    const backlinks = await getBacklinks(second!?.id ?? '');
    expect(backlinks.some((link) => link.fromDocumentId === welcome?.id)).toBe(true);
  });

  it('exports selected notes, then re-imports the ZIP into an empty library', async () => {
    const source = createMemoryVaultSource({
      'Projects/Welcome.md': [
        '---',
        'title: Welcome Home',
        'aliases: [Start]',
        'tags: [project, research]',
        '---',
        '# Welcome Home',
        '',
        'Links [[Second Brain]] and #inline-tag.',
        '',
        '![[Attachments/pixel.png]]',
      ].join('\n'),
      'Second Brain.md': '# Second Brain\n\nRound-trip body.',
      'Attachments/pixel.png': TINY_PNG,
    });
    const firstPlan = await prepareVaultImport(source, {
      now: 2000,
      existingDocuments: [],
    });
    const firstSummary = await executeVaultImport(firstPlan, { policy: 'skip' });
    expect(firstSummary.notesImported).toBe(2);
    const imported = await listDocuments();
    const ids = imported.map((doc) => doc.id);
    const vault = await buildObsidianVault({
      selectedDocumentIds: ids,
      documents: imported,
    });
    expect(vault.summary.noteCount).toBe(2);
    expect(vault.summary.attachmentCount).toBe(1);
    expect([...vault.files.keys()].sort()).toEqual([
      'Attachments/pixel.png',
      'Projects/Welcome.md',
      'Second Brain.md',
    ]);
    const zip = await createObsidianVaultZip(vault);

    await clearKnowledgeForTests();
    await resetGooshDb();
    resetSearchIndexForTests();

    const zipSource = await createZipVaultSource(zip);
    const secondPlan = await prepareVaultImport(zipSource, {
      now: 3000,
      existingDocuments: [],
    });
    expect(secondPlan.errors).toEqual([]);
    const secondSummary = await executeVaultImport(secondPlan, { policy: 'skip' });
    expect(secondSummary.notesImported).toBe(2);
    expect(secondSummary.attachmentsImported).toBe(1);
    const roundTripped = await listDocuments();
    const welcome = roundTripped.find((doc) => doc.title === 'Welcome Home');
    const second = roundTripped.find((doc) => doc.title === 'Second Brain');
    expect(welcome).toBeTruthy();
    expect(second).toBeTruthy();
    expect(welcome?.aliases).toEqual(['Start']);
    expect(welcome?.tags).toEqual(['project', 'research']);
    expect(welcome?.fileName).toBe('Projects/Welcome.md');
    expect(welcome?.content).toContain('[[Second Brain]]');
    expect(welcome?.content).toContain('#inline-tag');
    expect(welcome?.content).toContain('data:image/png;base64,');
    expect(welcome?.content).toContain('"Attachments/pixel.png"');

    await rebuildGraph();
    const backlinks = await getBacklinks(second!?.id ?? '');
    expect(backlinks.some((link) => link.fromDocumentId === welcome?.id)).toBe(true);
    const search = await searchLibrary('Round-trip body');
    expect(search.items.some((item) => item.documentId === second?.id)).toBe(true);
  });
});
