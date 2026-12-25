// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Document, StoredChapter, UnlinkedMention } from '../types';
import {
  DB_NAME,
  getChapters,
  getDocument,
  openGooshDb,
  putDocumentDetails,
  resetGooshDb,
} from '../lib/storage';
import { useAppStore } from '../state/store';
import { deriveNoteChapterLayout } from '../lib/notes';
import {
  MAX_ENTITIES_PER_DOCUMENT,
  MAX_ENTITY_EVIDENCE,
  MAX_RELATION_EVIDENCE,
  MAX_RELATIONS_PER_DOCUMENT,
  buildDocumentNameIndex,
  buildWikilinkCompletions,
  clearKnowledgeForTests,
  createKnowledgeService,
  createMemoryKnowledgeStorage,
  deriveDocumentSnapshot,
  deriveKnowledgeState,
  effectiveDocumentTags,
  extractInlineTags,
  findUnlinkedMentions,
  flushKnowledgeUpdates,
  getBacklinks,
  getDefaultKnowledgeService,
  getEntity,
  getLinks,
  getNeighborhood,
  getRelations,
  getUnlinkedMentions,
  graphStatus,
  isValidKnowledgeState,
  listTags,
  parseWikilinks,
  rebuildGraph,
  replaceMentionWithWikilink,
  resolveWikilink,
  resolveWikilinkAnchorInMarkdown,
  rewriteWikilinksForRename,
  searchEntities,
  updateDocumentKnowledge,
  webKnowledgeStorage,
  KNOWLEDGE_GRAPH_VERSION,
} from '../lib/knowledge';
import { resetSearchIndexForTests, rebuildIndex, searchLibrary } from '../lib/search/api';
import { exportBackupJson } from '../lib/backup';

function makePdf(id = 'pdf-1', overrides: Partial<Document> = {}): Document {
  return {
    id,
    format: 'pdf',
    title: 'Source PDF',
    author: 'Ada Reader',
    fileName: 'source.pdf',
    contentHash: 'hash-source',
    pageCount: 4,
    coverDataUrl: null,
    description: '',
    tags: [],
    collection: null,
    createdAt: 1000,
    updatedAt: 1000,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 100,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    hasLocalPdf: true,
    ...overrides,
  };
}

const PDF_CHAPTERS: StoredChapter[] = [
  {
    id: 'pdf-1-c0',
    documentId: 'pdf-1',
    title: 'Chapter One',
    orderIndex: 0,
    startPage: 3,
    paragraphs: [
      {
        id: 'pdf-1-p0',
        documentId: 'pdf-1',
        chapterId: 'pdf-1-c0',
        orderIndex: 0,
        kind: 'body',
        text: 'Quoted passage continues here with enough words.',
        sourcePage: 3,
      },
    ],
  },
];

beforeEach(async () => {
  await clearKnowledgeForTests();
  await resetGooshDb();
  resetSearchIndexForTests();
  useAppStore.setState({
    documents: [],
    details: null,
    toasts: [],
    settings: { ...useAppStore.getState().settings },
  });
});

