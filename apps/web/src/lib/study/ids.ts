/**
 * Local study ids. Model-generated identifiers are never trusted: callers
 * create a seed locally and derive predictable sequential ids for tests and
 * storage.
 */
export function newLocalSeed(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function createIdGenerator(seed: string, prefix = 'id'): () => string {
  let sequence = 0;
  return () => `${prefix}-${seed}-${++sequence}`;
}

export function localStudyId(prefix: string, seed = newLocalSeed()): string {
  return `${prefix}-${seed}`;
}
