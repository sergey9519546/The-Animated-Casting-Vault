import { NextRequest, NextResponse } from 'next/server';
import {
  findTrope, ensureTropeUsageSplit, linkifyTropeDescription,
  resolveTropeTitleLoose, tropeTitleNorm, type TropeEntry,
} from '@/lib/trope-cache';
import { db } from '@/lib/db';
import { ensureCache } from '@/lib/character-cache';
import { loadEpisodes } from '@/lib/matcher';
import { SHOW_META } from '@/lib/types';

export const dynamic = 'force-dynamic';

const TIER_RANK: Record<string, number> = { main: 0, recurring: 1, guest: 2 };
// episode chronology — mirrors the pipeline's SHOW_ORDER (sync.ts): motb
// (Mystery of the Batwoman, 2003) slots after jl (2001) and before
// batman2004 (2004), so an motb episode never sorts as NaN
const SHOW_ORDER: Record<string, number> = {
  btas: 1, stas: 2, spiderman: 3, tnba: 4, beyond: 5, jl: 6, motb: 7, batman2004: 8, jlu: 9,
};

// diacritic-tolerant title match — 'Doppelgänger Link' ≡ 'Doppelganger Link'.
// Plain lowercase equality silently dropped carriers whose stored title
// spelling diverged from the codex row's title form.
const deaccent = (v: string) => tropeTitleNorm(v);

/** List caps: the default preview keeps the dialog snappy; ?all=1 lifts it
 *  for the "Show all N" expansion (hard safety ceiling regardless — a trope
 *  played by every episode of every show must still answer in one payload). */
const PREVIEW_CAP = 30;
const ALL_CAP = 500;

/**
 * GET /api/tropes/[key] — full on-site trope entry for the Trope Codex and
 * trope chips: complete definition (laconic + multi-paragraph description
 * with other trope titles linkified into descSegments), the usage split
 * (character carriers vs episode plays), "often plays with" companions
 * (co-occurrence across this trope's carriers and episodes), the vault
 * characters that carry it, the stories (series) where it shows up —
 * aggregated across every carrier — and the episodes that play it.
 * No external redirect; the whole entry renders in-app.
 */
/** Typed Trope Atlas edge as stored in atlasData.rels — [destination
 *  title, relationship type, confidence, proof, cue?]. */
type AtlasRel = [string, string, string | number, string] | [string, string, string | number, string, string];

/** The atlas extras kept on the Trope row (scraper/atlas-import.py). */
interface AtlasData {
  cats?: string;
  media?: string;
  rels?: AtlasRel[];
  works?: Array<[string, string?]>;
  alts?: Array<{ s?: string; t?: string }>;
  exp?: string;
  fn?: string;
  cls?: [string, string?];
  note?: string;
  src?: string;
  score?: number;
}

/** Safe-parse the atlasData JSON column — a malformed or empty blob degrades
 *  to null, never to a 500 on the whole entry. */
