import { NextRequest, NextResponse } from 'next/server';
import { ensureCache } from '@/lib/character-cache';
import { archetypeOf } from '@/lib/archetype';
import type { Character } from '@/lib/types';

export const dynamic = 'force-dynamic';

const TIER_RANK: Record<string, number> = { main: 0, recurring: 1, guest: 2 };

/** Grid projection — everything a card needs, minus profile-heavy fields that
 *  only the detail view renders (cut ~65% of the list payload). */
const SUMMARY_FIELDS = [
  'id', 'slug', 'name', 'aliases', 'franchise', 'tier', 'alignment', 'roleType',
  'shows', 'voiceActors', 'incarnations', 'imagePath', 'hasImage', 'btvaImage',
  'gallery', 'showCount', 'curated', 'backstory', 'wikiUrl',
] as const;
function toSummary(c: any) {
  return Object.fromEntries(SUMMARY_FIELDS.map(k => [k, (c as any)[k] ?? null]));
}

/**
 * Audit v3 → D3: token-aware ranked search.
 * - every token must hit somewhere (AND), not one big substring
 * - word-boundary/prefix matches beat mid-word substrings
 * - field weights: name > aliases > roleType > powers > tropes > shows > VAs > personality
 * - exact/prefix name-phrase bonus on top
 * (audit v5: tropes + personality added — theme searches like "redemption" or
 * "hidden heart of gold" must hit once the TVTropes pipeline lands)
 */
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function fieldText(c: any): { w: number; t: string }[] {
  return [
    { w: 120, t: (c.name || '').toLowerCase() },
    { w: 70, t: (c.aliases || []).join(' ').toLowerCase() },
    { w: 45, t: (c.roleType || '').toLowerCase() },
    { w: 30, t: (c.powers || []).join(' ').toLowerCase() },
    { w: 28, t: (c.tropes || []).join(' ').toLowerCase() },
    { w: 25, t: (c.shows || []).map((s: any) => s.showName || '').join(' ').toLowerCase() },
    { w: 20, t: (c.voiceActors || []).join(' ').toLowerCase() },
    { w: 10, t: (c.personality || '').toLowerCase() },
  ];
}

function searchScore(c: any, tokens: string[], q: string): number {
  const fields = fieldText(c);
  const name = (c.name || '').toLowerCase();
  let total = 0;
  for (const tok of tokens) {
    let best = 0;
    for (const f of fields) {
      let s = 0;
      if (new RegExp(`\\b${esc(tok)}`).test(f.t)) s = f.w; // word start / prefix
      else if (f.t.includes(tok)) s = f.w / 3; // loose substring
      if (s > best) best = s;
    }
    if (best === 0) return 0; // AND semantics
    total += best;
  }
  if (name.startsWith(q)) total += 240;
  else if (name.includes(q)) total += 160;
  return total;
}

