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

/** Codex key normalization — the same ladder lib/brain.ts and the import
 *  scripts use: ASCII-folded, alnum-only, lowercase. Dictionary keys are
 *  normKey(title) for imported rows, so this is the bridge that lets a
 *  camelCase carrier string ("ArtEvolution" — scraper/tropes.ts writes wiki
 *  page names) meet its dictionary row ("Art Evolution"). */
export function tropeNormKey(s: string): string {
  return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Raw carrier string → dictionary row, via the norm ladder. The exact-title
 *  map covers spaced titles; the norm map catches camelCase wiki names and
 *  legacy keys. Null when the dictionary truly has no such trope. */
export async function findTropeRow(raw: string): Promise<TropeEntry | null> {
  if (!byTitle) await loadIndex();
  const direct = byTitle!.get(normalize(raw));
  if (direct) return direct;
  if (!byNorm) {
    byNorm = new Map();
    for (const [k, entry] of byTitle!) {
      // both title-normalized and key-normalized entries share one bucket —
      // first writer wins, which is fine (same dictionary row either way)
      const nk = tropeNormKey(entry.title);
      if (!byNorm.has(nk)) byNorm.set(nk, entry);
      const kk = tropeNormKey(entry.key);
      if (!byNorm.has(kk)) byNorm.set(kk, entry);
    }
  }
  return byNorm.get(tropeNormKey(raw)) || null;
}

/** Bulk resolver builder — ONE norm-keyed lookup over a caller's projection
 *  of the dictionary rows. Every consumer that resolves many carriers in one
 *  pass (the ledger boards, the favorites analysis, the codex carrier index)
 *  builds through this, so no two boards can silently disagree about whether
 *  a trope exists: a row resolves here if and only if findTropeRow would
 *  resolve it (same title+key norm buckets, same first-writer-wins rule). */
export function buildTropeResolver<T extends { key: string; title: string }>(
  rows: T[],
): (raw: string) => T | null {
  const byNorm = new Map<string, T>();
  for (const r of rows) {
    for (const nk of [tropeNormKey(r.title), tropeNormKey(r.key)]) {
      if (!byNorm.has(nk)) byNorm.set(nk, r);
    }
  }
  return raw => byNorm.get(tropeNormKey(raw)) || null;
}

let byNorm: Map<string, TropeEntry> | null = null;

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
  byNorm = null;
}
