import type {
  Collection,
  Document,
  Figure,
  StoredChapter,
} from '../../types';
import { countNoteWords } from '../notes';
import { normalizeKnowledgeKey } from '../knowledge/normalize';
import { effectiveDocumentTags, normalizeTag } from '../knowledge/tags';
import {
  buildDocumentNameIndex,
  parseWikilinks,
  resolveWikilink,
} from '../knowledge/wikilinks';
import { AssetRegistry, type AssetLimits } from './assets';
import {
  DEFAULT_SITE_DESCRIPTION,
  DEFAULT_SITE_TITLE,
  PUBLISH_SITE_VERSION,
  StaticSiteBuildError,
  type SiteSearchEntry,
  type SiteSearchIndex,
  type StaticSite,
  type StaticSiteAsset,
  type StaticSiteInput,
  type StaticSiteManifest,
  type StaticSiteManifestCollection,
  type StaticSiteManifestPage,
  type StaticSiteManifestTag,
  type StaticSiteSharedNote,
  type StaticSiteWarning,
} from './types';
import {
  SITE_CSS,
  SITE_FAVICON_SVG,
  SITE_JS,
} from './staticAssets';
import { mediaTypeForPath } from './assets';
import { utf8Bytes } from './sha256';
import {
  collapseWhitespace,
  compareCodePoints,
  escapeAttr,
  escapeHtml,
  formatLabelForSite,
  renderCollectionPage,
  renderHomePage,
  renderNotFoundPage,
  renderPageShell,
  renderSearchPage,
  renderTagPage,
  relativeHref,
  safeJsonForScript,
  slugifySegment,
} from './html';
import {
  AnchorSlugger,
  SearchCollector,
  renderMarkdownContent,
  renderStoredContent,
  type AnchorInfo,
  type DocumentPageInfo,
  type RenderContext,
  type RenderState,
  type TagPageInfo,
} from './render';
import { sha256Hex } from './sha256';

interface DocBuild {
  document: Document;
  page: DocumentPageInfo;
  tags: TagPageInfo[];
  collections: CollectionBuild[];
  manifest: StaticSiteManifestPage;
  wordCount: number;
}

interface SharedBuild {
  note: StaticSiteSharedNote;
  path: string;
  title: string;
  manifest: StaticSiteManifestPage;
  wordCount: number;
}

interface CollectionBuild {
  id: string;
  name: string;
  path: string;
  slug: string;
  memberIds: string[];
}

interface TagBuildAccumulator {
  normalized: string;
  name: string;
  docIds: Set<string>;
}

function lookupList<T>(
  source: Record<string, T[]> | Map<string, T[]> | undefined,
  id: string,
): T[] | undefined {
  if (!source) return undefined;
  if (source instanceof Map) return source.get(id);
  return (source as Record<string, T[]>)[id];
}

function displayTitleText(raw: string): string {
  const trimmed = collapseWhitespace(raw || '');
  return trimmed || 'Shared note';
}

function displayTitle(document: Document): string {
  const title = collapseWhitespace(document.title ?? '');
  return title || 'Untitled';
}

function uniqueSlugAssignments(
  items: Array<{ key: string; base: string }>,
): Map<string, string> {
  const groups = new Map<string, number>();
  for (const item of items) {
    groups.set(item.base, (groups.get(item.base) ?? 0) + 1);
  }
  const result = new Map<string, string>();
  for (const item of items) {
    const count = groups.get(item.base) ?? 1;
    result.set(
      item.key,
      count > 1 ? `${item.base}-${sha256Hex(item.key).slice(0, 8)}` : item.base,
    );
  }
  return result;
}

function contextSnippet(content: string, start: number, end: number): string {
  const radius = 70;
  const from = Math.max(0, start - radius);
  const to = Math.min(content.length, end + radius);
  const text = collapseWhitespace(content.slice(from, to));
  return `${from > 0 ? '…' : ''}${text}${to < content.length ? '…' : ''}`;
}

function countStoredWords(chapters: StoredChapter[]): number {
  let count = 0;
  for (const chapter of chapters) {
    for (const paragraph of chapter.paragraphs) {
      if (paragraph.kind === 'pagePlaceholder') continue;
      const words = paragraph.text.match(/[\p{L}\p{N}]+/gu);
      if (words) count += words.length;
    }
  }
  return count;
}

