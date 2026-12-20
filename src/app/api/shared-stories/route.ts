import { NextRequest, NextResponse } from 'next/server';
import { readFileSync } from 'fs';
import { join } from 'path';
import { db } from '@/lib/db';
import { SHOW_META } from '@/lib/types';

export const dynamic = 'force-dynamic';

/** Defensive ceilings — today's max pair is ~122 episodes / a handful of
 *  films, but the archive grows and the dialog list stays scrollable. */
const MAX_EPISODES = 150;
const MAX_FILMS = 20;

// Response types live HERE on purpose: the shared-stories readout is
// route-local vocabulary and lib/types.ts is owned by the grid/detail
// projections (same house pattern as /api/chemistry).
// (Type-only exports — invisible to the runtime module, so the client can
// `import type` them without dragging Prisma into the browser bundle.)
export interface SharedEpisode {
  id: string;
  show: string;
  showName: string;
  season: number;
  episode: number;
  title: string;
  rating: number;
  airDate: string | null;
  focusA: boolean;
  focusB: boolean;
}

export interface SharedFilm {
  id: string;
  title: string;
  year: number;
  show: string;
}

export interface SharedStoriesResponse {
  a: { slug: string; name: string };
  b: { slug: string; name: string };
  episodes: SharedEpisode[];
  films: SharedFilm[];
}

interface FilmCastEntry { slug: string | null }
interface FilmRecord { id: string; title: string; year: number; show: string; cast: FilmCastEntry[] }

/** Feature-film cast sheets — same source the sync worker and the Stories
 *  view read. A missing/corrupt file degrades to "no films", never a 500. */
function loadFilms(): FilmRecord[] {
  try {
    const raw = readFileSync(join(process.cwd(), 'scraper', 'data', 'films.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.films) ? parsed.films : [];
  } catch {
    return [];
  }
}

/** First "September 5, 1992" style date inside an airDate string ("…
 *  (Part 1), September 12, 1992 (Part 2)" sorts by its premiere) — the same
 *  read the dossier's debut logic makes. Unreadable dates sort last. */
function airDateSortKey(d: string | null): number | null {
  if (!d) return null;
  const m = d.match(/[A-Z][a-z]+ \d{1,2}, \d{4}/);
  const t = m ? Date.parse(m[0]) : Date.parse(d);
  return Number.isFinite(t) ? t : null;
}

/**
 * GET /api/shared-stories?a=<slug>&b=<slug> — the shared-stories drill-down.
 * The Scene Partners strip counts co-occurrence; this route lists the actual
 * episodes and films behind the number: every produced story whose cast
 * (Episode.characters refs / film cast sheets) carries BOTH slugs. Each
 * episode also flags whether either half of the pair carried a focus credit.
 */
export async function GET(req: NextRequest) {
  try {
    const a = (req.nextUrl.searchParams.get('a') || '').trim().toLowerCase();
    const b = (req.nextUrl.searchParams.get('b') || '').trim().toLowerCase();
    if (!a || !b || a === b) {
      return NextResponse.json({ error: 'provide two different character slugs (?a=slug&b=slug)' }, { status: 400 });
    }

    // both halves must exist as vault characters — the dialog needs their
    // names and a slug typo shouldn't return an empty-but-200 archive
    const [rowA, rowB] = await Promise.all([
      db.character.findFirst({ where: { slug: a }, select: { slug: true, name: true } }),
      db.character.findFirst({ where: { slug: b }, select: { slug: true, name: true } }),
    ]);
    if (!rowA || !rowB) {
      return NextResponse.json({ error: 'one or both characters were not found in the vault' }, { status: 404 });
    }

    // episodes whose cast lists carry both slugs (linked entries only —
    // unlinked cast rows have empty slugs and can't be paired)
    const episodes: SharedEpisode[] = [];
    const rows = await db.episode.findMany({
      select: { id: true, show: true, season: true, episode: true, title: true, rating: true, airDate: true, characters: true },
    });
    for (const row of rows) {
      let cast: { slug?: string; focus?: boolean }[] = [];
      try { cast = JSON.parse(row.characters || '[]'); } catch { continue; }
      const entryA = cast.find(c => c.slug === a);
      const entryB = cast.find(c => c.slug === b);
      if (!entryA || !entryB) continue;
      episodes.push({
        id: row.id,
        show: row.show,
        showName: SHOW_META[row.show]?.name || row.show,
        season: row.season,
        episode: row.episode,
        title: row.title,
        rating: row.rating,
        airDate: row.airDate ?? null,
        focusA: Boolean(entryA.focus),
        focusB: Boolean(entryB.focus),
      });
    }
    episodes.sort((x, y) => {
      const ta = airDateSortKey(x.airDate);
      const tb = airDateSortKey(y.airDate);
      if (ta === null && tb === null) return 0;
      if (ta === null) return 1;   // nulls last
      if (tb === null) return -1;
      if (ta !== tb) return ta - tb;
      return x.show.localeCompare(y.show) || x.season - y.season || x.episode - y.episode;
    });

    // feature films both appear in (cast sheets straight from films.json)
    const films: SharedFilm[] = loadFilms()
      .filter(f => {
        const slugs = new Set((f.cast || []).map(c => c?.slug).filter(Boolean));
        return slugs.has(a) && slugs.has(b);
      })
      .map(f => ({ id: f.id, title: f.title, year: f.year, show: f.show }))
      .sort((x, y) => x.year - y.year)
      .slice(0, MAX_FILMS);

    const response: SharedStoriesResponse = {
      a: { slug: rowA.slug, name: rowA.name },
      b: { slug: rowB.slug, name: rowB.name },
      episodes: episodes.slice(0, MAX_EPISODES),
      films,
    };
    return NextResponse.json(response);
  } catch {
    return NextResponse.json({ error: 'shared stories unavailable' }, { status: 503 });
  }
}
