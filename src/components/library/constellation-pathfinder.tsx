'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, Link2, Loader2, MoveRight, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { ALIGNMENT_META, type CharacterSummary } from '@/lib/types';
import type { ConstellationHop, ConstellationPathResponse } from '@/lib/constellation-types';
import { EDGE_TYPE_META, formatEvidence, shortenName } from './constellation-shared';
import { useCharacterSuggest } from '@/hooks/use-character-suggest';

/** Debounced vault-search suggestions use the existing characters endpoint. */
const SUGGEST_LIMIT = 12;

interface Pick {
  slug: string;
  name: string;
}

interface PathState {
  loading: boolean;
  error: string | null;
  result: ConstellationPathResponse | null;
  names: Map<string, Pick>;
}

function SuggestBox({ input }: { input: 'a' | 'b' }) {
  return (
    <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[10px] font-bold uppercase tracking-wider text-zinc-600" aria-hidden>
      {input.toUpperCase()}
    </span>
  );
}

/**
 * The six-degrees pathfinder panel — two debounced character pickers wired
 * to the existing vault search, and a breadcrumb result where node chips are
 * joined by typed arrows (canon edges colored, trope-DNA hops flagged loose).
 */
export function ConstellationPathfinder({ seed, onCenter }: {
  seed: { slug: string; name: string };
  onCenter: (slug: string) => void;
}) {
  const [aText, setAText] = useState('');
  const [bText, setBText] = useState('');
  const [aPick, setAPick] = useState<Pick | null>(null);
  const [bPick, setBPick] = useState<Pick | null>(null);
  const [focused, setFocused] = useState<'a' | 'b' | null>(null);
  const [path, setPath] = useState<PathState>({ loading: false, error: null, result: null, names: new Map() });

  const pathSeq = useRef(0);

  // debounced suggestions — the shared seq-guarded hook replaces the two
  // hand-rolled fetch blocks that used to live here
  const aSugs = useCharacterSuggest(aText, { limit: SUGGEST_LIMIT });
  const bSugs = useCharacterSuggest(bText, { limit: SUGGEST_LIMIT });

  // side A defaults to the current seed until the user picks their own —
  // derived at render, no state to sync
  const aEff: Pick = aPick ?? { slug: seed.slug, name: seed.name };
  const bEff: Pick | null = bPick;

  const connect = async () => {
    if (!aEff || !bEff || aEff.slug === bEff.slug) return;
    const seq = ++pathSeq.current;
    setPath({ loading: true, error: null, result: null, names: new Map() });
    try {
      const res = await fetch(`/api/constellation?a=${encodeURIComponent(aEff.slug)}&b=${encodeURIComponent(bEff.slug)}`);
      const data = await res.json();
      if (seq !== pathSeq.current) return;
      if (!res.ok) {
        setPath({ loading: false, error: data?.error || 'The pathfinder could not reach the constellation.', result: null, names: new Map() });
        return;
      }
      const result = data as ConstellationPathResponse;
      // hydrate names/portraits for every node on the path (the API speaks
      // slugs; the ?slugs= roster endpoint answers in the requested order)
      let names = new Map<string, Pick>();
      if (result.found && result.path?.length) {
        try {
          const nres = await fetch(`/api/characters?slugs=${encodeURIComponent(result.path.join(','))}`);
          if (nres.ok) {
            const nd = await nres.json();
            names = new Map((nd.characters || []).map((c: CharacterSummary) => [c.slug, { slug: c.slug, name: c.name }]));
          }
        } catch { /* chips fall back to slugs */ }
      }
      if (seq !== pathSeq.current) return;
      setPath({ loading: false, error: null, result, names });
    } catch {
      if (seq === pathSeq.current) {
        setPath({ loading: false, error: 'The pathfinder could not reach the constellation. Check the connection and try again.', result: null, names: new Map() });
      }
    }
  };

  const nameOf = (slug: string) => {
    const hit = path.names.get(slug);
    if (hit?.name) return hit.name;
    if (aEff?.slug === slug) return aEff.name || slug;
    if (bEff?.slug === slug) return bEff.name || slug;
    return slug;
  };

  const swap = () => {
    const a = aEff;
    const b = bEff;
    setAPick(b);
    setBPick(a);
    // the suggest hook owns the suggestion lists — clearing the query
    // text clears them on the hook's next (debounced) pass
    setAText('');
    setBText('');
    setPath({ loading: false, error: null, result: null, names: new Map() });
  };

  const pickFrom = (side: 'a' | 'b', c: CharacterSummary) => {
    if (side === 'a') { setAPick({ slug: c.slug, name: c.name }); setAText(''); }
    else { setBPick({ slug: c.slug, name: c.name }); setBText(''); }
    setFocused(null);
  };

  const renderPicker = (side: 'a' | 'b') => {
    const text = side === 'a' ? aText : bText;
    const setText = side === 'a' ? setAText : setBText;
    const pick = side === 'a' ? aEff : bEff;
    const setPick = side === 'a' ? setAPick : setBPick;
    const sugs = side === 'a' ? aSugs : bSugs;
    const isFocused = focused === side;
    return (
      <div className="relative min-w-0 flex-1">
        <SuggestBox input={side} />
        <Input
          type="search"
          value={text}
          onChange={e => { setText(e.target.value); if (pick) setPick(null); }}
          onFocus={() => setFocused(side)}
          // functional update — the stale-render closure here used to read
          // the pre-focus state and clear a focus the OTHER picker had just
          // taken (the B-side dropdown died 150ms after every A→B move)
          onBlur={() => setTimeout(() => { setFocused(prev => (prev === side ? null : prev)); }, 150)}
          onKeyDown={e => {
            if (e.key === 'Enter' && sugs.length > 0) { e.preventDefault(); pickFrom(side, sugs[0]); }
            if (e.key === 'Escape') setFocused(null);
          }}
          placeholder={pick ? pick.name : 'Search a character…'}
          aria-label={side === 'a' ? 'Path start character' : 'Path end character'}
          className="h-11 border-zinc-800 bg-zinc-900/70 pl-8 text-[13px] text-zinc-200 placeholder:text-zinc-500 focus-visible:border-amber-500/50 focus-visible:ring-amber-500/30"
        />
        {isFocused && sugs.length > 0 && (
          <ul
            role="listbox"
            aria-label="Character suggestions"
            className="scrollbar-thin absolute z-30 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950/97 p-1 shadow-xl backdrop-blur-sm"
          >
            {sugs.map(c => {
              const align = ALIGNMENT_META[c.alignment] || ALIGNMENT_META.unknown;
              return (
                <li key={c.slug}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={pick?.slug === c.slug}
                    onMouseDown={e => { e.preventDefault(); pickFrom(side, c); }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] text-zinc-300 transition-colors hover:bg-amber-500/10 hover:text-amber-200"
                  >
                    <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', align.dot)} aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{c.name}</span>
                    <span className="shrink-0 text-[10px] text-zinc-600">{c.showCount} titles</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    );
  };

  const result = path.result;
  const canConnect = !!aEff && !!bEff && aEff.slug !== bEff.slug && !path.loading;

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3">
      <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-amber-500/90">
        <Search className="h-3.5 w-3.5" aria-hidden /> Six degrees of the vault
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-zinc-500">
        Connect any two characters through canon opposition, shared episodes and films — trope DNA only as a loose fallback.
      </p>
      <div className="mt-2.5 flex flex-col gap-2 sm:flex-row sm:items-center">
        {renderPicker('a')}
        <button
          type="button"
          onClick={swap}
          aria-label="Swap the two characters"
          title="Swap"
          className="mx-auto flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900/60 text-zinc-400 transition-colors hover:border-amber-400/50 hover:text-amber-300 sm:mx-0"
        >
          <ArrowLeftRight className="h-4 w-4" aria-hidden />
        </button>
        {renderPicker('b')}
        <Button
          type="button"
          onClick={connect}
          disabled={!canConnect}
          className="h-11 shrink-0 bg-amber-500 text-[13px] font-semibold text-zinc-950 hover:bg-amber-400"
        >
          {path.loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Link2 className="h-4 w-4" aria-hidden />}
          Connect
        </Button>
      </div>

      {aEff && bEff && aEff.slug === bEff.slug && (
        <p className="mt-2 text-[11px] text-zinc-500">Pick two different characters — a path needs somewhere to go.</p>
      )}
      {path.error && (
        <p role="alert" className="mt-2 text-[11.5px] text-rose-300">{path.error}</p>
      )}

      {result && !result.found && (
        <p className="mt-3 rounded-lg border border-dashed border-zinc-700/80 bg-zinc-900/30 p-3 text-center text-[12.5px] italic text-zinc-400">
          These two live in separate corners of the vault.
        </p>
      )}

      {result?.found && result.path && result.hops && (
        <div className="mt-3">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-zinc-400">
              <strong className="font-semibold text-zinc-200 tabular-nums">{result.degrees}</strong>{' '}
              {result.degrees === 1 ? 'degree' : 'degrees'} of separation
            </span>
            {result.loose && (
              <span className="rounded-sm border border-violet-400/40 bg-violet-500/15 px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-violet-300">
                Loose · via trope DNA
              </span>
            )}
          </div>
          <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-2" aria-label="Connection path">
            {result.path.map((slug, i) => {
              const hop: ConstellationHop | undefined = i > 0 ? result.hops?.[i - 1] : undefined;
              const meta = hop ? EDGE_TYPE_META[hop.type] : null;
              return (
                <li key={slug} className="flex items-center gap-1.5">
                  {hop && meta && (
                    <span
                      className="flex flex-col items-center px-0.5"
                      title={`${meta.label}: ${formatEvidence(hop.type, hop.evidence)}`}
                    >
                      <MoveRight className={cn('h-4 w-4', meta.text)} aria-hidden />
                      <span className={cn('text-[8.5px] font-semibold uppercase tracking-wide', meta.text)}>
                        {meta.short}
                      </span>
                      <span className="sr-only">
                        connected by {meta.label}: {formatEvidence(hop.type, hop.evidence)}
                      </span>
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onCenter(slug)}
                    aria-label={`Center the constellation on ${nameOf(slug)}`}
                    className="max-w-[160px] truncate rounded-full border border-zinc-700 bg-zinc-900/70 px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition-colors hover:border-amber-400/60 hover:text-amber-200"
                  >
                    {shortenName(nameOf(slug), 18)}
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}
