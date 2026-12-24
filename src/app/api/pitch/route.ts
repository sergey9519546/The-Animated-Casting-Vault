import { NextResponse } from 'next/server';

/** Pitch Forge — the Development Room's AI co-writer. Given the draft's
 *  logline/tone and its cast (with per-member "want" notes), the LLM returns
 *  a tight, structured pitch: a sharpened logline, a one-line hook, a
 *  five-beat outline, and a twist. On any failure (quota dry, timeout,
 *  malformed JSON) a deterministic local forge assembles the same shape from
 *  the cast's archetypes — the button never dead-ends. Response carries
 *  `source: 'llm' | 'local'` so the UI can badge provenance honestly. */

const LINE_MAX = 600;
const CAST_MAX = 20;
const NAME_MAX = 120;
const NOTES_MAX = 400;

interface PitchCast {
  name: string;
  roleType: string | null;
  alignment: string;
  want: string;
}

interface PitchPayload {
  logline: string;
  hook: string;
  beats: { title: string; summary: string }[];
  twist: string;
}

const clamp = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.trim().slice(0, max) : '';

function localForge(logline: string, tone: string, cast: PitchCast[]): PitchPayload {
  const leads = cast.slice(0, 3);
  const leadNames = leads.map(c => c.name).filter(Boolean);
  const villains = cast.filter(c => /villain/i.test(c.alignment));
  const villain = villains[0]?.name || 'a ghost from the first case';
  const wants = cast.map(c => c.want.trim()).filter(Boolean);
  const toneWord = tone.trim() || 'noir-tinged';
  return {
    logline:
      logline.trim() ||
      (leadNames.length > 0
        ? `When ${leadNames[0]}${leadNames[1] ? ` and ${leadNames[1]}` : ''} cross paths with ${villain}, a ${toneWord} mystery pulls the whole cast into one orbit.`
        : `A ${toneWord} animated mystery where every ally has a second agenda.`),
    hook: wants.length > 0
      ? `Everyone wants something — ${wants.slice(0, 2).join('; ')}.`
      : 'The first lie is told in the cold open.',
    beats: [
      { title: 'Cold open', summary: `A quiet night shatters — ${villain} makes the first move.` },
      { title: 'The meet', summary: `${leadNames[0] ?? 'The lead'} pulls the ensemble together; alliances skew.` },
      { title: 'Complication', summary: wants[0] ? `${wants[0]} — the want and the case collide.` : "The case and the cast's private wars collide." },
      { title: 'The turn', summary: 'The obvious suspect is a decoy; the real plan is personal.' },
      { title: 'The hook out', summary: 'A partial win — and a loose thread that will not stay buried.' },
    ],
    twist: `${villain} was never the endpoint — someone on the team recognized the play too early and said nothing.`,
  };
}

function parsePitch(content: string): PitchPayload | null {
  const a = content.indexOf('{');
  const b = content.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const raw = JSON.parse(content.slice(a, b + 1));
    const beats = Array.isArray(raw.beats)
      ? raw.beats
          .map((x: any) => ({ title: clamp(x?.title, 80), summary: clamp(x?.summary, 240) }))
          .filter((x: { title: string; summary: string }) => x.title && x.summary)
          .slice(0, 6)
      : [];
    if (!clamp(raw.logline, LINE_MAX) || beats.length === 0) return null;
    return {
      logline: clamp(raw.logline, LINE_MAX),
      hook: clamp(raw.hook, 240),
      beats,
      twist: clamp(raw.twist, 300),
    };
  } catch {
    return null;
  }
}

export async function POST(req: Request) {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  const logline = clamp(body?.logline, LINE_MAX);
  const tone = clamp(body?.tone, 120);
  const castRaw = Array.isArray(body?.cast) ? body.cast : [];
  const cast: PitchCast[] = castRaw
    .filter((c: any) => c && typeof c.name === 'string' && c.name.trim())
    .slice(0, CAST_MAX)
    .map((c: any) => ({
      name: clamp(c.name, NAME_MAX),
      roleType: typeof c.roleType === 'string' ? clamp(c.roleType, 80) || null : null,
      alignment: typeof c.alignment === 'string' ? clamp(c.alignment, 40) : 'unknown',
      want: clamp(c.want, NOTES_MAX),
    }));

  try {
    const { default: ZAI } = await import('z-ai-web-dev-sdk');
    const zai = await ZAI.create();
    const castLines = cast
      .map(c => `- ${c.name}${c.roleType ? ` (${c.roleType})` : ''} [${c.alignment}]${c.want ? ` — wants: ${c.want}` : ''}`)
      .join('\n');
    const system = [
      "You are a story editor in an animated-series writers' room.",
      'Write punchy, concrete, visual prose for a DC/Marvel animated episode pitch.',
      'Respond with ONLY a JSON object, no markdown fences, matching exactly:',
      '{"logline": string, "hook": string, "beats": [{"title": string, "summary": string} x5], "twist": string}',
      'Ground the pitch in the given cast and their wants; keep every line under 600 characters.',
    ].join(' ');
    const user = [
      logline ? `Draft logline: ${logline}` : 'Draft logline: (none yet — invent one from the cast)',
      tone ? `Tone: ${tone}` : 'Tone: (unset — choose a fitting animated tone)',
      cast.length > 0 ? `Cast:\n${castLines}` : 'Cast: (empty — write a premise that invites casting)',
    ].join('\n');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const completion = await Promise.race([
      zai.chat.completions.create({
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        stream: false,
        thinking: { type: 'disabled' },
        max_tokens: 900,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('pitch timeout')), 25_000);
      }),
    ]);
    clearTimeout(timer);
    const content: string = completion?.choices?.[0]?.message?.content || '';
    const pitch = parsePitch(content);
    if (pitch) return NextResponse.json({ ...pitch, source: 'llm' });
  } catch (e: any) {
    console.error('pitch forge fell back to local:', e?.message || e);
  }

  // deterministic fallback — same shape, honest provenance
  return NextResponse.json({ ...localForge(logline, tone, cast), source: 'local' });
}