describe('wikilink parsing and resolution', () => {
  it('parses plain, labelled, heading and block links while skipping code', () => {
    const markdown = [
      '# Links',
      '',
      '[[Target]] [[Target|Alias Label]] [[Café Notes#Details]] [[Target#^block-1]]',
      '',
      'Inline code `[[Ignored]]` stays ignored.',
      '',
      '```md',
      '[[Inside Fence]]',
      '```',
      '',
      'Unicode [[東京 ノート|東京]] works.',
    ].join('\n');
    const links = parseWikilinks(markdown);
    expect(links.map((link) => link.target)).toEqual([
      'Target',
      'Target',
      'Café Notes',
      'Target',
      '東京 ノート',
    ]);
    expect(links[0].label).toBeUndefined();
    expect(links[0].heading).toBeUndefined();
    expect(links[0].blockId).toBeUndefined();
    expect(links[1].label).toBe('Alias Label');
    expect(links[2].heading).toBe('Details');
    expect(links[2].blockId).toBeUndefined();
    expect(links[3].blockId).toBe('block-1');
    expect(links[4].label).toBe('東京');
    expect(links.every((link) => !link.raw.includes('Ignored') && !link.raw.includes('Inside Fence'))).toBe(true);
  });

  it('resolves titles and aliases case/diacritic-folded with deterministic ambiguity', () => {
    const docs = [
      { id: 'doc-b', title: 'Target', aliases: ['Alias Target'], createdAt: 20 },
      { id: 'doc-a', title: 'Café Notes', aliases: [], createdAt: 10 },
      { id: 'doc-c', title: 'target', aliases: [], createdAt: 30 },
    ];
    const index = buildDocumentNameIndex(docs);
    const plain = resolveWikilink({ target: 'Target' }, index);
    expect(plain).toMatchObject({
      status: 'ambiguous',
      ambiguous: true,
      documentId: 'doc-b',
      targetKey: 'target',
    });
    expect(plain.candidates).toEqual(['doc-b', 'doc-c']);
    expect(resolveWikilink({ target: 'ALIAS target', heading: 'Heading' }, index)).toMatchObject({
      status: 'resolved',
      documentId: 'doc-b',
      heading: 'Heading',
    });
    expect(resolveWikilink({ target: 'CAFE notes' }, index)).toMatchObject({
      status: 'resolved',
      documentId: 'doc-a',
    });
    expect(resolveWikilink({ target: 'Missing Page' }, index)).toMatchObject({
      status: 'unresolved',
      ambiguous: false,
    });
    expect(resolveWikilink({ target: 'Missing Page' }, index).documentId).toBeUndefined();
  });

  it('rewrites inbound wikilinks on rename preserving labels, anchors and code', () => {
    const markdown = [
      'See [[Old Title]], [[Old Title|Custom Label]], [[Old Title#Heading]], [[Old Title#^block-2]].',
      'Inline `[[Old Title]]` and',
      '```md',
      '[[Old Title]]',
      '```',
      'Also [[Old Title#Heading|Labelled Heading]].',
    ].join('\n');
    const result = rewriteWikilinksForRename(markdown, 'old title', 'New Title');
    expect(result.changed).toBe(5);
    expect(result.content).toContain('[[New Title]]');
    expect(result.content).toContain('[[New Title|Custom Label]]');
    expect(result.content).toContain('[[New Title#Heading]]');
    expect(result.content).toContain('[[New Title#^block-2]]');
    expect(result.content).toContain('[[New Title#Heading|Labelled Heading]]');
    expect(result.content).toContain('Inline `[[Old Title]]`');
    expect(result.content).toContain('```md\n[[Old Title]]\n```');
    const unicode = rewriteWikilinksForRename('[[Café Note]] [[Café Note|Café]]', 'Café Note', 'Café Renommée');
    expect(unicode.content).toBe('[[Café Renommée]] [[Café Renommée|Café]]');
    expect(unicode.changed).toBe(2);
  });

  it('provides keyboard-friendly wikilink completions for docs, aliases and headings', () => {
    const docs = [
      makePdf('pdf-1', { title: 'Reading Guide', format: 'pdf' }),
      {
        ...makePdf('note-1', { title: 'Target Note', aliases: ['Alias Target'], format: 'markdown' }),
        content: '# Target Note\n\n## Details\n\n## Other Section',
      },
      {
        ...makePdf('note-2', { title: 'Machine Learning', format: 'markdown' }),
        content: '# Machine Learning\n\n## Models',
      },
    ];
    const plain = buildWikilinkCompletions(docs, 'See [[Tar');
    expect(plain[0]).toMatchObject({ insertText: 'Target Note', kind: 'document' });
    expect(plain.some((item) => item.insertText === 'Target Note')).toBe(true);
    const alias = buildWikilinkCompletions(docs, 'See [[Ali');
    expect(alias[0]).toMatchObject({ insertText: 'Alias Target', kind: 'alias', detail: 'alias of Target Note' });
    const headings = buildWikilinkCompletions(docs, 'See [[Target Note#');
    expect(headings.map((item) => item.insertText)).toEqual(
      expect.arrayContaining(['Target Note#Details', 'Target Note#Other Section']),
    );
    const filteredHeadings = buildWikilinkCompletions(docs, 'See [[Target Note#Det');
    expect(filteredHeadings[0]).toMatchObject({
      insertText: 'Target Note#Details',
      label: 'Details',
      kind: 'heading',
    });
    expect(buildWikilinkCompletions(docs, 'plain text [[closed]] [[again'))
      .toEqual(expect.any(Array));
    expect(buildWikilinkCompletions(docs, 'no link here')).toEqual([]);
  });

  it('resolves heading and block anchors inside Markdown', () => {
    const markdown = '# Intro\n\n## Details\n\nBlock text. ^block-b';
    expect(resolveWikilinkAnchorInMarkdown(markdown, { heading: 'Details' }, 'n1')).toEqual({
      heading: 'Details',
      found: true,
    });
    expect(resolveWikilinkAnchorInMarkdown(markdown, { heading: 'Missing' }, 'n1').found).toBe(false);
    expect(resolveWikilinkAnchorInMarkdown(markdown, { blockId: 'block-b' }, 'n1').found).toBe(true);
    expect(resolveWikilinkAnchorInMarkdown(markdown, { blockId: 'nope' }, 'n1').found).toBe(false);
  });
});

