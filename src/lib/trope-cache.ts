/**
 * Trope dictionary cache — in-process memo of the trope thesaurus
 *  (key/title/laconic), with sync-driven invalidation.
 */

export interface TropeEntry {
  key: string;
  title: string;
  laconic?: string | null;
}

let byTitle: Map<string, TropeEntry> | null = null;

function normalize(t: string): string {
  return t.trim().toLowerCase().replace(/\s+/g, ' ');
}

async function loadIndex(): Promise<Map<string, TropeEntry>> {
  const { db } = await import('@/lib/db');
  const rows = await db.trope.findMany();
  const map = new Map<string, TropeEntry>();
  for (const r of rows) {
    const entry: TropeEntry = { key: r.key, title: r.title, laconic: r.laconic ?? null };
    map.set(normalize(r.title), entry);
    map.set(normalize(r.key), entry);
  }
  return map;
}

/** Look a trope up by its display title (or key). Null when the dictionary
 *  has no entry — callers treat that as "no extra info", never an error. */
export async function findTrope(titleOrKey: string): Promise<TropeEntry | null> {
  if (!byTitle) byTitle = await loadIndex();
  return byTitle.get(normalize(titleOrKey)) || null;
}

/** Pipeline sync landed — drop the memo so the next lookup re-reads. */
export function invalidateTropeCache(): void {
  byTitle = null;
}
