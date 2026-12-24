import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ensureCache, type CharacterRow } from '@/lib/character-cache';
import { findTrope } from '@/lib/trope-cache';
import { SHOW_META, type AtlasTropeRel, type TropeCarrier, type TropeDescSegment, type TropeEpisode, type TropeRelated, type TropeStory } from '@/lib/types';
import type { TropeDetailResponse } from '@/lib/types';

export const dynamic = 'force-dynamic';

// The detail contract (TropeDetailResponse — trope + carriers + stories +
// episodes + counts) is shared vocabulary: the store, the codex list and the
// dialog agree on it, so it lives in lib/types.ts. Re-exported here so a
// client can `import type` it from the route that serves it, the same way
// /api/chemistry and /api/shared-stories publish their contracts.
export type { TropeDetailResponse } from '@/lib/types';

/** Roster cap — the dialog renders carriers as chips; characterCount keeps
 *  the "+N more carriers" line honest. */
const CARRIER_CAP = 24;
/** The dialog scrolls 12 rows before "+N more"; episodeCount carries the rest. */
const EPISODE_CAP = 30;
const RELATED_CAP = 8;
/** Longest prose phrase tried against the dictionary — TVTropes titles run
 *  to seven words ("What the Hell Are You?", "Friends" Rent Control…) */
const MAX_PHRASE_WORDS = 7;
/** Links per description — the write-up stays readable, the payload stays lean */
const MAX_LINKS = 60;
/** Occurrence scan ceiling across all matched titles (a long write-up repeating a title) */
const MAX_OCCURRENCES = 500;
/** SQLite's bound-parameter budget — candidate titles are looked up in chunks */
const SQLITE_CHUNK = 500;

