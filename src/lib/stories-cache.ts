/**
 * Shared-stories cache — per-process memo of the built story archive, with a
 * TTL and a sync-driven generation counter so a pipeline sync that lands
 * mid-build can never be overwritten by stale cache commits.
 */

export interface CachedStories {
  at: number;
  data: unknown;
}

const TTL_MS = 10 * 60 * 1000;

let cached: CachedStories | null = null;
let generation = 0;

/** Generation counter — bumped by every invalidation. Builders capture it
 *  before their async work and only commit if it is unchanged after. */
export function storiesGeneration(): number {
  return generation;
}

export function getCachedStories(): unknown | null {
  if (!cached) return null;
  if (Date.now() - cached.at > TTL_MS) {
    cached = null;
    return null;
  }
  return cached.data;
}

export function setCachedStories(data: unknown): void {
  cached = { at: Date.now(), data };
}

/** Pipeline sync landed — drop the memo and bump the generation so any
 *  in-flight builder refuses to commit its pre-sync result. */
export function invalidateStoriesCache(): void {
  generation += 1;
  cached = null;
}
