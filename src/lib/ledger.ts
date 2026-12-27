/**
 * The Ledger index — the one-pass computation behind every canon-analytics
 * number in the product. /api/ledger renders the four boards from it, and
 * /api/characters/[slug] reads a single character's block out of the same
 * index, so a dossier's "+0.66 vs show base" can never disagree with the
 * board that ranked it.
 *
 * Deterministic, zero LLM: one scan of the 436 rated episodes joined to the
 * character cache yields per-character episode stats, the duo pair index and
 * the trope × quality accumulators. Module-scope cache with 5-minute TTL and
 * the stories-generation guard (a sync landing mid-build must never pin a
 * pre-sync snapshot — same discipline as /api/fan-favorites).
 */
import { db } from '@/lib/db';
import { ensureCache, type CharacterRow } from '@/lib/character-cache';
import { storiesGeneration } from '@/lib/stories-cache';
import { buildTropeResolver, tropeNormKey } from '@/lib/trope-cache';
import type { LedgerCharLite, LedgerDuo, LedgerEpisodeRef, LedgerMagnet, LedgerResponse, LedgerTrope } from '@/lib/types';

export const MIN_MAGNET_EPS = 6;   // below this a delta is small-sample noise
export const MIN_DUO_EPS = 3;      // one co-appearance is a cameo, not a duo
export const MIN_TROPE_EPS = 8;    // rare tags can't support a lift claim
const MAX_CAST = 40;                // cast-sheet noise guard for the pair index
const INDEX_TTL_MS = 300_000;

export interface LedgerCharAcc {
  sum: number;
  n: number;
  best: LedgerEpisodeRef | null; // their highest-rated linked episode
}

export interface LedgerPairAcc {
  a: string;
  b: string;
  sum: number;
  n: number;
  best: LedgerEpisodeRef | null; // the pair's highest-rated shared episode
}

export interface LedgerIndex {
  bySlug: Map<string, CharacterRow>;
  charAcc: Map<string, LedgerCharAcc>;
  pairs: Map<string, LedgerPairAcc>;
  tropeAcc: Map<string, { sum: number; n: number; best: LedgerEpisodeRef | null }>;
  showStats: Map<string, { sum: number; n: number }>;
  corpusAvg: number;
  corpusN: number;
  votes: number;
  seriesCount: number;
  episodesTotal: number;
  appearanceRecords: number;
}

declare global {
  var __ledgerIndex: { at: number; gen: number; index: LedgerIndex | null } | undefined;
}

function indexState() {
  if (!globalThis.__ledgerIndex) {
    globalThis.__ledgerIndex = { at: 0, gen: -1, index: null };
  }
  return globalThis.__ledgerIndex;
}

function parse<T>(v: string, fallback: T): T {
  try { return JSON.parse(v); } catch { return fallback; }
}

function primaryName(name: string): string {
  return name.split(' / ')[0].trim();
}

const r2 = (n: number) => Math.round(n * 100) / 100;

async function buildIndex(): Promise<LedgerIndex> {
  const all = await ensureCache();
  const bySlug = new Map(all.map(c => [c.slug, c]));
  const eps = await db.episode.findMany({
    select: { id: true, show: true, title: true, rating: true, votes: true, characters: true, tropes: true },
  });

  const showStats = new Map<string, { sum: number; n: number }>();
  let corpusSum = 0, corpusN = 0, votes = 0;
  for (const e of eps) {
    if (e.rating <= 0) continue;
    corpusSum += e.rating; corpusN++; votes += e.votes || 0;
    const st = showStats.get(e.show) || { sum: 0, n: 0 };
    st.sum += e.rating; st.n++;
    showStats.set(e.show, st);
  }

  const isNamed = (slug: string) => {
    const c = bySlug.get(slug);
    return Boolean(c && c.roleClass !== 'extra');
  };

  const charAcc = new Map<string, LedgerCharAcc>();
  const pairs = new Map<string, LedgerPairAcc>();
  const tropeAcc = new Map<string, { sum: number; n: number; best: LedgerEpisodeRef | null }>();
  let appearanceRecords = 0;

  for (const e of eps) {
    if (e.rating <= 0) continue;
    const epRef: LedgerEpisodeRef = { title: e.title, rating: e.rating, show: e.show, epId: e.id };

    const raw = parse<any[]>(e.characters, []);
    const seen = new Set<string>();
    const cast: string[] = [];
    for (const c of raw) {
      const slug = c?.slug;
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      cast.push(slug);
    }
    appearanceRecords += cast.length;
    const namedCast = cast.filter(isNamed);

    for (const slug of namedCast) {
      const acc = charAcc.get(slug) || { sum: 0, n: 0, best: null };
      acc.sum += e.rating; acc.n++;
      if (!acc.best || e.rating > acc.best.rating) acc.best = epRef;
      charAcc.set(slug, acc);
    }

    if (namedCast.length > 1 && namedCast.length <= MAX_CAST) {
      for (let i = 0; i < namedCast.length; i++) {
        for (let j = i + 1; j < namedCast.length; j++) {
          const [a, b] = namedCast[i] < namedCast[j]
            ? [namedCast[i], namedCast[j]]
            : [namedCast[j], namedCast[i]];
          const key = `${a}|${b}`;
          let p = pairs.get(key);
          if (!p) { p = { a, b, sum: 0, n: 0, best: null }; pairs.set(key, p); }
          p.sum += e.rating; p.n++;
          if (!p.best || e.rating > p.best.rating) p.best = epRef;
        }
      }
    }

    for (const t of new Set(parse<string[]>(e.tropes, []))) {
      if (!t) continue;
      let acc = tropeAcc.get(t);
      if (!acc) { acc = { sum: 0, n: 0, best: null }; tropeAcc.set(t, acc); }
      acc.sum += e.rating; acc.n++;
      if (!acc.best || e.rating > acc.best.rating) acc.best = epRef;
    }
  }

  return {
    bySlug, charAcc, pairs, tropeAcc, showStats,
    corpusAvg: corpusN > 0 ? corpusSum / corpusN : 0,
    corpusN, votes,
    seriesCount: new Set(eps.map(e => e.show)).size,
    episodesTotal: eps.length,
    appearanceRecords,
  };
}