describe('stable note block anchors', () => {
  it('keeps generated block IDs stable when other blocks are inserted, edited or deleted', () => {
    const docId = 'doc-1';
    const original = [
      '# Section',
      '',
      'Alpha paragraph.',
      '',
      'Beta paragraph with **bold**.',
      '',
      'Explicit block. ^stable',
      '',
      'Gamma paragraph.',
    ].join('\n');
    const before = deriveNoteChapterLayout(docId, original, 'Section');
    const readIds = (layout: ReturnType<typeof deriveNoteChapterLayout>) =>
      Object.fromEntries(layout.blocks.map((block) => [block.text, block.blockId]));
    const idsBefore = readIds(before);
    expect(idsBefore['Explicit block.']).toBe('stable');
    expect(before.chapters[0].paragraphs.find((p) => p.blockId === 'stable')?.id).toBe(
      `${docId}:stable`,
    );

    const inserted = [
      '# Section',
      '',
      'Inserted first paragraph.',
      '',
      'Alpha paragraph.',
      '',
      'Beta paragraph with **bold**.',
      '',
      'Explicit block. ^stable',
      '',
      'Gamma paragraph.',
    ].join('\n');
    const idsInserted = readIds(deriveNoteChapterLayout(docId, inserted, 'Section'));
    expect(idsInserted['Alpha paragraph.']).toBe(idsBefore['Alpha paragraph.']);
    expect(idsInserted['Beta paragraph with **bold**.']).toBe(
      idsBefore['Beta paragraph with **bold**.'],
    );
    expect(idsInserted['Explicit block.']).toBe('stable');
    expect(idsInserted['Gamma paragraph.']).toBe(idsBefore['Gamma paragraph.']);

    const edited = inserted
      .replace('Alpha paragraph.', 'Alpha paragraph edited.')
      .replace('\n\nGamma paragraph.', '');
    const idsEdited = readIds(deriveNoteChapterLayout(docId, edited, 'Section'));
    expect(idsEdited['Alpha paragraph edited.']).not.toBe(idsBefore['Alpha paragraph.']);
    expect(idsEdited['Beta paragraph with **bold**.']).toBe(
      idsBefore['Beta paragraph with **bold**.'],
    );
    expect(idsEdited['Explicit block.']).toBe('stable');
  });

  it('deduplicates identical block texts deterministically', () => {
    const layout = deriveNoteChapterLayout('doc-2', 'Same text.\n\nSame text.', 'Note');
    const ids = layout.blocks.map((block) => block.blockId);
    expect(new Set(ids).size).toBe(2);
    const reopened = deriveNoteChapterLayout('doc-2', 'Same text.\n\nSame text.', 'Note');
    expect(reopened.blocks.map((block) => block.blockId)).toEqual(ids);
  });
});

describe('inline tags and unlinked mentions', () => {
  it('parses inline tags while ignoring headings, code, URLs, escapes and punctuation', () => {
    const markdown = [
      '# Heading is not a tag',
      '',
      'Inline #research and #café and #nested/tag.',
      'Escaped \\#escaped and mid-word foo#bar and C# stay ignored.',
      'Inline code `#code-tag` and https://example.com/#fragment.',
      '',
      '```md',
      '#fenced-tag',
      '#another',
      '```',
      '',
      'Punctuation-only ### and #--- and #_ and #trailing-/ do not count.',
      '#trailing-/ should become trailing.',
    ].join('\n');
    const tags = extractInlineTags(markdown);
    expect([...new Set(tags.map((tag) => tag.tag))]).toEqual([
      'research',
      'café',
      'nested/tag',
      'trailing',
    ]);
    const document = {
      format: 'markdown' as const,
      tags: ['Research', 'ideas'],
      content: markdown,
    };
    expect(effectiveDocumentTags(document)).toEqual([
      'Research',
      'ideas',
      'café',
      'nested/tag',
      'trailing',
    ]);
    expect(effectiveDocumentTags({ format: 'text', tags: ['plain'], content: '#ignored' })).toEqual([
      'plain',
    ]);
  });

  it('finds unlinked mentions in notes but skips code, wikilinks, URLs and self', () => {
    const target = {
      ...makePdf('target', { title: 'Research Note', aliases: ['Field Study'], format: 'markdown' }),
    };
    const self = {
      ...target,
      content: 'Research Note talks about itself in the target document.',
    };
    const source = {
      ...makePdf('source', { title: 'Source Note', format: 'markdown', createdAt: 2000 }),
      content: [
        'The research note explains the field study.',
        'Already linked [[Research Note]] and `Research Note` in code.',
        '```',
        'Research Note in fence',
        '```',
        'https://example.com/Research-Note stays ignored.',
      ].join('\n'),
    };
    const mentions = findUnlinkedMentions(
      { id: 'target', title: target.title, aliases: target.aliases },
      [self, source],
    );
    expect(mentions.map((mention) => mention.matchedText)).toEqual([
      'research note',
      'field study',
    ]);
    expect(mentions.every((mention) => mention.documentId === 'source')).toBe(true);
    expect(mentions[0].contextSnippet).toContain('research note');
    expect(mentions[0].targetDocumentId).toBe('target');

    const linked = replaceMentionWithWikilink(
      source.content,
      mentions[0] as UnlinkedMention,
      'Research Note',
    );
    expect(linked.changed).toBe(true);
    expect(linked.content).toContain('The [[Research Note|research note]] explains');
    expect(replaceMentionWithWikilink(linked.content, mentions[0], 'Research Note').changed).toBe(
      false,
    );
    const exact = replaceMentionWithWikilink('Research Note is here.', {
      start: 0,
      end: 'Research Note'.length,
      matchedText: 'Research Note',
    }, 'Research Note');
    expect(exact.content).toBe('[[Research Note]] is here.');
  });
});

