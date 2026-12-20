import { NextRequest, NextResponse } from 'next/server';
import { ensureCache } from '@/lib/character-cache';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET(_req: NextRequest) {
  try {
  const all = await ensureCache();
  const showMap: Record<string, string> = {};
  for (const c of all) for (const s of c.shows) showMap[s.show] = s.showName;

  const looks = all.reduce((a, c) => a + (c.gallery?.length || 0), 0);

  const dbCount = await db.character.count();
  // produced-episode count — the Stories archive size (same table /api/stories
  // serves); one cheap indexed count per stats fetch. datedEpisodes powers
  // the air-date chronology (the 2026-12 Wikipedia enrichment completed it:
  // every episode now carries its original broadcast date)
  const episodes = await db.episode.count();
  const datedEpisodes = await db.episode.count({ where: { airDate: { not: null } } });

  return NextResponse.json({
    characters: all.length,
    // casting classes: the unnamed background-extras pool ("Guard 1"…) kept
    // as its own browsable class; feature films = wiki cast-sheet integration
    extras: all.filter(c => (c.roleClass || 'named') === 'extra').length,
    films: new Set(all.flatMap(c => c.shows).filter((s: any) => s.section === 'film').map((s: any) => s.show)).size,
    dbCount,
    episodes,
    datedEpisodes,
    withImages: all.filter(c => c.hasImage).length,
    withBackstories: all.filter(c => c.backstory).length,
    curated: all.filter(c => c.curated).length,
    multiShow: all.filter(c => c.showCount > 1).length,
    shows: Object.keys(showMap).length,
    showList: Object.entries(showMap).map(([key, name]) => ({ key, name })),
    looks,
    withGalleries: all.filter(c => (c.gallery?.length || 0) > 0).length,
    heroes: all.filter(c => c.alignment === 'hero').length,
    villains: all.filter(c => c.alignment === 'villain').length,
    antiheroes: all.filter(c => c.alignment === 'antihero').length,
    fanScored: all.filter(c => (c.fanScore || 0) > 0).length,
    fanFavorites: all.filter(c => (c.fanScore || 0) >= 78).length,
    cultFavorites: all.filter(c => c.fanLabel === 'Cult Favorite').length,
    withBibles: all.filter(c => c.narrative?.logline).length,
  });
  } catch (e) {
    // never swallow the root cause again — post-recycle 503s here were
    // undiagnosable for weeks because this catch was silent
    console.error('stats route failed:', e);
    return NextResponse.json({ error: 'stats unavailable' }, { status: 503 });
  }
}