/** The shared index — built on demand, pinned for 5 minutes, refused if a
 *  sync raced the build. Every ledger number in the product flows from here. */
export async function ensureLedgerIndex(): Promise<LedgerIndex> {
  const st = indexState();
  if (st.index && st.gen === storiesGeneration() && Date.now() - st.at < INDEX_TTL_MS) {
    return st.index;
  }
  const buildGen = storiesGeneration();
  const index = await buildIndex();
  if (buildGen === storiesGeneration()) {
    st.index = index;
    st.at = Date.now();
    st.gen = buildGen;
  }
  return index;
}

function memberOf(index: LedgerIndex, slug: string): LedgerCharLite {
  const c = index.bySlug.get(slug)!;
  return {
    slug, name: primaryName(c.name), franchise: c.franchise, tier: c.tier,
    alignment: c.alignment, imagePath: c.imagePath ?? null, btvaImage: c.btvaImage ?? null,
  };
}

/** A character's episode-weighted baseline across the shows they appear in
 *  (only shows with rated episodes count). null when none of their shows
 *  carry episode ratings. */
function baselineFor(index: LedgerIndex, c: CharacterRow): number | null {
  let baseSum = 0, baseN = 0;
  for (const s of c.shows || []) {
    const st = index.showStats.get(s?.show);
    if (st) { baseSum += st.sum; baseN += st.n; }
  }
  return baseN > 0 ? baseSum / baseN : null;
}