describe('links, backlinks, rename and extracts through the store', () => {
  it('creates note links, resolves anchors, lists backlinks and rewrites on rename', async () => {
    const store = useAppStore.getState();
    const targetId = await store.createNote({
      title: 'Target Note',
      content: '# Target Note\n\n## Details\n\nDetails body. ^block-b\n\n```md\n[[Target Note]]\n```',
    });
    const sourceContent = [
      'See [[Target Note]] and [[Target Note|Alias Label]].',
      'Anchored [[Target Note#Details]] and [[Target Note#^block-b]].',
      'Missing [[Missing Page|Missing Label]].',
      'Code stays: `[[Target Note]]`',
      '```md',
      '[[Target Note]]',
      '```',
    ].join('\n');
    const sourceId = await store.createNote({
      title: 'Source Note',
      content: sourceContent,
    });

    const links = await getLinks(sourceId);
    expect(links).toHaveLength(5);
    expect(links.filter((link) => link.kind === 'wikilink')).toHaveLength(5);
    const targets = links.filter((link) => link.targetDocumentId === targetId);
    expect(targets).toHaveLength(4);
    expect(links.find((link) => !link.targetDocumentId)?.targetTitle).toBe('Missing Page');
    expect(links.find((link) => link.label === 'Alias Label')?.targetDocumentId).toBe(targetId);
    expect(links.find((link) => link.targetHeading === 'Details')?.targetDocumentId).toBe(targetId);
    expect(links.find((link) => link.targetBlockId === 'block-b')?.targetDocumentId).toBe(targetId);
    expect(links.every((link) => (link.contextSnippet ?? '').length > 0)).toBe(true);

    const backlinks = await getBacklinks(targetId);
    expect(backlinks).toHaveLength(4);
    expect(backlinks.every((link) => link.fromDocumentId === sourceId)).toBe(true);
    expect(backlinks[0].contextSnippet).toContain('Target Note');

    const status = await graphStatus();
    expect(status.state).toBe('ready');
    expect(status.links).toBeGreaterThanOrEqual(5);
    expect(status.entities).toBeGreaterThan(0);
    expect(status.relations).toBeGreaterThan(0);

    // Rename the target: inbound links rewrite, labels/anchors and code stay intact.
    await store.saveNote(targetId, { title: 'Renamed Note' });
    await flushKnowledgeUpdates();
    const sourceAfter = await getDocument(sourceId);
    expect(sourceAfter?.content).toContain('[[Renamed Note]]');
    expect(sourceAfter?.content).toContain('[[Renamed Note|Alias Label]]');
    expect(sourceAfter?.content).toContain('[[Renamed Note#Details]]');
    expect(sourceAfter?.content).toContain('[[Renamed Note#^block-b]]');
    expect(sourceAfter?.content).toContain('[[Missing Page|Missing Label]]');
    expect(sourceAfter?.content).toContain('Code stays: `[[Target Note]]`');
    expect(sourceAfter?.content).toContain('```md\n[[Target Note]]\n```');
    const linksAfter = await getLinks(sourceId);
    expect(linksAfter.filter((link) => link.targetDocumentId === targetId)).toHaveLength(4);
    expect(linksAfter.find((link) => link.label === 'Alias Label')?.targetTitle).toBe('Renamed Note');

    // Edit metadata title rename without editing content also rewrites inbound links.
    await store.updateDocumentMetadata(targetId, { title: 'Metadata Renamed' });
    const sourceAfterMeta = await getDocument(sourceId);
    expect(sourceAfterMeta?.content).toContain('[[Metadata Renamed|Alias Label]]');
    expect(sourceAfterMeta?.content).toContain('[[Metadata Renamed#Details]]');
    expect(sourceAfterMeta?.content).toContain('[[Metadata Renamed#^block-b]]');
    const backlinksAfter = await getBacklinks(targetId);
    expect(backlinksAfter).toHaveLength(4);
    expect(backlinksAfter.every((link) => link.targetTitle === 'Metadata Renamed')).toBe(true);
  });

  it('marks ambiguous duplicate titles and resolves create-on-link/unlink on delete', async () => {
    const store = useAppStore.getState();
    const first = await store.createNote({ title: 'Dup', content: '# Dup\n\nFirst.' });
    const second = await store.createNote({ title: 'Dup', content: '# Dup\n\nSecond.' });
    const sourceId = await store.createNote({ title: 'Source', content: 'Link to [[Dup]].' });
    let links = await getLinks(sourceId);
    expect(links[0].ambiguous).toBe(true);
    const duplicateOrder = useAppStore
      .getState()
      .documents.filter((doc) => doc.id === first || doc.id === second)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    expect(links[0].targetDocumentId).toBe(duplicateOrder[0].id);
    expect(await getDocument(first)).toBeTruthy();
    expect(await getDocument(second)).toBeTruthy();

    const missingId = await store.createNote({
      title: 'Linker',
      content: 'Future link [[Brand New Note]].',
    });
    let linkerLinks = await getLinks(missingId);
    expect(linkerLinks[0].targetDocumentId).toBeUndefined();
    const createdId = await store.createNote({ title: 'Brand New Note', content: '# Brand New Note' });
    linkerLinks = await getLinks(missingId);
    expect(linkerLinks[0].targetDocumentId).toBe(createdId);
    expect((await getBacklinks(createdId)).map((link) => link.fromDocumentId)).toEqual([missingId]);

    await store.deleteDocument(createdId);
    linkerLinks = await getLinks(missingId);
    expect(linkerLinks[0].targetDocumentId).toBeUndefined();
    expect(await getBacklinks(createdId)).toEqual([]);
    await store.undoDelete();
    linkerLinks = await getLinks(missingId);
    expect(linkerLinks[0].targetDocumentId).toBe(createdId);
    expect((await getBacklinks(createdId)).length).toBe(1);
    void links;
  });

  it('derives bidirectional passage extracts and unlinked mention link actions', async () => {
    await putDocumentDetails(makePdf(), PDF_CHAPTERS, []);
    const store = useAppStore.getState();
    const mentionSourceId = await store.createNote({
      title: 'Mention Source',
      content: 'This note mentions Source PDF without a link.',
    });
    const mentions = await getUnlinkedMentions('pdf-1');
    const mention = mentions.find((item) => item.documentId === mentionSourceId);
    expect(mention).toBeDefined();
    const mentionContent = replaceMentionWithWikilink(
      (await getDocument(mentionSourceId))!.content ?? '',
      mention!,
      'Source PDF',
    );
    await store.saveNote(mentionSourceId, { content: mentionContent.content });
    await flushKnowledgeUpdates();
    expect(
      (await getLinks(mentionSourceId)).some(
        (link) => link.targetDocumentId === 'pdf-1' && link.kind === 'wikilink',
      ),
    ).toBe(true);

    const noteId = await store.createNote({
      title: 'Quoting Note',
      content: 'Quoting Note body.',
    });
    const citation = await store.sendHighlightToNote({
      documentId: 'pdf-1',
      highlight: {
        id: 'hl-1',
        documentId: 'pdf-1',
        chapterId: 'pdf-1-c0',
        paragraphId: 'pdf-1-p0',
        start: 0,
        end: 15,
        text: 'Quoted passage',
        color: 'amber',
        note: '',
        createdAt: 2000,
        updatedAt: 2000,
      },
      targetNoteId: noteId,
    });
    expect(citation).toBe(noteId);
    await flushKnowledgeUpdates();
    const backlinks = await getBacklinks('pdf-1');
    const extract = backlinks.find((link) => link.kind === 'extract');
    expect(extract).toMatchObject({
      fromDocumentId: noteId,
      targetDocumentId: 'pdf-1',
      targetChapterId: 'pdf-1-c0',
      targetParagraphId: 'pdf-1-p0',
      kind: 'extract',
    });
    expect(extract?.contextSnippet).toContain('Quoted passage');
    expect(extract?.targetTitle).toBe('Source PDF');
    const noteLinks = await getLinks(noteId);
    expect(noteLinks.some((link) => link.kind === 'extract')).toBe(true);

    await store.deleteDocument('pdf-1');
    expect(await getBacklinks('pdf-1')).toEqual([]);
    expect(
      (await getLinks(noteId)).some((link) => link.kind === 'extract'),
    ).toBe(false);
    await store.undoDelete();
    expect(
      (await getBacklinks('pdf-1')).some((link) => link.kind === 'extract'),
    ).toBe(true);
  });
});

