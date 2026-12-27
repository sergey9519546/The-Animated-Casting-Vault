/**
 * The fan-ledger ordering — the ONE ranking behind every fan-rank number in
 * the product. /api/fan-favorites derives its boards from it, the character
 * dossier reads a character's rank/percentile out of it, and the Brain's
 * verdict judgments quote it. One ordering means a rank can never disagree
 * with itself across endpoints (the same discipline /api/ledger enforces
 * through its shared index).
 *
 * The sort is deterministic: fanScore desc, name asc as the stable tiebreak
 * — identical to the ordering the favorites explorer already serves.
 */
import type { CharacterRow } from '@/lib/character-cache';

/** Full-ledger ranking — every scored character by fanScore desc (name asc
 * as the stable tiebreak). Both the boards and the explorer pages derive
 * from this one ordering. */
export function fanRankedOf(all: CharacterRow[]): CharacterRow[] {
  return [...all]
    .filter(c => (c.fanScore || 0) > 0)
    .sort((a, b) => (b.fanScore || 0) - (a.fanScore || 0) || a.name.localeCompare(b.name));
}

export interface FanRank {
  /** 1-based position in the full fan ledger */
  rank: number;
  /** whole-ledger percentile (rank 1 of 1,889 → 0, rendered "top <1%") */
  pct: number;
}

/** slug → { rank, pct } over the ranked ledger. Computed once per request so
 * every row — curated boards, explorer pages, dossier chips — carries the
 * same transparency numbers. */
export function fanRankOf(byScore: CharacterRow[]): Map<string, FanRank> {
  const rankOf = new Map<string, FanRank>();
  byScore.forEach((c, i) => {
    rankOf.set(c.slug, { rank: i + 1, pct: Math.round(((i + 1) / byScore.length) * 100) });
  });
  return rankOf;
}

/** One character's standing in the fan ledger — the single-lookup companion
 * to the bulk functions. Null when the fan pipeline hasn't scored them.
 * `scored` ships with the rank so callers can phrase "#N of 1,889" without
 * a second request. The character cache is memoized in-process, so the
 * re-sort here is sub-millisecond; the price of one shared code path. */
export async function fanRankFor(
  slug: string,
): Promise<(FanRank & { scored: number }) | null> {
  const { ensureCache } = await import('@/lib/character-cache');
  const all = await ensureCache();
  const byScore = fanRankedOf(all);
  const r = fanRankOf(byScore).get(slug);
  return r ? { ...r, scored: byScore.length } : null;
}
