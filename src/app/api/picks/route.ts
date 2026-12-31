import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ensureCache, type CharacterRow } from '@/lib/character-cache';
import { getCachedStories } from '@/lib/stories-cache';
import { SHOW_META, type EpisodeRecord, type EpisodesResponse } from '@/lib/types';

export const dynamic = 'force-dynamic';

// Response types live HERE on purpose: tonight's pick card is route-local
// vocabulary and lib/types.ts is owned by the grid/detail projections (same
// house pattern as /api/chemistry and /api/shared-stories).
// (Type-only exports — invisible to the runtime module, so the client can
// `import type` them without dragging Prisma into the browser bundle.)

/** One spotlighted cast member on a pick — the vault's canonical name and
 *  portrait chain (local file → BTVA hotlink), with the episode's own role. */
export interface PickFocus {
  slug: string;
  name: string;
  role: string | null;
  imagePath: string | null;
  btvaImage: string | null;
}

/** One episode worth your evening — the story row plus the score and the
 *  reasons the record can back (tonight-picks.tsx renders every claim). */
export interface TonightPick {
  id: string;
  show: string;
  showName: string;
  season: number;
  episode: number;
  title: string;
  rating: number;
  votes: number;
  logline: string | null;
  tone: string[];
  /** the first trope chips (the card is small); tropeCount keeps the "+N more" honest */
  tropes: Array<{ key: string; title: string }>;
  tropeCount: number;
  /** top-billed cast first, the spotlighted character promoted to the front */
  focus: PickFocus[];
  reasons: string[];
  /** 0-100 — IMDb rating weighted by vote confidence, plus the spotlight boost */
  score: number;
}

export interface PicksResponse {
  picks: TonightPick[];
  /** episodes the scorer considered under this lens (before the seen ledger) */
  pool: number;
  /** true when the seen ledger would have drained the pool and was ignored —
   *  the client starts a fresh cycle */
  recycled: boolean;
}

/** The show lens — the pill set in tonight-picks.tsx, in its order. */
const SHOWS = ['all', 'btas', 'tnba', 'stas', 'jl', 'jlu', 'beyond', 'batman2004', 'spiderman'];

const PICK_COUNT = 3;
/** The rotation pool: the highest-scoring fits are shuffled by the night's
 *  seed, so the board changes nightly while every lens answers the same way
 *  all day (the same inputs always give the same picks). */
const SHORTLIST = 18;
const MAX_EXCLUDE = 200;
const TROPE_CHIPS = 8;
const FOCUS_CHIPS = 4;
/** 2k votes (the "2k+" confidence pill) is full confidence; a thinner vote
 *  count keeps 80% of the rating's weight — a 9.3 from 300 votes is
 *  promising, not proven */
const FULL_CONFIDENCE_VOTES = 2000;
const BASE_WEIGHT = 0.8;
/** the spotlighted character is in the cast… */
const SPOTLIGHT_BOOST = 10;
/** …and top-billed in the episode */
const SPOTLIGHT_FOCUS_BOOST = 5;

// ------------------------------------------------------------------ source

/** The episode fields the scorer reads — one shape whether the rows come from
 *  the warm /api/stories payload or a cold read of the episode table. */
interface PickSource {
  id: string;
  show: string;
  season: number;
  episode: number;
  title: string;
  rating: number;
  votes: number;
  logline: string | null;
  tone: string[];
  tropes: Array<{ key: string; title: string }>;
  tropeCount: number;
  cast: Array<{ slug: string | null; name: string; role?: string | null; focus?: boolean }>;
}

/** Per-row JSON guard (same discipline as /api/stories). */
function safeArr<T>(v: string | null | undefined): T[] {
  try {
    const p = JSON.parse(v || '[]');
    return Array.isArray(p) ? (p as T[]) : [];
  } catch {
    return [];
  }
}