describe('inline tag indexing and search', () => {
  it('lists derived inline tags and filters library search by them', async () => {
    const store = useAppStore.getState();
    const noteId = await store.createNote({
      title: 'Tagged Note',
      content: '# Tagged Note\n\nSome #inline-research notes with #café mentions.',
      tags: ['document-tag'],
    });
    const tags = await listTags();
    const inline = tags.find((tag) => tag.id === 'inline-research');
    expect(inline).toBeDefined();
    expect(inline?.inline).toBe(true);
    expect(inline?.documentIds).toContain(noteId);
    expect(tags.find((tag) => tag.id === 'cafe')?.name).toBe('café');
    expect(tags.find((tag) => tag.id === 'document-tag')?.inline).toBe(false);

    await rebuildIndex();
    const research = await searchLibrary('tag:inline-research');
    expect(research.items.map((item) => item.documentId)).toContain(noteId);
    expect(research.items.find((item) => item.documentId === noteId)?.tags).toEqual(
      expect.arrayContaining(['inline-research']),
    );
    const filtered = await searchLibrary('', { tag: 'cafe' });
    expect(filtered.items.map((item) => item.documentId)).toContain(noteId);
    const docTag = await searchLibrary('tag:document-tag');
    expect(docTag.items.map((item) => item.documentId)).toContain(noteId);

    // Editing the note updates the inline tag index and search cleanup.
    await store.saveNote(noteId, {
      content: '# Tagged Note\n\nRemoved the old tags.',
    });
    await flushKnowledgeUpdates();
    await rebuildIndex();
    expect((await searchLibrary('tag:inline-research')).items).toHaveLength(0);
    expect((await listTags()).some((tag) => tag.id === 'inline-research')).toBe(false);
  });
});

