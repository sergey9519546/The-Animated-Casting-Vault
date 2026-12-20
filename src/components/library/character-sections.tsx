'use client';

import { useState } from 'react';
import { ChevronDown, ScrollText } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Monogram } from './monogram';
import type { Character, StoryBible } from '@/lib/types';

/** Amber section heading used across the character popup and page. */
export function SectionTitle({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <h3 className="mb-2 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-amber-500/90">
      {icon} {children}
    </h3>
  );
}

/** One label + prose row of the story-engine bible. */
export function BibleField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">{label}</p>
      <p className="text-[12.5px] leading-relaxed text-zinc-300">{children}</p>
    </div>
  );
}

const BIBLE_CORE: Array<[keyof StoryBible, string]> = [
  ['theLie', 'The Lie'],
  ['theWound', 'The Wound'],
  ['theWant', 'The Want'],
  ['theNeed', 'The Need'],
];
const BIBLE_CRAFT: Array<[keyof StoryBible, string]> = [
  ['theVoice', 'The Voice'],
  ['theLook', 'The Look'],
  ['theMask', 'The Mask'],
  ['theGhost', 'The Ghost'],
  ['theSkillTrap', 'The Skill Trap'],
  ['theLine', 'The Line'],
];
const BIBLE_EPISODE: Array<[keyof StoryBible, string]> = [
  ['opposition', 'Opposition'],
  ['pressure', 'Pressure'],
  ['inciting', 'Inciting Incident'],
  ['escalation', 'Escalation'],
  ['stakes', 'Stakes'],
  ['cost', 'The Cost'],
  ['breakdown', 'Breakdown'],
  ['theTurn', 'The Turn'],
  ['climax', 'Climax'],
  ['resolution', 'Resolution'],
];

