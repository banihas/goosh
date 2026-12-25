import type {
  Collection,
  CollectionDocument,
  Document,
} from '../../types';
import { buildStaticSite } from './build';
import {
  buildHostedPublishPayload,
  hostedPublishingErrorMessage,
  SupabaseHostedPublishingGateway,
  type HostedPublication,
  type HostedPublishRequest,
  type HostedPublishResult,
  type HostedPublishingGateway,
} from './hosted';
import { loadStaticSiteInput } from './load';
import type { StaticSite } from './types';

export interface HostedLibrarySnapshot {
  documents: Document[];
  collections: Collection[];
  collectionDocuments: CollectionDocument[];
}

export interface HostedSyncReport {
  publications: HostedPublication[];
  rebuilt: string[];
  needsSource: string[];
  errors: Record<string, string>;
}

export type HostedRebuildOutcome =
  | { ok: true; result: HostedPublishResult }
  | {
      ok: false;
      reason: 'missing_sources' | 'build_failed' | 'in_flight' | 'request_failed';
      message: string;
      missingIds?: string[];
    };

let hostedGateway: HostedPublishingGateway | null = null;
const rebuildInFlight = new Set<string>();
let scheduledSync: Promise<HostedSyncReport> | null = null;
let pendingSnapshot: HostedLibrarySnapshot | null = null;

export function getHostedPublishingGateway(): HostedPublishingGateway {
  if (!hostedGateway) hostedGateway = new SupabaseHostedPublishingGateway();
  return hostedGateway;
}

/** Test seam for the hosted publishing transport. */
export function setHostedPublishingGatewayForTests(
  gateway: HostedPublishingGateway | null,
): void {
  hostedGateway = gateway;
}

/** Clears module-level serialization state between tests. */
export function resetHostedPublishingSyncForTests(): void {
  hostedGateway = null;
  rebuildInFlight.clear();
  scheduledSync = null;
  pendingSnapshot = null;
}

/**
 * Source ids that cannot be rebuilt from the local library (missing or
 * metadata-only on this device). Collection ids that are no longer local are
 * reported with a `collection:` prefix.
 */
export function hostedMissingSourceIds(
  publication: Pick<HostedPublication, 'sourceDocumentIds' | 'sourceCollectionIds'>,
  snapshot: HostedLibrarySnapshot,
): string[] {
  const liveDocuments = new Map<string, Document>();
  for (const document of snapshot.documents) {
    if ((document.deletedAt ?? null) === null) liveDocuments.set(document.id, document);
  }
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const id of publication.sourceDocumentIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const document = liveDocuments.get(id);
    if (!document || (document.format !== 'markdown' && document.hasLocalPdf === false)) {
      missing.push(id);
    }
  }
  const collectionIds = new Set(snapshot.collections.map((collection) => collection.id));
  for (const id of publication.sourceCollectionIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (!collectionIds.has(id)) missing.push(`collection:${id}`);
  }
  return missing;
}

export function hostedPublicationHasSelection(
  publication: Pick<HostedPublication, 'sourceDocumentIds' | 'sourceCollectionIds'>,
): boolean {
  return (
    publication.sourceDocumentIds.length > 0 || publication.sourceCollectionIds.length > 0
  );
}

export async function buildHostedStaticSite(
  publication: Pick<
    HostedPublication,
    | 'title'
    | 'description'
    | 'sourceTitle'
    | 'sourceDescription'
    | 'sourceDocumentIds'
    | 'sourceCollectionIds'
  >,
  snapshot: HostedLibrarySnapshot,
): Promise<
  | { ok: true; site: StaticSite }
  | { ok: false; reason: 'missing_sources' | 'build_failed'; message: string; missingIds?: string[] }
> {
  const missingIds = hostedMissingSourceIds(publication, snapshot);
  if (missingIds.length > 0) {
    return {
      ok: false,
      reason: 'missing_sources',
      message: 'Needs rebuild on a device with the source files.',
      missingIds,
    };
  }
  if (
    publication.sourceDocumentIds.length === 0 &&
    publication.sourceCollectionIds.length === 0
  ) {
    return {
      ok: false,
      reason: 'missing_sources',
      message: 'Needs rebuild on a device with the source files.',
      missingIds: [],
    };
  }
  try {
    const input = await loadStaticSiteInput({
      selectedDocumentIds: publication.sourceDocumentIds,
      selectedCollectionIds: publication.sourceCollectionIds,
      documents: snapshot.documents,
      collections: snapshot.collections,
      collectionDocuments: snapshot.collectionDocuments,
      siteTitle: publication.sourceTitle || publication.title,
      description: publication.sourceDescription || publication.description,
    });
    return { ok: true, site: buildStaticSite(input) };
  } catch (error) {
    return {
      ok: false,
      reason: 'build_failed',
      message:
        error instanceof Error && error.message
          ? error.message
          : 'Could not rebuild this publication from the local selection.',
    };
  }
}

