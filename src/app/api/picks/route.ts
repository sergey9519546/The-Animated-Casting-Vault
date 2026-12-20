import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ensureCache } from '@/lib/character-cache';

export const dynamic = 'force-dynamic';

/**
 * Tonight's Picks — the deterministic episode recommender. No LLM, no
 * quota dependency: every pick is scored from the archive's own numbers
 * (IMDb rating weighted by vote confidence), boosted when it spotlights a
 * chosen character, and explained with reasons assembled from the record
 * itself. If a selection can't be justified by data, it doesn't ship.
 *
 * GET /api/picks?show=all|<key>&focus=<slug>&minVotes=0|500|1000|2000&exclude=<ids>
 *   show     — restrict to one show (default: the whole vault)
 *   focus    — a character slug; episodes spotlightting them are boosted
 *   minVotes — audience-confidence floor (0 / 500 / 1000 / 2000)
 *   exclude  — episode ids already rolled this session; when the exclusion
 *              would drain the pool below 3, it is ignored and recycled=true
 *              tells the client to reset its ledger (same contract as
 *              /api/random)
 */

interface PickCharacter {
  slug: string;
  name: string;
  role: string | null;
  imagePath: string | null;
  btvaImage: string | null;
}

interface Pick {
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
  tropes: { key: string; title: string }[];
  tropeCount: number;
  focus: PickCharacter[];
  reasons: string[];
  score: number;
}

