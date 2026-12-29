import { NextResponse } from 'next/server';
import { deriveDraftOnePager, onePagerMarkdown, listEpisodeStories, listFilmStories } from '@/lib/one-pager';
import type { OnePagerRef } from '@/lib/vault/core';
import { ensureCache } from '@/lib/character-cache';

export const dynamic = 'force-dynamic';

/** The One-Pager Forge — the Story One-Pager Template's engine for stories
 *  that don't exist yet. The cast (a list of vault character names, or the
 *  [[wiki links]] of a note) plus an optional idea line is all the input;
 *  the forge returns a complete one-pager in the template's exact shape.
 *
 *  Primary: the LLM (z-ai-web-dev-sdk), fed the cast's own dramatic bibles
 *  so Want / Need / False belief / Flaw / Line stay canon-true. Fallback
 *  (quota dry, timeout, malformed JSON): the deterministic showcase spine —
 *  deriveDraftOnePager composes the same shape from those bibles directly.
 *  Response carries `source: 'llm' | 'local'` so the UI can badge honestly. */

const IDEA_MAX = 600;
const CAST_MAX = 12;

const clamp = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.trim().slice(0, max) : '';

const plainLabel = (ref: OnePagerRef) => ref.label;

interface ForgeCast {
  slug: string;
  name: string;
  alignment: string;
  roleType: string | null;
  bible: Record<string, unknown> | null;
}

async function resolveCast(names: string[]): Promise<ForgeCast[]> {
  const chars = await ensureCache();
  const out: ForgeCast[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const key = String(raw ?? '').trim().toLowerCase();
    if (!key || seen.has(key) || out.length >= CAST_MAX) continue;
    const hit = chars.find(
      (c) =>
        c.name.toLowerCase() === key ||
        c.slug === key ||
        c.name.toLowerCase().split(' / ').includes(key) ||
        c.aliases.some((a) => a.toLowerCase() === key),
    );
    if (!hit) continue;
    seen.add(key);
    out.push({
      slug: hit.slug,
      name: hit.name,
      alignment: hit.alignment,
      roleType: hit.roleType,
      bible: hit.narrative && typeof hit.narrative === 'object' ? (hit.narrative as Record<string, unknown>) : null,
    });
  }
  return out;
}

function bibleBits(b: Record<string, unknown> | null): string {
  if (!b) return '';
  const keys = ['logline', 'theWant', 'theNeed', 'theLie', 'theSkillTrap', 'theLine', 'theGhost', 'signatureMove', 'quotable'];
  return keys
    .map((k) => (typeof b[k] === 'string' && b[k] ? `${k}: ${String(b[k]).slice(0, 180)}` : null))
    .filter(Boolean)
    .join(' · ');
}

async function viaLLM(cast: ForgeCast[], idea: string, tone: string): Promise<string | null> {
  const { default: ZAI } = await import('z-ai-web-dev-sdk');
  const zai = await ZAI.create();

  const castList = cast
    .map((c) => {
      const bits = [c.name, c.roleType || '', c.alignment];
      const bible = bibleBits(c.bible);
      if (bible) bits.push(`bible — ${bible}`);
      return `- ${bits.filter(Boolean).join(' · ')}`;
    })
    .join('\n');

  const system = [
    "You are a story editor in an animated-series writers' room.",
    'Write a complete Story One-Pager in markdown for a NEW story starring exactly this cast.',
    'Follow this exact structure with these exact headings:',
    '**Title:** <title> \u00b7 **Format:** <format> \u00b7 **Length:** <length> \u00b7 **Audience:** <audience> \u00b7 **Genre / Tone:** <genre>',
    '**Status:** idea \u00b7 forged from the cast',
    '## The Premise  (the experience the audience signs up for, then **Expected scenes:** as a short bullet list)',
    '## Logline  (WHO wants WHAT, but OPPOSITION, so they ACTION, or else STAKES \u2014 one sentence, then **What\u2019s fresh:**, **Dramatic question:**, **Why now:** lines)',
    '## The Story  (exactly six sentences: Once there was\u2026 Every day\u2026 Until one day\u2026 Because of that\u2026 Until finally\u2026 Ever since then\u2026 \u2014 written as natural prose, no prompt phrases kept)',
    '## Characters  (**Protagonist:** with Want/Need/False belief/Flaw/Line they won\u2019t cross as bold sub-bullets; **Opposition:** with Their logic/How they exploit the flaw; **Key ally:** with how they help)',
    '## World & Stakes  (World rule/Stakes/Pressure/No way out/Look & sound as a bullet list)',
    '## Key Beats  (a numbered list of exactly 8: Opening, Disruption, Commitment, Midpoint, Lowest point, Crisis, Climax, Final scene \u2014 one sentence each, each caused by the one before)',
    '## Ending & Theme  (Outcome/Change/Theme question/Theme answer as a bullet list)',
    "## Format Add-On  (pick ONE: feature film / short or 90-second video / series / kids\u2019 show / vertical microdrama, and fill its line)",
    '## Gut Check  (the ten standard checks as a markdown checklist; mark only the ones the story genuinely passes)',
    'Rules: keep the cast\u2019s Want/Need/False belief/Flaw/Line consistent with the bible excerpts given;',
    'wrap every cast member\u2019s name in [[wiki links]] exactly as spelled in the cast list;',
    'no markdown fences, no commentary outside the sections, everything concrete and specific.',
  ].join('\n');

  const user = [
    `CAST:\n${castList}`,
    tone ? `Preferred tone: ${tone}` : '',
    idea ? `The writer's idea:\n${idea}` : 'No idea given \u2014 invent the strongest story this cast can carry.',
    'Return the one-pager markdown now.',
  ]
    .filter(Boolean)
    .join('\n\n');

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
        max_tokens: 2400,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('one-pager forge timeout')), 45_000);
      }),
    ]);
    const content: string = completion?.choices?.[0]?.message?.content || '';
    const clean = content.replace(/^```(?:markdown)?\s*/i, '').replace(/```\s*$/i, '').trim();
    const hasSections = ['## The Premise', '## Logline', '## Characters', '## Key Beats', '## Ending & Theme'].every((h) =>
      clean.includes(h),
    );
    if (!hasSections || clean.length < 600) return null;
    return clean;
  } finally {
    clearTimeout(timer);
  }
}