export function buildHostedRebuildRequest(
  publication: HostedPublication,
  site: StaticSite,
): HostedPublishRequest & { publicationId: string } {
  const payload = buildHostedPublishPayload({
    site,
    publicationId: publication.id,
    title: publication.title,
    description: publication.description,
    visibility: publication.visibility,
    sourceDocumentIds: publication.sourceDocumentIds,
    sourceCollectionIds: publication.sourceCollectionIds,
  });
  return { ...payload, publicationId: publication.id };
}

/**
 * Rebuilds one publication from the current local library selection. Shared
 * by the manual Rebuild action and automatic dirty rebuilds; concurrent calls
 * for the same publication are rejected instead of overlapping.
 */
export async function rebuildHostedPublication(
  publication: HostedPublication,
  snapshot: HostedLibrarySnapshot,
  gateway: HostedPublishingGateway = getHostedPublishingGateway(),
): Promise<HostedRebuildOutcome> {
  if (rebuildInFlight.has(publication.id)) {
    return {
      ok: false,
      reason: 'in_flight',
      message: 'This publication is already rebuilding.',
    };
  }
  rebuildInFlight.add(publication.id);
  try {
    const built = await buildHostedStaticSite(publication, snapshot);
    if (!built.ok) {
      return {
        ok: false,
        reason: built.reason,
        message: built.message,
        missingIds: built.missingIds,
      };
    }
    const result = await gateway.rebuild(buildHostedRebuildRequest(publication, built.site));
    return { ok: true, result };
  } catch (error) {
    return {
      ok: false,
      reason: 'request_failed',
      message: hostedPublishingErrorMessage(error),
    };
  } finally {
    rebuildInFlight.delete(publication.id);
  }
}

async function syncHostedOnce(
  snapshot: HostedLibrarySnapshot,
  gateway: HostedPublishingGateway,
): Promise<HostedSyncReport> {
  const listed = await gateway.list();
  const report: HostedSyncReport = {
    publications: [],
    rebuilt: [],
    needsSource: [],
    errors: {},
  };
  const publications = [...listed];
  for (const publication of listed) {
    if (!publication.dirty) continue;
    if (
      !hostedPublicationHasSelection(publication) ||
      hostedMissingSourceIds(publication, snapshot).length > 0
    ) {
      report.needsSource.push(publication.id);
      continue;
    }
    const outcome = await rebuildHostedPublication(publication, snapshot, gateway);
    if (outcome.ok) {
      report.rebuilt.push(publication.id);
      const index = publications.findIndex((item) => item.id === publication.id);
      if (index >= 0) publications[index] = outcome.result.publication;
    } else if (outcome.reason === 'missing_sources' || outcome.reason === 'build_failed') {
      report.needsSource.push(publication.id);
      report.errors[publication.id] = outcome.message;
    } else if (outcome.reason !== 'in_flight') {
      report.errors[publication.id] = outcome.message;
    }
  }
  report.publications = publications;
  return report;
}

/**
 * Refreshes publications and automatically rebuilds dirty ones whose source
 * selection is present locally. Calls are serialized single-flight and
 * coalesced: a trigger arriving while a run is active schedules one more
 * refresh pass after it, so sync bursts never overlap or loop rebuilding a
 * publication that is already clean.
 */
export function syncHostedPublications(
  snapshot: HostedLibrarySnapshot,
  gateway: HostedPublishingGateway = getHostedPublishingGateway(),
): Promise<HostedSyncReport> {
  pendingSnapshot = snapshot;
  if (scheduledSync) return scheduledSync;
  scheduledSync = (async () => {
    let report: HostedSyncReport = {
      publications: [],
      rebuilt: [],
      needsSource: [],
      errors: {},
    };
    try {
      let passes = 0;
      while (pendingSnapshot && passes < 5) {
        passes += 1;
        const current = pendingSnapshot;
        pendingSnapshot = null;
        const pass = await syncHostedOnce(current, gateway);
        report = {
          publications: pass.publications,
          rebuilt: [...new Set([...report.rebuilt, ...pass.rebuilt])],
          needsSource: pass.needsSource,
          errors: pass.errors,
        };
      }
      return report;
    } finally {
      scheduledSync = null;
    }
  })();
  return scheduledSync;
}