function parseAtlas(raw: string | null | undefined): AtlasData | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? (v as AtlasData) : null;
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  try {
  // Next.js already URL-decodes route params — decoding again throws
  // URIError (a plain 500) on any literal '%'
  const { key } = await params;
  const trope = await findTrope(key);
  if (!trope) {
    return NextResponse.json({ error: 'trope not found' }, { status: 404 });
  }
  // full row per request — the shared cache is light (32.5k rows, no prose);
  // one indexed PK read brings back description + atlasData
  const row = await db.trope.findUnique({ where: { key: trope.key } });
  const description = row?.description ?? null;
  const url = row?.url || '';
  const atlas = parseAtlas(row?.atlasData);
  const listCap = req.nextUrl.searchParams.get('all') === '1' ? ALL_CAP : PREVIEW_CAP;

  // vault characters carrying this trope, ranked main → recurring → guest
  // (norm-insensitive: a carrier's stored title may spell the trope
  // differently than the codex row — umlauts, hyphens, case). Each card
  // also ships its fan rating for the dialog's amber fan-score chip
  const all = await ensureCache();
  const tropeNk = deaccent(trope.title);
  const matched = all.filter(c => (c.tropes || []).some(t => t === trope.title || deaccent(t) === tropeNk));

  // story aggregation across EVERY carrier — which series this trope plays in
  const showCounts = new Map<string, number>();
  for (const c of matched) {
    for (const s of (c.shows || []) as any[]) {
      if (!SHOW_META[s.show]) continue;
      showCounts.set(s.show, (showCounts.get(s.show) || 0) + 1);
    }
  }
  const stories = [...showCounts.entries()]
    .map(([show, count]) => ({ show, showName: SHOW_META[show]?.name || show, short: SHOW_META[show]?.short || show, count }))
    .sort((a, b) => b.count - a.count);

  // episodes that play this trope (episode-recap trope lists) — the story
  // chips in the episode browser link here for tropes no character carries.
  // loadEpisodes() shares the TTL-cached, already-parsed episode index with
  // every other consumer instead of rescanning the table per request.
  const eps = await loadEpisodes();
  const episodeHits = eps
    .filter(e => e.tropes.some(t => t === trope.title || deaccent(t) === tropeNk))
    .sort((a, b) => SHOW_ORDER[a.show] - SHOW_ORDER[b.show] || a.season - b.season || a.episode - b.episode);
  const episodes = episodeHits.slice(0, listCap).map(e => ({
    id: e.id,
    show: e.show,
    showName: SHOW_META[e.show]?.name || e.show,
    short: SHOW_META[e.show]?.short || e.show,
    season: e.season,
    episode: e.episode,
    title: e.title,
  }));

  const carriers = matched
    .map(c => ({ c, score: (TIER_RANK[c.tier] ?? 3) * 100 - c.showCount * 5 - (c.hasImage ? 2 : 0) }))
    .sort((a, b) => a.score - b.score)
    .slice(0, listCap)
    .map(({ c }) => ({
      slug: c.slug,
      name: c.name,
      franchise: c.franchise,
      tier: c.tier,
      alignment: c.alignment,
      imagePath: c.imagePath,
      btvaImage: c.btvaImage,
      hasImage: c.hasImage,
      showCount: c.showCount,
      fanScore: c.fanScore || 0,
    }));

  // usage split — carried by N characters / played in M episodes (one scan
  // per cache TTL, shared with the codex list API). On failure the two fields
  // are OMITTED (not zeroed) so the dialog falls back to the blended usage
  // number instead of claiming "carried by 0 · played in 0" for a trope the
  // vault genuinely carries
  let usageSplit: { chars: number; eps: number } | null = null;
  try {
    const split = await ensureTropeUsageSplit();
    usageSplit = split.get(tropeNk) || { chars: 0, eps: 0 };
  } catch { /* split unavailable — the blended usage number still ships */ }

  // "often plays with" — other tropes co-occurring with this one across its
  // carriers and the episodes that play it (per-request tally over rows the
  // route already holds; each character/episode counts a trope once)
  const related = relatedTropes(trope, matched, episodeHits);

  return NextResponse.json({
    trope: {
      key: trope.key,
      title: trope.title,
      laconic: trope.laconic,
      description,
      usage: trope.usage,
      hasDesc: trope.hasDesc,
      // omitted when the split scan failed — the dialog's fallback branch
      // ("N uses") covers it
      ...(usageSplit ? { charUsage: usageSplit.chars, epUsage: usageSplit.eps } : {}),
      url,
      related,
      descSegments: linkifyTropeDescription(trope.key, description),
      // ---- Trope Atlas research corpus (scraper/atlas-import.py) ----
      category: trope.category,
      ...(atlas ? {
        memberships: atlas.cats || null,
        atlasRels: (atlas.rels || []).map(r => ({
          title: r[0], type: r[1],
          conf: typeof r[2] === 'number' ? r[2] : String(r[2]),
          proof: r[3] || '',
          ...(r[4] ? { cue: r[4] } : {}),
        })),
        works: atlas.works || [],
        ...(atlas.exp ? { fullText: atlas.exp } : {}),
        ...(atlas.fn ? { narrativeFn: atlas.fn } : {}),
        ...(atlas.note ? { researchNote: atlas.note } : {}),
        ...(atlas.media ? { mediaScope: atlas.media } : {}),
        ...(atlas.alts && atlas.alts.length ? { altSource: atlas.alts[0] } : {}),
      } : {}),
    },
    characters: carriers,
    characterCount: matched.length,
    stories,
    episodes,
    episodeCount: episodeHits.length,
  });
  } catch {
    return NextResponse.json({ error: 'trope entry unavailable' }, { status: 503 });
  }
}

/** Top co-occurring tropes (min 2 shared carriers/episodes): the trope-web
 *  companions rendered as "Often plays with" chips. */
function relatedTropes(trope: TropeEntry, matched: Array<{ tropes?: string[] }>, episodeHits: Array<{ tropes: string[] }>) {
  const counts = new Map<string, { entry: TropeEntry; count: number }>();
  const tally = (titles: Iterable<string>) => {
    const seen = new Set<string>(); // one carrier/recap counts a trope once
    for (const raw of titles) {
      const entry = resolveTropeTitleLoose(raw);
      if (!entry || entry.key === trope.key || seen.has(entry.key)) continue;
      seen.add(entry.key);
      const cur = counts.get(entry.key) || { entry, count: 0 };
      cur.count++;
      counts.set(entry.key, cur);
    }
  };
  for (const c of matched) tally(c.tropes || []);
  for (const e of episodeHits) tally(e.tropes);
  return [...counts.values()]
    .filter(r => r.count >= 2)
    .sort((a, b) => b.count - a.count || b.entry.usage - a.entry.usage || a.entry.title.localeCompare(b.entry.title))
    .slice(0, 6)
    .map(r => ({ key: r.entry.key, title: r.entry.title, count: r.count }));
}
