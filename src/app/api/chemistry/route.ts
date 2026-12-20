import { NextRequest, NextResponse } from 'next/server';
import { ensureCache } from '@/lib/character-cache';
import { loadEpisodes } from '@/lib/matcher';
import { archetypeOf } from '@/lib/archetype';

export const dynamic = 'force-dynamic';

/** One half of the pair readout — identity + the casting archetype the
 *  chemistry table reasons over. */
export interface ChemistryMember {
  slug: string;
  name: string;
  imagePath: string | null;
  btvaImage: string | null;
  alignment: string;
  archetype: string;
  roleType: string | null;
  franchise: string;
  tier: string;
}

/** One deterministic signal card. */
export interface ChemistrySignal {
  key: string;
  label: string;
  detail: string;
  status: 'spark' | 'friction' | 'neutral';
}

export interface ChemistryResponse {
  pair: [ChemistryMember, ChemistryMember];
  signals: ChemistrySignal[];
  verdict: string;
}

/** Deterministic archetype-pair table — the "role chemistry" signal. */
function roleChemistry(a: string, b: string): { status: ChemistrySignal['status']; note: string } {
  const pair = [a, b].sort().join('+');
  if (pair === 'hero+villain') return { status: 'spark', note: 'The eternal dance — a hero with their natural opposite' };
  if (pair === 'villain+villain') return { status: 'friction', note: 'Two villains means a betrayal by act three' };
  if (pair === 'antihero+villain' || pair === 'antihero+crime') return { status: 'spark', note: 'Morally gray against outright dark — instant tension worth watching' };
  if (pair === 'crime+law') return { status: 'friction', note: 'Cop-and-crook friction, built into the roles' };
  if (pair === 'hero+hero') return { status: 'neutral', note: 'A straight team-up — reliable, low-heat' };
  if (pair === 'mentor+sidekick' || pair === 'mentor+hero') return { status: 'spark', note: 'A teaching bond with built-in stakes' };
  return { status: 'neutral', note: 'The roles coexist without built-in heat — the story makes the chemistry' };
}

/**
 * Pair chemistry — the exploratory companion to the whole-cast readout.
 * GET /api/chemistry?slugs=a,b answers with five deterministic signals
 * (shared stories, canon opposition, trope DNA, role chemistry, fan
 * gravity) plus a verdict — all BEFORE either character is pinned to the
 * desk. No LLM, instant, works while quota is exhausted.
 */
export async function GET(req: NextRequest) {
  try {
    const raw = req.nextUrl.searchParams.get('slugs') || '';
    const slugs = raw.split(',').map(s => s.trim()).filter(Boolean);
    if (slugs.length !== 2 || slugs[0] === slugs[1]) {
      return NextResponse.json({ error: 'slugs must name exactly two distinct characters' }, { status: 400 });
    }

    const all = await ensureCache();
    const bySlug = new Map(all.map(c => [c.slug, c]));
    const rows = slugs.map(s => bySlug.get(s));
    if (rows.some(r => !r)) {
      return NextResponse.json({ error: 'one of the characters is not in the vault' }, { status: 404 });
    }
    const [ca, cb] = rows as [NonNullable<typeof rows[0]>, NonNullable<typeof rows[0]>];

    const member = (c: typeof ca): ChemistryMember => ({
      slug: c.slug, name: c.name, imagePath: c.imagePath, btvaImage: c.btvaImage,
      alignment: c.alignment, archetype: archetypeOf(c.roleType), roleType: c.roleType,
      franchise: c.franchise, tier: c.tier,
    });

    // 1) shared stories — actual screen co-occurrence
    const episodes = await loadEpisodes();
    const shared = episodes.filter(e =>
      (e.cast || []).some(m => m.slug === ca.slug) && (e.cast || []).some(m => m.slug === cb.slug),
    );
    const sharedSample = shared[0]?.title;

    // 2) canon opposition — typed relationship edges
    const opposes = (x: typeof ca, y: typeof ca) =>
      (x.relationships || []).some((r: any) =>
        (r.type === 'opposition' || r.type === 'opposed-by') && r.to === y.slug);
    const opposition = opposes(ca, cb) || opposes(cb, ca);

    // 3) trope DNA — shared TVTropes titles
    const ta = new Set(ca.tropes || []);
    const sharedTropes = (cb.tropes || []).filter(t => ta.has(t));

    // 4) role chemistry — the archetype-pair table
    const role = roleChemistry(archetypeOf(ca.roleType), archetypeOf(cb.roleType));

    // 5) fan gravity — the audience's existing investment
    const fanAvg = ((ca.fanScore || 0) + (cb.fanScore || 0)) / 2;

    const signals: ChemistrySignal[] = [
      {
        key: 'stories', label: 'Shared stories',
        detail: shared.length >= 3
          ? 'Screen-tested: ' + shared.length + ' shared episodes' + (sharedSample ? ', starting with "' + sharedSample + '"' : '')
          : shared.length > 0
            ? 'One shared episode' + (sharedSample ? ' — "' + sharedSample + '"' : '')
            : 'Never shared the screen — a fresh pairing with no canon history',
        status: shared.length >= 3 ? 'spark' : 'neutral',
      },
      {
        key: 'opposition', label: 'Canon opposition',
        detail: opposition
          ? 'Canon foes — the conflict is already on the record'
          : 'No recorded opposition — the story writes the rivalry',
        status: opposition ? 'friction' : 'neutral',
      },
      {
        key: 'tropes', label: 'Trope DNA',
        detail: sharedTropes.length >= 3
          ? 'Kindred DNA: ' + sharedTropes.slice(0, 3).join(', ') + (sharedTropes.length > 3 ? ' +' + (sharedTropes.length - 3) + ' more' : '')
          : sharedTropes.length > 0
            ? 'One shared trope — ' + sharedTropes[0]
            : 'No shared trope DNA — genuinely different archetypal builds',
        status: sharedTropes.length >= 3 ? 'spark' : 'neutral',
      },
      {
        key: 'roles', label: 'Role chemistry',
        detail: role.note,
        status: role.status,
      },
      {
        key: 'fans', label: 'Fan gravity',
        detail: fanAvg >= 75
          ? 'The audience is already invested in both — a marquee pairing'
          : fanAvg >= 40
            ? 'Solid audience standing — enough goodwill to carry a storyline'
            : 'Deep-cut pairing — the story earns the attention, not the names',
        status: fanAvg >= 75 ? 'spark' : 'neutral',
      },
    ];

    const sparks = signals.filter(s => s.status === 'spark').length;
    const frictions = signals.filter(s => s.status === 'friction').length;
    let verdict: string;
    if (opposition && shared.length >= 3) {
      verdict = "Screen-tested rivals — they've already fought across " + shared.length + " episodes, and the audience believed every minute.";
    } else if (sparks >= 3 && frictions >= 1) {
      verdict = 'Lightning in a bottle — built-in conflict the audience already believes in.';
    } else if (sparks >= 2) {
      verdict = 'Easy heat — this pairing writes itself.';
    } else if (frictions >= 2) {
      verdict = 'Fuel for conflict — two forces that cannot share a room quietly.';
    } else {
      verdict = "A quiet pairing — solid utility, and the drama is the writer's to build.";
    }

    const pair: [ChemistryMember, ChemistryMember] = [member(ca), member(cb)];
    return NextResponse.json({ pair, signals, verdict } satisfies ChemistryResponse);
  } catch (e) {
    console.error('chemistry failed', e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: 'The chemistry check could not be run right now. Try again in a moment.' },
      { status: 503 },
    );
  }
}
