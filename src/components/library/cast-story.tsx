'use client';

/**
 * Cast a Story (audit v4 backlog O3 — "biggest untapped capability").
 *
 * The inverse of the Premise Forge: the writer arrives with a premise, the
 * vault returns a casting slate. Three signals, blended locally (no LLM,
 * no quota dependency — the engine runs while the API quota window is dry):
 *   1. keyword recall across every character's indexed fields
 *   2. story-similarity — episodes whose logline/tone echo the premise
 *      contribute their proven focus casts
 *   3. fan research — beloved characters tilt ties
 *
 * The slate is slot-balanced (lead / antagonist / wildcard / heart…) so it
 * reads like a casting director's shortlist, and every pick carries its
 * evidence. One click moves the whole slate to the Casting Desk, where the
 * chemistry readout and Premise Forge complete the writer's loop.
 */
import { useEffect, useRef, useState } from 'react';
import { Clapperboard, Loader2, Plus, Check, Film, Star, RotateCcw, Link2, Sparkles } from 'lucide-react';
import { useLibrary } from '@/store/library';
import { Monogram } from './monogram';
import { ALIGNMENT_META, TIER_META, type CharacterSummary } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';

const EXAMPLES = [
  'A retired detective is pulled back in when his old nemesis starts targeting his protégés',
  'Two rival villains are forced to team up against a common enemy while questioning their own morals',
  'A shy scientist accidentally turns herself invisible and must join a superhero team to reverse it',
  'A heist comedy where a crew of D-list villains tries to steal something trivial and everything goes wrong',
  'A tragedy about a hero whose greatest strength slowly destroys everyone she loves',
];

const SIZES = [4, 6, 8];

