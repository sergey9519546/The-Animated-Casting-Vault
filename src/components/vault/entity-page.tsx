'use client';

import { useState } from 'react';
import {
  Clapperboard,
  ExternalLink,
  Eye,
  FilePlus2,
  Lightbulb,
  Star,
  Tv,
  User,
  Users,
} from 'lucide-react';
import type { CharacterPage, EntityPage as EntityPageData, EpisodePage, FilmPage, OnePager, TropePage } from '@/lib/vault/core';
import { cn } from '@/lib/utils';

type EntityPageProps = {
  page: EntityPageData;
  /** true when the title also exists as an editable note (rare shadow case). */
  onOpenWiki: (title: string) => void;
  onGhostCreate: (title: string) => void;
  mentions: { id: string; title: string; snippet: string }[];
  onOpenNote: (id: string) => void;
};

const KIND_META = {
  note: { label: 'Note', icon: null, color: 'text-violet-300', border: 'border-violet-500/30', bg: 'bg-violet-500/10' },
  character: { label: 'Character', icon: <User className="h-3 w-3" />, color: 'text-amber-300', border: 'border-amber-500/30', bg: 'bg-amber-500/10' },
  trope: { label: 'Trope', icon: <Lightbulb className="h-3 w-3" />, color: 'text-emerald-300', border: 'border-emerald-500/30', bg: 'bg-emerald-500/10' },
  episode: { label: 'Episode', icon: <Tv className="h-3 w-3" />, color: 'text-rose-300', border: 'border-rose-500/30', bg: 'bg-rose-500/10' },
  film: { label: 'Film', icon: <Clapperboard className="h-3 w-3" />, color: 'text-violet-300', border: 'border-violet-500/30', bg: 'bg-violet-500/10' },
  ghost: { label: 'Unresolved', icon: <FilePlus2 className="h-3 w-3" />, color: 'text-zinc-400', border: 'border-zinc-600', bg: 'bg-zinc-800/60' },
} as const;

