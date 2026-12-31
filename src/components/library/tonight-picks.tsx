'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Star, Tv, Users, Dices, Loader2, Sparkles, Check, X, ChevronRight, Trophy,
} from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useLibrary } from '@/store/library';
import { Monogram } from './monogram';
import { FetchError } from './fetch-error';
import type { CharacterSummary } from '@/lib/types';

/**
 * Tonight's Picks — the vault's front door. A deterministic episode
 * recommender: every pick is scored from the archive's own numbers (IMDb
 * rating weighted by vote confidence, boosted for a spotlighted character)
 * and explained with reasons the record can back. No LLM, no quota
 * dependency — the decision layer always answers.
 */

interface Pick {
  id: string;
  show: string;
  showName: string;
  season: number;
  episode: number;
  title: string;
  rating: number;
  votes: number;
  logline: string | null;
  tone: string[];
  tropes: { key: string; title: string }[];
  tropeCount: number;
  focus: { slug: string; name: string; role: string | null; imagePath: string | null; btvaImage: string | null }[];
  reasons: string[];
  score: number;
}

interface PicksResponse {
  picks: Pick[];
  pool: number;
  recycled: boolean;
}

const SHOWS: { key: string; name: string }[] = [
  { key: 'all', name: 'The whole vault' },
  { key: 'btas', name: 'Batman TAS' },
  { key: 'tnba', name: 'New Batman Adventures' },
  { key: 'stas', name: 'Superman TAS' },
  { key: 'jl', name: 'Justice League' },
  { key: 'jlu', name: 'JL Unlimited' },
  { key: 'beyond', name: 'Batman Beyond' },
  { key: 'batman2004', name: 'The Batman (2004)' },
  { key: 'spiderman', name: 'Spider-Man (1994)' },
];

const VOTE_TIERS: { value: number; label: string }[] = [
  { value: 0, label: 'Any audience' },
  { value: 500, label: '500+ votes' },
  { value: 1000, label: '1k+ votes' },
  { value: 2000, label: '2k+ votes' },
];

function formatVotes(v: number): string {
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(v);
}