function PickCard({ pick, compact }: { pick: any; compact?: boolean }) {
  const c: CharacterSummary = pick.character;
  const addToCast = useLibrary(s => s.addToCast);
  const openCharacter = useLibrary(s => s.openCharacter);
  const cast = useLibrary(s => s.cast);
  const [broken, setBroken] = useState(false);
  const inCast = cast.some(x => x.slug === c.slug);
  const imgSrc = broken ? null : (c.imagePath || c.btvaImage || null);
  const nameParts = c.name.split(' / ');
  const primary = nameParts[0].trim();
  const civilian = nameParts.length > 1 ? nameParts.slice(1).join(' / ').trim() : '';
  const align = ALIGNMENT_META[c.alignment] || ALIGNMENT_META.unknown;
  const tier = TIER_META[c.tier] || TIER_META.guest;
  const fan = c.fanScore || 0;
  const fanLabel = c.fanLabel || '';

  return (
    <div
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-lg border bg-zinc-900/60 transition-colors',
        compact ? 'border-zinc-800' : 'border-zinc-800 hover:border-amber-500/40'
      )}
    >
      {!compact && (
        <div className="flex items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/80 px-3 py-1.5">
          <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-[0.14em] text-amber-300/90">
            {pick.slot}
            {pick.aiWhy && (
              <Sparkles className="h-2.5 w-2.5 text-violet-300" aria-label="AI casting director's pick" role="img" />
            )}
          </span>
          <span className="truncate text-[9px] text-zinc-500">{pick.slotWhy}</span>
        </div>
      )}
      <button
        type="button"
        onClick={() => openCharacter(c.slug)}
        className="flex items-start gap-3 px-3 py-3 text-left"
        aria-label={`Open ${c.name}'s profile`}
      >
        <div className="relative h-14 w-11 shrink-0 overflow-hidden rounded-sm border border-zinc-800 bg-zinc-950">
          {imgSrc ? (
              <img
              src={imgSrc}
              alt={c.name}
              className="h-full w-full object-cover object-top"
              loading="lazy"
              onError={() => setBroken(true)}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center">
              <Monogram name={c.name} className="h-7 w-7 text-[11px]" />
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-zinc-100 group-hover:text-amber-300">{primary}</div>
          {civilian && <div className="truncate text-[10px] text-zinc-500">{civilian}</div>}
          <div className="mt-1 flex flex-wrap items-center gap-1">
            <span className={cn('rounded-sm border px-1.5 py-px text-[9px] font-bold uppercase tracking-wider', tier.badge)}>{tier.label}</span>
            <span className={cn('rounded-sm border border-zinc-600/40 px-1.5 py-px text-[9px] font-bold uppercase tracking-wider', align.color)}>{align.label}</span>
            {fan >= 60 && (
              <span className="rounded-sm border border-amber-500/30 bg-amber-500/10 px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-amber-300">
                {fanLabel || 'Fan-rated'} {fan}
              </span>
            )}
          </div>
          {/* AI casting director's own note — sits above the engine evidence
              as its own layer; the deterministic receipts below stay intact */}
          {!compact && pick.aiWhy && (
            <p className="mt-1.5 flex items-start gap-1 rounded-sm border border-violet-500/25 bg-violet-500/10 px-1.5 py-1 text-[10px] leading-snug text-violet-200">
              <Sparkles className="mt-px h-3 w-3 shrink-0 text-violet-300" aria-hidden />
              {pick.aiWhy}
            </p>
          )}
          {!compact && pick.reasons?.length > 0 && (
            <ul className="mt-2 space-y-0.5">
              {pick.reasons.slice(0, 3).map((r: string, i: number) => (
                <li key={i} className="flex items-start gap-1 text-[10px] leading-snug text-zinc-400">
                  <span className="mt-px shrink-0 text-amber-500/60" aria-hidden>·</span>
                  {r}
                </li>
              ))}
            </ul>
          )}
          {/* strongest per-pick evidence — the episode anchor the matcher has
              always computed ("carried Mad Love ★9.4") but the card never
              showed. One line, clamped; the star only when the rating is real */}
          {!compact && pick.epAnchor?.title && (
            <p className="mt-1.5 flex min-w-0 items-center gap-1 text-[9.5px] leading-snug text-amber-300/70">
              <Clapperboard className="h-2.5 w-2.5 shrink-0 text-amber-400/60" aria-hidden />
              <span className="truncate">
                Carried “{pick.epAnchor.title}”{typeof pick.epAnchor.rating === 'number' ? ` ★${pick.epAnchor.rating.toFixed(1)}` : ''}
              </span>
            </p>
          )}
        </div>
      </button>
      <div className="mt-auto border-t border-zinc-800/70 p-2">
        <Button
          type="button"
          size="sm"
          variant={inCast ? 'secondary' : 'outline'}
          disabled={inCast}
          onClick={() => addToCast(c)}
          className="h-7 w-full text-[11px]"
        >
          {inCast ? <><Check className="mr-1 h-3 w-3" aria-hidden /> On the desk</> : <><Plus className="mr-1 h-3 w-3" aria-hidden /> Add to cast</>}
        </Button>
      </div>
    </div>
  );
}

