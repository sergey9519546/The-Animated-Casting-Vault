'use client';

import { useEffect, useRef, useState } from 'react';
import { Search, Users, BookOpen, Loader2, BookMarked, ArrowUpDown, FileText, Layers } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { useLibrary, tropeFilterKey } from '@/store/library';
import { useInfiniteScroll } from '@/hooks/use-character-suggest';
import { cn } from '@/lib/utils';
import type { TropeSummary } from '@/lib/types';
import { FetchError } from './fetch-error';

const USAGE_FILTERS: { label: string; value: number }[] = [
  { label: 'All', value: 0 },
  { label: '2+', value: 2 },
  { label: '5+', value: 5 },
  { label: '10+', value: 10 },
];

/**
 * Trope Codex — the on-site trope encyclopedia. The whole imported
 * dictionary, browsable and searchable, with full entries opened in-app.
 * Every definition lives in the vault's own index — browsing, search and
 * entry reading never leave the app.
 */
export function TropeCodex() {
  const openTrope = useLibrary(s => s.openTrope);
  const openCharacter = useLibrary(s => s.openCharacter);
  const items = useLibrary(s => s.tropeItems);
  const total = useLibrary(s => s.tropeTotal);
  const withDesc = useLibrary(s => s.tropeWithDesc);
  const loading = useLibrary(s => s.tropeLoading);
  const loadingMore = useLibrary(s => s.tropeLoadingMore);
  const query = useLibrary(s => s.tropeQuery);
  const sort = useLibrary(s => s.tropeSort);
  const minUsage = useLibrary(s => s.tropeMinUsage);
  const hasDesc = useLibrary(s => s.tropeHasDesc);
  const category = useLibrary(s => s.tropeCategory);
  const categories = useLibrary(s => s.tropeCategories);
  const error = useLibrary(s => s.errors?.tropes);
  // store-owned hasMore — flips false once an append page adds nothing new
  // (dedupe ate it / empty page), so the scroll observer stops instead of
  // looping requests; items.length < total lied under usage-shifted pages
  const hasMore = useLibrary(s => s.tropeHasMore);
  const setTropeQuery = useLibrary(s => s.setTropeQuery);
  const setTropeSort = useLibrary(s => s.setTropeSort);
  const setTropeMinUsage = useLibrary(s => s.setTropeMinUsage);
  const setTropeHasDesc = useLibrary(s => s.setTropeHasDesc);
  const setTropeCategory = useLibrary(s => s.setTropeCategory);
  const fetchTropes = useLibrary(s => s.fetchTropes);

  const [localQuery, setLocalQuery] = useState(query);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  // empty-state copy — with a query, quote it; without one, name the active
  // non-query filters instead of rendering a bare “No tropes match “””
  const emptyQuery = (localQuery || query).trim();
  const filterDesc = [
    category || null,
    minUsage > 0 ? `${minUsage}+ uses` : null,
    hasDesc ? 'write-ups only' : null,
  ].filter(Boolean).join(' · ');

  // debounce search into the store
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      if (localQuery !== useLibrary.getState().tropeQuery) setTropeQuery(localQuery);
    }, 320);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [localQuery, setTropeQuery]);

  // external query changes (?tq= deep-link hydration) mirror into the field.
  // Without this, a deep-linked search self-destructs: the mount debounce
  // fires after the parent hydrates the store and wipes the filter back to
  // the empty local value. Mirroring re-runs the debounce effect (localQuery
  // dep), which clears the stale timer first — same pattern as the header
  // search box.
  useEffect(() => { setLocalQuery(query); }, [query]);

  // "/" jumps to codex search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || t?.isContentEditable) return;
      if (document.querySelector('[role="dialog"], [data-state="open"]')) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // (re)fetch whenever the codex filters change — store action, so no
  // synchronous setState inside the effect (same pattern as fetchCharacters).
  // Returning to the codex with the same filters skips the refetch — the
  // guard is the loaded signature ALONE: requiring items.length > 0 made a
  // no-hit search refetch (and flash) on every view hop, because an empty
  // result never satisfied it even though the signature was already loaded
  useEffect(() => {
    const s = useLibrary.getState();
    if (s.tropeLoadedKey === tropeFilterKey(s)) return;
    fetchTropes();
  }, [query, sort, minUsage, hasDesc, category, fetchTropes]);

  // the background dictionary scrape keeps landing new write-ups — pick them
  // up quietly every 5 minutes while the codex is open. Silent (no loading
  // dim) and only while browsing page 1: a mid-scroll reset would wipe every
  // appended page and snap the user back to the top. Hidden tabs skip the
  // tick — nobody reads a background tab, and the requests would still hit
  // the API (and its rate budget) on schedule.
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      const s = useLibrary.getState();
      if (s.tropePage > 1 || s.tropeLoading || s.tropeLoadingMore) return;
      fetchTropes({ silent: true });
    }, 5 * 60_000);
    return () => clearInterval(t);
  }, [fetchTropes]);

  // infinite scroll — a sentinel div just past the last row loads the next
  // page when it enters the viewport (the Load more button stays as a
  // keyboard/fallback path)
  const sentinelRef = useInfiniteScroll(
    () => fetchTropes({ append: true }),
    hasMore && !loadingMore && !loading,
  );

  return (
    <div className="flex flex-col gap-4">
      {/* intro */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-serif text-xl font-bold text-zinc-100">
            <BookOpen className="h-5 w-5 text-violet-400" aria-hidden /> The Trope Codex
          </h2>
          {/* write-up coverage — withDesc/total are the FILTERED counts, so
              the claim is scoped: vault-wide only when no filter is active,
              "entries matching these filters" otherwise */}
          <p className="mt-1 max-w-2xl text-[12.5px] leading-relaxed text-zinc-400">
            The full trope encyclopedia — vault patterns carried by characters and
            played in episodes, merged with the Trope Atlas research corpus{withDesc > 0 && total > 0 && (
              <>; {(query.trim() || minUsage > 0)
                ? `${withDesc.toLocaleString()} of the ${total.toLocaleString()} entries matching these filters have full write-ups`
                : `${withDesc.toLocaleString()} of ${total.toLocaleString()} entries have full write-ups`}</>
            )}.
          </p>
        </div>
      </div>

      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-0 flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" aria-hidden />
          <Input
            ref={searchRef}
            type="search"
            value={localQuery}
            onChange={e => setLocalQuery(e.target.value)}
            placeholder="Search tropes…  ( / )"
            aria-label="Search tropes"
            className="h-9 border-zinc-800 bg-zinc-900/70 pl-9 text-[13px] text-zinc-200 placeholder:text-zinc-500 focus-visible:border-violet-500/50 focus-visible:ring-violet-500/30"
          />
        </div>

        {/* usage filter */}
        <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/60 p-1" role="group" aria-label="Minimum uses (characters + episodes)">
          <Users className="ml-1.5 mr-0.5 h-3.5 w-3.5 text-zinc-500" aria-hidden />
          {USAGE_FILTERS.map(f => (
            <button
              key={f.value}
              type="button"
              aria-pressed={minUsage === f.value}
              onClick={() => setTropeMinUsage(f.value)}
              className={cn(
                'rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors',
                minUsage === f.value ? 'bg-violet-500/20 text-violet-200' : 'text-zinc-500 hover:text-zinc-300'
              )}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* write-ups filter — full entries only vs the whole dictionary;
            the intro's "X of Y have write-ups" line now has its switch */}
        <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/60 p-1" role="group" aria-label="Entry completeness">
          <FileText className="ml-1.5 mr-0.5 h-3.5 w-3.5 text-zinc-500" aria-hidden />
          <button
            type="button"
            aria-pressed={!hasDesc}
            onClick={() => setTropeHasDesc(false)}
            className={cn(
              'rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors',
              !hasDesc ? 'bg-violet-500/20 text-violet-200' : 'text-zinc-500 hover:text-zinc-300'
            )}
          >
            All entries
          </button>
          <button
            type="button"
            aria-pressed={hasDesc}
            onClick={() => setTropeHasDesc(true)}
            className={cn(
              'rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors',
              hasDesc ? 'bg-violet-500/20 text-violet-200' : 'text-zinc-500 hover:text-zinc-300'
            )}
          >
            Write-ups only
          </button>
        </div>

        {/* category lens — Trope Atlas collections (11 categories). A
          select, not pills: the names run long and the toolbar already has
          three pill groups */}
        {categories.length > 0 && (
          <div className="relative">
            <Layers className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" aria-hidden />
            <label className="sr-only" htmlFor="trope-category">Filter by category</label>
            <select
              id="trope-category"
              value={category}
              onChange={e => setTropeCategory(e.target.value)}
              className="h-9 appearance-none rounded-lg border border-zinc-800 bg-zinc-900/70 pl-8 pr-7 text-[12.5px] text-zinc-200 focus:border-violet-500/50 focus:outline-none focus:ring-violet-500/30"
            >
              <option value="">All categories</option>
              {categories.map(c => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
        )}

        {/* sort */}
        <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/60 p-1" role="group" aria-label="Sort tropes">
          <ArrowUpDown className="ml-1.5 mr-0.5 h-3.5 w-3.5 text-zinc-500" aria-hidden />
          {(['usage', 'name'] as const).map(s => (
            <button
              key={s}
              type="button"
              aria-pressed={sort === s}
              onClick={() => setTropeSort(s)}
              className={cn(
                'rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors',
                sort === s ? 'bg-violet-500/20 text-violet-200' : 'text-zinc-500 hover:text-zinc-300'
              )}
            >
              {s === 'usage' ? 'Most used' : 'A–Z'}
            </button>
          ))}
        </div>

        <span className="ml-auto text-[11px] tabular-nums text-zinc-500" role="status">
          {loading ? 'Searching…' : `${total.toLocaleString()} ${total === 1 ? 'trope' : 'tropes'}`}
        </span>
      </div>

      {/* grid */}
      {loading && items.length === 0 ? (
        <div className="flex items-center justify-center gap-2.5 py-16 text-sm text-zinc-500" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Opening the codex…
        </div>
      ) : error && items.length === 0 ? (
        <FetchError
          title="The Trope Codex could not be reached"
          message={error}
          onRetry={() => fetchTropes()}
        />
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 px-6 py-12 text-center">
          <BookOpen className="mx-auto h-6 w-6 text-zinc-600" aria-hidden />
          {emptyQuery ? (
            <>
              <p className="mt-2 text-sm text-zinc-400">No tropes match “{emptyQuery}”.</p>
              <p className="mt-1 text-xs text-zinc-600">
                Try a shorter search, e.g. “villain”, “hero”, “redemption”.
                {emptyQuery.split(/\s+/).length > 1 && ' Try fewer words — every word must match.'}
              </p>
            </>
          ) : (
            <>
              <p className="mt-2 text-sm text-zinc-400">
                No tropes match the active filters{filterDesc ? ` (${filterDesc})` : ''}.
              </p>
              <p className="mt-1 text-xs text-zinc-600">Loosen the filters — clear the category, lower the usage bar, or include all entries.</p>
            </>
          )}
        </div>
      ) : (
        <div className={cn('grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4', loading && 'opacity-60 transition-opacity')}>
          {items.map(t => (
            <TropeCard key={t.key} trope={t} onOpen={() => openTrope(t.key, t.title)} onOpenCarrier={openCharacter} />
          ))}
        </div>
      )}

      {/* load more + infinite-scroll sentinel */}
      {!loading && hasMore && (
        <div ref={sentinelRef} className="flex justify-center py-2">
          {loadingMore ? (
            <Loader2 className="h-4 w-4 animate-spin text-zinc-500" aria-hidden />
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => fetchTropes({ append: true })}
              className="h-9 border-zinc-700 bg-zinc-900/60 text-zinc-300 hover:border-violet-500/50 hover:text-violet-200"
            >
              Load more ({(total - items.length).toLocaleString()} remaining)
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function TropeCard({ trope, onOpen, onOpenCarrier }: { trope: TropeSummary; onOpen: () => void; onOpenCarrier: (slug: string) => void }) {
  return (
    <div className="group relative flex min-h-[104px] flex-col gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900/40 p-3.5 text-left transition-colors duration-150 hover:border-violet-500/50 hover:bg-violet-500/[0.06]">
      {/* full-card trope trigger, stretched behind everything. The text
          rows above it (relative z-10) are pointer-events-none so a click
          ANYWHERE on the card reaches this button — without it the stacked
          spans eat clicks and the card text feels dead. The carrier name
          buttons opt back in (pointer-events-auto) and route to the character
          instead. Sibling buttons, never nested: valid HTML, clean tab order */}
      <button
        type="button"
        onClick={onOpen}
        aria-label={`${trope.title}, open the full trope entry`}
        className="absolute inset-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500/50"
      />
      <span className="pointer-events-none relative z-10 flex items-start justify-between gap-2">
        <span className="text-[13px] font-semibold leading-snug text-zinc-100 group-hover:text-violet-200">
          {trope.title}
        </span>
        {trope.hasDesc && (
          <BookMarked className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-400/70" aria-hidden />
        )}
      </span>
      {trope.laconic ? (
        <span className="pointer-events-none relative z-10 line-clamp-2 text-[11.5px] leading-relaxed text-zinc-400">{trope.laconic}</span>
      ) : (
        <span className="pointer-events-none relative z-10 line-clamp-2 text-[11.5px] italic leading-relaxed text-zinc-600">
          {trope.category ? `A ${trope.category.toLowerCase()} trope — write-up not yet captured.` : 'Definition landing in the codex shortly.'}
        </span>
      )}
      {trope.carriers && trope.carriers.length > 0 && (
        <span className="pointer-events-none relative z-10 flex flex-wrap items-center gap-1 text-[10px] leading-snug text-zinc-500">
          <span className="font-semibold uppercase tracking-wider text-violet-400/70">Carried by</span>
          {trope.carriers.map(c => (
            <button
              key={c.slug}
              type="button"
              onClick={() => onOpenCarrier(c.slug)}
              title={`Open ${c.name}'s profile`}
              className="pointer-events-auto text-zinc-400 underline decoration-transparent decoration-1 underline-offset-2 transition-colors hover:text-amber-300 hover:decoration-amber-400/60"
            >
              {c.name}
            </button>
          ))}
        </span>
      )}
      {/* usage split (carried vs played) — the blended usage number stays
          the sort key server-side; cards surface where the trope actually
          lives. Falls back to the blended count when no split shipped. */}
      <span className="pointer-events-none relative z-10 mt-auto flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
        {trope.charUsage != null && trope.epUsage != null
          ? (trope.charUsage > 0 || trope.epUsage > 0
              ? <>{trope.charUsage} {trope.charUsage === 1 ? 'carrier' : 'carriers'} · {trope.epUsage} {trope.epUsage === 1 ? 'ep' : 'eps'}</>
              : <>unused <span className="sr-only">in the vault so far, dictionary entry only</span></>)
          : trope.usage > 0
            ? <>{trope.usage} {trope.usage === 1 ? 'use' : 'uses'} <span className="sr-only">across characters and episodes</span></>
            : <>unused <span className="sr-only">in the vault so far, dictionary entry only</span></>}
        {trope.category && (
          <span className="ml-auto normal-case tracking-normal text-zinc-600" title={`Trope Atlas collection: ${trope.category}`}>
            {trope.category}
          </span>
        )}
      </span>
    </div>
  );
}