export function EntityPage({ page, onOpenWiki, onGhostCreate, mentions, onOpenNote }: EntityPageProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const meta = KIND_META[page.kind];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-zinc-800/80 bg-zinc-950/60 px-4">
        <span
          className={cn(
            'flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium',
            meta.border,
            meta.bg,
            meta.color,
          )}
        >
          {meta.icon}
          {meta.label}
        </span>
        <span className="flex-1 truncate text-sm font-semibold text-zinc-100">
          {page.kind === 'ghost' ? page.title : page.kind === 'note' ? page.title : page.kind === 'character' ? page.name : page.title}
        </span>
        {page.kind === 'trope' && (
          <a
            href={page.url}
            target="_blank"
            rel="noreferrer"
            className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-300"
          >
            TVTropes <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <div className="mx-auto max-w-3xl px-6 py-6 sm:px-10">
          {page.kind === 'ghost' && <GhostBody title={page.title} onGhostCreate={onGhostCreate} />}
          {page.kind === 'character' && (
            <CharacterBody page={page} imgFailed={imgFailed} onImgFail={() => setImgFailed(true)} onOpenWiki={onOpenWiki} />
          )}
          {page.kind === 'trope' && <TropeBody page={page} onOpenWiki={onOpenWiki} />}
          {page.kind === 'episode' && <EpisodeBody page={page} onOpenWiki={onOpenWiki} />}
          {page.kind === 'film' && <FilmBody page={page} onOpenWiki={onOpenWiki} />}

          {mentions.length > 0 && (
            <section className="mt-8 border-t border-zinc-800 pt-4">
              <h3 className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                <Eye className="h-3.5 w-3.5" /> Linked mentions ({mentions.length})
              </h3>
              <ul className="space-y-2">
                {mentions.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      onClick={() => onOpenNote(m.id)}
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-900/50 px-3 py-2 text-left transition-colors hover:border-violet-500/40 hover:bg-violet-500/5"
                    >
                      <span className="text-[13px] font-medium text-violet-300">{m.title}</span>
                      {m.snippet && <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-zinc-500">{m.snippet}</p>}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>

      <div className="flex h-7 shrink-0 items-center border-t border-zinc-800/80 bg-zinc-950/60 px-4 text-[11px] text-zinc-500">
        <span>{mentions.length} mentions</span>
        <span className="ml-auto">Wiki page · generated from the archive</span>
      </div>
    </div>
  );
}

function GhostBody({ title, onGhostCreate }: { title: string; onGhostCreate: (title: string) => void }) {
  return (
    <div className="py-10 text-center">
      <FilePlus2 className="mx-auto mb-3 h-8 w-8 text-zinc-600" />
      <h2 className="text-lg font-semibold text-zinc-300">No page named “{title}” yet</h2>
      <p className="mx-auto mt-1 max-w-md text-sm text-zinc-500">
        This link is unresolved. Create a note with this title and it will connect to every place
        that mentions it.
      </p>
      <button
        type="button"
        onClick={() => onGhostCreate(title)}
        className="mt-4 rounded-md bg-violet-500/15 px-4 py-2 text-sm font-medium text-violet-300 transition-colors hover:bg-violet-500/25"
      >
        Create “{title}”
      </button>
    </div>
  );
}

function Chip({ children, onClick, tone }: { children: React.ReactNode; onClick?: () => void; tone?: string }) {
  const base =
    'rounded-full border px-2.5 py-0.5 text-xs transition-colors';
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={cn(base, 'border-zinc-700 bg-zinc-800/60 text-zinc-300 hover:border-violet-500/50 hover:text-violet-300', tone)}
      >
        {children}
      </button>
    );
  }
  return <span className={cn(base, 'border-zinc-800 bg-zinc-900 text-zinc-400', tone)}>{children}</span>;
}

function CharacterBody({
  page,
  imgFailed,
  onImgFail,
  onOpenWiki,
}: {
  page: CharacterPage;
  imgFailed: boolean;
  onImgFail: () => void;
  onOpenWiki: (title: string) => void;
}) {
  return (
    <div>
      <div className="flex flex-wrap items-start gap-5">
        {page.imagePath && !imgFailed && (
          <img
            src={page.imagePath}
            alt={page.name}
            onError={onImgFail}
            className="h-32 w-32 shrink-0 rounded-xl border border-zinc-800 object-cover"
          />
        )}
        <div className="min-w-0 flex-1">
          <h2 className="text-2xl font-bold tracking-tight text-zinc-50">{page.name}</h2>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Chip tone="border-amber-500/30 bg-amber-500/10 text-amber-300">{page.franchise}</Chip>
            <Chip>{page.tier}</Chip>
            <Chip>{page.alignment}</Chip>
            {page.roleType && <Chip>{page.roleType}</Chip>}
            <Chip tone="border-rose-500/30 bg-rose-500/10 text-rose-300">
              <Star className="mr-1 inline h-3 w-3" /> {page.fanScore} fan score
            </Chip>
            <Chip>{page.showCount} shows</Chip>
          </div>
          {page.aliases.length > 0 && (
            <p className="mt-2 text-xs text-zinc-500">Also known as: {page.aliases.join(' · ')}</p>
          )}
        </div>
      </div>

      {page.backstory && (
        <section className="mt-6">
          <p className="text-[14.5px] leading-7 text-zinc-300">{page.backstory}</p>
        </section>
      )}

      {page.powers.length > 0 && (
        <Section icon={<Clapperboard className="h-3.5 w-3.5" />} label="Powers & abilities">
          <div className="flex flex-wrap gap-1.5">
            {page.powers.map((p) => (
              <Chip key={p}>{p}</Chip>
            ))}
          </div>
        </Section>
      )}

      {page.tropes.length > 0 && (
        <Section icon={<Lightbulb className="h-3.5 w-3.5" />} label={`Tropes (${page.tropes.length})`}>
          <div className="flex flex-wrap gap-1.5">
            {page.tropes.map((t) => (
              <Chip key={t} onClick={() => onOpenWiki(t)} tone="border-emerald-500/25 bg-emerald-500/8 text-emerald-300 hover:border-emerald-400/60">
                {t}
              </Chip>
            ))}
          </div>
        </Section>
      )}

      {page.relationships.length > 0 && (
        <Section icon={<Users className="h-3.5 w-3.5" />} label={`Relationships (${page.relationships.length})`}>
          <ul className="space-y-1.5">
            {page.relationships.map((r) => (
              <li key={r.slug} className="flex flex-wrap items-baseline gap-2 text-sm">
                <button
                  type="button"
                  onClick={() => onOpenWiki(r.name)}
                  className="font-medium text-amber-300/90 hover:text-amber-200 hover:underline"
                >
                  {r.name}
                </button>
                <span className="rounded bg-zinc-800/80 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-zinc-400">
                  {r.type}
                </span>
                {r.note && <span className="text-xs text-zinc-500">{r.note}</span>}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {page.episodes.length > 0 && (
        <Section icon={<Tv className="h-3.5 w-3.5" />} label="Top episodes">
          <div className="flex flex-wrap gap-1.5">
            {page.episodes.map((e) => (
              <Chip key={e.key} onClick={() => onOpenWiki(e.label)} tone="border-rose-500/25 bg-rose-500/8 text-rose-300 hover:border-rose-400/60">
                {e.label} <span className="text-[10px] text-zinc-500">★{e.rating.toFixed(1)}</span>
              </Chip>
            ))}
          </div>
        </Section>
      )}

      {page.shows.length > 0 && (
        <Section label="Appears in">
          <div className="flex flex-wrap gap-1.5">
            {page.shows.map((s, i) => (
              <Chip key={`${s}-${i}`}>{s}</Chip>
            ))}
          </div>
        </Section>
      )}

      {page.voiceActors.length > 0 && (
        <Section label="Voice cast">
          <div className="flex flex-wrap gap-1.5">
            {page.voiceActors.map((v) => (
              <Chip key={v}>{v}</Chip>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}

function TropeBody({ page, onOpenWiki }: { page: TropePage; onOpenWiki: (title: string) => void }) {
  return (
    <div>
      <h2 className="text-2xl font-bold tracking-tight text-zinc-50">{page.title}</h2>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {page.category && <Chip tone="border-emerald-500/30 bg-emerald-500/10 text-emerald-300">{page.category}</Chip>}
        <Chip>tv tropes</Chip>
      </div>
      {page.laconic && (
        <blockquote className="mt-4 border-l-2 border-emerald-500/60 bg-emerald-500/5 p-3 text-[14.5px] leading-7 text-zinc-300">
          {page.laconic}
        </blockquote>
      )}
      {page.description && (
        <section className="mt-4 max-h-72 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-900/50 p-4 text-[13.5px] leading-7 text-zinc-400 scrollbar-thin">
          {page.description}
        </section>
      )}
      {page.characters.length > 0 && (
        <Section icon={<User className="h-3.5 w-3.5" />} label={`Worn by (${page.characters.length})`}>
          <div className="flex flex-wrap gap-1.5">
            {page.characters.map((c) => (
              <Chip key={c} onClick={() => onOpenWiki(c)} tone="border-amber-500/25 bg-amber-500/8 text-amber-300 hover:border-amber-400/60">
                {c}
              </Chip>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}

function FilmBody({ page, onOpenWiki }: { page: FilmPage; onOpenWiki: (title: string) => void }) {
  const op = page.onePager;
  const openRef = (ref: { kind: string; label: string }) => onOpenWiki(ref.label);
  return (
    <div>
      <h2 className="text-2xl font-bold tracking-tight text-zinc-50">{page.title}</h2>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Chip tone="border-violet-500/30 bg-violet-500/10 text-violet-300">feature film</Chip>
        <Chip>{page.year}</Chip>
        {page.runtime && <Chip>{page.runtime}</Chip>}
        {op && (
          <Chip tone="border-emerald-500/25 bg-emerald-500/8 text-emerald-300">
            gut {op.gutPass}/{op.gutCheck.length}
          </Chip>
        )}
      </div>
      {op ? (
        <OnePagerView op={op} onOpenRef={openRef} />
      ) : (
        <p className="mt-4 text-sm text-zinc-500">The one-pager could not be derived for this film.</p>
      )}
      {page.cast.length > 0 && (
        <Section icon={<User className="h-3.5 w-3.5" />} label={`Featured cast (${page.cast.length})`}>
          <div className="flex flex-wrap gap-1.5">
            {page.cast.map((c) => (
              <Chip key={c} onClick={() => onOpenWiki(c)} tone="border-amber-500/25 bg-amber-500/8 text-amber-300 hover:border-amber-400/60">
                {c}
              </Chip>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}

function EpisodeBody({ page, onOpenWiki }: { page: EpisodePage; onOpenWiki: (title: string) => void }) {
  const op = page.onePager;
  const openRef = (ref: { kind: string; label: string }) => onOpenWiki(ref.label);

  return (
    <div>
      <h2 className="text-2xl font-bold tracking-tight text-zinc-50">{page.title}</h2>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Chip tone="border-rose-500/30 bg-rose-500/10 text-rose-300">{page.show}</Chip>
        <Chip>
          S{String(page.season).padStart(2, '0')}E{String(page.episode).padStart(2, '0')}
        </Chip>
        <Chip tone="border-amber-500/25 bg-amber-500/8 text-amber-300">
          <Star className="mr-1 inline h-3 w-3" />
          {page.rating.toFixed(1)} ({page.votes})
        </Chip>
        {op && (
          <Chip tone="border-emerald-500/25 bg-emerald-500/8 text-emerald-300">
            gut {op.gutPass}/{op.gutCheck.length}
          </Chip>
        )}
      </div>

      {op ? (
        <OnePagerView op={op} onOpenRef={openRef} />
      ) : (
        <p className="mt-4 text-sm text-zinc-500">
          The one-pager could not be derived for this episode — the raw dossier is below.
        </p>
      )}

      {page.synopsis && (
        <Section label="Full recap">
          <div className="max-h-72 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-900/50 p-4 text-[13.5px] leading-7 text-zinc-400 scrollbar-thin">
            {page.synopsis}
          </div>
        </Section>
      )}
      {page.characters.length > 0 && (
        <Section icon={<User className="h-3.5 w-3.5" />} label={`Cast (${page.characters.length})`}>
          <div className="flex flex-wrap gap-1.5">
            {page.characters.map((c) => (
              <Chip key={c} onClick={() => onOpenWiki(c)} tone="border-amber-500/25 bg-amber-500/8 text-amber-300 hover:border-amber-400/60">
                {c}
              </Chip>
            ))}
          </div>
        </Section>
      )}
      {page.tropes.length > 0 && (
        <Section icon={<Lightbulb className="h-3.5 w-3.5" />} label={`Tagged tropes (${page.tropes.length})`}>
          <div className="flex flex-wrap gap-1.5">
            {page.tropes.map((t) => (
              <Chip key={t} onClick={() => onOpenWiki(t)} tone="border-emerald-500/25 bg-emerald-500/8 text-emerald-300 hover:border-emerald-400/60">
                {t}
              </Chip>
            ))}
          </div>
        </Section>
      )}
      {page.guests.length > 0 && (
        <Section label="Guest voices">
          <div className="flex flex-wrap gap-1.5">
            {page.guests.map((g) => (
              <Chip key={g}>{g}</Chip>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The Story One-Pager — the template rendered as a wired page. Every section
// carries its provenance: what it was derived from is part of the content.
// ---------------------------------------------------------------------------

type OpenRef = (ref: { kind: string; label: string }) => void;

const BEAT_PROMPTS: Record<string, string> = {
  Opening: 'everyday life, with the flaw visible',
  Disruption: 'the event that breaks normal life',
  Commitment: 'the choice the hero makes to go after the want',
  Midpoint: 'the turn that reveals the real problem',
  'Lowest point': "the hero's original approach fails completely",
  Crisis: 'the hard decision where every option costs something',
  Climax: 'the decisive action, and what it costs',
  'Final scene': 'mirrors the opening and shows what has changed',
};

function RefChip({ ref, onOpenRef, tone }: { ref: { kind: string; label: string }; onOpenRef: OpenRef; tone?: string }) {
  const tones: Record<string, string> = {
    character: 'border-amber-500/25 bg-amber-500/8 text-amber-300 hover:border-amber-400/60',
    trope: 'border-emerald-500/25 bg-emerald-500/8 text-emerald-300 hover:border-emerald-400/60',
    episode: 'border-rose-500/25 bg-rose-500/8 text-rose-300 hover:border-rose-400/60',
    show: 'border-violet-500/25 bg-violet-500/8 text-violet-300 hover:border-violet-400/60',
    film: 'border-violet-500/25 bg-violet-500/8 text-violet-300 hover:border-violet-400/60',
  };
  return (
    <Chip onClick={() => onOpenRef(ref)} tone={tones[ref.kind] ?? tone}>
      {ref.label}
    </Chip>
  );
}

function Prose({ children }: { children: React.ReactNode }) {
  return <p className="text-[14.5px] leading-7 text-zinc-300">{children}</p>;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-2">
      <span className="shrink-0 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">{label}</span>
      <span className="min-w-0 flex-1 text-[13.5px] leading-6 text-zinc-300">{children}</span>
    </li>
  );
}

function OnePagerView({ op, onOpenRef }: { op: OnePager; onOpenRef: OpenRef }) {
  const { protagonist: p, opposition: o, ally } = op.characters;
  return (
    <div className="space-y-2">
      {/* header line */}
      <p className="mt-4 text-xs leading-6 text-zinc-500">
        <span className="font-semibold text-zinc-400">{op.header.format}</span>
        {' · '}{op.header.length}{' · '}
        <span className="font-semibold text-zinc-400">{op.header.audience}</span>
        {' · '}{op.header.genreTone}{' · '}{op.header.status}
      </p>

      {/* The Premise */}
      <OpSection label="The Premise" sub="the experience the audience signs up for">
        <Prose>{op.premise.experience}</Prose>
        {op.premise.expectedScenes.length > 0 && (
          <div className="mt-3">
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
              Expected scenes — the story&rsquo;s tagged shapes
            </p>
            <div className="flex flex-wrap gap-1.5">
              {op.premise.expectedScenes.map((r) => (
                <RefChip key={r.label} ref={r} onOpenRef={onOpenRef} />
              ))}
            </div>
          </div>
        )}
      </OpSection>

      {/* Logline */}
      <OpSection label="Logline" sub="WHO wants WHAT, but OPPOSITION, so they ACTION, or else STAKES">
        <blockquote className="border-l-2 border-violet-500/60 bg-violet-500/5 p-3 text-[14.5px] font-medium leading-7 text-zinc-200">
          {op.logline.text}
        </blockquote>
        <ul className="mt-3 space-y-2">
          <Field label="What's fresh">{op.logline.fresh}</Field>
          {op.logline.comparables.length > 0 && (
            <li className="flex flex-wrap items-baseline gap-x-2">
              <span className="shrink-0 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Comparable</span>
              <span className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                {op.logline.comparables.map((c) => (
                  <span key={c.ref.label} className="inline-flex flex-wrap items-center gap-1">
                    <RefChip ref={c.ref} onOpenRef={onOpenRef} />
                    <span className="text-xs text-zinc-500">{c.how}</span>
                  </span>
                ))}
              </span>
            </li>
          )}
          <Field label="Dramatic question">
            <span className="font-medium text-zinc-100">{op.logline.dramaticQuestion}</span>
          </Field>
          <Field label="Why now">{op.logline.whyNow}</Field>
        </ul>
      </OpSection>

      {/* The Story */}
      <OpSection label="The Story" sub="six sentences, one per beat of the pattern">
        <Prose>{op.story || 'No recap archived — the beats below carry what is known.'}</Prose>
      </OpSection>

      {/* Characters */}
      <OpSection label="Characters" sub="Want / Need / False belief / Flaw / Line — read from the dramatic bibles">
        <div className="space-y-4">
          <div>
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Protagonist</span>
              <button
                type="button"
                onClick={() => onOpenRef(p.ref)}
                className="font-semibold text-amber-300 hover:underline"
              >
                {p.ref.label}
              </button>
              <span className="text-xs text-zinc-500">{p.who}</span>
            </div>
            <ul className="mt-2 space-y-1.5">
              <Field label="Want">{p.want}</Field>
              <Field label="Need">{p.need}</Field>
              <Field label="False belief">{p.falseBelief}</Field>
              <Field label="Flaw">{p.flaw}</Field>
              <Field label="Line they won't cross">{p.line}</Field>
            </ul>
            <p className="mt-1.5 text-[11px] italic text-zinc-600">{p.source}</p>
          </div>

          <div>
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Opposition</span>
              {o.ref ? (
                <button
                  type="button"
                  onClick={() => onOpenRef(o.ref!)}
                  className="font-semibold text-rose-300 hover:underline"
                >
                  {o.ref.label}
                </button>
              ) : (
                <span className="font-semibold text-zinc-300">{o.who}</span>
              )}
              {o.ref && <span className="text-xs text-zinc-500">{o.who}</span>}
            </div>
            <ul className="mt-2 space-y-1.5">
              <Field label="Their logic">{o.logic}</Field>
              <Field label="How they exploit the flaw">{o.exploit}</Field>
            </ul>
            <p className="mt-1.5 text-[11px] italic text-zinc-600">{o.source}</p>
          </div>

          {ally && (
            <div>
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Key ally / foil</span>
                <button
                  type="button"
                  onClick={() => onOpenRef(ally.ref)}
                  className="font-semibold text-amber-200 hover:underline"
                >
                  {ally.ref.label}
                </button>
                <span className="text-xs text-zinc-500">{ally.who}</span>
              </div>
              <ul className="mt-2 space-y-1.5">
                <Field label="How they help or challenge">{ally.help}</Field>
              </ul>
            </div>
          )}
        </div>
      </OpSection>

      {/* World & Stakes */}
      <OpSection label="World & Stakes" sub="the recap's real escalation, deadline and cost">
        <ul className="space-y-1.5">
          <Field label="World rule">{op.world.worldRule}</Field>
          <Field label="Stakes">{op.world.stakes}</Field>
          <Field label="Pressure">{op.world.pressure}</Field>
          <Field label="No way out">{op.world.noWayOut}</Field>
          <Field label="Look & sound">{op.world.lookSound}</Field>
        </ul>
      </OpSection>

      {/* Key Beats */}
      <OpSection label="Key Beats" sub="eight, in order, cut from the story's own record">
        <ol className="space-y-2.5">
          {op.beats.map((b, i) => (
            <li key={b.label} className="flex gap-2.5">
              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 text-[11px] font-semibold text-zinc-400">
                {i + 1}
              </span>
              <div className="min-w-0">
                <span className="text-[13px] font-semibold text-zinc-200">{b.label}</span>
                <span className="ml-2 text-[11px] italic text-zinc-600">{BEAT_PROMPTS[b.label]}</span>
                <p className="text-[13.5px] leading-6 text-zinc-400">{b.text || '—'}</p>
              </div>
            </li>
          ))}
        </ol>
      </OpSection>

      {/* Ending & Theme */}
      <OpSection label="Ending & Theme" sub="the question the fight asks; the final scene answers by events">
        <ul className="space-y-1.5">
          <Field label="Outcome">{op.ending.outcome}</Field>
          <Field label="Change">{op.ending.change}</Field>
          <Field label="Theme question">
            <span className="font-medium text-zinc-100">{op.ending.themeQuestion}</span>
          </Field>
          <Field label="Theme answer">{op.ending.themeAnswer}</Field>
        </ul>
      </OpSection>

      {/* Format Add-On */}
      <OpSection label="Format Add-On" sub="the engine that keeps generating">
        <Prose>{op.formatAddon}</Prose>
      </OpSection>

      {/* Gut Check */}
      <OpSection
        label={`Gut Check — ${op.gutPass}/${op.gutCheck.length} pass`}
        sub="a computed audit of this story's own wiring; failing checks name what to fix"
      >
        <ul className="space-y-2">
          {op.gutCheck.map((g) => (
            <li key={g.check} className="flex gap-2.5">
              <span
                className={cn(
                  'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] font-bold',
                  g.pass
                    ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                    : 'border-zinc-600 bg-zinc-900 text-zinc-600',
                )}
                aria-label={g.pass ? 'pass' : 'open'}
              >
                {g.pass ? '✓' : ''}
              </span>
              <div className="min-w-0">
                <p className={cn('text-[13px] font-medium', g.pass ? 'text-zinc-300' : 'text-zinc-400')}>
                  {g.check}
                </p>
                {g.evidence && <p className="text-[11.5px] leading-5 text-zinc-500">{g.evidence}</p>}
              </div>
            </li>
          ))}
        </ul>
      </OpSection>
    </div>
  );
}

function OpSection({ label, sub, children }: { label: string; sub?: string; children: React.ReactNode }) {
  return (
    <section className="mt-7">
      <h3 className="flex flex-wrap items-baseline gap-2 border-b border-zinc-800/80 pb-1 text-[13px] font-semibold uppercase tracking-wider text-zinc-200">
        {label}
        {sub && <span className="text-[11px] font-normal normal-case italic tracking-normal text-zinc-500">{sub}</span>}
      </h3>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Section({ icon, label, children }: { icon?: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-500">
        {icon}
        {label}
      </h3>
      {children}
    </section>
  );
}