function EpisodeCard({ ep }: { ep: any }) {
  const openStoryEpisode = useLibrary(s => s.openStoryEpisode);
  const isFilm = ep.film === true;
  return (
    <button
      type="button"
      onClick={() => openStoryEpisode(ep.show, ep.id)}
      className="group flex w-full flex-col rounded-lg border bg-zinc-900/50 p-3 text-left transition-colors hover:border-emerald-500/40"
      style={isFilm ? { borderColor: 'rgb(253 164 175 / 0.25)' } : undefined}
      aria-label={`Open ${ep.title} in Stories`}
    >
      <div className="flex items-center gap-2">
        {isFilm
          ? <Clapperboard className="h-3.5 w-3.5 shrink-0 text-rose-300/80" aria-hidden />
          : <Film className="h-3.5 w-3.5 shrink-0 text-emerald-400/70" aria-hidden />}
        <span className="truncate text-xs font-semibold text-zinc-200 group-hover:text-emerald-300">{ep.title}</span>
        {typeof ep.rating === 'number' && (
          <span className="ml-auto flex shrink-0 items-center gap-0.5 text-[10px] font-bold text-amber-300">
            <Star className="h-3 w-3" aria-hidden />{ep.rating.toFixed(1)}
          </span>
        )}
      </div>
      <div className="mt-1 truncate text-[10px] text-zinc-500">
        {isFilm
          ? `Feature film${ep.year ? ` · ${ep.year}` : ''} · full cast sheet`
          : `${ep.showName} · S${ep.season}E${ep.episode}`}
      </div>
      {ep.logline && <p className="mt-1.5 line-clamp-2 text-[10px] leading-snug text-zinc-400">{ep.logline}</p>}
      {ep.matched?.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {ep.matched.map((m: string) => (
            <span key={m} className="rounded-sm bg-zinc-800 px-1.5 py-px text-[9px] text-zinc-400">“{m}”</span>
          ))}
        </div>
      )}
      <span className="mt-2 flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wider text-zinc-600 group-hover:text-emerald-400">
        {isFilm ? 'Open the film cast sheet' : 'Open in Stories'}
      </span>
    </button>
  );
}