async function localForge(cast: ForgeCast[], idea: string, tone: string): Promise<string | null> {
  const op = await deriveDraftOnePager(cast.map((c) => c.name), idea, tone, plainLabel);
  return op ? onePagerMarkdown(op, plainLabel) : null;
}

function firstLine(note: string): string {
  return (
    note
      .split('\n')
      .map((l) => l.replace(/^#+\s*/, '').replace(/\[\[[^\]]+\]\]/g, '').trim())
      .find((l) => l.length > 10 && !l.startsWith('---')) || ''
  );
}

export async function POST(req: Request) {
  let body: any = {};
  try { body = await req.json(); } catch { /* empty */ }

  const rawCast: string[] = Array.isArray(body?.cast)
    ? body.cast
        .map((c: unknown) => (typeof c === 'string' ? c : (c as { name?: string })?.name ?? ''))
        .filter(Boolean)
    : [];
  const noteContent: string = typeof body?.note === 'string' ? body.note.slice(0, 8000) : '';
  // a note's [[links]] ARE the cast when no explicit cast is given
  let castNames = rawCast;
  if (castNames.length === 0 && noteContent) {
    castNames = Array.from(noteContent.matchAll(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g))
      .map((m) => m[1].trim())
      .filter(Boolean);
  }
  const idea = clamp(body?.idea ?? (castNames.length === 0 ? firstLine(noteContent) : ''), IDEA_MAX);
  const tone = clamp(body?.tone, 120);

  if (castNames.length === 0 && !idea) {
    return NextResponse.json(
      { error: 'Cast a story first: pass cast names, or link characters in a note and send it as note.' },
      { status: 400 },
    );
  }

  const cast = await resolveCast(castNames);

  if (cast.length > 0) {
    try {
      const md = await viaLLM(cast, idea, tone);
      if (md) return NextResponse.json({ markdown: md, cast: cast.map((c) => c.name), source: 'llm' });
    } catch (e) {
      console.error('one-pager forge fell back to local:', e instanceof Error ? e.message : e);
    }
  }

  // deterministic fallback — the cast's own showcase spines
  const local = await localForge(cast, idea, tone);
  if (local) {
    return NextResponse.json({ markdown: local, cast: cast.map((c) => c.name), source: 'local' });
  }

  // no cast resolved — but an idea still deserves a spine
  if (idea) {
    return NextResponse.json({
      markdown: `## The Premise\n\n${idea}\n\n*No vault characters resolved in the cast \u2014 link some with [[wiki links]] and re-run the forge to wire this story into the brain.*`,
      cast: [],
      source: 'local',
    });
  }

  return NextResponse.json({ error: 'No cast members could be resolved.' }, { status: 422 });
}

/** GET /api/one-pager — the story roster the forge knows about: every
 *  episode and film whose one-pager is derivable (for tooling/scripts). */
export async function GET() {
  const [episodes, films] = await Promise.all([listEpisodeStories(), listFilmStories()]);
  return NextResponse.json({
    episodes: episodes.map((e) => ({ id: e.id, title: e.title, show: e.showName, rating: e.rating })),
    films: films.map((f) => ({ id: f.id, title: f.title, year: f.year })),
  });
}
