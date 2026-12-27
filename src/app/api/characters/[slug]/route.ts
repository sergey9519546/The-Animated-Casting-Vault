import { NextRequest, NextResponse } from 'next/server';
import { ensureCache } from '@/lib/character-cache';
import { scenePartnersFor } from '@/lib/partners';
import { filmographyFor } from '@/lib/matcher';
import { ledgerForCharacter } from '@/lib/ledger';
import { fanRankFor } from '@/lib/fan-ledger';
import { findTrope } from '@/lib/trope-cache';

export const dynamic = 'force-dynamic';

/** The 9-field dossier contract the character page (use-character-profile)
 * consumes: character + similar + scenePartners + filmography + bestOf +
 * tropeInfo + relationshipWeb + ledger + fan. The compute libs are all TTL-cached
 * server-side; one request warms them for every subsequent dossier. */
const FILMOGRAPHY_CAP = 40;  // payload diet — "Episode Filmography (40+)" label
const BEST_OF_CAP = 3;       // the "Start here" watch thread, full-join ranked
const TROPE_INFO_CAP = 24;   // the dossier renders 24 trope chips

export async function GET(_req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  try {
    const all = await ensureCache();
    const character = all.find(c => c.slug === slug);
    if (!character) {
      return NextResponse.json({ error: 'character not found' }, { status: 404 });
    }

    // similar characters: same franchise, shared shows or same alignment, ranked
    const showSet = new Set(character.shows.map((s: any) => s.show));
    const similar = all
      .filter(c => c.slug !== character.slug && c.franchise === character.franchise)
      .map(c => {
        const sharedShows = c.shows.filter((s: any) => showSet.has(s.show)).length;
        const alignBonus = c.alignment === character.alignment && character.alignment !== 'unknown' ? 1 : 0;
        return { c, score: sharedShows * 10 + alignBonus * 3 + (c.tier === 'main' ? 3 : c.tier === 'recurring' ? 2 : 0) + c.showCount };
      })
      .filter(x => x.score >= 10)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map(x => x.c);

    // scene partners — actual screen co-occurrence from episodes + film casts
    const scenePartners = await scenePartnersFor(slug, 8);

    // filmography — full join, shipped capped; bestOf ranked over the FULL
    // join (not the cap) so the watch thread can never miss a late-show gem
    const filmographyAll = await filmographyFor(slug);
    const filmography = filmographyAll.slice(0, FILMOGRAPHY_CAP);
    const bestOf = [...filmographyAll]
      .filter(e => typeof e.rating === 'number')
      .sort((a, b) => (b.rating! - a.rating!) || b.votes - a.votes)
      .slice(0, BEST_OF_CAP);

    // trope info — chips that open the right codex entry. Only dictionary-
    // confirmed matches ship a key; unknown titles are omitted so the chip
    // falls back to the raw title, giving findTrope its full loose-match
    // ladder (byTitle + deaccent scan) in the dialog route
    const tropeTitles: string[] = Array.isArray(character.tropes) ? character.tropes : [];
    const tropeInfo: Array<{ key: string; title: string }> = [];
    for (const t of tropeTitles.slice(0, TROPE_INFO_CAP)) {
      const entry = await findTrope(t);
      if (entry) tropeInfo.push({ key: entry.key, title: entry.title });
    }

    // relationship web — typed canon-opposition edges, hydrated from the cache
    const bySlug = new Map(all.map(c => [c.slug, c]));
    const relationshipWeb = (Array.isArray(character.relationships) ? character.relationships : [])
      .filter((r: any) => r && (r.type === 'opposition' || r.type === 'opposed-by'))
      .map((r: any) => {
        const c = bySlug.get(r.slug);
        return {
          slug: r.slug,
          name: c?.name || r.slug,
          alignment: c?.alignment || 'unknown',
          tier: c?.tier || 'unknown',
          type: r.type as 'opposition' | 'opposed-by',
          note: String(r.note || ''),
        };
      });

    // the Ledger block — avg / baseline / best duo from the boards' own index
    const ledger = await ledgerForCharacter(slug);

    // the fan-ledger block — rank / percentile from the SAME ordering
    // /api/fan-favorites ranks its boards by (lib/fan-ledger), so the
    // dossier's "#N of 1,889" can never disagree with the leaderboard
    const fan = await fanRankFor(slug);

    return NextResponse.json({
      character, similar, scenePartners, filmography, bestOf,
      tropeInfo, relationshipWeb, ledger,
      fan: fan ? { rank: fan.rank, pct: fan.pct, scored: fan.scored } : null,
    });
  } catch (e: any) {
    console.error('character detail failed', slug, e?.message || e);
    return NextResponse.json(
      { error: 'The dossier could not be opened. Try again in a moment.' },
      { status: 503 },
    );
  }
}