export function CastStory() {
  const premise = useLibrary(s => s.castMatchPremise);
  const setPremise = useLibrary(s => s.setCastMatchPremise);
  const result = useLibrary(s => s.castMatch);
  const loading = useLibrary(s => s.castMatchLoading);
  const error = useLibrary(s => s.errors.castMatch);
  const runMatch = useLibrary(s => s.runCastMatch);
  const addToCast = useLibrary(s => s.addToCast);
  const setCastingOpen = useLibrary(s => s.setCastingOpen);
  const size = useLibrary(s => s.castMatchSize);
  const setSize = useLibrary(s => s.setCastMatchSize);
  const aiDirector = useLibrary(s => s.castMatchAi);
  const setAiDirector = useLibrary(s => s.setCastMatchAi);
  const [copiedLink, setCopiedLink] = useState(false);
  // live vault totals — the intro copy must never drift from the pipeline
  // (hard-coded "436 episodes / 1,889 profiles" aged badly by design); the
  // store's stats fetch hydrates these on app mount
  const stats = useLibrary(s => s.stats);
  const charTotal = stats?.characters;
  // stats carries the archive size; the loaded episode list (Stories visited)
  // is the fresher source when present
  const episodeTotal = useLibrary(s => s.episodes.length) || stats?.episodes;
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current); }, []);

  const hasResult = !!result && result.slate.length > 0;
  const r = hasResult ? result : null;

  return (
    <section aria-label="Cast a Story" className="mx-auto w-full max-w-6xl">
      {/* intro */}
      <div className="mb-5">
        <h1 className="flex items-center gap-2 font-serif text-xl font-bold tracking-tight text-zinc-100 sm:text-2xl">
          <Clapperboard className="h-5 w-5 text-amber-400" aria-hidden />
          Cast a Story
        </h1>
        <p className="mt-1 max-w-2xl text-xs leading-relaxed text-zinc-400 sm:text-sm">
          The matcher reads your logline against every character profile{episodeTotal ? ` and ${episodeTotal} produced episodes` : ' and the produced-episode archive'}, then assembles a role-balanced slate with the evidence for each pick.
        </p>
      </div>

      {/* input panel */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 sm:p-5">
        <label htmlFor="premise" className="text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-500">
          Your premise / logline
        </label>
        <Textarea
          id="premise"
          value={premise}
          onChange={e => setPremise(e.target.value)}
          placeholder='e.g. "A disgraced pilot takes a job flying cargo for a crime syndicate, and her conscience becomes the fifth passenger…"'
          rows={3}
          maxLength={600}
          className="mt-2 resize-none border-zinc-800 bg-zinc-950/60 text-sm text-zinc-200 placeholder:text-zinc-600 focus-visible:ring-amber-500/40"
        />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Cast size</span>
          <div className="flex items-center gap-0.5 rounded-lg border border-zinc-800 bg-zinc-950/60 p-0.5" role="group" aria-label="Cast size">
            {SIZES.map(s => (
              <button
                key={s}
                type="button"
                aria-pressed={size === s}
                onClick={() => setSize(s)}
                className={cn(
                  'rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors',
                  size === s ? 'bg-amber-500/15 text-amber-300' : 'text-zinc-500 hover:text-zinc-300'
                )}
              >
                {s}
              </button>
            ))}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={aiDirector}
            title="When the LLM quota window is wet, the AI casting director re-picks the slate from the engine shortlist and writes its own casting notes. The deterministic engine always ships as the floor."
            onClick={() => {
              const next = !aiDirector;
              setAiDirector(next);
              // immediate feedback: re-run right away when there's a premise
              if (!loading && premise.trim().length >= 8) runMatch(premise, size);
            }}
            className={cn(
              'flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors',
              aiDirector
                ? 'border-violet-500/40 bg-violet-500/15 text-violet-200'
                : 'border-zinc-800 bg-zinc-950/60 text-zinc-500 hover:text-zinc-300'
            )}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden />
            AI Director
            <span
              aria-hidden
              className={cn(
                'relative ml-0.5 inline-flex h-3.5 w-6 items-center rounded-full border transition-colors',
                aiDirector ? 'border-violet-400/50 bg-violet-500/40' : 'border-zinc-700 bg-zinc-800'
              )}
            >
              <span
                className={cn(
                  'absolute h-2.5 w-2.5 rounded-full bg-zinc-200 transition-all',
                  aiDirector ? 'left-3' : 'left-0.5'
                )}
              />
            </span>
          </button>
          <Button
            type="button"
            onClick={() => runMatch(premise, size)}
            disabled={loading || premise.trim().length < 8}
            className="ml-auto h-9 bg-amber-500 text-zinc-950 hover:bg-amber-400"
          >
            {loading
              ? <><Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> Casting…</>
              : <>Find my cast</>}
          </Button>
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <span className="py-1 text-[10px] text-zinc-600">Try:</span>
          {EXAMPLES.map((ex, i) => (
            <button
              key={i}
              type="button"
              // disabled while a run is in flight — two rapid chip clicks race
              // each other and the slower response used to win the textarea
              disabled={loading}
              onClick={() => { setPremise(ex); runMatch(ex, size); }}
              className="max-w-full truncate rounded-full border border-zinc-800 bg-zinc-950/50 px-2.5 py-1 text-[10px] text-zinc-400 transition-colors hover:border-amber-500/40 hover:text-amber-300 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {ex.split(' ').slice(0, 6).join(' ')}…
            </button>
          ))}
        </div>
      </div>

      {/* error */}
      {error && (
        <div role="alert" className="mt-4 rounded-lg border border-rose-500/30 bg-rose-950/20 px-4 py-3 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* results */}
      {r && (
        <div className="mt-6 space-y-6">
          {/* tone read — genre/tone intents detected in the premise */}
          {(r.toneRead?.length || 0) > 0 && (
            <div className="flex flex-wrap items-center gap-1.5" aria-label="Tone read">
              <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-500">Tone read</span>
              {r.toneRead!.map(t => (
                <span key={t} className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                  {t}
                </span>
              ))}
              <span className="text-[10px] text-zinc-600">(the engine tilted the field toward the archetypes that carry this story shape)</span>
            </div>
          )}

          {/* AI casting director receipt — the pass is opt-in per run and the
              slate must say which engine actually wrote it; a dry-window
              decline reads differently from a wet-window re-rank */}
          {r.aiDirector && (
            <div
              className={cn(
                'flex items-start gap-2 rounded-lg border px-3 py-2 text-[11px] leading-snug',
                r.aiDirector.applied
                  ? 'border-violet-500/30 bg-violet-500/10 text-violet-200'
                  : 'border-zinc-800 bg-zinc-950/40 text-zinc-500'
              )}
              role="status"
            >
              <Sparkles
                className={cn('mt-px h-3.5 w-3.5 shrink-0', r.aiDirector.applied ? 'text-violet-300' : 'text-zinc-600')}
                aria-hidden
              />
              <span>
                {r.aiDirector.applied ? (
                  <><strong className="font-semibold text-violet-200">AI casting director</strong> re-picked this slate from the engine shortlist: {r.aiDirector.note}</>
                ) : (
                  r.aiDirector.note
                )}
              </span>
            </div>
          )}

          {/* stories like yours */}
          {r.episodes.length > 0 && (
            <div>
              <h2 className="mb-2 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.14em] text-zinc-400">
                <Film className="h-3.5 w-3.5 text-emerald-400/70" aria-hidden />
                Stories like yours
              </h2>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {r.episodes.map(ep => <EpisodeCard key={ep.id} ep={ep} />)}
              </div>
            </div>
          )}

          {/* slate */}
          <div>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <h2 className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.14em] text-zinc-400">
                <Clapperboard className="h-3.5 w-3.5 text-amber-400/80" aria-hidden />
                Your cast slate
                <span className="font-normal normal-case tracking-normal text-zinc-600">(slot-balanced so the ensemble already has a shape)</span>
              </h2>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="ml-auto h-7 border-amber-500/40 text-[11px] text-amber-300 hover:bg-amber-500/10"
                onClick={() => {
                  for (const p of r.slate) addToCast(p.character);
                  setCastingOpen(true);
                }}
              >
                <Plus className="mr-1 h-3 w-3" aria-hidden /> Add whole slate to the desk
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 border-zinc-700 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                onClick={() => {
                  if (!navigator.clipboard?.writeText) return;
                  navigator.clipboard.writeText(window.location.href).then(
                    () => {
                      setCopiedLink(true);
                      if (copiedTimer.current) clearTimeout(copiedTimer.current);
                      copiedTimer.current = setTimeout(() => setCopiedLink(false), 2000);
                    },
                    () => {},
                  );
                }}
                aria-label="Copy a link to this cast"
              >
                {copiedLink
                  ? <><Check className="mr-1 h-3 w-3" aria-hidden /> Link copied</>
                  : <><Link2 className="mr-1 h-3 w-3" aria-hidden /> Share</>}
              </Button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {r.slate.map(p => <PickCard key={p.character.slug} pick={p} />)}
            </div>
          </div>

          {/* alternates */}
          {r.alternates.length > 0 && (
            <div>
              <h2 className="mb-2 text-[11px] font-bold uppercase tracking-[0.14em] text-zinc-400">
                Reading list
              </h2>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                {r.alternates.map(p => <PickCard key={p.character.slug} pick={{ ...p, slot: p.character.tier === 'guest' ? 'Deep cut' : 'Alternate' }} compact />)}
              </div>
            </div>
          )}

          {/* rerun hint */}
          <p className="flex items-center gap-1.5 text-[10px] text-zinc-600">
            <RotateCcw className="h-3 w-3" aria-hidden />
            Rework the premise and re-run. The slate follows your words. Every pick keeps its evidence in the Casting Desk export.
          </p>
        </div>
      )}

      {/* empty state */}
      {!hasResult && !loading && !error && (
        <div className="mt-6 rounded-xl border border-dashed border-zinc-800 px-6 py-10 text-center">
          <Clapperboard className="mx-auto h-8 w-8 text-zinc-700" aria-hidden />
          <p className="mt-3 text-sm font-semibold text-zinc-300">Start with the story you want to tell</p>
          <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-zinc-500">
            Name a role, a power, a tone, a relationship. The matcher searches {charTotal ? `${charTotal.toLocaleString()} character ` : 'every character '}profiles and every produced episode, then balances the slate across lead, antagonist,
            and support. Pick an example above to see it work.
          </p>
        </div>
      )}
    </section>
  );
}
