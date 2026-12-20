import { NextRequest, NextResponse } from 'next/server';
import { ensureCache } from '@/lib/character-cache';
import { archetypeOf } from '@/lib/archetype';

export const dynamic = 'force-dynamic';

/**
 * Weighted random character for "Surprise me".
 * Accepts the library filters — surprise *within* the current slice of the
 * vault (e.g. only Batman Beyond villains). Prefers fully-dressed profiles
 * (portrait + backstory), weighted by tier.
 */
export async function GET(req: NextRequest) {
  try {
  const sp = req.nextUrl.searchParams;
  const show = sp.get('show') || 'all';
  const franchise = sp.get('franchise') || 'all';
  const alignment = sp.get('alignment') || 'all';
  const tier = sp.get('tier') || 'all';
  const role = sp.get('role') || 'all';
  const va = (sp.get('va') || '').trim();
  const multiShow = sp.get('multiShow') === 'true';
  const hasImage = sp.get('hasImage') === 'true';
  const hasBackstory = sp.get('hasBackstory') === 'true';
  const curatedOnly = sp.get('curated') === 'true';

  const all = await ensureCache();
  const pass = (c: any) => {
    if (show !== 'all' && !c.shows.some((s: any) => s.show === show)) return false;
    if (franchise !== 'all' && c.franchise !== franchise) return false;
    if (alignment !== 'all' && c.alignment !== alignment) return false;
    if (tier !== 'all' && c.tier !== tier) return false;
    if (role !== 'all' && archetypeOf(c.roleType) !== role) return false;
    if (va && !(c.voiceActors || []).some((v: string) => v.toLowerCase() === va.toLowerCase())) return false;
    if (multiShow && c.showCount < 2 && c.incarnations < 2) return false;
    if (hasImage && !c.hasImage) return false;
    if (hasBackstory && !c.backstory) return false;
    if (curatedOnly && !c.curated) return false;
    return true;
  };

  // progressive fallback: filtered full profiles → filtered → whole vault
  const filtered = all.filter(pass);
  let pool = filtered.filter(c => c.backstory && c.hasImage);
  if (pool.length < 5) pool = filtered.filter(c => c.backstory || c.hasImage);
  if (pool.length < 5) pool = filtered;
  if (pool.length === 0) {
    pool = all.filter(c => c.backstory && c.hasImage);
    if (pool.length < 5) pool = all.filter(c => c.backstory || c.hasImage);
    if (pool.length === 0) pool = all;
  }
  if (pool.length === 0) return NextResponse.json({ character: null });

  const weight = (c: any) =>
    (c.curated ? 6 : 0) + (c.tier === 'main' ? 4 : c.tier === 'recurring' ? 2 : 1);

  const total = pool.reduce((s, c) => s + weight(c), 0);
  let r = Math.random() * total;
  for (const c of pool) {
    r -= weight(c);
    if (r <= 0) return NextResponse.json({ character: c });
  }
  const fallback = pool[Math.floor(Math.random() * pool.length)];
  return NextResponse.json({ character: fallback });
  } catch (e: any) {
    console.error('random pick failed', e?.message || e);
    return NextResponse.json(
      { error: 'The vault could not be reached for a surprise. Try again in a moment.' },
      { status: 503 },
    );
  }
}
