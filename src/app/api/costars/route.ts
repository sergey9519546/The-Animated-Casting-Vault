import { NextRequest, NextResponse } from 'next/server';
import { ensureCache } from '@/lib/character-cache';
import { archetypeOf } from '@/lib/archetype';

export const dynamic = 'force-dynamic';

/**
 * Co-star suggestions: given the writer's current cast, surface characters
 * who canonically share shows with them — natural scene partners.
 * Also returns a deterministic "chemistry" readout of the cast itself
 * (alignment balance, archetype spread, canon-connected pairs, advice).
 */
export async function POST(req: NextRequest) {
  let body: any = {};
  try { body = await req.json(); } catch { /* empty */ }
  const slugs: string[] = Array.isArray(body?.slugs) ? body.slugs.slice(0, 30) : [];
  if (slugs.length === 0) return NextResponse.json({ suggestions: [] });

  try {
  const all = await ensureCache();
  const bySlug = new Map(all.map(c => [c.slug, c]));
  const cast = slugs.map(s => bySlug.get(s)).filter((c): c is NonNullable<typeof c> => Boolean(c));
  const castSlugs = new Set(cast.map((c: any) => c.slug));

  // which shows does the cast already cover
  const castShowMembers = new Map<string, Set<string>>(); // showKey -> cast slugs in it
  for (const c of cast) {
    for (const s of c.shows) {
      if (!castShowMembers.has(s.show)) castShowMembers.set(s.show, new Set());
      castShowMembers.get(s.show)!.add(c.slug);
    }
  }

  const tierBonus: Record<string, number> = { main: 5, recurring: 3, guest: 1 };
  const suggestions = all
    .filter(c => !castSlugs.has(c.slug) && c.shows.some(s => castShowMembers.has(s.show)))
    .map(c => {
      const sharedShowNames: string[] = [];
      let sharedWith = 0;
      for (const s of c.shows) {
        const members = castShowMembers.get(s.show);
        if (members) {
          sharedShowNames.push(s.showName);
          sharedWith += members.size;
        }
      }
      const score =
        sharedWith * 10 +
        (tierBonus[c.tier] ?? 0) +
        (c.backstory ? 4 : 0) +
        (c.hasImage ? 2 : 0) +
        Math.min(c.showCount, 4);
      return {
        slug: c.slug, name: c.name, franchise: c.franchise, tier: c.tier,
        alignment: c.alignment, roleType: c.roleType,
        imagePath: c.imagePath, hasImage: c.hasImage,
        sharedShows: [...new Set(sharedShowNames)].slice(0, 3),
        sharedWith,
        score,
      };
    })
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, 12);

  return NextResponse.json({ suggestions, chemistry: castChemistry(cast) });
  } catch (e: any) {
    console.error('costars failed', e?.message || e);
    return NextResponse.json(
      { error: 'Scene partners could not be surfaced right now. Try again in a moment.' },
      { status: 503 },
    );
  }
}

/** Deterministic cast readout — no LLM, instant, works while quota is exhausted. */
function castChemistry(cast: any[]) {
  const alignments: Record<string, number> = {};
  const franchises: Record<string, number> = {};
  const archetypes: Record<string, number> = {};
  const tiers: Record<string, number> = {};
  for (const c of cast) {
    alignments[c.alignment] = (alignments[c.alignment] || 0) + 1;
    franchises[c.franchise] = (franchises[c.franchise] || 0) + 1;
    const g = archetypeOf(c.roleType);
    archetypes[g] = (archetypes[g] || 0) + 1;
    tiers[c.tier] = (tiers[c.tier] || 0) + 1;
  }
  // canon-connected pairs: members that share at least one show
  const sharedPairs: { a: string; b: string; shows: string[] }[] = [];
  for (let i = 0; i < cast.length; i++) {
    for (let j = i + 1; j < cast.length; j++) {
      const namesA = new Set<string>(cast[i].shows.map((s: any) => s.showName));
      const shared: string[] = cast[j].shows
        .filter((s: any) => namesA.has(s.showName))
        .map((s: any) => s.showName);
      if (shared.length > 0) {
        sharedPairs.push({ a: cast[i].name, b: cast[j].name, shows: [...new Set<string>(shared)] });
      }
    }
  }
  // deterministic advice (max 4 lines, most casting-relevant first)
  const n = cast.length;
  const advice: string[] = [];
  const heroes = alignments.hero || 0;
  const villains = alignments.villain || 0;
  const antiheroes = alignments.antihero || 0;
  if (n >= 2 && villains === 0 && antiheroes === 0) {
    advice.push('All heroes and allies — pin a villain or anti-hero to give the story real friction.');
  }
  if (n >= 2 && heroes === 0 && antiheroes === 0 && villains > 0) {
    advice.push('An all-rogues cast — a hero or a moral anchor would raise the stakes.');
  }
  if (sharedPairs.length > 0) {
    advice.push(`${sharedPairs.length} pair${sharedPairs.length > 1 ? 's' : ''} already share canon shows — pre-built chemistry.`);
  } else if (n >= 2) {
    advice.push('No two members share a canon show — a true crossover ensemble.');
  }
  if ((franchises.DC || 0) > 0 && (franchises.Marvel || 0) > 0) {
    advice.push('A DC × Marvel crossover cast.');
  }
  const uniqueArchetypes = Object.keys(archetypes).length;
  if (n >= 3 && uniqueArchetypes >= Math.min(4, n)) {
    advice.push(`${uniqueArchetypes} distinct archetypes — strong ensemble spread.`);
  }
  return { alignments, franchises, archetypes, tiers, sharedPairs, advice: advice.slice(0, 4) };
}
