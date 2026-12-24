export {
  KNOWLEDGE_GRAPH_VERSION,
  MAX_ENTITY_EVIDENCE,
  MAX_ENTITIES_PER_DOCUMENT,
  MAX_GLOBAL_ENTITY_EVIDENCE,
  MAX_GLOBAL_RELATION_EVIDENCE,
  MAX_RELATION_EVIDENCE,
  MAX_RELATIONS_PER_DOCUMENT,
  deriveDocumentLinks,
  deriveDocumentSnapshot,
  deriveKnowledgeState,
  documentSignature,
  emptyKnowledgeState,
  heuristicEntityKind,
  materializeKnowledgeState,
  resolveLinks,
} from './derive';

export {
  foldKnowledgeText,
  foldTextWithOffsets,
  isEscapedAt,
  normalizeKnowledgeKey,
} from './normalize';

export {
  computeMarkdownMask,
  computeMaskedMarkdown,
  effectiveDocumentTags,
  extractInlineTags,
  inlineTagsForDocument,
  normalizeTag,
  type InlineTagOccurrence,
  type MaskMarkdownOptions,
} from './tags';

export {
  buildDocumentNameIndex,
  parseWikilinkInner,
  parseWikilinks,
  resolveDocumentName,
  resolveWikilink,
  resolveWikilinkAnchorInMarkdown,
  rewriteInboundWikilinks,
  rewriteWikilinksForRename,
  type DocumentNameIndex,
  type DocumentNameResolution,
  type DocumentNameSource,
  type ParsedWikilink,
  type WikilinkParts,
  type WikilinkResolution,
} from './wikilinks';

export {
  buildWikilinkCompletions,
  wikilinkContextAt,
  type WikilinkCompletionContext,
  type WikilinkCompletionItem,
} from './completions';

export {
  findUnlinkedMentions,
  replaceMentionWithWikilink,
  type MentionScanOptions,
} from './mentions';

export {
  createMemoryKnowledgeStorage,
  defaultKnowledgeStorage,
  isValidKnowledgeState,
  tauriKnowledgeStorage,
  webKnowledgeStorage,
  type KnowledgeStorage,
  type MemoryKnowledgeStorage,
} from './storage';

export {
  KnowledgeService,
  clearKnowledge,
  clearKnowledgeForTests,
  createKnowledgeService,
  ensureGraphReady,
  flushKnowledgeUpdates,
  getBacklinks,
  getDefaultKnowledgeService,
  getEntity,
  getGraphStatusSnapshot,
  getKnowledgeRevision,
  getLinks,
  getNeighborhood,
  getRelations,
  getUnlinkedMentions,
  graphStatus,
  listTags,
  rebuildGraph,
  removeDocumentKnowledge,
  requestDocumentKnowledgeRemoval,
  requestDocumentKnowledgeUpdate,
  requestKnowledgeRebuild,
  requestKnowledgeReconcile,
  searchEntities,
  subscribeKnowledge,
  updateDocumentKnowledge,
  type KnowledgeDocumentSource,
} from './service';