// deaccent-transliterate — must agree with the codex key normalization
// (stories route's tropeKey) so chips open the right on-site entry
function tropeKeyOf(title: string): string {
  return title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function formatVotes(v: number): string {
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(v);
}

// show names — mirrors lib/matcher's SHOW_NAME (kept local so the route has
// no import weight beyond the data it actually needs)
const SHOW_NAME: Record<string, string> = {
  btas: 'Batman: The Animated Series',
  tnba: 'The New Batman Adventures',
  beyond: 'Batman Beyond',
  stas: 'Superman: The Animated Series',
  jl: 'Justice League',
  jlu: 'Justice League Unlimited',
  batman2004: 'The Batman (2004)',
  spiderman: 'Spider-Man (1994)',
};

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const show = sp.get('show') || 'all';
    const focusSlug = (sp.get('focus') || '').trim().slice(0, 80);
    const minVotes = Math.max(0, Math.min(5000, parseInt(sp.get('minVotes') || '0', 10) || 0));
    const excludeRaw = (sp.get('exclude') || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 60);
    const exclude = new Set(excludeRaw);

    const rows = await db.episode.findMany();
    const characters = await ensureCache();
    const bySlug = new Map(characters.map(c => [c.slug, c]));

    // the focus character's display name (for the boost reason)
    const focusChar = focusSlug ? bySlug.get(focusSlug) : null;
    const focusName = focusChar ? String(focusChar.name || '').split(' / ')[0] : null;

    type Eligible = {
      id: string; show: string; season: number; episode: number;
      title: string; rating: number; votes: number; logline: string | null;
      tone: string[]; tropes: string[]; cast: any[]; score: number; spotlight: boolean;
    };
    let pool: Eligible[] = [];
    for (const r of rows) {
      if (show !== 'all' && r.show !== show) continue;
      if (typeof r.rating !== 'number' || !Number.isFinite(r.rating)) continue;
      if (r.votes < minVotes) continue;
      const cast = JSON.parse(r.characters || '[]') as any[];
      const tropes = JSON.parse(r.tropes || '[]') as string[];
      const tone = JSON.parse(r.tone || '[]') as string[];
      // confidence-weighted quality: a 9.4 with 3.8k votes outranks a 9.4
      // with 200 — the log term keeps the weighting honest, not absolute
      let score = r.rating * Math.log10(r.votes + 10);
      let spotlight = false;
      if (focusSlug) {
        const mine = cast.find(c => c?.slug === focusSlug);
        if (mine) {
          score += mine.focus ? 2.5 : 1.0; // spotlight beats cameo
          spotlight = !!mine.focus;
        }
      }
      pool.push({
        id: r.id, show: r.show,
        season: r.season, episode: r.episode, title: r.title,
        rating: r.rating, votes: r.votes, logline: r.logline,
        tone, tropes, cast, score, spotlight,
      });
    }

    // exclusion drain guard — a session ledger must never kill the button
    let recycled = false;
    const fresh = pool.filter(e => !exclude.has(e.id));
    if (fresh.length < 3 && pool.length >= 3 && exclude.size > 0) {
      recycled = true;
    } else {
      pool = fresh;
    }

    pool.sort((a, b) => b.score - a.score || b.rating - a.rating || b.votes - a.votes);

    // diversity pass: with no show filter, one pick per show where possible
    // (three different universes beat a JLU sweep); inside one show,
    // prefer different seasons — a rewatch block, not a season finale run
    const picks: Eligible[] = [];
    const showsUsed = new Set<string>();
    const seasonsUsed = new Set<number>();
    const enoughAlternatives = (used: (e: Eligible) => boolean) =>
      pool.filter(e => !picks.includes(e) && !used(e)).length >= 3 - picks.length;
    for (const e of pool) {
      if (picks.length >= 3) break;
      if (show === 'all') {
        if (showsUsed.has(e.show) && enoughAlternatives(x => showsUsed.has(x.show))) continue;
        showsUsed.add(e.show);
      } else {
        if (seasonsUsed.has(e.season) && enoughAlternatives(x => seasonsUsed.has(x.season))) continue;
        seasonsUsed.add(e.season);
      }
      picks.push(e);
    }
    // fallback: fill any shortfall ignoring diversity (small pools)
    for (const e of pool) {
      if (picks.length >= 3) break;
      if (!picks.includes(e)) picks.push(e);
    }

    const out: Pick[] = picks.map(e => {
      const focusCast = e.cast.filter(c => c?.focus && c.slug).slice(0, 3) as any[];
      const focus: PickCharacter[] = focusCast.map(c => {
        const full = bySlug.get(c.slug);
        return {
          slug: c.slug,
          name: String(c.name || c.slug).split(' / ')[0],
          role: c.role || null,
          imagePath: full?.imagePath ?? null,
          btvaImage: full?.btvaImage ?? null,
        };
      });

      // the honest "why" — every reason is a claim the record can back
      const reasons: string[] = [];
      if (e.rating >= 9.0) reasons.push(`One of the vault's highest-rated episodes — ${e.rating.toFixed(1)}/10 on IMDb`);
      else if (e.rating >= 8.5) reasons.push(`A ${SHOW_NAME[e.show] || ''} classic by the numbers — ${e.rating.toFixed(1)}/10`);
      else reasons.push(`Solidly rated at ${e.rating.toFixed(1)}/10`);
      if (e.votes >= 1000) reasons.push(`Backed by ${formatVotes(e.votes)} audience votes`);
      if (e.spotlight && focusName) reasons.push(`Spotlights ${focusName}`);
      else if (focusSlug && e.cast.some(c => c?.slug === focusSlug) && focusName) reasons.push(`Features ${focusName}`);
      if (focus.length > 0) reasons.push(`Carried by ${focus.map(f => f.name).join(' and ')}`);
      if (e.tropes.length >= 20) reasons.push(`A dense story — ${e.tropes.length} trope markers on record`);
      if (e.tone[0]) reasons.push(`A ${String(e.tone[0]).toLowerCase()} story`);

      return {
        id: e.id,
        show: e.show,
        showName: SHOW_NAME[e.show] || e.show,
        season: e.season,
        episode: e.episode,
        title: e.title,
        rating: e.rating,
        votes: e.votes,
        logline: e.logline,
        tone: e.tone,
        tropes: e.tropes.slice(0, 4).map(t => ({ key: tropeKeyOf(t), title: t })),
        tropeCount: e.tropes.length,
        focus,
        reasons: reasons.slice(0, 4),
        score: Math.round(e.score * 100) / 100,
      };
    });

    return NextResponse.json(
      { picks: out, pool: pool.length, recycled, focus: focusSlug || null, show, minVotes },
      { headers: { 'Cache-Control': 'private, max-age=120' } },
    );
  } catch (e: any) {
    return NextResponse.json(
      { error: 'The pick engine could not read the episode archive.', detail: String(e?.message || '').slice(0, 200) },
      { status: 500 },
    );
  }
}