describe('deterministic local graph', () => {
  it('extracts structural links, definitions and co-occurrence evidence with aliases canonicalized', async () => {
    const store = useAppStore.getState();
    const targetId = await store.createNote({
      title: 'Café Notes',
      aliases: ['Coffee Notes'],
      tags: ['Café'],
      content: '# Café Notes\n\n## Overview\n\nCoffee Notes matter. #cafe',
    });
    const otherId = await store.createNote({
      title: 'Learning Note',
      tags: ['cafe'],
      content: [
        '# Learning Note',
        '',
        'Machine Learning is a field of study.',
        '',
        'Machine Learning powers Modern Search. Modern Search uses Embeddings.',
        '',
        'Café Notes and cafe notes reference [[Café Notes|Coffee Notes]].',
      ].join('\n'),
    });
    await updateDocumentKnowledge(targetId);
    await updateDocumentKnowledge(otherId);

    const docEntity = await getEntity(`ge:doc:${targetId}`);
    expect(docEntity).toMatchObject({
      kind: 'document',
      displayName: 'Café Notes',
      normalizedName: 'cafe notes',
    });
    expect(docEntity?.aliases).toContain('Coffee Notes');
    expect(docEntity?.documentIds).toEqual(expect.arrayContaining([targetId, otherId]));
    expect(docEntity?.occurrences).toBeGreaterThanOrEqual(2);
    expect(docEntity?.evidence?.length).toBeGreaterThan(0);
    expect(docEntity?.evidence?.[0].documentId).toBeTruthy();

    const learningId = `ge:doc:${otherId}`;
    const relations = await getRelations(learningId);
    expect(relations.some((relation) => relation.kind === 'links_to' && relation.toEntityId === `ge:doc:${targetId}`)).toBe(true);
    expect(relations.some((relation) => relation.kind === 'has_heading')).toBe(true);
    expect(relations.some((relation) => relation.kind === 'has_tag')).toBe(true);

    const entities = await searchEntities('machine learning');
    const mlEntity = entities.find((entity) => entity.normalizedName === 'machine learning');
    expect(mlEntity).toBeDefined();
    const mlId = mlEntity!.id;
    const mlRelations = await getRelations(mlId);
    expect(mlRelations.some((relation) => relation.kind === 'is_a')).toBe(true);
    expect(
      mlRelations.some(
        (relation) =>
          relation.kind === 'co_occurs_with' &&
          (relation.fromEntityId === mlId || relation.toEntityId === mlId),
      ),
    ).toBe(true);
    const cooccurrence = mlRelations.find((relation) => relation.kind === 'co_occurs_with');
    expect(cooccurrence?.weight).toBeGreaterThan(0);
    expect(cooccurrence?.evidence.length).toBeGreaterThan(0);
    expect(cooccurrence?.evidence[0]).toMatchObject({
      documentId: otherId,
      snippet: expect.any(String),
    });
    expect(cooccurrence?.evidence[0].paragraphId).toBeTruthy();
    expect(cooccurrence?.evidence[0].blockId).toBeTruthy();

    const neighborhood = await getNeighborhood(mlId);
    expect(neighborhood?.entity.id).toBe(mlId);
    expect(neighborhood?.entities.length).toBeGreaterThanOrEqual(2);
    expect(neighborhood?.relations.every((relation) => relation.fromEntityId === mlId || relation.toEntityId === mlId)).toBe(true);
    expect(await getEntity('missing-entity')).toBeUndefined();
    expect(await searchEntities('café')).toEqual(expect.any(Array));
  });

  it('is deterministic across rebuilds and incremental updates', async () => {
    const store = useAppStore.getState();
    const first = await store.createNote({
      title: 'Alpha Note',
      aliases: ['First Alias'],
      tags: ['alpha'],
      content: '# Alpha Note\n\nAlpha Concepts and Beta Ideas are linked. #alpha-inline',
    });
    const second = await store.createNote({
      title: 'Beta Note',
      content: '# Beta Note\n\nAlpha Concepts co-occurs with Gamma Method. See [[Alpha Note]].',
    });
    await updateDocumentKnowledge(first);
    await updateDocumentKnowledge(second);
    const service = getDefaultKnowledgeService();
    const incremental = await service.getState();
    expect(incremental).not.toBeNull();

    await rebuildGraph();
    const rebuilt = await service.getState();
    expect(rebuilt).not.toBeNull();
    expect(rebuilt?.links).toEqual(incremental?.links);
    expect(rebuilt?.entities).toEqual(incremental?.entities);
    expect(rebuilt?.relations).toEqual(incremental?.relations);
    expect(rebuilt?.evidence).toEqual(incremental?.evidence);
    expect(rebuilt?.tags).toEqual(incremental?.tags);
    expect(rebuilt?.docs).toEqual(incremental?.docs);
    expect(rebuilt?.meta).toEqual(incremental?.meta);

    const pure = deriveKnowledgeState(
      await (async () => {
        const documents = (await useAppStore.getState().refreshDocuments()).slice();
        return documents;
      })(),
      (document) => {
        const layout = deriveNoteChapterLayout(
          document.id,
          document.content ?? '',
          document.title,
        );
        return layout.chapters;
      },
    );
    const pureAgain = deriveKnowledgeState(useAppStore.getState().documents, (document) =>
      deriveNoteChapterLayout(document.id, document.content ?? '', document.title).chapters,
    );
    expect(JSON.stringify(pureAgain)).toBe(JSON.stringify(pure));
    expect(pure.version).toBe(KNOWLEDGE_GRAPH_VERSION);
  });

  it('caps per-document entities/relations and keeps evidence bounded', () => {
    const names = Array.from({ length: 80 }, (_, index) => `Concept${String.fromCharCode(65 + (index % 26))}${index}`);
    const sentences = names.map((name, index) => `${name} relates to Partner${index} closely.`);
    const document = {
      ...makePdf('cap-note', { format: 'markdown', title: 'Cap Note' }),
      content: `# Cap Note\n\n${sentences.join(' ')}`,
    };
    const snapshot = deriveDocumentSnapshot(document, [], [document]);
    expect(snapshot.entities.length).toBeLessThanOrEqual(MAX_ENTITIES_PER_DOCUMENT);
    expect(snapshot.relations.length).toBeLessThanOrEqual(MAX_RELATIONS_PER_DOCUMENT);
    expect(snapshot.entities.every((entity) => (entity.evidence?.length ?? 0) <= MAX_ENTITY_EVIDENCE)).toBe(true);
    expect(snapshot.relations.every((relation) => relation.evidence.length <= MAX_RELATION_EVIDENCE)).toBe(true);
    const rebuilt = deriveDocumentSnapshot(document, [], [document]);
    expect(rebuilt).toEqual(snapshot);
  });

  it('degrades gracefully, rebuilds stale/corrupt state, updates incrementally and retries saves', async () => {
    let docs: Document[] = [
      {
        ...makePdf('n1', { format: 'markdown', title: 'First Note' }),
        content: '# First Note\n\nFirst Body #one',
      },
      {
        ...makePdf('n2', { format: 'markdown', title: 'Second Note' }),
        content: '# Second Note\n\nSecond Body links [[First Note]].',
      },
    ];
    const source = {
      async listDocuments() {
        return docs.map((doc) => ({ ...doc }));
      },
      async getChapters() {
        return [];
      },
    };
    const storage = createMemoryKnowledgeStorage();
    const service = createKnowledgeService(storage, source);
    // No persisted state: queries degrade gracefully and ensureReady builds.
    expect(await service.getBacklinks('n1')).toEqual([]);
    await service.ensureReady();
    await service.flush();
    let state = await service.getState();
    expect(state?.meta.indexedDocuments).toBe(2);
    expect((await service.getBacklinks('n1')).map((link) => link.fromDocumentId)).toEqual(['n2']);
    expect(service.getGraphStatusSnapshot().state).toBe('ready');
    expect(storage.peek()).not.toBeNull();
    expect(isValidKnowledgeState(storage.peek())).toBe(true);

    // Incremental update changes one document without recomputing the other.
    const oldSecondSnapshot = state!.docs.find((doc) => doc.documentId === 'n2');
    docs = docs.map((doc) =>
      doc.id === 'n1'
        ? { ...doc, updatedAt: 2000, content: '# First Note\n\nFirst Body #two' }
        : doc,
    );
    await service.updateDocument('n1');
    state = await service.getState();
    expect(state?.docs.find((doc) => doc.documentId === 'n1')?.title).toBe('First Note');
    expect(state?.docs.find((doc) => doc.documentId === 'n2')).toEqual(oldSecondSnapshot);
    expect(state?.tags.map((tag) => tag.id)).toContain('two');
    expect(state?.tags.map((tag) => tag.id)).not.toContain('one');
    expect((await service.getBacklinks('n1')).length).toBe(1);

    // Renaming drops stale inbound resolution until the source note rewrites.
    docs = docs.map((doc) =>
      doc.id === 'n1'
        ? {
            ...doc,
            title: 'Renamed First',
            updatedAt: 2500,
            content: '# Renamed First\n\nFirst Body #two',
          }
        : doc,
    );
    await service.updateDocument('n1');
    state = await service.getState();
    expect(state?.docs.find((doc) => doc.documentId === 'n1')?.title).toBe('Renamed First');
    expect((await service.getBacklinks('n1')).length).toBe(0);

    // Removing a document cleans its rows.
    docs = docs.filter((doc) => doc.id !== 'n2');
    await service.removeDocument('n2');
    state = await service.getState();
    expect(state?.meta.indexedDocuments).toBe(1);
    expect(state?.docs.some((doc) => doc.documentId === 'n2')).toBe(false);
    expect(state?.links.some((link) => link.fromDocumentId === 'n2')).toBe(false);

    // Version mismatch triggers a rebuild on ensureReady.
    const stale = structuredClone(state!);
    stale.version = 999;
    stale.meta.version = 999;
    storage.replaceRaw(stale);
    const service2 = createKnowledgeService(storage, source);
    await service2.ensureReady();
    expect((await service2.getState())?.version).toBe(KNOWLEDGE_GRAPH_VERSION);
    expect(service2.getGraphStatusSnapshot().state).toBe('ready');

    // Corrupt state is treated as stale and rebuilt.
    storage.replaceRaw({ version: 1, links: 'broken' });
    const service3 = createKnowledgeService(storage, source);
    await service3.ensureReady();
    expect((await service3.getState())?.version).toBe(KNOWLEDGE_GRAPH_VERSION);
    expect(service3.getGraphStatusSnapshot().state).toBe('ready');

    // A load failure triggers a background rebuild; queries stay safe.
    const storage4 = createMemoryKnowledgeStorage();
    storage4.failNextLoads = 1;
    const service4 = createKnowledgeService(storage4, source);
    expect(await service4.getEntity('ge:doc:n1')).toBeUndefined();
    await service4.flush();
    expect((await service4.getState())?.meta.totalDocuments).toBe(1);

    // Save failures retry once; after repeated failure old state is preserved.
    const storage5 = createMemoryKnowledgeStorage();
    const service5 = createKnowledgeService(storage5, source);
    await service5.ensureReady();
    const before = await service5.getState();
    const originalDocs = docs;
    docs = [{ ...originalDocs[0], title: 'Retry Note', updatedAt: 3000 }, ...originalDocs.slice(1)];
    storage5.failNextSaves = 1;
    await service5.updateDocument('n1');
    expect(service5.getGraphStatusSnapshot().state).toBe('ready');
    expect((await service5.getState())?.docs.find((doc) => doc.documentId === 'n1')?.title).toBe('Retry Note');
    docs = [{ ...docs[0], title: 'Broken Save', updatedAt: 4000 }];
    storage5.failNextSaves = 2;
    await service5.updateDocument('n1');
    expect(service5.getGraphStatusSnapshot().state).toBe('error');
    expect((await service5.getState())?.docs.find((doc) => doc.documentId === 'n1')?.title).toBe('Retry Note');
    expect(before).not.toBeNull();
  });
});

