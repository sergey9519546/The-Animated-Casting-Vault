import { NextRequest, NextResponse } from 'next/server';
import { matchCast } from '@/lib/matcher';

export const dynamic = 'force-dynamic';

/**
 * Cast-a-Story matcher (audit v4 O3): premise → balanced, explainable cast
 * slate + "stories like yours" episodes. Deterministic local engine (no
 * quota dependency) — the floor that always ships.
 *
 * Powerhouse upgrade — the AI Casting Director pass: when `ai: true`, the
 * deterministic slate + alternates are handed to the LLM as a bounded
 * candidate pool and it re-picks/re-ranks into the same slot list with
 * natural-language casting notes. The Premise Forge pattern applies here
 * too: timeout race, strict validation, and on ANY failure (timeout, 429
 * dry window, parse) the untouched deterministic slate ships with an honest
 * receipt — the engine degrades to exactly what it was, never to nothing.
 */
export async function POST(req: NextRequest) {
  let body: any = {};
  try { body = await req.json(); } catch { /* empty body */ }
  const premise = String(body?.premise ?? '').trim();
  // NaN ("abc") would poison the slot-fill loop into a silent empty slate
  // and a misleading 422 — fall back to the default size instead
  const size = Number.isFinite(Number(body?.size)) ? Number(body?.size) : 6;
  const wantAi = body?.ai === true;

  if (premise.length < 8) {
    return NextResponse.json(
      { error: 'Give the premise a little more to work with: a sentence or two.' },
      { status: 400 }
    );
  }
  if (premise.length > 600) {
    return NextResponse.json(
      { error: 'Premise too long. Keep it under 600 characters (a logline).' },
      { status: 400 }
    );
  }

  try {
    const result = await matchCast(premise, size);
    if (result.slate.length === 0) {
      return NextResponse.json(
        { error: 'No characters matched those words. Try naming a theme, power, or role.' },
        { status: 422 }
      );
    }

    if (!wantAi || result.slate.length === 0) {
      return NextResponse.json(result);
    }

    const directed = await aiDirectorPass(premise, result);
    return NextResponse.json(directed);
  } catch (e: any) {
    console.error('match failed', e);
    return NextResponse.json({ error: 'Casting engine failed. Try again.' }, { status: 500 });
  }
}

// ---- AI Casting Director ------------------------------------------------

interface DirectedResult {
  slate: any[];
  alternates: any[];
  episodes: any[];
  tokens: string[];
  toneRead?: string[];
  named?: string[];
  aiDirector: { applied: boolean; note: string };
}

async function aiDirectorPass(premise: string, result: any): Promise<DirectedResult> {
  const base: DirectedResult = {
    ...result,
    aiDirector: { applied: false, note: '' },
  };
  try {
    const { default: ZAI } = await import('z-ai-web-dev-sdk');
    const zai = await ZAI.create();

    // bounded candidate pool — the director may swap slate picks for
    // alternates, but can never invent someone the engine didn't shortlist
    const pool = [...result.slate, ...(result.alternates || [])].slice(0, 24);
    const slots = result.slate.map((p: any) => p.slot);

    const brief = pool.map((p: any) => {
      const c = p.character;
      const bits = [`${p.character.slug} — ${c.name}`];
      const show = c.shows?.[0]?.showName || c.franchise || '';
      if (show) bits.push(`seen in: ${show}${c.showCount > 1 ? ` (+${c.showCount - 1} titles)` : ''}`);
      if (c.roleType) bits.push(`role: ${c.roleType}`);
      if (c.tier) bits.push(`billing: ${c.tier}`);
      if (c.alignment) bits.push(`alignment: ${c.alignment}`);
      if (Array.isArray(c.tropes) && c.tropes.length) bits.push(`trope DNA: ${c.tropes.slice(0, 4).join(', ')}`);
      if (Array.isArray(c.storyHooks) && c.storyHooks.length) bits.push(`hook: ${c.storyHooks[0]}`);
      return `- ${bits.join(' · ')}`;
    }).join('\n');

    const system = `You are a veteran animation casting director assembling a cast slate from a candidate shortlist. Rules: pick ONLY from the candidates (by slug), one character per slot, never repeat a character across slots. For each slot write one crisp casting note (max 28 words) naming WHY this character serves this premise. End with a one-sentence note (max 20 words) on the ensemble's overall dynamic. Return ONLY valid JSON: {"note": string, "picks": [{"slug": string, "slot": string, "why": string}]}`;

    const user = `PREMISE:\n${premise}\n\nSLOTS TO FILL (in order):\n${slots.map((s: string, i: number) => `${i + 1}. ${s}`).join('\n')}\n\nCANDIDATES:\n${brief}\n\nReturn the JSON now.`;

    const LLM_TIMEOUT_MS = 25_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const completion = await Promise.race([
      zai.chat.completions.create({
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        stream: false,
        thinking: { type: 'disabled' },
        max_tokens: 1600,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('AI director timeout')), LLM_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);

    const content: string = completion?.choices?.[0]?.message?.content || '';
    const start = content.indexOf('{');
    const end = content.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('no JSON object in director reply');
    const parsed = JSON.parse(content.substring(start, end + 1));
    const picks: any[] = Array.isArray(parsed?.picks) ? parsed.picks : [];
    const note: string = typeof parsed?.note === 'string' ? parsed.note.trim().slice(0, 240) : '';

    // strict validation — a hallucinated slug, a duplicate, or a mangled
    // shape must never reach the slate; fall back per-pick to the engine
    const bySlug = new Map(pool.map((p: any) => [p.character.slug, p]));
    const used = new Set<string>();
    const merged: any[] = [];
    for (const pick of picks) {
      const slug = typeof pick?.slug === 'string' ? pick.slug : '';
      const why = typeof pick?.why === 'string' ? pick.why.trim().slice(0, 200) : '';
      const src = bySlug.get(slug);
      if (!src || used.has(slug) || !why || merged.length >= slots.length) continue;
      used.add(slug);
      // keep the character projection + engine evidence; the director's
      // note rides on top as its own layer (never replaces engine receipts)
      merged.push({ ...src, aiWhy: why });
    }
    if (merged.length === 0) throw new Error('director produced no valid picks');

    // unfilled slots keep their engine picks (in engine order)
    for (const p of result.slate) {
      if (merged.length >= slots.length) break;
      if (!used.has(p.character.slug)) {
        used.add(p.character.slug);
        merged.push(p);
      }
    }

    const promoted = new Set(merged.map((p: any) => p.character.slug));
    const alternates = (result.alternates || []).filter((p: any) => !promoted.has(p.character.slug));

    return {
      slate: merged.slice(0, slots.length),
      alternates,
      episodes: result.episodes,
      tokens: result.tokens,
      toneRead: result.toneRead,
      named: result.named,
      aiDirector: {
        applied: true,
        note: note || 'The AI casting director re-picked the slate from the engine shortlist.',
      },
    };
  } catch (e: any) {
    const msg = String(e?.message || e || '');
    const dry = msg.includes('429') || /too many requests/i.test(msg);
    base.aiDirector = {
      applied: false,
      note: dry
        ? 'The AI casting director is resting — the LLM quota window is dry right now. This slate is the deterministic engine\'s, untouched.'
        : 'The AI casting director pass was skipped (timed out or returned unusable notes) — the deterministic engine\'s slate ships as-is.',
    };
    return base;
  }
}