function markdownSourceFor(
  document: Document,
  chapters: StoredChapter[] | undefined,
): string | null {
  if (document.format !== 'markdown') return null;
  const content = document.content ?? '';
  if (content.length > 0) return content;
  if (chapters && chapters.length > 0) return null;
  return content;
}

function cleanSiteTitle(raw: string | undefined): string {
  return collapseWhitespace(raw ?? '') || DEFAULT_SITE_TITLE;
}

function cleanSiteDescription(raw: string | undefined): string {
  return collapseWhitespace(raw ?? '') || DEFAULT_SITE_DESCRIPTION;
}

export function buildStaticSite(input: StaticSiteInput): StaticSite {
  const warnings: StaticSiteWarning[] = [];
  const options = input.options ?? {};
  const siteTitle = cleanSiteTitle(options.siteTitle);
  const siteDescription = cleanSiteDescription(options.description);
  const assetLimits: Partial<AssetLimits> = {};
  if (typeof options.maxAssetBytes === 'number') assetLimits.maxAssetBytes = options.maxAssetBytes;
  if (typeof options.maxTotalAssetBytes === 'number') {
    assetLimits.maxTotalAssetBytes = options.maxTotalAssetBytes;
  }
  if (typeof options.maxAssetsPerDocument === 'number') {
    assetLimits.maxAssetsPerDocument = options.maxAssetsPerDocument;
  }
  if (typeof options.maxAssets === 'number') assetLimits.maxAssets = options.maxAssets;
  const assets = new AssetRegistry(warnings, assetLimits);

  const documentsById = new Map<string, Document>();
  for (const document of input.documents ?? []) documentsById.set(document.id, document);

  const rawDocIds = Array.isArray(input.selectedDocumentIds)
    ? input.selectedDocumentIds
    : [];
  const rawCollectionIds = Array.isArray(input.selectedCollectionIds)
    ? input.selectedCollectionIds
    : [];
  const rawSharedIds = Array.isArray(input.selectedSharedNoteIds)
    ? input.selectedSharedNoteIds
    : [];
  if (
    rawDocIds.length === 0 &&
    rawCollectionIds.length === 0 &&
    rawSharedIds.length === 0
  ) {
    throw new StaticSiteBuildError(
      'empty-selection',
      'Select at least one note, document, collection, or shared note to export.',
    );
  }

  const selectedDocs: Document[] = [];
  const seenDocIds = new Set<string>();
  for (const id of rawDocIds) {
    if (typeof id !== 'string' || id.length === 0) continue;
    if (seenDocIds.has(id)) {
      warnings.push({
        code: 'duplicate-selection',
        message: 'Duplicate document selection was ignored.',
      });
      continue;
    }
    seenDocIds.add(id);
    const document = documentsById.get(id);
    if (!document) {
      warnings.push({
        code: 'missing-document',
        message: 'A selected document is no longer in your library and was skipped.',
      });
      continue;
    }
    if ((document.deletedAt ?? null) !== null) {
      warnings.push({
        code: 'deleted-document',
        message: `“${displayTitle(document)}” is deleted and was skipped.`,
        itemTitle: displayTitle(document),
      });
      continue;
    }
    selectedDocs.push(document);
  }

  const sharedById = new Map<string, StaticSiteSharedNote>();
  for (const note of input.sharedNotes ?? []) {
    if (note && typeof note.id === 'string') sharedById.set(note.id, note);
  }
  const selectedShared: StaticSiteSharedNote[] = [];
  const seenSharedIds = new Set<string>();
  for (const id of rawSharedIds) {
    if (typeof id !== 'string' || id.length === 0) continue;
    if (seenSharedIds.has(id)) {
      warnings.push({
        code: 'duplicate-selection',
        message: 'Duplicate shared note selection was ignored.',
      });
      continue;
    }
    seenSharedIds.add(id);
    const note = sharedById.get(id);
    if (!note) {
      warnings.push({
        code: 'missing-shared-note',
        message: 'A selected shared note is no longer accessible and was skipped.',
      });
      continue;
    }
    selectedShared.push(note);
  }

  const collectionsById = new Map<string, Collection>();
  for (const collection of input.collections ?? []) {
    collectionsById.set(collection.id, collection);
  }
  const selectedCollections: Collection[] = [];
  const seenCollectionIds = new Set<string>();
  for (const id of rawCollectionIds) {
    if (typeof id !== 'string' || id.length === 0) continue;
    if (seenCollectionIds.has(id)) {
      warnings.push({
        code: 'duplicate-selection',
        message: 'Duplicate collection selection was ignored.',
      });
      continue;
    }
    seenCollectionIds.add(id);
    const collection = collectionsById.get(id);
    if (!collection) {
      warnings.push({
        code: 'missing-collection',
        message: 'A selected collection is no longer available and was skipped.',
      });
      continue;
    }
    selectedCollections.push(collection);
  }

  if (
    selectedDocs.length === 0 &&
    selectedCollections.length === 0 &&
    selectedShared.length === 0
  ) {
    throw new StaticSiteBuildError(
      'no-valid-selection',
      'None of the selected items are available in your library. Review the selection and try again.',
    );
  }

  const sortedDocs = [...selectedDocs].sort((a, b) => {
    const keyA = normalizeKnowledgeKey(displayTitle(a));
    const keyB = normalizeKnowledgeKey(displayTitle(b));
    return (
      compareCodePoints(keyA, keyB) ||
      compareCodePoints(sha256Hex(a.id), sha256Hex(b.id))
    );
  });

  const slugInputs = sortedDocs.map((document) => ({
    key: document.id,
    base:
      slugifySegment(displayTitle(document), 72) ||
      `page-${sha256Hex(document.id).slice(0, 8)}`,
  }));
  const docSlugs = uniqueSlugAssignments(slugInputs);

  const pagesByDocId = new Map<string, DocumentPageInfo>();
  for (const document of sortedDocs) {
    const slug = docSlugs.get(document.id) ?? `page-${sha256Hex(document.id).slice(0, 8)}`;
    pagesByDocId.set(document.id, {
      documentId: document.id,
      path: `pages/${slug}.html`,
      title: displayTitle(document),
      format: document.format,
      slug,
    });
  }

  const nameIndex = buildDocumentNameIndex(
    sortedDocs.map((document) => ({
      id: document.id,
      title: document.title,
      aliases: document.aliases,
      createdAt: document.createdAt,
    })),
  );

  /* ---------- Tags ---------- */
  const tagAccumulators = new Map<string, TagBuildAccumulator>();
  const docRawTags = new Map<string, string[]>();
  for (const document of sortedDocs) {
    const rawTags = effectiveDocumentTags(document);
    docRawTags.set(document.id, rawTags);
    for (const raw of rawTags) {
      const normalized = normalizeTag(raw);
      if (!normalized) continue;
      let accumulator = tagAccumulators.get(normalized);
      if (!accumulator) {
        accumulator = {
          normalized,
          name: raw.trim() || normalized,
          docIds: new Set(),
        };
        tagAccumulators.set(normalized, accumulator);
      }
      accumulator.docIds.add(document.id);
    }
  }
  const sortedTagAccumulators = [...tagAccumulators.values()].sort((a, b) =>
    compareCodePoints(a.normalized, b.normalized),
  );
  const tagSlugs = uniqueSlugAssignments(
    sortedTagAccumulators.map((tag) => ({
      key: tag.normalized,
      base: slugifySegment(tag.normalized, 60) || 'tag',
    })),
  );
  const tagPages: TagPageInfo[] = sortedTagAccumulators.map((tag) => {
    const slug = tagSlugs.get(tag.normalized) ?? `tag-${sha256Hex(tag.normalized).slice(0, 8)}`;
    return {
      name: tag.name,
      normalized: tag.normalized,
      path: `tags/${slug}.html`,
      count: tag.docIds.size,
    };
  });
  const tagsByNormalized = new Map<string, TagPageInfo>();
  for (const tag of tagPages) tagsByNormalized.set(tag.normalized, tag);

  /* ---------- Collections (explicitly selected only) ---------- */
  const collectionRows = input.collectionDocuments ?? [];
  const sortedCollections = [...selectedCollections].sort((a, b) => {
    const keyA = normalizeKnowledgeKey(a.name || '');
    const keyB = normalizeKnowledgeKey(b.name || '');
    return (
      compareCodePoints(keyA, keyB) ||
      compareCodePoints(sha256Hex(a.id), sha256Hex(b.id))
    );
  });
  const collectionSlugs = uniqueSlugAssignments(
    sortedCollections.map((collection) => ({
      key: collection.id,
      base: slugifySegment(collection.name || 'Collection', 60) || 'collection',
    })),
  );
  const collectionBuilds: CollectionBuild[] = [];
  for (const collection of sortedCollections) {
    const slug =
      collectionSlugs.get(collection.id) ??
      `collection-${sha256Hex(collection.id).slice(0, 8)}`;
    const rowMemberIds = new Set(
      collectionRows
        .filter((row) => row.collectionId === collection.id)
        .map((row) => row.documentId),
    );
    const memberIds: string[] = [];
    for (const document of sortedDocs) {
      const legacyMember = document.collection === collection.name;
      if (rowMemberIds.has(document.id) || legacyMember) memberIds.push(document.id);
    }
    collectionBuilds.push({
      id: collection.id,
      name: collapseWhitespace(collection.name || '') || 'Collection',
      path: `collections/${slug}.html`,
      slug,
      memberIds,
    });
    if (memberIds.length === 0) {
      warnings.push({
        code: 'empty-collection',
        message: `No selected documents belong to collection “${collapseWhitespace(collection.name || '') || 'Collection'}”; its landing page is empty.`,
        pagePath: `collections/${slug}.html`,
      });
    }
  }

  /* ---------- Anchors pass (deterministic, no rendering) ---------- */
  const anchorsByDocId = new Map<string, AnchorInfo>();
  const warningKeys = new Set<string>();
  for (const document of sortedDocs) {
    const page = pagesByDocId.get(document.id);
    if (!page) continue;
    const chapters = lookupList(input.chapters, document.id) ?? [];
    const anchors: AnchorInfo = {
      headingAnchors: new Map(),
      blockAnchors: new Map(),
    };
    const ctx: RenderContext = {
      pagePath: page.path,
      documentTitle: page.title,
      documentKey: document.id,
      siteTitle,
      siteDescription,
      pagesByDocId,
      nameIndex,
      tagsByNormalized,
      anchorsByDocId,
      assets,
      warnings,
      warningKeys,
    };
    const state: RenderState = {
      mode: 'anchors',
      slugger: new AnchorSlugger(),
      anchors,
      ctx,
    };
    const markdown = markdownSourceFor(document, chapters);
    if (markdown !== null) {
      renderMarkdownContent(markdown, state);
    } else {
      renderStoredContent(chapters, [], state);
    }
    anchorsByDocId.set(document.id, anchors);
  }

  /* ---------- Backlinks (selected Markdown notes only) ---------- */
  const backlinksByTarget = new Map<
    string,
    { sourceId: string; sourceTitle: string; sourcePath: string; snippet: string }[]
  >();
  for (const document of sortedDocs) {
    if (document.format !== 'markdown') continue;
    const content = document.content ?? '';
    if (!content.includes('[[')) continue;
    const sourcePage = pagesByDocId.get(document.id);
    if (!sourcePage) continue;
    const seenTargets = new Set<string>();
    for (const link of parseWikilinks(content)) {
      const resolution = resolveWikilink(link, nameIndex);
      if (!resolution.documentId) continue;
      const targetPage = pagesByDocId.get(resolution.documentId);
      if (!targetPage) continue;
      if (seenTargets.has(resolution.documentId)) continue;
      seenTargets.add(resolution.documentId);
      const list = backlinksByTarget.get(resolution.documentId) ?? [];
      list.push({
        sourceId: document.id,
        sourceTitle: sourcePage.title,
        sourcePath: sourcePage.path,
        snippet: contextSnippet(content, link.start, link.end),
      });
      backlinksByTarget.set(resolution.documentId, list);
    }
  }
  for (const list of backlinksByTarget.values()) {
    list.sort(
      (a, b) =>
        compareCodePoints(
          normalizeKnowledgeKey(a.sourceTitle),
          normalizeKnowledgeKey(b.sourceTitle),
        ) || compareCodePoints(sha256Hex(a.sourceId), sha256Hex(b.sourceId)),
    );
  }

  /* ---------- Render document pages ---------- */
  const docBuilds: DocBuild[] = [];
  const pendingHtml = new Map<string, string>();
  const searchEntries: SiteSearchEntry[] = [];
  let totalWordCount = 0;

  for (const document of sortedDocs) {
    const page = pagesByDocId.get(document.id);
    if (!page) continue;
    const chapters = lookupList(input.chapters, document.id) ?? [];
    const figures: Figure[] = lookupList(input.figures, document.id) ?? [];
    const markdown = markdownSourceFor(document, chapters);
    if (document.format !== 'markdown' && chapters.length === 0) {
      warnings.push({
        code: 'missing-chapters',
        message: 'No readable text is stored for this document; its metadata page was exported without body text.',
        pagePath: page.path,
        itemTitle: page.title,
      });
    }

    const search = new SearchCollector();
    const ctx: RenderContext = {
      pagePath: page.path,
      documentTitle: page.title,
      documentKey: document.id,
      siteTitle,
      siteDescription,
      pagesByDocId,
      nameIndex,
      tagsByNormalized,
      anchorsByDocId,
      assets,
      warnings,
      warningKeys,
      search,
    };
    const state: RenderState = {
      mode: 'render',
      slugger: new AnchorSlugger(),
      ctx,
    };

    let bodyHtml = '';
    if (document.format === 'image') {
      if (document.coverDataUrl) {
        const asset = assets.addDataUrl(document.coverDataUrl, {
          documentKey: document.id,
          documentTitle: page.title,
          pagePath: page.path,
          label: 'document image',
        });
        if (asset) {
          bodyHtml += `<figure class="doc-figure"><img src="${escapeAttr(relativeHref(page.path, asset.path))}" alt="${escapeAttr(page.title)}" loading="lazy" decoding="async"></figure>\n`;
        }
      } else {
        warnings.push({
          code: 'missing-image',
          message: 'This image document has no stored image in your local library.',
          pagePath: page.path,
          itemTitle: page.title,
        });
      }
    }

    if (markdown !== null) {
      const rendered = renderMarkdownContent(markdown, state);
      bodyHtml += rendered;
      if (!rendered.trim()) {
        bodyHtml += '<p class="placeholder">This note has no content yet.</p>\n';
      }
    } else {
      const rendered = renderStoredContent(chapters, figures, state);
      bodyHtml += rendered;
      if (!rendered.trim() && document.format !== 'image') {
        bodyHtml += '<p class="placeholder">No readable text content is available for this document.</p>\n';
      }
      if (!rendered.trim() && document.format === 'image' && document.ocrStatus !== 'empty') {
        bodyHtml += '<p class="placeholder">No recognized text is available for this image.</p>\n';
      }
    }

    const chunks = search.finish();
    const wordCount =
      markdown !== null
        ? countNoteWords(markdown)
        : document.wordCount ?? countStoredWords(chapters);
    totalWordCount += wordCount;

    const tagInfos = (docRawTags.get(document.id) ?? [])
      .map((raw) => tagsByNormalized.get(normalizeTag(raw)))
      .filter((tag): tag is TagPageInfo => Boolean(tag));
    const collectionInfos = collectionBuilds.filter((collection) =>
      collection.memberIds.includes(document.id),
    );

    const tagChips = tagInfos
      .map(
        (tag) =>
          `<a class="tag-chip" href="${escapeAttr(relativeHref(page.path, tag.path))}">#${escapeHtml(tag.name)}</a>`,
      )
      .join(' ');
    const collectionChips = collectionInfos
      .map(
        (collection) =>
          `<a class="tag-chip" href="${escapeAttr(relativeHref(page.path, collection.path))}">${escapeHtml(collection.name)}</a>`,
      )
      .join(' ');
    const metaBits = [
      `<span class="format-badge">${escapeHtml(formatLabelForSite(document.format))}</span>`,
      document.author.trim()
        ? `<span>By ${escapeHtml(collapseWhitespace(document.author))}</span>`
        : '',
      wordCount > 0 ? `<span>${wordCount} word${wordCount === 1 ? '' : 's'}</span>` : '',
    ].filter(Boolean);
    const description = collapseWhitespace(document.description ?? '');
    const backlinks = backlinksByTarget.get(document.id) ?? [];
    const backlinkHtml = backlinks.length
      ? `<ul class="backlink-list">
${backlinks
  .map(
    (entry) => `<li class="backlink-item">
<a class="backlink-link" href="${escapeAttr(relativeHref(page.path, entry.sourcePath))}">${escapeHtml(entry.sourceTitle)}</a>
<p class="backlink-snippet">${escapeHtml(entry.snippet)}</p>
</li>`,
  )
  .join('\n')}
</ul>`
      : `<p class="placeholder">${document.format === 'markdown' ? 'No other selected pages link here.' : 'Backlinks come from selected Markdown notes that link to this page.'}</p>`;

    const articleBody = `<article class="doc">
<header class="doc-header">
<h1 class="doc-title">${escapeHtml(page.title)}</h1>
<div class="doc-meta">${metaBits.join(' ')}</div>
${description ? `<p class="doc-description">${escapeHtml(description)}</p>` : ''}
${tagChips ? `<div class="tag-list" aria-label="Tags">${tagChips}</div>` : ''}
${collectionChips ? `<div class="tag-list" aria-label="Collections">${collectionChips}</div>` : ''}
</header>
<div class="doc-body">
${bodyHtml.trimEnd()}
</div>
<section class="backlinks" aria-labelledby="backlinks-heading">
<h2 class="section-heading" id="backlinks-heading">Backlinks</h2>
${backlinkHtml}
</section>
</article>`;

    const html = renderPageShell({
      path: page.path,
      title: page.title,
      siteTitle,
      siteDescription,
      description: description || undefined,
      ogType: 'article',
      lang: document.language,
      body: articleBody,
    });

    docBuilds.push({
      document,
      page,
      tags: tagInfos,
      collections: collectionInfos,
      wordCount,
      manifest: {
        path: page.path,
        title: page.title,
        kind: document.format === 'markdown' ? 'note' : 'document',
        format: document.format,
        tags: tagInfos.map((tag) => tag.name),
        collections: collectionInfos.map((collection) => collection.name),
        wordCount,
      },
    });
    searchEntries.push({
      u: page.path,
      t: page.title,
      d: description,
      g: tagInfos.map((tag) => tag.name),
      k: formatLabelForSite(document.format),
      c: chunks,
    });
    pendingHtml.set(page.path, html);
  }

  /* ---------- Render selected shared notes (isolated from personal links) ---------- */
  const sortedShared = [...selectedShared].sort((a, b) => {
    const keyA = normalizeKnowledgeKey(a.title || '');
    const keyB = normalizeKnowledgeKey(b.title || '');
    return (
      compareCodePoints(keyA, keyB) ||
      compareCodePoints(
        normalizeKnowledgeKey(a.workspaceName || ''),
        normalizeKnowledgeKey(b.workspaceName || ''),
      ) ||
      compareCodePoints(sha256Hex(a.id), sha256Hex(b.id))
    );
  });
  const sharedSlugs = uniqueSlugAssignments(
    sortedShared.map((note) => ({
      key: note.id,
      base:
        slugifySegment(displayTitleText(note.title), 72) ||
        `shared-${sha256Hex(note.id).slice(0, 8)}`,
    })),
  );
  const sharedBuilds: SharedBuild[] = [];
  const sharedPagesHtml = new Map<string, string>();
  const isolatedNameIndex = buildDocumentNameIndex([]);
  for (const note of sortedShared) {
    const slug =
      sharedSlugs.get(note.id) ?? `shared-${sha256Hex(note.id).slice(0, 8)}`;
    const pagePath = `shared/${slug}.html`;
    const title = collapseWhitespace(note.title || '') || 'Shared note';
    const workspaceName =
      collapseWhitespace(note.workspaceName || '') || 'Shared workspace';
    const markdown = note.markdown ?? '';
    const search = new SearchCollector();
    const ctx: RenderContext = {
      pagePath,
      documentTitle: title,
      documentKey: `shared:${note.id}`,
      siteTitle,
      siteDescription,
      // Empty name index + page map: shared-note wikilinks render as plain
      // text and can never resolve or link to personal notes.
      pagesByDocId: new Map(),
      nameIndex: isolatedNameIndex,
      tagsByNormalized: new Map(),
      anchorsByDocId: new Map(),
      assets,
      warnings,
      warningKeys,
      search,
    };
    const state: RenderState = {
      mode: 'render',
      slugger: new AnchorSlugger(),
      ctx,
    };
    let bodyHtml = renderMarkdownContent(markdown, state);
    if (!bodyHtml.trim()) {
      bodyHtml = '<p class="placeholder">This shared note has no content yet.</p>\n';
    }
    const chunks = search.finish();
    const wordCount = countNoteWords(markdown);
    totalWordCount += wordCount;
    const metaBits = [
      '<span class="format-badge">Shared note</span>',
      `<span>Workspace: ${escapeHtml(workspaceName)}</span>`,
      wordCount > 0 ? `<span>${wordCount} word${wordCount === 1 ? '' : 's'}</span>` : '',
    ].filter(Boolean);
    const articleBody = `<article class="doc shared-note">
<header class="doc-header">
<h1 class="doc-title">${escapeHtml(title)}</h1>
<div class="doc-meta">${metaBits.join(' ')}</div>
<p class="doc-description">Shared note from ${escapeHtml(workspaceName)}, exported as a read-only page.</p>
</header>
<div class="doc-body">
${bodyHtml.trimEnd()}
</div>
</article>`;
    const html = renderPageShell({
      path: pagePath,
      title,
      siteTitle,
      siteDescription,
      description: `Shared note in ${workspaceName}`,
      ogType: 'article',
      body: articleBody,
    });
    sharedPagesHtml.set(pagePath, html);
    const manifest: StaticSiteManifestPage = {
      path: pagePath,
      title,
      kind: 'shared',
      workspaceName,
      wordCount,
    };
    sharedBuilds.push({ note, path: pagePath, title, manifest, wordCount });
    searchEntries.push({
      u: pagePath,
      t: title,
      d: `Shared note in ${workspaceName}`,
      g: [],
      k: 'Shared note',
      c: chunks,
    });
  }

  const docBuildsById = new Map<string, DocBuild>();
  for (const build of docBuilds) docBuildsById.set(build.document.id, build);

  /* ---------- Tag, collection, home, search, 404 pages ---------- */
  const docManifestPages = [
    ...docBuilds.map((build) => build.manifest),
    ...sharedBuilds.map((build) => build.manifest),
  ];

  const tagPagesHtml = new Map<string, string>();
  for (const tag of tagPages) {
    const pages = docBuilds
      .filter((build) => build.tags.some((entry) => entry.normalized === tag.normalized))
      .map((build) => build.manifest);
    tagPagesHtml.set(
      tag.path,
      renderTagPage({
        path: tag.path,
        tagName: tag.name,
        pages,
        siteTitle,
        siteDescription,
      }),
    );
  }

  const collectionPagesHtml = new Map<string, string>();
  for (const collection of collectionBuilds) {
    const pages = collection.memberIds
      .map((id) => docBuildsById.get(id)?.manifest)
      .filter((manifest): manifest is StaticSiteManifestPage => Boolean(manifest));
    collectionPagesHtml.set(
      collection.path,
      renderCollectionPage({
        path: collection.path,
        collectionName: collection.name,
        pages,
        siteTitle,
        siteDescription,
      }),
    );
  }

  const manifestTags: StaticSiteManifestTag[] = tagPages.map((tag) => ({
    name: tag.name,
    normalized: tag.normalized,
    path: tag.path,
    count: tag.count,
  }));
  const manifestCollections: StaticSiteManifestCollection[] = collectionBuilds.map(
    (collection) => ({
      name: collection.name,
      path: collection.path,
      selectedCount: collection.memberIds.length,
    }),
  );

  const indexHtml = renderHomePage({
    path: 'index.html',
    siteTitle,
    siteDescription,
    docPages: docManifestPages,
    tagPages: manifestTags,
    collectionPages: manifestCollections,
  });
  const searchHtml = renderSearchPage({
    siteTitle,
    siteDescription,
    docPages: docManifestPages,
  });
  const notFoundHtml = renderNotFoundPage({ siteTitle, siteDescription });

  /* ---------- Assemble files (deterministic order) ---------- */
  const files = new Map<string, Uint8Array>();
  files.set('index.html', utf8Bytes(indexHtml));
  files.set('search.html', utf8Bytes(searchHtml));
  files.set('404.html', utf8Bytes(notFoundHtml));
  for (const build of docBuilds) {
    const html = pendingHtml.get(build.page.path);
    if (html) files.set(build.page.path, utf8Bytes(html));
  }
  for (const build of sharedBuilds) {
    const html = sharedPagesHtml.get(build.path);
    if (html) files.set(build.path, utf8Bytes(html));
  }
  for (const tag of tagPages) {
    const html = tagPagesHtml.get(tag.path);
    if (html) files.set(tag.path, utf8Bytes(html));
  }
  for (const collection of collectionBuilds) {
    const html = collectionPagesHtml.get(collection.path);
    if (html) files.set(collection.path, utf8Bytes(html));
  }
  files.set('assets/site.css', utf8Bytes(SITE_CSS));
  files.set('assets/site.js', utf8Bytes(SITE_JS));
  files.set('assets/favicon.svg', utf8Bytes(SITE_FAVICON_SVG));
  const searchIndex: SiteSearchIndex = {
    version: PUBLISH_SITE_VERSION,
    entries: searchEntries,
  };
  const searchIndexScript = `(function (global) {\n  global.GOOSH_SITE_INDEX = ${safeJsonForScript(searchIndex)};\n})(typeof window !== 'undefined' ? window : globalThis);\n`;
  files.set('assets/search-index.js', utf8Bytes(searchIndexScript));
  for (const [path, bytes] of assets.files()) {
    files.set(path, bytes);
  }

  const manifestPages: StaticSiteManifestPage[] = [
    ...docBuilds.map((build) => build.manifest),
    ...sharedBuilds.map((build) => build.manifest),
    ...manifestTags.map((tag) => ({
      path: tag.path,
      title: `#${tag.name}`,
      kind: 'tag' as const,
      tags: [tag.name],
    })),
    ...manifestCollections.map((collection) => ({
      path: collection.path,
      title: collection.name,
      kind: 'collection' as const,
    })),
    { path: 'index.html', title: siteTitle, kind: 'home' },
    { path: 'search.html', title: 'Search', kind: 'search' },
    { path: '404.html', title: 'Page not found', kind: 'not-found' },
  ];

  const manifestFiles = [...files.entries()]
    .map(([path, bytes]) => ({
      path,
      bytes: bytes.length,
      mediaType: mediaTypeForPath(path),
    }))
    .sort((a, b) => compareCodePoints(a.path, b.path));

  const manifestAssets: StaticSiteAsset[] = assets.records();
  const totalBytes = manifestFiles.reduce((sum, entry) => sum + entry.bytes, 0);
  const documentCount = docBuilds.filter((build) => build.document.format !== 'markdown').length;
  const noteCount = docBuilds.filter((build) => build.document.format === 'markdown').length;
  const htmlPageCount =
    3 +
    docBuilds.length +
    sharedBuilds.length +
    tagPages.length +
    collectionBuilds.length;

  const manifest: StaticSiteManifest = {
    version: PUBLISH_SITE_VERSION,
    generator: 'goosh-static-export',
    title: siteTitle,
    description: siteDescription,
    pages: manifestPages,
    tags: manifestTags,
    collections: manifestCollections,
    assets: manifestAssets,
    files: manifestFiles,
  };

  const stats = {
    fileCount: files.size,
    totalBytes,
    pageCount: htmlPageCount,
    documentCount,
    noteCount,
    sharedNoteCount: sharedBuilds.length,
    tagCount: tagPages.length,
    collectionCount: collectionBuilds.length,
    assetCount: manifestAssets.length,
    assetBytes: assets.totalBytesUsed,
    searchEntries: searchEntries.length,
    searchChunks: searchEntries.reduce((sum, entry) => sum + entry.c.length, 0),
    wordCount: totalWordCount,
  };

  return { files, manifest, stats, warnings };
}