describe('storage migrations, parity and restore rebuild', () => {
  it('upgrades IndexedDB v6 to v7 preserving existing document data and adds knowledge stores', async () => {
    const v6 = await openDB(DB_NAME, 6, {
      upgrade(db) {
        db.createObjectStore('documents', { keyPath: 'id' });
        const chapters = db.createObjectStore('chapters', { keyPath: 'id' });
        chapters.createIndex('byDocument', 'documentId');
        db.createObjectStore('settings', { keyPath: 'key' });
        db.createObjectStore('searchIndex', { keyPath: 'key' });
      },
    });
    const saved = makePdf('legacy-v6', { title: 'Preserved v6 Note', format: 'markdown', content: '# Preserved v6 Note\n\nBody #kept' });
    await v6.put('documents', saved);
    await v6.put('chapters', {
      id: 'legacy-ch',
      documentId: 'legacy-v6',
      title: 'Preserved chapter',
      orderIndex: 0,
      startPage: 0,
      paragraphs: [],
    });
    await v6.put('settings', { key: 'appSettings', value: { activeDocumentId: 'legacy-v6' } });
    v6.close();

    const db = await openGooshDb();
    expect(db.version).toBe(9);
    expect((await getDocument('legacy-v6'))?.title).toBe('Preserved v6 Note');
    expect((await getChapters('legacy-v6'))[0].title).toBe('Preserved chapter');
    for (const store of [
      'links',
      'graphEntities',
      'graphRelations',
      'graphEvidence',
      'graphTags',
      'graphDocs',
      'graphMeta',
    ] as const) {
      expect(db.objectStoreNames.contains(store)).toBe(true);
    }
  });

  it('persists identical link/graph rows through web IndexedDB and the desktop-style JSON adapter', async () => {
    await putDocumentDetails(makePdf(), PDF_CHAPTERS, []);
    const store = useAppStore.getState();
    await store.createNote({
      title: 'Alpha Note',
      aliases: ['Alpha Alias'],
      tags: ['shared'],
      content: '# Alpha Note\n\n## Details\n\nAlpha Concept co-occurs with Beta Concept. #inline\n\n[[Source PDF]] and [[Beta Note#^b1|Beta]].',
    });
    await store.createNote({
      title: 'Beta Note',
      content: '# Beta Note\n\nBeta block. ^b1\n\nSee [[Alpha Note|Alpha Alias]].',
    });
    await rebuildGraph();

    const source = {
      listDocuments: () => useAppStore.getState().refreshDocuments(),
      getChapters: (documentId: string) => getChapters(documentId),
    };
    const webService = createKnowledgeService(webKnowledgeStorage, source);
    const desktopService = createKnowledgeService(createMemoryKnowledgeStorage(), source);
    await webService.ensureReady();
    await desktopService.ensureReady();
    const webState = await webService.getState();
    const desktopState = await desktopService.getState();
    expect(webState).not.toBeNull();
    expect(desktopState).toEqual(webState);
    expect(await desktopService.getBacklinks(webState!.docs[0].documentId)).toEqual(
      await webService.getBacklinks(webState!.docs[0].documentId),
    );
    expect(await desktopService.listTags()).toEqual(await webService.listTags());
    expect(await desktopService.searchEntities('alpha')).toEqual(
      await webService.searchEntities('alpha'),
    );
    const relationEntity = webState!.relations[0]?.fromEntityId;
    expect(await desktopService.getRelations(relationEntity)).toEqual(
      await webService.getRelations(relationEntity),
    );
    expect(await desktopService.getNeighborhood(relationEntity)).toEqual(
      await webService.getNeighborhood(relationEntity),
    );

    const db = await openGooshDb();
    const entities = await db.getAll('graphEntities');
    const relations = await db.getAll('graphRelations');
    expect(entities.length).toBeGreaterThan(0);
    expect(relations.length).toBeGreaterThan(0);
    expect(entities).toEqual(webState!.entities);
    expect(relations).toEqual(webState!.relations);
    expect(entities.some((entity) => (entity.evidence?.length ?? 0) > 0)).toBe(true);
    expect(relations.some((relation) => relation.evidence.length > 0)).toBe(true);
    expect((await db.getAll('graphEvidence')).length).toBeGreaterThan(0);
    expect((await db.getAll('graphDocs')).length).toBe(webState!.docs.length);
  });

  it('rebuilds derived graph rows after a backup restore', async () => {
    const store = useAppStore.getState();
    const noteId = await store.createNote({
      title: 'Backup Note',
      tags: ['restore'],
      content: '# Backup Note\n\nBackup Concept and Restored Concept. #restored',
    });
    const backup = JSON.parse(
      await exportBackupJson(useAppStore.getState().settings, useAppStore.getState().libraryPrefs),
    );
    await store.deleteDocument(noteId);
    expect(await getDocument(noteId)).toBeUndefined();
    await clearKnowledgeForTests();
    await store.applyBackup(backup);
    await flushKnowledgeUpdates();
    const restoredDoc = await getDocument(noteId);
    expect(restoredDoc?.title).toBe('Backup Note');
    const tags = await listTags();
    expect(tags.find((tag) => tag.id === 'restored')?.documentIds).toContain(noteId);
    const state = await getDefaultKnowledgeService().getState();
    expect(state?.meta.indexedDocuments).toBeGreaterThanOrEqual(1);
    expect(state?.docs.some((doc) => doc.documentId === noteId)).toBe(true);
    await flushKnowledgeUpdates();
  });
});
