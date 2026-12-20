import { NextRequest, NextResponse } from 'next/server';
import { ensureCache } from '@/lib/character-cache';

export const dynamic = 'force-dynamic';

interface CastInput { slug?: string; name: string; roleType?: string | null; note?: string; alignment?: string }

/**
 * Premise Forge: turn the writer's cast into story premises.
 * Primary: LLM (z-ai-web-dev-sdk). Fallback: compose premise seeds from the
 * cast members' own story hooks — deterministic, quota-free, still useful.
 */
export async function POST(req: NextRequest) {
  let body: any = {};
  try { body = await req.json(); } catch { /* empty */ }
  const cast: CastInput[] = Array.isArray(body?.cast) ? body.cast.slice(0, 20) : [];
  const genre: string = (body?.genre || '').toString().slice(0, 40);
  if (cast.length === 0) {
    return NextResponse.json({ error: 'cast is required' }, { status: 400 });
  }

  try {
    const premises = await viaLLM(cast, genre);
    if (premises.length > 0) return NextResponse.json({ premises, source: 'llm' });
  } catch { /* fall through to local */ }

  const premises = localPremises(cast);
  return NextResponse.json({ premises, source: 'local' });
}

async function viaLLM(cast: CastInput[], genre: string): Promise<string[]> {
  const { default: ZAI } = await import('z-ai-web-dev-sdk');
  const zai = await ZAI.create();
  const castList = cast.map(c => {
    const bits = [c.name];
    if (c.roleType) bits.push(`archetype: ${c.roleType}`);
    if (c.alignment) bits.push(`alignment: ${c.alignment}`);
    if (c.note?.trim()) bits.push(`writer's note: ${c.note.trim()}`);
    return `- ${bits.join(' · ')}`;
  }).join('\n');

  const system = `You are a story editor at a writers' room. A writer has cast animated characters (DC/Marvel animated universes) for their next story. Write 3 distinct, punchy story premises that could star EXACTLY this cast. Rules: each premise is 1-2 sentences (max 45 words), names at least 2 cast members, vivid and specific, no markdown, no numbering, no quotes. Return ONLY a valid JSON array of exactly 3 strings.`;
  const user = `CAST:\n${castList}${genre ? `\n\nPreferred genre/tone: ${genre}` : ''}\n\nReturn the JSON array of 3 premise strings now.`;

  // 25s timeout race — same failure contract as /api/match and character
  // chat: a hung SDK call falls through to the deterministic local forge
  // instead of holding the request open forever
  const LLM_TIMEOUT_MS = 25_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const completion = await Promise.race([
      zai.chat.completions.create({
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        stream: false,
        thinking: { type: 'disabled' },
        max_tokens: 1200,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('premise forge timeout')), LLM_TIMEOUT_MS);
      }),
    ]);
    const content: string = completion?.choices?.[0]?.message?.content || '';
    const start = content.indexOf('[');
    const end = content.lastIndexOf(']');
    if (start < 0 || end <= start) throw new Error('no JSON array');
    const arr = JSON.parse(content.substring(start, end + 1));
    if (!Array.isArray(arr)) throw new Error('not an array');
    const premises = arr
      .filter((p: any) => typeof p === 'string' && p.trim().length > 20)
      .map((p: string) => p.trim().replace(/^["'\d.\-\s]+/, '').replace(/["']$/, ''))
      .slice(0, 3);
    return premises;
  } finally {
    clearTimeout(timer);
  }
}

/** Deterministic fallback: weave the cast's own story hooks into premise seeds. */
function localPremises(cast: CastInput[]): string[] {
  const withHooks: { name: string; hooks: string[]; role: string | null }[] = [];
  const cache = ensureCacheSync();
  if (cache) {
    for (const c of cast) {
      if (!c.slug) continue;
      const full = cache.find(x => x.slug === c.slug);
      if (full?.storyHooks?.length) {
        withHooks.push({ name: full.name, hooks: full.storyHooks, role: full.roleType });
      }
    }
  }
  // rotate through hooks so repeated clicks give different seeds
  const seed = Math.floor(Math.random() * 97);
  const pick = (hooks: string[], k: number) => hooks[(seed + k) % hooks.length];
  const premises: string[] = [];
  const names = cast.map(c => c.name);
  if (withHooks.length >= 1) {
    premises.push(`Seed — ${withHooks[0].name}: ${pick(withHooks[0].hooks, 0)}`);
  }
  if (withHooks.length >= 2) {
    premises.push(`Seed — ${withHooks[1].name}: ${pick(withHooks[1].hooks, 1)}`);
  }
  if (withHooks.length >= 3) {
    premises.push(`Seed — ${withHooks[2].name}: ${pick(withHooks[2].hooks, 2)}`);
  }
  // pad to three sparks with cast-shape templates (solo casts get
  // protagonist-focused prompts instead of a single lonely seed)
  if (premises.length < 3) {
    const first = names[0] || 'Your protagonist';
    const short = first.split(' / ')[0];
    const role = (withHooks[0]?.role || 'protagonist').toLowerCase();
    if (names.length === 1) {
      premises.push(`Lone-wolf premise: ${first} carries the whole story alone — every ally is a liability, every choice a mirror. What does ${short} want that they can never admit out loud?`);
      premises.push(`Pressure-test premise: strip ${short} of the support system — no team, no mentor, no plan B — and let the ${role} buckle under its own weight.`);
    } else {
      premises.push(`Duo premise: pair ${names[0]} with ${names[names.length - 1]} — the vault's most contrasting archetypes — and let their incompatible methods collide over the same case.`);
      premises.push(`An ensemble piece: ${names.slice(0, 3).join(', ')} are forced into the same story when an old alliance fractures — each wants something the others can't afford to give.`);
    }
  }
  if (premises.length < 3) {
    premises.push('Small-canvas premise: tell it in one night and one location — everything the cast wants is in the same room, and the doors lock at dawn.');
  }
  return premises.slice(0, 3);
}

/** Access the already-warmed cache synchronously (premise is best-effort). */
function ensureCacheSync(): any[] | null {
  const g = globalThis as any;
  if (g.__characterCache?.loaded) return g.__characterCache.characters;
  return null;
}