export async function GET(req: NextRequest) {
  try {
  const sp = req.nextUrl.searchParams;
  const q = (sp.get('q') || '').toLowerCase().trim();
  // identity hydrate — ?slugs=a,b,c returns exactly those characters
  // (cast-desk pins, shared-cast deep links, chemistry/pathfinder chips);
  // filters don't apply to a by-slug lookup
  const slugsRaw = sp.get('slugs');
  if (slugsRaw) {
    const all = await ensureCache();
    const bySlug = new Map(all.map(c => [c.slug, c]));
    const wanted = [...new Set(slugsRaw.split(',').map(s => s.trim()).filter(Boolean).slice(0, 30))];
    const characters = wanted.map(s => bySlug.get(s)).filter((c): c is NonNullable<typeof c> => Boolean(c));
    return NextResponse.json({ characters, total: characters.length, page: 1, pageSize: characters.length, facets: null });
  }
  const show = sp.get('show') || 'all';
  const franchise = sp.get('franchise') || 'all';
  const alignment = sp.get('alignment') || 'all';
  const tier = sp.get('tier') || 'all';
  const role = sp.get('role') || 'all'; // archetype group (see lib/archetype.ts)
  const va = (sp.get('va') || '').trim(); // voice-actor facet (exact, case-insensitive)
  const wantSummary = sp.get('fields') === 'summary';
  const multiShow = sp.get('multiShow') === 'true';
  const hasImage = sp.get('hasImage') === 'true';
  const hasBackstory = sp.get('hasBackstory') === 'true';
  const curatedOnly = sp.get('curated') === 'true';
  const sort = sp.get('sort') || 'relevance';
  const page = Math.max(1, parseInt(sp.get('page') || '1', 10) || 1);
  const pageSize = Math.min(120, Math.max(12, parseInt(sp.get('pageSize') || '60', 10) || 60));

  const all = await ensureCache();
  const tokens = q ? q.split(/[^a-z0-9]+/).filter(Boolean) : [];
  const scores = new Map<any, number>();
  if (tokens.length) {
    for (const c of all) {
      const s = searchScore(c, tokens, q);
      if (s > 0) scores.set(c, s);
    }
  }

  const matches = (c: any, opts: { skipShow?: boolean; skipFranchise?: boolean; skipAlignment?: boolean; skipTier?: boolean; skipRole?: boolean }) => {
    if (q && !scores.has(c)) return false;
    if (!opts.skipShow && show !== 'all' && !c.shows.some((s: any) => s.show === show)) return false;
    if (!opts.skipFranchise && franchise !== 'all' && c.franchise !== franchise) return false;
    if (!opts.skipAlignment && alignment !== 'all' && c.alignment !== alignment) return false;
    if (!opts.skipTier && tier !== 'all' && c.tier !== tier) return false;
    if (!opts.skipRole && role !== 'all' && archetypeOf(c.roleType) !== role) return false;
    if (va && !(c.voiceActors || []).some((v: string) => v.toLowerCase() === va.toLowerCase())) return false;
    if (multiShow && c.showCount < 2 && c.incarnations < 2) return false;
    if (hasImage && !c.hasImage) return false;
    if (hasBackstory && !c.backstory) return false;
    if (curatedOnly && !c.curated) return false;
    return true;
  };

  const filtered = all.filter(c => matches(c, {}));

  // popularity score (used alone when no query; tie-breaker when searching)
  const score = (c: any) =>
    (TIER_RANK[c.tier] ?? 3) * 1000 - c.showCount * 40 - (c.incarnations || 0) * 10 - (c.curated ? 500 : 0) - (c.hasImage ? 25 : 0);

  const sorted = [...filtered].sort((a, b) => {
    if (sort === 'name') return a.name.localeCompare(b.name);
    if (sort === 'shows') return b.showCount - a.showCount || a.name.localeCompare(b.name);
    if (sort === 'tier') return (TIER_RANK[a.tier] ?? 3) - (TIER_RANK[b.tier] ?? 3) || score(a) - score(b);
    if (tokens.length) {
      const d = (scores.get(b) || 0) - (scores.get(a) || 0);
      if (d !== 0) return d;
    }
    return score(a) - score(b); // relevance
  });

  const start = (page - 1) * pageSize;
  const pageItems = sorted.slice(start, start + pageSize);

  // facets: counts computed with each own dimension removed (cross-filtering)
  const showFacets: Record<string, number> = {};
  for (const c of all) {
    if (matches(c, { skipShow: true })) {
      for (const s of c.shows) showFacets[s.show] = (showFacets[s.show] || 0) + 1;
    }
  }
  const franchiseFacets: Record<string, number> = {};
  for (const c of all) if (matches(c, { skipFranchise: true })) franchiseFacets[c.franchise] = (franchiseFacets[c.franchise] || 0) + 1;
  const alignmentFacets: Record<string, number> = {};
  for (const c of all) if (matches(c, { skipAlignment: true })) alignmentFacets[c.alignment] = (alignmentFacets[c.alignment] || 0) + 1;
  const tierFacets: Record<string, number> = {};
  for (const c of all) if (matches(c, { skipTier: true })) tierFacets[c.tier] = (tierFacets[c.tier] || 0) + 1;
  const roleFacets: Record<string, number> = {};
  for (const c of all) if (matches(c, { skipRole: true })) {
    const g = archetypeOf(c.roleType);
    roleFacets[g] = (roleFacets[g] || 0) + 1;
  }

  return NextResponse.json({
    characters: wantSummary ? pageItems.map(toSummary) : pageItems,
    total: filtered.length,
    page, pageSize,
    facets: { shows: showFacets, franchises: franchiseFacets, alignments: alignmentFacets, tiers: tierFacets, roleGroups: roleFacets },
  });
  } catch (e: any) {
    console.error('characters list failed', e?.message || e);
    return NextResponse.json(
      { error: 'The character shelves could not be reached. Try again in a moment.' },
      { status: 503 },
    );
  }
}