/** Codex key normalization — must agree with lib/trope-cache and /api/stories. */
function normKey(s: string): string {
  return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function safeParse<T>(v: string | null | undefined): T | null {
  if (!v) return null;
  try { return JSON.parse(v) as T; } catch { return null; }
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

function toCarrier(c: CharacterRow): TropeCarrier {
  return {
    slug: c.slug,
    name: c.name,
    franchise: c.franchise,
    tier: c.tier,
    alignment: c.alignment,
    imagePath: c.imagePath ?? null,
    btvaImage: c.btvaImage ?? null,
    hasImage: c.hasImage,
    showCount: c.showCount,
  };
}

/** The Trope Atlas research record (Trope.atlasData JSON, written by
 *  scraper/atlas-import.py): index memberships, media scope, typed
 *  relationship edges, real works, alternate sources, the full captured text
 *  and the authored narrative function / research note. Every field is
 *  optional — an atlas-less row simply has none of them. */
interface AtlasData {
  cats?: unknown;
  media?: unknown;
  rels?: unknown;
  works?: unknown;
  alts?: unknown;
  exp?: unknown;
  fn?: unknown;
  note?: unknown;
}

function atlasRels(raw: unknown): AtlasTropeRel[] {
  if (!Array.isArray(raw)) return [];
  const out: AtlasTropeRel[] = [];
  for (const e of raw) {
    // [destination title, type, confidence, proof, cue?]
    if (!Array.isArray(e)) continue;
    const title = strOrNull(e[0]);
    const type = strOrNull(e[1]);
    if (!title || !type) continue;
    const rel: AtlasTropeRel = { title, type, conf: e[2] as string | number, proof: str(e[3]) };
    const cue = strOrNull(e[4]);
    if (cue) rel.cue = cue;
    out.push(rel);
  }
  return out;
}

/**
 * Split a description into plain text and linked trope mentions. Candidate
 * phrases (1-7 consecutive words, punctuation-trimmed, starting on a capital,
 * digit or quote — the shape of every Main/ title) are matched EXACTLY
 * against the dictionary's titles, longest match wins, and the trope's own
 * title never links to itself. Returns null when nothing links, so the
 * dialog keeps its paragraph rendering for link-free write-ups.
 */
async function linkify(description: string, selfKey: string): Promise<TropeDescSegment[] | null> {
  const words: Array<{ start: number; end: number }> = [];
  for (const m of description.matchAll(/\S+/g)) {
    const start = m.index ?? 0;
    words.push({ start, end: start + m[0].length });
  }
  const candidates = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    if (!/[A-Z0-9"'(\[]/.test(description[words[i].start])) continue;
    const limit = Math.min(words.length, i + MAX_PHRASE_WORDS);
    for (let j = i; j < limit; j++) {
      const phrase = description
        .slice(words[i].start, words[j].end)
        .replace(/^[\s("'“‘\[]+/, '')
        .replace(/[\s,.;:!?)\]}'”’]+$/, '');
      if (phrase.includes(' ') || phrase.length >= 4) candidates.add(phrase);
    }
  }
  if (candidates.size === 0) return null;

  const keyByTitle = new Map<string, string>();
  const list = [...candidates];
  for (let i = 0; i < list.length; i += SQLITE_CHUNK) {
    const rows = await db.trope.findMany({
      where: { title: { in: list.slice(i, i + SQLITE_CHUNK) } },
      select: { key: true, title: true },
    });
    for (const r of rows) keyByTitle.set(r.title, r.key);
  }
  if (keyByTitle.size === 0) return null;

  // every occurrence of every matched title; overlaps resolve longest-first
  const hits: Array<{ start: number; end: number; key: string }> = [];
  for (const [title, key] of keyByTitle) {
    if (key === selfKey) continue;
    let from = 0;
    while (hits.length < MAX_OCCURRENCES) {
      const at = description.indexOf(title, from);
      if (at < 0) break;
      // word boundaries on both sides — "Hero" must not link inside "Heroic"
      const before = at > 0 ? description[at - 1] : ' ';
      const after = at + title.length < description.length ? description[at + title.length] : ' ';
      if (!/[A-Za-z0-9]/.test(before) && !/[A-Za-z0-9]/.test(after)) {
        hits.push({ start: at, end: at + title.length, key });
      }
      from = at + 1;
    }
  }
  if (hits.length === 0) return null;
  hits.sort((a, b) => a.start - b.start || b.end - a.end);

  const segments: TropeDescSegment[] = [];
  let cursor = 0;
  let links = 0;
  for (const h of hits) {
    if (h.start < cursor) continue; // inside the previous (longer) match
    if (links >= MAX_LINKS) break;
    if (h.start > cursor) segments.push({ text: description.slice(cursor, h.start) });
    segments.push({ text: description.slice(h.start, h.end), tropeKey: h.key });
    cursor = h.end;
    links++;
  }
  if (links === 0) return null;
  if (cursor < description.length) segments.push({ text: description.slice(cursor) });
  return segments;
}

/**
 * "Often plays with" — tropes that share carriers and episodes with this one.
 * Every vault character carrying the trope votes once per other trope they
 * carry; every episode playing it votes once per other trope it tags. The
 * blended total ranks the companions.
 */
function relatedTropes(target: string, carriers: CharacterRow[], episodes: Array<{ tropes: string[] }>): Map<string, { count: number; title: string }> {
  const tally = new Map<string, { count: number; title: string }>();
  const vote = (titles: string[]) => {
    const seen = new Set<string>();
    for (const t of titles) {
      const k = normKey(t);
      if (!k || k === target || seen.has(k)) continue;
      seen.add(k);
      const entry = tally.get(k) || { count: 0, title: t };
      entry.count += 1;
      tally.set(k, entry);
    }
  };
  for (const c of carriers) vote(c.tropes || []);
  for (const e of episodes) vote(e.tropes);
  return tally;
}

/**
 * GET /api/tropes/[key] — one Trope Codex entry: the dictionary record
 * (definition, laconic line, Trope Atlas research), the vault characters who
 * carry it, the episodes that play it, the shows it lives in and the tropes
 * it pairs with. The segment is the codex key OR a raw title — findTrope's
 * loose-match ladder resolves a character trope the dictionary hasn't keyed
 * yet. 404 for anything the codex doesn't know.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  try {
    const { key: raw } = await params;
    const asked = (raw || '').trim();
    if (!asked) {
      return NextResponse.json({ error: 'provide a trope key or title' }, { status: 400 });
    }
    const entry = await findTrope(asked);
    if (!entry) {
      return NextResponse.json({ error: 'trope not found in the codex' }, { status: 404 });
    }
    // the cache projection carries the lookup fields; the description and the
    // atlas record live on the full row
    const row = await db.trope.findUnique({ where: { key: entry.key } });
    const target = normKey(entry.title);
    const description = row?.description ?? null;

    // ---- carriers + shows (every vault character whose trope DNA has it) ----
    const all = await ensureCache();
    const carriers: CharacterRow[] = [];
    for (const c of all) {
      const titles = Array.isArray(c.tropes) ? c.tropes : [];
      if (titles.some(t => normKey(String(t ?? '')) === target)) carriers.push(c);
    }
    carriers.sort((a, b) => (b.fanScore || 0) - (a.fanScore || 0) || a.name.localeCompare(b.name));
    const characters = carriers.slice(0, CARRIER_CAP).map(toCarrier);

    const showCounts = new Map<string, number>();
    for (const c of carriers) {
      const seen = new Set<string>();
      for (const s of c.shows || []) {
        const show = strOrNull(s?.show);
        if (!show || seen.has(show)) continue;
        seen.add(show);
        showCounts.set(show, (showCounts.get(show) || 0) + 1);
      }
    }
    const stories: TropeStory[] = [...showCounts.entries()]
      .map(([show, count]) => ({
        show,
        showName: SHOW_META[show]?.name || show,
        short: SHOW_META[show]?.short || '',
        count,
      }))
      .sort((a, b) => b.count - a.count || a.showName.localeCompare(b.showName));

    // ---- episodes whose recap trope lists play it ----
    const epRows = await db.episode.findMany({
      select: { id: true, show: true, season: true, episode: true, title: true, rating: true, tropes: true },
    });
    const playing: Array<TropeEpisode & { rating: number }> = [];
    const episodeTropes: string[][] = [];
    for (const r of epRows) {
      const titles = safeParse<string[]>(r.tropes) || [];
      if (!titles.some(t => normKey(String(t ?? '')) === target)) continue;
      episodeTropes.push(titles);
      playing.push({
        id: r.id,
        show: r.show,
        showName: SHOW_META[r.show]?.name || r.show,
        short: SHOW_META[r.show]?.short || '',
        season: r.season,
        episode: r.episode,
        title: r.title,
        rating: r.rating,
      });
    }
    // best-rated first — the dialog's "Played in" list leads with the strongest examples
    playing.sort((a, b) => b.rating - a.rating || a.title.localeCompare(b.title));

    // ---- companions ----
    const related: TropeRelated[] = [];
    const tally = [...relatedTropes(target, carriers, episodeTropes.map(tropes => ({ tropes }))).values()]
      .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title))
      .slice(0, RELATED_CAP);
    for (const t of tally) {
      const hit = await findTrope(t.title);
      related.push({ key: hit?.key || normKey(t.title), title: hit?.title || t.title, count: t.count });
    }

    // ---- Trope Atlas research (atlasData JSON) ----
    const atlas: AtlasData | null = safeParse<AtlasData>(row?.atlasData);
    const alt = Array.isArray(atlas?.alts) && isObj(atlas?.alts[0]) ? atlas.alts[0] : null;

    const trope = {
      key: entry.key,
      title: entry.title,
      laconic: entry.laconic ?? row?.laconic ?? null,
      description,
      usage: row?.usage ?? 0,
      hasDesc: row?.hasDesc ?? false,
      charUsage: carriers.length,
      epUsage: playing.length,
      url: row?.url ?? null,
      related,
      descSegments: description ? await linkify(description, entry.key) : null,
      category: row?.category ?? null,
      memberships: strOrNull(atlas?.cats),
      atlasRels: atlasRels(atlas?.rels),
      works: Array.isArray(atlas?.works)
        ? atlas.works.filter(w => Array.isArray(w) && typeof w[0] === 'string').map(w => [w[0], typeof w[1] === 'string' ? w[1] : undefined] as [string, string?])
        : undefined,
      fullText: strOrNull(atlas?.exp) ?? undefined,
      narrativeFn: strOrNull(atlas?.fn) ?? undefined,
      researchNote: strOrNull(atlas?.note) ?? undefined,
      mediaScope: strOrNull(atlas?.media) ?? undefined,
      altSource: alt ? { s: strOrNull(alt.s) ?? undefined, t: strOrNull(alt.t) ?? undefined } : undefined,
    };

    const body: TropeDetailResponse = {
      trope,
      characters,
      characterCount: carriers.length,
      stories,
      episodes: playing.slice(0, EPISODE_CAP).map(({ rating: _rating, ...ep }) => ep),
      episodeCount: playing.length,
    };
    return NextResponse.json(body);
  } catch (e) {
    console.error('trope detail failed', e);
    return NextResponse.json({ error: 'trope detail unavailable' }, { status: 503 });
  }
}