/** Codex key normalization — must agree with /api/stories' fallback keys. */
function tropeKey(title: string): string {
  return title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function fromStories(e: EpisodeRecord): PickSource {
  return {
    id: e.id, show: e.show, season: e.season, episode: e.episode, title: e.title,
    rating: typeof e.rating === 'number' && Number.isFinite(e.rating) ? e.rating : 0,
    votes: e.votes || 0,
    logline: e.logline ?? null,
    tone: Array.isArray(e.tone) ? e.tone.filter((t): t is string => typeof t === 'string') : [],
    tropes: (e.tropes || []).slice(0, TROPE_CHIPS).map(t => ({ key: t.key, title: t.title })),
    tropeCount: e.tropeCount ?? (e.tropes || []).length,
    cast: (e.characters || []).map(c => ({
      slug: typeof c.slug === 'string' && c.slug ? c.slug : null,
      name: c.name,
      role: c.role ?? null,
      focus: c.focus === true,
    })),
  };
}

async function loadSources(): Promise<PickSource[]> {
  // warm process: the Stories browser payload already carries keyed trope
  // refs and hydrated cast — ride it instead of re-reading the table
  const cached = getCachedStories() as EpisodesResponse | null;
  if (cached) return (cached.episodes || []).map(fromStories);

  // cold process: /api/stories hasn't been served yet — the same rows straight
  // from the episode table, trope titles keyed against the codex dictionary
  const [rows, dict] = await Promise.all([
    db.episode.findMany({
      select: { id: true, show: true, season: true, episode: true, title: true, rating: true, votes: true, logline: true, tone: true, tropes: true, characters: true },
    }),
    db.trope.findMany({ select: { key: true, title: true } }),
  ]);
  const keyByTitle = new Map(dict.map(t => [t.title, t.key]));
  return rows.map(r => {
    const titles = safeArr<string>(r.tropes).filter(t => typeof t === 'string' && t.trim());
    const cast = safeArr<Record<string, unknown>>(r.characters).filter(c => c && typeof c === 'object');
    return {
      id: r.id, show: r.show, season: r.season, episode: r.episode, title: r.title,
      rating: typeof r.rating === 'number' && Number.isFinite(r.rating) ? r.rating : 0,
      votes: r.votes || 0,
      logline: r.logline ?? null,
      tone: safeArr<string>(r.tone).filter((t): t is string => typeof t === 'string'),
      tropes: titles.slice(0, TROPE_CHIPS).map(t => ({ key: keyByTitle.get(t) || tropeKey(t), title: t })),
      tropeCount: titles.length,
      cast: cast.map(c => ({
        slug: typeof c.slug === 'string' && c.slug ? c.slug : null,
        name: typeof c.name === 'string' ? c.name : '',
        role: typeof c.role === 'string' ? c.role : null,
        focus: c.focus === true,
      })),
    };
  });
}

// ---------------------------------------------------------------- scoring

/** Deterministic PRNG (mulberry32) keyed by an FNV-1a string hash — the
 *  night's rotation is reproducible, never Math.random(). */
function seedOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const primaryName = (name: string) => name.split(' / ')[0].trim();

interface Scored {
  source: PickSource;
  score: number;
  reasons: string[];
}

/** The score and the reasons behind it — every line is a claim the episode
 *  record (or the show's own ranking) can back. */
function scoreOf(
  s: PickSource,
  ctx: { showRank: Map<string, number>; spotlight: CharacterRow | null },
): Scored {
  const showName = SHOW_META[s.show]?.name || s.show;
  const confidence = Math.min(1, s.votes / FULL_CONFIDENCE_VOTES);
  let score = s.rating * 10 * (BASE_WEIGHT + (1 - BASE_WEIGHT) * confidence);

  const reasons: string[] = [`IMDb ${s.rating.toFixed(1)} from ${s.votes.toLocaleString('en-US')} votes`];
  if (s.votes >= 2000) reasons.push('Backed by a large audience (2k+ votes)');
  else if (s.votes >= 1000) reasons.push('Solid audience confidence (1k+ votes)');
  else if (s.votes >= 500) reasons.push('Moderate audience confidence (500+ votes)');
  else reasons.push('A thin vote count — the rating is promising, not proven');

  const rank = ctx.showRank.get(s.id);
  if (rank === 1) reasons.push(`The top-rated ${showName} episode on record`);
  else if (rank !== undefined && rank <= 3) reasons.push(`No. ${rank} episode of ${showName} by IMDb rating`);
  else if (rank !== undefined && rank <= 10) reasons.push(`Top ten in ${showName} by IMDb rating`);

  const cast = s.cast.filter(c => c.slug);
  const billed = cast.filter(c => c.focus);
  const spotlightHit = ctx.spotlight ? cast.find(c => c.slug === ctx.spotlight!.slug) : undefined;
  if (ctx.spotlight && spotlightHit) {
    score += SPOTLIGHT_BOOST + (spotlightHit.focus ? SPOTLIGHT_FOCUS_BOOST : 0);
    reasons.push(spotlightHit.focus
      ? `Top-bills ${primaryName(ctx.spotlight.name)} — the character you spotlighted`
      : `Features ${primaryName(ctx.spotlight.name)} — the character you spotlighted`);
  } else if (billed.length > 0) {
    reasons.push(`Spotlights ${billed.slice(0, 3).map(c => primaryName(c.name)).join(', ')}`);
  }

  if (s.tropes.length > 0) {
    reasons.push(s.tropeCount > 1
      ? `${s.tropeCount} tropes on record — leads with “${s.tropes[0].title}”`
      : `Plays “${s.tropes[0].title}”`);
  }
  if (s.tone.length > 0) reasons.push(`A ${s.tone[0].toLowerCase()} story`);

  return { source: s, score: Math.round(score * 10) / 10, reasons };
}

function toPick(x: Scored, bySlug: Map<string, CharacterRow>, spotlight: string | null): TonightPick {
  const s = x.source;
  // top-billed first (stable within each group), the spotlighted character
  // promoted to the very front; portraits resolved from the vault cache
  const cast = s.cast.filter(c => c.slug && c.name.trim());
  const spotlightRow = spotlight ? cast.find(c => c.slug === spotlight) : undefined;
  const ordered = (spotlightRow ? [spotlightRow] : []).concat(cast.filter(c => c !== spotlightRow));
  const focus: PickFocus[] = [];
  const seen = new Set<string>();
  for (const c of ordered) {
    if (!c.slug || seen.has(c.slug)) continue;
    seen.add(c.slug);
    const v = bySlug.get(c.slug);
    focus.push({
      slug: c.slug,
      name: v?.name || c.name,
      role: c.role ?? null,
      imagePath: v?.imagePath ?? null,
      btvaImage: v?.btvaImage ?? null,
    });
    if (focus.length >= FOCUS_CHIPS) break;
  }
  return {
    id: s.id,
    show: s.show,
    showName: SHOW_META[s.show]?.name || s.show,
    season: s.season,
    episode: s.episode,
    title: s.title,
    rating: s.rating,
    votes: s.votes,
    logline: s.logline,
    tone: s.tone,
    tropes: s.tropes,
    tropeCount: s.tropeCount,
    focus,
    reasons: x.reasons,
    score: x.score,
  };
}

// ---------------------------------------------------------------- the route

/**
 * GET /api/picks — Tonight's Picks: a deterministic episode recommender with
 * no LLM and no quota dependency. Every candidate is scored from the
 * archive's own numbers — IMDb rating weighted by vote confidence, boosted
 * when the spotlighted character is in the cast — and the highest-scoring
 * fits rotate nightly through a date-seeded shuffle.
 *
 *   ?show=<key>         one show of the Stories archive (all by default)
 *   ?minVotes=<n>       the confidence tier (0 / 500 / 1000 / 2000)
 *   ?focus=<slug>       tilt the board toward episodes featuring a character
 *   ?exclude=<id,id,…>  this session's shown picks, so "Next three" keeps
 *                       rolling forward; ignored (recycled=true) once it would
 *                       drain the pool
 */
export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;

    const show = (sp.get('show') || 'all').trim();
    if (!SHOWS.includes(show)) {
      return NextResponse.json({ error: `unknown show (${show}) — use all or one of: ${SHOWS.filter(k => k !== 'all').join(', ')}` }, { status: 400 });
    }
    const minVotesRaw = sp.get('minVotes');
    const minVotes = minVotesRaw === null || minVotesRaw.trim() === '' ? 0 : Number(minVotesRaw);
    if (!Number.isInteger(minVotes) || minVotes < 0) {
      return NextResponse.json({ error: 'minVotes must be a non-negative integer' }, { status: 400 });
    }

    const [sources, vault] = await Promise.all([loadSources(), ensureCache()]);
    const bySlug = new Map(vault.map(c => [c.slug, c]));
    const spotlightSlug = (sp.get('focus') || '').trim().toLowerCase();
    const spotlight = spotlightSlug ? bySlug.get(spotlightSlug) ?? null : null;
    if (spotlightSlug && !spotlight) {
      return NextResponse.json({ error: 'spotlight character not found in the vault' }, { status: 404 });
    }

    // the lens: show + confidence tier (the spotlight only tilts the score)
    let candidates = sources.filter(s => (show === 'all' || s.show === show) && s.rating > 0 && s.votes >= minVotes);
    const pool = candidates.length;

    // the seen ledger — recycle when it would leave fewer picks than the
    // lens can still offer (same contract as Surprise me's progressive fallback)
    const exclude = new Set(
      (sp.get('exclude') || '').split(',').map(id => id.trim()).filter(Boolean).slice(0, MAX_EXCLUDE),
    );
    let recycled = false;
    let remaining = candidates.filter(s => !exclude.has(s.id));
    if (remaining.length < Math.min(PICK_COUNT, candidates.length)) {
      remaining = candidates;
      recycled = true;
    }

    // where each episode sits in its own show — the "top rated in <show>" reason
    const showRank = new Map<string, number>();
    const byShow = new Map<string, PickSource[]>();
    for (const s of sources) {
      if (s.rating <= 0) continue;
      const list = byShow.get(s.show) || [];
      list.push(s);
      byShow.set(s.show, list);
    }
    for (const list of byShow.values()) {
      list.slice().sort((a, b) => b.rating - a.rating || b.votes - a.votes || a.id.localeCompare(b.id))
        .forEach((s, i) => showRank.set(s.id, i + 1));
    }

    const scored: Scored[] = remaining
      .map(s => scoreOf(s, { showRank, spotlight }))
      .sort((a, b) => b.score - a.score || a.source.id.localeCompare(b.source.id));

    // the night's rotation: shuffle only the shortlist, then present the
    // picks in score order so the card ranking still reads as quality
    const shortlist = scored.slice(0, SHORTLIST);
    const rng = mulberry32(seedOf(`${Math.floor(Date.now() / 86_400_000)}|${show}|${minVotes}|${spotlightSlug}`));
    for (let i = shortlist.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [shortlist[i], shortlist[j]] = [shortlist[j], shortlist[i]];
    }
    const picks = shortlist
      .slice(0, PICK_COUNT)
      .sort((a, b) => b.score - a.score || a.source.id.localeCompare(b.source.id))
      .map(x => toPick(x, bySlug, spotlightSlug));

    const body: PicksResponse = { picks, pool, recycled };
    return NextResponse.json(body);
  } catch (e) {
    console.error('[picks]', e);
    return NextResponse.json({ error: 'picks unavailable' }, { status: 503 });
  }
}