/** 26-field story-engine bible — the writers'-room episode framework. */
export function StoryEngine({ bible }: { bible: StoryBible }) {
  const [open, setOpen] = useState(false);
  const group = (fields: Array<[keyof StoryBible, string]>) => fields.map(([k, label]) => (
    <BibleField key={k} label={label}>{String(bible[k] ?? '')}</BibleField>
  ));
  return (
    <div>
      <SectionTitle icon={<ScrollText className="h-3.5 w-3.5" />}>Story Engine</SectionTitle>
      <p className="text-[11px] text-zinc-500">
        A 26-field episode bible for this character&apos;s showcase episode: dramatic core, voice, and the full story shape.
      </p>
      <div className="mt-2 rounded-lg border border-amber-500/20 bg-amber-500/[0.06] p-3.5">
        <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-amber-500/90">Logline</p>
        <p className="text-[13.5px] leading-relaxed text-zinc-100">{bible.logline}</p>
      </div>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/50 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-400 transition-colors hover:border-amber-500/40 hover:text-amber-300"
      >
        <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')} aria-hidden />
        {open ? 'Close the bible' : 'Open the full 26-field bible'}
      </button>
      {open && (
        <div className="mt-3 space-y-4 rounded-lg border border-zinc-800 bg-zinc-900/30 p-3.5">
          <div className="grid gap-3 sm:grid-cols-2">{group(BIBLE_CORE)}</div>
          <div className="grid gap-3 sm:grid-cols-2">{group(BIBLE_CRAFT)}</div>
          <div className="border-t border-zinc-800/70 pt-3">
            <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.18em] text-amber-500/90">The Showcase Episode</p>
            <div className="grid gap-3 sm:grid-cols-2">{group(BIBLE_EPISODE)}</div>
          </div>
          {(bible.signatureMove || bible.motifs?.length > 0 || bible.ladder?.length > 0 || bible.quotable) && (
            <div className="border-t border-zinc-800/70 pt-3">
              <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.18em] text-amber-500/90">Signature Textures</p>
              <div className="space-y-3">
                {bible.signatureMove && <BibleField label="Signature Move">{bible.signatureMove}</BibleField>}
                {bible.motifs?.length > 0 && (
                  <div>
                    <p className="mb-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Motifs</p>
                    <div className="flex flex-wrap gap-1.5">
                      {bible.motifs.map((m: string) => (
                        <span key={m} className="rounded-full border border-zinc-700/80 bg-zinc-900/70 px-2.5 py-1 text-[11px] text-zinc-300">{m}</span>
                      ))}
                    </div>
                  </div>
                )}
                {bible.ladder?.length > 0 && (
                  <div>
                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Escalation Ladder</p>
                    <ol className="space-y-1.5">
                      {bible.ladder.map((l: string, i: number) => (
                        <li key={i} className="flex gap-2.5 text-[12.5px] leading-relaxed text-zinc-300">
                          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-amber-500/40 bg-amber-500/10 text-[10px] font-bold text-amber-300">{i + 1}</span>
                          {l}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
                {bible.quotable && (
                  <blockquote className="font-serif text-[13.5px] italic leading-relaxed text-zinc-200">
                    “{bible.quotable}”
                  </blockquote>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Placeholder for the characters whose bible is still queued in the
 *  narrative pipeline — turns a silent gap into an honest, informative state. */
export function BibleQueued({ written, total }: { written: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.round((written / total) * 100)) : 0;
  return (
    <div aria-label="Story engine bible in production">
      <SectionTitle icon={<ScrollText className="h-3.5 w-3.5" />}>Story Engine</SectionTitle>
      <div className="rounded-lg border border-dashed border-zinc-700/80 bg-zinc-900/30 p-3.5">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" aria-hidden />
          <p className="text-[12px] font-semibold text-zinc-200">Bible in the writers&apos; room queue</p>
        </div>
        <p className="mt-1.5 text-[12px] leading-relaxed text-zinc-400">
          This character&apos;s 26-field episode bible is still being drafted: the lie they live by,
          the wound that built it, their want vs. their need, and a full showcase-episode shape
          from cold open to button.
        </p>
        <div className="mt-3 flex items-center gap-2.5" role="img" aria-label={`Vault bible coverage: ${written} of ${total} characters, ${pct} percent`}>
          <span className="flex h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-800" aria-hidden>
            <span
              className="block h-full rounded-full bg-amber-500 transition-[width] duration-700"
              style={{ width: `${pct}%` }}
            />
          </span>
          <span className="whitespace-nowrap text-[11px] tabular-nums text-zinc-500">
            <strong className="font-semibold text-zinc-300">{written.toLocaleString()}</strong>
            {' / '}{total.toLocaleString()} vault bibles written
          </span>
        </div>
      </div>
    </div>
  );
}

/** One selectable portrait look (signature or a specific series design).
 *  `wClass` sizes the thumb (the page uses 74px, the popup 68px). */
export function LookThumb({ active, onClick, src, label, name, wClass = 'w-[74px]' }: {
  active: boolean; onClick: () => void; src: string | null; label: string; name: string; wClass?: string;
}) {
  const [broken, setBroken] = useState(false);
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Show ${label} look`}
      aria-pressed={active}
      className={cn(
        `flex ${wClass} shrink-0 flex-col gap-1 rounded-lg border p-1 transition-colors`,
        active ? 'border-amber-500/70 bg-amber-500/10' : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-600'
      )}
    >
      <span className="block aspect-[3/4] w-full overflow-hidden rounded-md bg-zinc-800">
        {src && !broken ? (
          <img src={src} alt={`${name}, ${label}`} loading="lazy" className="h-full w-full object-cover object-top" onError={() => setBroken(true)} />
        ) : (
          <span className="flex h-full w-full items-center justify-center text-lg font-bold text-zinc-600">{name.charAt(0)}</span>
        )}
      </span>
      <span className={cn('truncate text-center text-[9px] font-semibold uppercase tracking-wide', active ? 'text-amber-300' : 'text-zinc-500')}>
        {label}
      </span>
    </button>
  );
}

/** Scene-partner / casting-twin avatar — falls back to a monogram instead of
 *  hiding a broken img and leaving an empty dark box. */
export function PartnerAvatar({ src, name, franchise, count }: {
  src: string | null; name: string; franchise: string; count?: number;
}) {
  const [broken, setBroken] = useState(false);
  return (
    <div className="relative h-16 w-16 overflow-hidden rounded-md bg-zinc-800">
      {src && !broken ? (
        <img src={src} alt={name} loading="lazy" className="h-full w-full object-cover object-top" onError={() => setBroken(true)} />
      ) : (
        <Monogram name={name} franchise={franchise} />
      )}
      {typeof count === 'number' && (
        <span className="absolute bottom-0.5 right-0.5 rounded-sm bg-zinc-950/90 px-1 text-[8.5px] font-bold tabular-nums text-emerald-300">
          {count}
        </span>
      )}
    </div>
  );
}

/** The copy-to-clipboard profile text — shared by the popup and the page. */
export function buildProfileText(character: Character, alignLabel?: string, tierLabel?: string): string {
  return [
    character.name.toUpperCase(),
    character.aliases.length > 1 ? `Also known as: ${character.aliases.join(', ')}` : '',
    `Alignment: ${alignLabel || '—'} · Role: ${character.roleType || '—'} · ${tierLabel || '—'}`,
    character.personality ? `Personality: ${character.personality}` : '',
    '',
    'BACKSTORY',
    character.backstory || 'Backstory coming soon.',
    '',
    'WHY CAST THEM',
    character.proDescription || 'Casting notes coming soon.',
    ...(character.storyHooks.length ? ['', 'STORY HOOKS', ...character.storyHooks.map((h, i) => `${i + 1}. ${h}`)] : []),
    ...(character.powers.length ? ['', `POWERS: ${character.powers.join(', ')}`] : []),
    ...(character.shows.length ? [`APPEARANCES: ${character.shows.map(s => `${s.showName} (${s.section})`).join(' · ')}`] : []),
  ].filter(l => l !== undefined).join('\n');
}