/** The four boards — the full /api/ledger response body. */
export async function ledgerBoards(): Promise<LedgerResponse> {
  const index = await ensureLedgerIndex();

  // character boards: magnets + counterweights. Show leads sit out by design —
  // a main-cast member appears in nearly every episode of their show, so their
  // average IS the baseline. The interesting movers are the visitors.
  const magnetsAll: LedgerMagnet[] = [];
  for (const [slug, acc] of index.charAcc) {
    if (acc.n < MIN_MAGNET_EPS) continue;
    const c = index.bySlug.get(slug);
    if (!c || c.tier === 'main' || c.roleClass === 'extra') continue;
    const base = baselineFor(index, c);
    if (base === null) continue;
    const avg = acc.sum / acc.n;
    const showNames: string[] = [];
    for (const s of c.shows || []) {
      if (s?.showName && showNames.length < 3) showNames.push(s.showName);
    }
    magnetsAll.push({ ...memberOf(index, slug), eps: acc.n, avg: r2(avg), base: r2(base), delta: r2(avg - base), shows: showNames });
  }
  magnetsAll.sort((a, b) => b.delta - a.delta || a.name.localeCompare(b.name));
  const magnets = magnetsAll.slice(0, 12);
  const counterweights = magnetsAll
    .filter(m => m.delta < 0)
    .sort((a, b) => a.delta - b.delta || a.name.localeCompare(b.name))
    .slice(0, 6);

  const duos: LedgerDuo[] = [...index.pairs.values()]
    .filter(p => p.n >= MIN_DUO_EPS)
    .map(p => ({ a: memberOf(index, p.a), b: memberOf(index, p.b), shared: p.n, avg: r2(p.sum / p.n), best: p.best }))
    .sort((x, y) => y.avg - x.avg || y.shared - x.shared || x.a.name.localeCompare(y.a.name))
    .slice(0, 12);

  const tropeDict = await db.trope.findMany({ select: { key: true, title: true, hasDesc: true } });
  // the ONE shared norm ladder (buildTropeResolver in trope-cache) — the
  // board used to exact-match episode tags against dictionary titles, which
  // silently missed every carrier whose tag differs from the dictionary's
  // title by spacing or diacritics ("Face Palm" vs "Facepalm", "Nigh-
  // Invulnerable" vs "Nigh Invulnerable"): fabricated keys and hasDesc
  // false for rows that DO exist. Latent today (all 55 live misses sit
  // below the board gate), guaranteed dead at any count.
  const resolveTrope = buildTropeResolver(tropeDict);
  const tropes: LedgerTrope[] = [...index.tropeAcc.entries()]
    .filter(([, acc]) => acc.n >= MIN_TROPE_EPS)
    .map(([title, acc]) => {
      const dict = resolveTrope(title);
      return {
        key: dict?.key || tropeNormKey(title),
        title,
        count: acc.n,
        avg: r2(acc.sum / acc.n),
        lift: r2((acc.sum / acc.n) / (index.corpusAvg || 1)),
        hasDesc: dict?.hasDesc ?? false,
        example: acc.best,
      };
    })
    .sort((x, y) => y.lift - x.lift || y.count - x.count || x.title.localeCompare(y.title))
    .slice(0, 9);

  return {
    magnets,
    counterweights,
    duos,
    tropes,
    methodology: {
      blurb:
        'Every episode in the vault carries an IMDb rating and a linked cast sheet, so the canon can be read ' +
        'the way an accountant reads books — no taste, no polling, only what the episodes themselves scored. ' +
        'Character boards compare a character\'s linked-episode average against the episode-weighted baseline ' +
        'of the shows they appear in. Duo boards average only the episodes two characters actually share. ' +
        'Trope boards compare episodes carrying a trope against the whole rated corpus.',
      counts: {
        episodes: index.episodesTotal,
        rated: index.corpusN,
        votes: index.votes,
        appearanceRecords: index.appearanceRecords,
        duosIndexed: index.pairs.size,
      },
      gates: [
        `Character boards — named characters with at least ${MIN_MAGNET_EPS} linked episodes; show leads sit out because they appear in everything, so their average is the baseline itself`,
        `Duo boards — pairs with at least ${MIN_DUO_EPS} shared episodes, ranked by shared-episode average`,
        `Trope boards — tropes tagged on at least ${MIN_TROPE_EPS} episodes, where lift = trope average ÷ corpus average (${r2(index.corpusAvg)})`,
      ],
      sources: [
        `IMDb episode ratings (datasets.imdbws.com) — ${index.corpusN} episodes across ${index.seriesCount} series, ${index.votes.toLocaleString('en-US')} votes`,
        'TVTropes recap pages — the per-episode trope tags',
        'Vault-linked episode cast sheets (BehindTheVoiceActors billing)',
      ],
    },
  };
}

/** A single character's Ledger block for the dossier — the same numbers the
 *  boards rank, read out for one character. `base`/`delta` are null below the
 *  reliability gate (a two-episode delta is noise, and the dossier won't
 *  pretend otherwise); `duo` is their best-rated recurring screen partner. */
export async function ledgerForCharacter(slug: string): Promise<{
  eps: number;
  avg: number | null;
  base: number | null;
  delta: number | null;
  top: LedgerEpisodeRef | null;
  duo: { partner: LedgerCharLite; shared: number; avg: number; best: LedgerEpisodeRef | null } | null;
} | null> {
  const index = await ensureLedgerIndex();
  const acc = index.charAcc.get(slug);
  if (!acc || acc.n === 0) return null;

  const c = index.bySlug.get(slug);
  let base: number | null = null;
  let delta: number | null = null;
  if (c && acc.n >= MIN_MAGNET_EPS) {
    const b = baselineFor(index, c);
    if (b !== null) {
      base = r2(b);
      delta = r2(acc.sum / acc.n - b);
    }
  }

  // best-rated recurring screen partner (shared ≥ MIN_DUO_EPS)
  let duo: { partner: LedgerCharLite; shared: number; avg: number; best: LedgerEpisodeRef | null } | null = null;
  for (const p of index.pairs.values()) {
    if (p.n < MIN_DUO_EPS) continue;
    const partnerSlug = p.a === slug ? p.b : p.b === slug ? p.a : null;
    if (!partnerSlug) continue;
    const avg = p.sum / p.n;
    if (!duo || avg > duo.avg) {
      duo = { partner: memberOf(index, partnerSlug), shared: p.n, avg: r2(avg), best: p.best };
    }
  }

  return {
    eps: acc.n,
    avg: r2(acc.sum / acc.n),
    base,
    delta,
    top: acc.best,
    duo,
  };
}