export function TonightPicks() {
  const openStoryEpisode = useLibrary(s => s.openStoryEpisode);
  const openTrope = useLibrary(s => s.openTrope);
  const openCharacterPage = useLibrary(s => s.openCharacterPage);
  const setView = useLibrary(s => s.setView);

  const [show, setShow] = useState('all');
  const [minVotes, setMinVotes] = useState(0);
  const [focusSlug, setFocusSlug] = useState<string | null>(null);
  const [focusChar, setFocusChar] = useState<CharacterSummary | null>(null);

  const [picks, setPicks] = useState<Pick[]>([]);
  const [pool, setPool] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  // this session's shown picks — passed as ?exclude so "next three" keeps
  // rolling forward; the API recycles (ignores the ledger) when it would
  // drain the pool, same contract as Surprise me
  const seenRef = useRef<string[]>([]);
  const reqSeq = useRef(0);

  const fetchPicks = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);
    setError(false);
    const p = new URLSearchParams();
    if (show !== 'all') p.set('show', show);
    if (focusSlug) p.set('focus', focusSlug);
    if (minVotes > 0) p.set('minVotes', String(minVotes));
    if (seenRef.current.length > 0) p.set('exclude', seenRef.current.join(','));
    try {
      const res = await fetch(`/api/picks?${p.toString()}`);
      if (!res.ok) throw new Error(`picks request failed (${res.status})`);
      const data: PicksResponse = await res.json();
      if (seq !== reqSeq.current) return; // a newer roll owns the desk
      setPicks(data.picks || []);
      setPool(data.pool || 0);
      if (data.recycled) {
        seenRef.current = [];
        // the ledger wrapped — next roll starts a fresh cycle
      } else {
        seenRef.current = [...seenRef.current, ...(data.picks || []).map(x => x.id)].slice(-60);
      }
    } catch {
      if (seq !== reqSeq.current) return;
      setError(true);
    }
    if (seq === reqSeq.current) setLoading(false);
  }, [show, focusSlug, minVotes]);

  // constraints drive the fetch directly — the picks are instant and
  // deterministic, so a "submit" button would only be ceremony
  useEffect(() => { seenRef.current = []; void fetchPicks(); }, [show, focusSlug, minVotes, fetchPicks]);

  return (
    <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 sm:px-6" role="main">
      {/* ---- the pitch ---- */}
      <div className="mb-5">
        <h2 className="font-serif text-2xl font-semibold tracking-wide text-zinc-100">
          Tonight&rsquo;s <span className="text-amber-400">Picks</span>
        </h2>
        <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-zinc-500">
          Three episodes worth your evening, chosen by the archive&rsquo;s own numbers — IMDb
          ratings weighted by audience confidence, spotlight boosts for a character you pick,
          and a reason attached to every card. Nothing here is generated; it&rsquo;s all on the record.
        </p>
      </div>

      {/* ---- constraints ---- */}
      <div className="mb-6 space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        {/* show filter */}
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Show filter">
          <span className="mr-1 text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-600">Where</span>
          {SHOWS.map(s => (
            <button
              key={s.key}
              type="button"
              aria-pressed={show === s.key}
              onClick={() => setShow(s.key)}
              className={cn(
                'rounded-full border px-3 py-1 text-[11px] font-medium transition-colors',
                show === s.key
                  ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                  : 'border-zinc-700/70 bg-zinc-900/60 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200'
              )}
            >
              {s.name}
            </button>
          ))}
        </div>
        {/* confidence + character */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Audience confidence">
            <span className="mr-1 text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-600">Backed by</span>
            {VOTE_TIERS.map(t => (
              <button
                key={t.value}
                type="button"
                aria-pressed={minVotes === t.value}
                onClick={() => setMinVotes(t.value)}
                className={cn(
                  'rounded-full border px-3 py-1 text-[11px] font-medium transition-colors',
                  minVotes === t.value
                    ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                    : 'border-zinc-700/70 bg-zinc-900/60 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200'
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
          <FocusPicker
            selected={focusChar}
            onSelect={(c) => { setFocusChar(c); setFocusSlug(c?.slug || null); }}
          />
        </div>
      </div>

      {/* ---- the picks ---- */}
      {loading ? (
        <div className="grid gap-4 md:grid-cols-3" aria-label="Choosing tonight's picks">
          {[0, 1, 2].map(i => (
            <div key={i} className="flex min-h-64 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900/40">
              <Loader2 className="h-6 w-6 animate-spin text-amber-400/70" aria-hidden />
            </div>
          ))}
        </div>
      ) : error ? (
        <FetchError title="Tonight's Picks" message="The picks shelf could not be reached right now." onRetry={() => void fetchPicks()} />
      ) : picks.length === 0 ? (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-8 text-center">
          <p className="text-sm text-zinc-400">No episodes fit those constraints. Loosen the confidence tier or pick another show.</p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-3">
          {picks.map((p, idx) => (
            <article
              key={p.id}
              className="flex flex-col rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 transition-colors hover:border-zinc-700"
            >
              {/* rank + show + code */}
              <div className="mb-2 flex items-center gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-amber-500/40 bg-amber-500/10 font-serif text-xs font-bold text-amber-300">
                  {idx + 1}
                </span>
                <span className="truncate text-[11px] font-semibold uppercase tracking-wide text-zinc-500">{p.showName}</span>
                <span className="ml-auto shrink-0 rounded border border-zinc-700/70 bg-zinc-800/60 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-zinc-400">
                  S{p.season}E{p.episode}
                </span>
              </div>

              {/* title + rating */}
              <div className="mb-1 flex items-start justify-between gap-2">
                <h3 className="font-serif text-lg font-semibold leading-snug text-zinc-100">{p.title}</h3>
                <span
                  className="flex shrink-0 items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-sm font-bold tabular-nums text-amber-300"
                  title={`${p.votes.toLocaleString()} IMDb votes`}
                >
                  <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden />
                  {p.rating.toFixed(1)}
                </span>
              </div>

              {/* logline */}
              {p.logline && (
                <p className="mb-3 line-clamp-3 text-[12.5px] italic leading-relaxed text-zinc-400">{p.logline}</p>
              )}

              {/* focus cast */}
              {p.focus.length > 0 && (
                <div className="mb-3 flex flex-wrap items-center gap-1.5">
                  {p.focus.map(f => (
                    <button
                      key={f.slug}
                      type="button"
                      onClick={() => openCharacterPage(f.slug)}
                      aria-label={`Open ${f.name}'s page`}
                      className="flex items-center gap-1.5 rounded-full border border-zinc-700/60 bg-zinc-900/60 py-0.5 pl-0.5 pr-2.5 text-[11px] font-medium text-zinc-300 transition-colors hover:border-amber-500/40 hover:text-amber-200"
                    >
                      <span className="h-6 w-6 overflow-hidden rounded-full border border-zinc-700/60">
                        {f.imagePath || f.btvaImage ? (
                          <img src={f.imagePath || f.btvaImage || ''} alt="" loading="lazy" className="h-full w-full object-cover" />
                        ) : (
                          <span className="flex h-full w-full items-center justify-center bg-zinc-800">
                            <Users className="h-3 w-3 text-zinc-500" aria-hidden />
                          </span>
                        )}
                      </span>
                      {f.name}
                    </button>
                  ))}
                </div>
              )}

              {/* reasons — every claim from the record */}
              <ul className="mb-3 space-y-1" aria-label="Why this pick">
                {p.reasons.map((r, i) => (
                  <li key={i} className="flex items-start gap-1.5 text-[12px] leading-snug text-zinc-400">
                    <Check className="mt-0.5 h-3 w-3 shrink-0 text-emerald-500/80" aria-hidden />
                    <span>{r}</span>
                  </li>
                ))}
              </ul>

              {/* trope chips */}
              {p.tropes.length > 0 && (
                <div className="mb-4 flex flex-wrap gap-1">
                  {p.tropes.map(t => (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => openTrope(t.key, t.title)}
                      aria-label={`Open the trope entry for ${t.title}`}
                      className="rounded border border-violet-500/25 bg-violet-500/10 px-1.5 py-0.5 text-[10px] font-medium text-violet-300/90 transition-colors hover:border-violet-400/40 hover:text-violet-200"
                    >
                      {t.title}
                    </button>
                  ))}
                  {p.tropeCount > p.tropes.length && (
                    <span className="px-1 py-0.5 text-[10px] text-zinc-600">+{p.tropeCount - p.tropes.length} more</span>
                  )}
                </div>
              )}

              {/* open the dossier */}
              <div className="mt-auto">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openStoryEpisode(p.show, p.id)}
                  className="w-full justify-between border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 hover:text-amber-200"
                  aria-label={`Open the full dossier for ${p.title}`}
                >
                  <span className="flex items-center gap-1.5">
                    <Tv className="h-3.5 w-3.5" aria-hidden /> Open dossier
                  </span>
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* ---- footer of the desk ---- */}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[11px] text-zinc-600">
          {loading ? 'Scoring the archive…' : `Scored from ${pool.toLocaleString()} episodes — the archive's own numbers, no black box.`}
        </p>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => void fetchPicks()}
            disabled={loading}
            className="border-zinc-700 bg-zinc-900/60 text-zinc-300 hover:text-zinc-100"
            aria-label="Roll three different picks"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Dices className="h-4 w-4" aria-hidden />}
            Next three
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setView('stories')}
            className="text-zinc-400 hover:text-zinc-100"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden />
            Browse all stories
          </Button>
        </div>
      </div>
    </main>
  );
}

/**
 * The spotlight picker — a light combobox over /api/characters (same
 * suggest endpoint the global palette uses). Selecting a character tilts
 * tonight's board toward episodes that spotlight them.
 */
function FocusPicker({
  selected,
  onSelect,
}: {
  selected: CharacterSummary | null;
  onSelect: (c: CharacterSummary | null) => void;
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<CharacterSummary[]>([]);
  const [open, setOpen] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const q = query.trim().toLowerCase();
    const s = ++seq.current;
    // both the clear (short query) and the fetch land inside the timeout —
    // no synchronous setState in the effect body (cascading-render lint)
    const t = setTimeout(async () => {
      if (q.length < 2) { if (s === seq.current) setHits([]); return; }
      try {
        const res = await fetch(`/api/characters?q=${encodeURIComponent(q)}&fields=summary&pageSize=6`);
        if (s !== seq.current) return;
        const data = await res.json();
        setHits((data.characters || []).slice(0, 6));
        setOpen(true);
      } catch { /* suggestions are best-effort */ }
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  const clear = () => {
    setQuery('');
    setHits([]);
    setOpen(false);
    onSelect(null);
  };

  return (
    <div className="relative flex items-center gap-1.5">
      <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-600">Spotlight</span>
      {selected ? (
        <span className="flex items-center gap-1.5 rounded-full border border-amber-500/50 bg-amber-500/10 py-0.5 pl-0.5 pr-1.5 text-[11px] font-medium text-amber-200">
          <span className="h-6 w-6 overflow-hidden rounded-full border border-amber-500/30">
            {selected.imagePath || selected.btvaImage ? (
              <img src={selected.imagePath || selected.btvaImage || ''} alt="" className="h-full w-full object-cover" />
            ) : (
              <span className="flex h-full w-full items-center justify-center">
                <Monogram name={selected.name} franchise={selected.franchise} />
              </span>
            )}
          </span>
          {selected.name.split(' / ')[0]}
          <button
            type="button"
            onClick={clear}
            aria-label="Clear the spotlight character"
            className="ml-0.5 rounded-full p-0.5 text-amber-300/70 transition-colors hover:bg-amber-500/20 hover:text-amber-200"
          >
            <X className="h-3 w-3" aria-hidden />
          </button>
        </span>
      ) : (
        <>
          <Input
            type="search"
            value={query}
            onChange={e => { setQuery(e.target.value); if (!e.target.value) onSelect(null); }}
            onFocus={() => hits.length > 0 && setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
            placeholder="Pick a character…"
            aria-label="Spotlight a character in tonight's picks"
            className="h-8 w-44 border-zinc-700/70 bg-zinc-900/60 text-[12px] text-zinc-200 placeholder:text-zinc-600 focus-visible:border-amber-500/50"
          />
          {open && hits.length > 0 && (
            <div
              role="listbox"
              aria-label="Character suggestions"
              className="absolute left-16 top-full z-30 mt-1 max-h-72 w-72 overflow-y-auto rounded-lg border border-zinc-700/80 bg-zinc-900/98 shadow-2xl shadow-black/60 backdrop-blur-md"
            >
              <ul>
                {hits.map(c => (
                  <li key={c.slug}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={false}
                      onMouseDown={e => {
                        e.preventDefault();
                        onSelect(c);
                        setOpen(false);
                        setQuery('');
                      }}
                      className="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left hover:bg-zinc-800/60"
                    >
                      <span className="h-8 w-8 shrink-0 overflow-hidden rounded-md border border-zinc-700/60">
                        {c.imagePath || c.btvaImage ? (
                          <img src={c.imagePath || c.btvaImage || ''} alt="" loading="lazy" className="h-full w-full object-cover" />
                        ) : (
                          <Monogram name={c.name} franchise={c.franchise} />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-semibold text-zinc-200">{c.name}</span>
                        <span className="block truncate text-[11px] text-zinc-500">
                          {c.shows?.[0]?.showName || c.franchise || ''}
                          {c.showCount > 1 ? ` · +${c.showCount - 1} more` : ''}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
