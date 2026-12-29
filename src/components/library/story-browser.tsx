'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Loader2, ChevronDown, Star, Calendar, Users, BookOpen, Search,
  Clapperboard, ArrowUpDown, Quote, Palette, Globe2,
  Drama, Info, Plus, Dices, Link2, Layers, Compass,
} from 'lucide-react';
import { useLibrary } from '@/store/library';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { SHOW_META } from '@/lib/types';
import { FetchError } from './fetch-error';
import { Monogram } from './monogram';
import { BrainPanel } from './brain-panel';
import type { EpisodeRecord, EpisodeCharRef, FilmRecord, FilmCastRef } from '@/lib/types';

/**
 * Stories view — the episode browser, structured as one animated-series
 * development template per episode (adapted from the uploaded template;
 * the production stages are ignored, the story stages kept):
 *
 *   Logline   — one-sentence dramatic essence
 *   Tone      — genre + derived tone tags
 *   Premise   — "What happens" (TVTropes recap / wiki synopsis)
 *   Cast      — main characters: name, role, what they want
 *   Tropes    — the tropes at work in the episode
 *
 * Show groups carry the template's "World" and "Format" lines from the
 * show bibles (premise + 22-min format).
 */
export function StoryBrowser() {
  const episodes = useLibrary(s => s.episodes);
  const showRollups = useLibrary(s => s.showRollups);
  const films = useLibrary(s => s.films);
  const loading = useLibrary(s => s.storiesLoading);
  const storiesError = useLibrary(s => s.errors.stories);
  const fetchStories = useLibrary(s => s.fetchStories);
  const storiesFetched = useLibrary(s => s.storiesFetched);

  const [showFilter, setShowFilter] = useState<string>('all');
  const [seasonFilter, setSeasonFilter] = useState<string>('all');
  const [minRating, setMinRating] = useState(0);
  const [sort, setSort] = useState<'order' | 'rating' | 'tropes' | 'airdate'>('order');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);

  // the full archive by id — kindred refs ship slim ({id, st, sc}), so the
  // browser resolves title/rating/show from its own list, never the payload
  const byId = useMemo(() => new Map(episodes.map(e => [e.id, e])), [episodes]);

  // multi-part arcs resolved to navigation-ready links: the API ships
  // {part, total, base} per episode; siblings resolve by show + base so a
  // "Continue: Part 2" jump is one click, however far apart production
  // order scattered the parts
  const arcNav = useMemo(() => {
    const nav = new Map<string, { part: number; total: number; prevId?: string; nextId?: string }>();
    for (const e of episodes) {
      const arc = e.arc;
      if (!arc) continue;
      const siblings = episodes.filter(x => x.arc && x.show === e.show && x.arc.base === arc.base);
      const findPart = (n: number) => siblings.find(x => x.arc!.part === n)?.id;
      nav.set(e.id, {
        part: arc.part,
        total: arc.total,
        prevId: arc.part > 1 ? findPart(arc.part - 1) : undefined,
        nextId: findPart(arc.part + 1),
      });
    }
    return nav;
  }, [episodes]);

  // shared jump used by kindred chips and arc Continue/Previous links: lift
  // any filters that would hide the destination (the reader's sort stays),
  // expand the dossier, scroll it into view. The double-rAF matches the
  // deep-link path — the list must re-render before the scroll can land.
  const openEpisodeDossier = useCallback((id: string) => {
    const target = byId.get(id);
    if (!target) return;
    if (showFilter !== 'all' && target.show !== showFilter) setShowFilter('all');
    if (seasonFilter !== 'all') setSeasonFilter('all');
    if (minRating > (target.rating || 0)) setMinRating(0);
    if (query) setQuery('');
    requestAnimationFrame(() => {
      setExpanded(id);
      requestAnimationFrame(() => {
        document.getElementById(`ep-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
  }, [byId, showFilter, seasonFilter, minRating, query]);

  // deep-link consumption: another view (Cast a Story's "stories like yours",
  // a character's filmography) jumps here filtered + expanded to one episode.
  // State is applied inside rAF (not synchronously in the effect) to avoid
  // cascading-render lint violations and to let the list render first so
  // scrollIntoView can find the episode row.
  const storyFocus = useLibrary(s => s.storyFocus);
  const setStoryFocus = useLibrary(s => s.setStoryFocus);
  useEffect(() => {
    if (!storyFocus) return;
    // cold cache: the episode rows don't exist yet, and a scroll fired now
    // would be silently dropped. Hold the focus until the archive lands (the
    // effect re-runs on episodes) — or drop it if the load failed, since the
    // error panel replaces the list. An empty-but-successful archive has
    // nothing to expand either: drop the focus instead of holding a dangling
    // deep-link in the store forever.
    if (episodes.length === 0 && storiesFetched) { setStoryFocus(null); return; }
    if (episodes.length === 0 && !storiesError) return;
    const focus = storyFocus;
    setStoryFocus(null);
    if (storiesError) return;
    requestAnimationFrame(() => {
      // feature-film focus: films render above the episode list ("all titles"
      // only), so switch to the unfiltered view and scroll to the cast sheet.
      // film-<id> never collides with an episode id, so the sheet can join the
      // SAME shared expanded state episodes use — the deep link arrives OPEN,
      // not collapsed (the old setExpanded(null) made the scroll land on a
      // shut card and the reader had to click it open by hand)
      if (focus.epId.startsWith('film-')) {
        setShowFilter('all');
        setSeasonFilter('all');
        setMinRating(0);
        setSort('order');
        setQuery('');
        setExpanded(focus.epId);
        requestAnimationFrame(() => {
          document.getElementById(focus.epId)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
        return;
      }
      // focus.show must be a real show key — an invalid ?story= deep link (a
      // renamed show, a typo'd key) would otherwise set a filter no pill
      // matches: no pill lit, every episode filtered out, a dead-end "No
      // episodes match". Reset to the full archive and say why.
      if (!showRollups.some(r => r.key === focus.show)) {
        setShowFilter('all');
        setSeasonFilter('all');
        setMinRating(0);
        setSort('order');
        setQuery('');
        toast.error('That episode link no longer matches the archive');
        return;
      }
      setShowFilter(focus.show);
      setSeasonFilter('all');
      setMinRating(0);
      setSort('order');
      setQuery('');
      // a valid show with a stale/unknown epId (episode renamed or renumbered):
      // keep the show filter, expand nothing, no toast — the reader still
      // lands on the right show, just without a dossier blown open
      if (!episodes.some(e => e.id === focus.epId)) return;
      setExpanded(focus.epId);
      requestAnimationFrame(() => {
        document.getElementById(`ep-${focus.epId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
  }, [storyFocus, setStoryFocus, episodes, showRollups, storiesError, storiesFetched]);

  // fetchStories latches success in the store (storiesFetched) — even an
  // empty 200 payload must not refire this effect forever
  useEffect(() => {
    if (!storiesFetched && !loading && !storiesError) fetchStories();
  }, [storiesFetched, loading, storiesError, fetchStories]);

  const seasons = useMemo(() => {
    if (showFilter === 'all') return [];
    return [...new Set(episodes.filter(e => e.show === showFilter).map(e => e.season))].sort((a, b) => a - b);
  }, [episodes, showFilter]);

  // episode position within its season — the template's season-outline context
  const seasonTotals = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of episodes) m.set(`${e.show}|${e.season}`, (m.get(`${e.show}|${e.season}`) || 0) + 1);
    return m;
  }, [episodes]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = episodes;
    if (showFilter !== 'all') list = list.filter(e => e.show === showFilter);
    if (seasonFilter !== 'all') list = list.filter(e => String(e.season) === seasonFilter);
    if (minRating > 0) list = list.filter(e => typeof e.rating === 'number' && Number.isFinite(e.rating) && e.rating >= minRating);
    if (q) {
      list = list.filter(e =>
        e.title.toLowerCase().includes(q) ||
        (e.logline || '').toLowerCase().includes(q) ||
        (e.synopsis || '').toLowerCase().includes(q) ||
        e.characters.some(c => c.name.toLowerCase().includes(q)) ||
        e.tropes.some(t => t.title.toLowerCase().includes(q))
      );
    }
    return list;
  }, [episodes, showFilter, seasonFilter, minRating, query]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    if (sort === 'rating') list.sort((a, b) => (b.rating || 0) - (a.rating || 0) || a.season - b.season || a.episode - b.episode);
    // tropeCount is the episode's FULL count (the payload ships at most 30
    // refs) — sorting by the shipped slice would tie every big episode at 30
    else if (sort === 'tropes') list.sort((a, b) => (b.tropeCount ?? b.tropes.length) - (a.tropeCount ?? a.tropes.length) || a.season - b.season || a.episode - b.episode);
    // air-date chronology — the cross-show DCAU timeline; undated episodes
    // sink to the end rather than poisoning the order
    else if (sort === 'airdate') list.sort((a, b) => {
      const da = airDateEpoch(a);
      const db = airDateEpoch(b);
      if (da === null && db === null) return a.season - b.season || a.episode - b.episode;
      if (da === null) return 1;
      if (db === null) return -1;
      return da - db || a.season - b.season || a.episode - b.episode;
    });
    else list.sort((a, b) => a.season - b.season || a.episode - b.episode);
    return list;
  }, [filtered, sort]);

  // group: by show when browsing all titles, by season within one show —
  // and by AIR YEAR in chronology mode (the DCAU timeline: shows interleave
  // by original broadcast date across the whole archive)
  const groups = useMemo(() => {
    if (sort === 'airdate') {
      const map = new Map<string, EpisodeRecord[]>();
      for (const e of sorted) {
        const epoch = airDateEpoch(e);
        const label = epoch === null ? 'Undated' : String(new Date(epoch).getUTCFullYear());
        const k = `${label}\u0000${label}`;
        if (!map.has(k)) map.set(k, []);
        map.get(k)!.push(e);
      }
      return [...map.entries()];
    }
    if (showFilter !== 'all') {
      const map = new Map<string, EpisodeRecord[]>();
      for (const e of sorted) {
        const k = `Season ${e.season}`;
        if (!map.has(k)) map.set(k, []);
        map.get(k)!.push(e);
      }
      return [...map.entries()];
    }
    const map = new Map<string, EpisodeRecord[]>();
    for (const e of sorted) {
      const roll = showRollups.find(r => r.key === e.show);
      const k = roll ? `${e.show}\u0000${roll.name}\u0000${roll.short}` : e.show;
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(e);
    }
    // curated show order (BTAS first, then chronology) — not alphabetical
    const order = new Map(showRollups.map((r, i) => [r.key, i]));
    return [...map.entries()].sort((a, b) =>
      (order.get(a[0].split('\u0000')[0]) ?? 99) - (order.get(b[0].split('\u0000')[0]) ?? 99));
  }, [sorted, showFilter, showRollups]);

  // full-archive trope total — tropeCount (the honest full count) so the
  // stat doesn't drop every ref past the 30-chip payload cap
  const totalTropes = useMemo(() => episodes.reduce((a, e) => a + (e.tropeCount ?? e.tropes.length), 0), [episodes]);
  // guard the average AND the sorts: one null rating in the pipeline would
  // otherwise poison the whole board with NaN (NaN sort keys scramble lists)
  const ratedEps = episodes.filter(e => typeof e.rating === 'number' && Number.isFinite(e.rating));
  const avgRating = ratedEps.length
    ? Math.round((ratedEps.reduce((a, e) => a + e.rating, 0) / ratedEps.length) * 10) / 10
    : 0;

  // inspiration roll — a random episode from the CURRENT filtered list;
  // the storyFocus mechanism then zeroes the filters, expands the episode
  // and scrolls to it (same path a deep link takes)
  const rollEpisode = () => {
    if (filtered.length === 0) return;
    const pick = filtered[Math.floor(Math.random() * filtered.length)];
    setStoryFocus({ show: pick.show, epId: pick.id });
  };

  return (
    <div className="space-y-5">
      {/* heading + rollup */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl font-bold leading-tight text-zinc-50">
            Every episode, every story
          </h2>
        </div>
        {!loading && episodes.length > 0 && (
          <div className="flex flex-wrap gap-4 text-[11px] text-zinc-500">
            <span><strong className="font-semibold tabular-nums text-zinc-300">{showRollups.length}</strong> titles</span>
            <span><strong className="font-semibold tabular-nums text-zinc-300">{episodes.length}</strong> episodes</span>
            <span><strong className="font-semibold tabular-nums text-zinc-300">★{avgRating.toFixed(1)}</strong> avg rating</span>
            <span><strong className="font-semibold tabular-nums text-zinc-300">{totalTropes.toLocaleString()}</strong> trope moments</span>
          </div>
        )}
      </div>

      {loading && episodes.length === 0 && (
        <div className="flex items-center justify-center gap-2.5 py-20 text-sm text-zinc-500" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading episodes…
        </div>
      )}

      {!loading && episodes.length === 0 && storiesError && (
        <div className="py-6">
          <FetchError
            title="The episode archive didn't load"
            message={storiesError}
            onRetry={() => fetchStories()}
          />
        </div>
      )}

      {!loading && episodes.length === 0 && !storiesError && (
        <p className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4 text-[13px] text-zinc-400">
          No episodes yet. The pipeline is still assembling episode data.
        </p>
      )}

      {episodes.length > 0 && (
        <>
          {/* feature films — the wiki cast-sheet integration (films.json):
              the animated universe's films with their full cast rosters,
              exclusive one-shot characters included. Hidden while a show is
              picked (episodes only) or while a search matches none of them */}
          {films.length > 0 && showFilter === 'all' && films.filter(f => filmMatches(f, query)).length > 0 && (
            <section aria-label="Feature films" className="space-y-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <div className="mb-1.5 flex items-center gap-2">
                    <span className="flex items-center gap-1.5 rounded-sm border border-rose-400/30 bg-rose-400/10 px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-rose-300">
                      <Clapperboard className="h-2.5 w-2.5" /> Feature Films
                    </span>
                  </div>
                  <h3 className="font-serif text-xl font-bold leading-tight text-zinc-50">
                    The films, cast sheet by cast sheet
                  </h3>
                  <p className="mt-1 max-w-2xl text-[12.5px] leading-relaxed text-zinc-400">
                    The universe&apos;s theatrical and direct-to-video films, each with its full cast
                    roster, movie-exclusive one-shots included. Cast research via the BTAS fan wiki.
                  </p>
                </div>
              </div>
              {/* the sheets share the browser's single expanded id — the
                  film-<id> keys never collide with episode ids, so a film
                  deep-link arrives expanded exactly like an episode does */}
              <div className="grid gap-3 lg:grid-cols-2">
                {films.filter(f => filmMatches(f, query)).map(f => (
                  <FilmCard
                    key={f.id}
                    film={f}
                    open={expanded === `film-${f.id}`}
                    onToggle={() => setExpanded(expanded === `film-${f.id}` ? null : `film-${f.id}`)}
                  />
                ))}
              </div>
            </section>
          )}

          {/* controls */}
          <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-3">
            {/* show pills */}
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by show">
              <FilterPill active={showFilter === 'all'} onClick={() => { setShowFilter('all'); setSeasonFilter('all'); }}>
                All titles <span className="tabular-nums text-[9px] opacity-70">{episodes.length}</span>
              </FilterPill>
              {showRollups.map(s => (
                <FilterPill key={s.key} active={showFilter === s.key} onClick={() => { setShowFilter(s.key); setSeasonFilter('all'); }}>
                  {s.short}
                  <span className="tabular-nums text-[9px] opacity-70">{s.episodes}</span>
                  <span className="tabular-nums text-[9px] text-amber-400/80">★{s.avgRating.toFixed(1)}</span>
                </FilterPill>
              ))}
            </div>

            {/* season + rating + sort + search */}
            <div className="flex flex-wrap items-center gap-2">
              {seasons.length > 1 && (
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by season">
                  <FilterPill active={seasonFilter === 'all'} onClick={() => setSeasonFilter('all')}>All seasons</FilterPill>
                  {seasons.map(s => (
                    <FilterPill key={s} active={seasonFilter === String(s)} onClick={() => setSeasonFilter(String(s))}>
                      S{s}
                    </FilterPill>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Minimum IMDb rating">
                <FilterPill active={minRating === 0} onClick={() => setMinRating(0)}>Any rating</FilterPill>
                {[8, 8.5, 9].map(r => (
                  <FilterPill key={r} active={minRating === r} onClick={() => setMinRating(r)}>
                    <Star className="h-2.5 w-2.5 fill-current" aria-hidden />{r}+
                  </FilterPill>
                ))}
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={rollEpisode}
                  disabled={filtered.length === 0}
                  aria-label="Roll a random episode from the current filters for story inspiration"
                  title="A random episode from your current filters — story inspiration on demand"
                  className="flex h-8 items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 text-[12px] font-semibold text-amber-300 transition-colors hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Dices className="h-3.5 w-3.5" aria-hidden /> Roll an episode
                </button>
                <label className="sr-only" htmlFor="episode-sort">Sort episodes</label>
                <div className="relative">
                  <ArrowUpDown className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" aria-hidden />
                  <select
                    id="episode-sort"
                    value={sort}
                    onChange={e => setSort(e.target.value as typeof sort)}
                    className="h-8 appearance-none rounded-lg border border-zinc-700 bg-zinc-900 pl-8 pr-7 text-[12px] text-zinc-200 focus:border-amber-500/60 focus:outline-none"
                  >
                    <option value="order">Season order</option>
                    <option value="rating">Top rated</option>
                    <option value="tropes">Most tropes</option>
                    <option value="airdate">Air-date order</option>
                  </select>
                </div>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" aria-hidden />
                  <input
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    placeholder="Search episodes, characters, tropes…"
                    aria-label="Search episodes"
                    className="h-8 w-56 rounded-lg border border-zinc-700 bg-zinc-900 pl-8 pr-3 text-[12px] text-zinc-200 placeholder:text-zinc-600 focus:border-amber-500/60 focus:outline-none sm:w-72"
                  />
                </div>
              </div>
            </div>
          </div>

          <p className="text-[11px] text-zinc-500" role="status">
            Showing <strong className="font-semibold text-zinc-300">{sorted.length}</strong> of {episodes.length} episodes
          </p>

          {/* episode groups */}
          <div className="space-y-6">
            {groups.map(([key, list]) => {
              const [showKey, showName] = key.split('\u0000');
              return (
                <section key={key} aria-label={showName || key}>
                  {sort === 'airdate' ? (
                    <YearGroupHeader label={showName || showKey} list={list} />
                  ) : showFilter === 'all' ? (
                    <ShowGroupHeader showKey={showKey} showName={showName} list={list} />
                  ) : null}
                  <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/30">
                    {list.map((e, i) => (
                      <div key={e.id} id={`ep-${e.id}`}>
                        {/* always the episode's own show key — in single-show
                            mode the group key is "Season N" and must never
                            leak into openStoryCast as a bogus filter */}
                        <EpisodeRow
                          ep={e}
                          open={expanded === e.id}
                          onToggle={() => setExpanded(expanded === e.id ? null : e.id)}
                          showKey={e.show}
                          seasonTotal={seasonTotals.get(`${e.show}|${e.season}`) || e.episode}
                          bordered={i > 0}
                          showShort={sort === 'airdate' ? showRollups.find(r => r.key === e.show)?.short : undefined}
                          part={arcNav.get(e.id)}
                          byId={byId}
                          onOpenEpisode={openEpisodeDossier}
                        />
                      </div>
                    ))}
                  </div>
                </section>
              );
            })}
            {groups.length === 0 && (
              <p className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4 text-[13px] text-zinc-400">
                No episodes match your filters.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function FilterPill({ active, onClick, children }: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
        active
          ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
          : 'border-zinc-700/80 bg-zinc-900/60 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200'
      )}
    >
      {children}
    </button>
  );
}

/** Does this film match the episode search box? (title, logline, premise or a
 *  cast name) — films hide when a search matches none of them. */
function filmMatches(f: FilmRecord, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    f.title.toLowerCase().includes(q) ||
    (f.logline || '').toLowerCase().includes(q) ||
    (f.premise || '').toLowerCase().includes(q) ||
    f.cast.some(c => c.name.toLowerCase().includes(q))
  );
}

/** The show's rating curve — every episode in production order, drawn
 *  from the same IMDb numbers the boards rank. Peaks above 9 get a dot;
 *  the area fill is the show's baseline gravity. Pure SVG: no chart lib,
 *  the sparkline weighs ~15 lines and renders server-cheap. */
function RatingSparkline({ ratings }: { ratings: number[] }) {
  if (ratings.length < 4) return null;
  const W = 132, H = 30, PAD = 2;
  const min = Math.min(...ratings);
  const max = Math.max(...ratings);
  const span = Math.max(0.4, max - min); // zero-span cliff guard
  const x = (i: number) => PAD + (i / (ratings.length - 1)) * (W - 2 * PAD);
  const y = (r: number) => PAD + (1 - (r - min) / span) * (H - 2 * PAD);
  const pts = ratings.map((r, i) => `${x(i).toFixed(1)},${y(r).toFixed(1)}`).join(' ');
  const peaks = ratings
    .map((r, i) => ({ r, i }))
    .filter(p => p.r >= 9.0)
    .slice(0, 6);
  return (
    <span
      className="hidden sm:inline-block"
      title={`IMDb ratings across ${ratings.length} episodes — low ${min.toFixed(1)}, high ${max.toFixed(1)}`}
    >
      <svg
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Rating curve: ${ratings.length} episodes, from ${min.toFixed(1)} to ${max.toFixed(1)}`}
        className="align-middle"
      >
        <polygon points={`${PAD},${H - PAD} ${pts} ${W - PAD},${H - PAD}`} fill="rgba(245,158,11,0.10)" />
        <polyline points={pts} fill="none" stroke="rgb(251,191,36)" strokeWidth={1.4} strokeLinejoin="round" strokeLinecap="round" />
        {peaks.map(p => (
          <circle key={p.i} cx={x(p.i)} cy={y(p.r)} r={1.8} fill="rgb(251,191,36)" />
        ))}
      </svg>
    </span>
  );
}

/** Show group header — name, stats, plus the template's World/Format lines
 *  from the show bible (collapsible "About this show"). */
function ShowGroupHeader({ showKey, showName, list }: {
  showKey: string;
  showName: string;
  list: EpisodeRecord[];
}) {
  const roll = useLibrary(s => s.showRollups.find(r => r.key === showKey));
  const openStoryCast = useLibrary(s => s.openStoryCast);
  const openStoryEpisode = useLibrary(s => s.openStoryEpisode);
  const openBible = useLibrary(s => s.openBible);
  const [aboutOpen, setAboutOpen] = useState(false);
  // rollup extras the payload always shipped but the header never showed:
  // the premiere year and the show's top-rated episode (the API falls back
  // to an unrated episode only when a whole show has no ratings, so the
  // star renders only for a real number)
  const year = roll?.year || '';
  const top = roll?.topEpisode ?? null;
  const topRating = top && typeof top.rating === 'number' && Number.isFinite(top.rating) ? top.rating : null;

  return (
    <div className="mb-2.5 border-b border-zinc-800 pb-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="font-serif text-base font-bold text-zinc-100">{showName}</h3>
        {/* premiere year, next to the name but outside the h3 so the heading's
            accessible name stays just the show */}
        {year && <span className="-ml-1 text-[11px] text-zinc-400">{year}</span>}
        <span className="text-[11px] text-zinc-500">
          {list.length} episodes · <span className="text-amber-400/80">{roll ? `★${roll.avgRating.toFixed(1)}` : ''}</span>
          {roll?.format ? ` · ${roll.format}` : ''}
        </span>
        {/* the show's best hour, straight from the rollup — one click into
            its expanded dossier (same deep-link path a filmography takes) */}
        {top && (
          <button
            type="button"
            onClick={() => openStoryEpisode(showKey, top.id)}
            aria-label={`Open ${showName}'s top episode, ${top.title}, in Stories`}
            title={`${top.title} — ${showName}'s top-rated episode`}
            className="flex min-w-0 items-center gap-1.5 rounded-full border border-amber-500/20 bg-amber-500/[0.06] px-2 py-px text-[10.5px] text-zinc-400 transition-colors hover:border-amber-500/50 hover:bg-amber-500/10 hover:text-amber-200"
          >
            <span className="shrink-0">Best:</span>
            <span className="max-w-[200px] truncate font-medium text-amber-200/90">{top.title}</span>
            {topRating !== null && (
              <span className="flex shrink-0 items-center gap-0.5 font-semibold tabular-nums text-amber-300">
                <Star className="h-2.5 w-2.5 fill-current" aria-hidden />{topRating.toFixed(1)}
              </span>
            )}
          </button>
        )}
        <div className="ml-auto flex items-center gap-2">
          {/* the show's rating curve — its rise, dips and late-season peaks
              readable at a glance before a single episode is expanded */}
          <RatingSparkline
            ratings={list
              .map(e => (typeof e.rating === 'number' && Number.isFinite(e.rating) ? e.rating : null))
              .filter((r): r is number => r !== null)}
          />
          {roll?.bible && (
            <button
              type="button"
              onClick={() => openBible(showKey)}
              className="flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-300 transition-colors hover:bg-amber-500/20"
              aria-label={`Open the story bible for ${showName}`}
            >
              <BookOpen className="h-3 w-3" aria-hidden /> Bible
            </button>
          )}
          {roll?.premise && (
            <button
              type="button"
              onClick={() => setAboutOpen(o => !o)}
              aria-expanded={aboutOpen}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900/60 px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition-colors hover:border-emerald-500/40 hover:text-emerald-300"
              aria-label={`About ${showName}, the world of the show`}
            >
              <Globe2 className="h-3 w-3" aria-hidden /> World
              <ChevronDown className={cn('h-3 w-3 transition-transform', aboutOpen && 'rotate-180')} aria-hidden />
            </button>
          )}
          <button
            type="button"
            onClick={() => openStoryCast(showKey)}
            className="flex items-center gap-1.5 rounded-lg bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-300 transition-colors hover:bg-amber-500/25"
            aria-label={`Browse the cast of ${showName}`}
          >
            <Users className="h-3 w-3" aria-hidden /> Cast
          </button>
        </div>
      </div>
      {aboutOpen && roll?.premise && (
        <div className="mt-2 flex gap-2.5 rounded-lg border border-emerald-500/20 bg-emerald-500/[0.04] p-3">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400/70" aria-hidden />
          <div>
            <h4 className="text-[10px] font-bold uppercase tracking-[0.15em] text-emerald-400/80">
              The world of {showName}
            </h4>
            <p className="mt-1 max-w-4xl text-[12.5px] leading-relaxed text-zinc-300">{roll.premise}</p>
          </div>
        </div>
      )}
    </div>
  );
}

function ratingColor(r: number): string {
  if (r >= 9) return 'text-amber-300';
  if (r >= 8) return 'text-emerald-400';
  if (r >= 7) return 'text-zinc-300';
  return 'text-zinc-500';
}

/** First air date in the display string → epoch ms (null when undated).
 *  Multi-part premieres carry two dates ("September 5, 1992 (Part 1),
 *  September 12, 1992 (Part 2)") — the first is the block's premiere.
 *  Tolerates abbreviated months ("Feb. 2, 1993") from TVTropes-sourced rows. */
function airDateEpoch(ep: EpisodeRecord): number | null {
  const m = ep.airDate?.match(/[A-Z][a-z]+\.? \d{1,2}, \d{4}/);
  if (!m) return null;
  const t = Date.parse(m[0].replace('.', ''));
  return Number.isFinite(t) ? t : null;
}

/** Chronology-mode group header — one air year of the timeline. */
function YearGroupHeader({ label, list }: { label: string; list: EpisodeRecord[] }) {
  const shows = new Set(list.map(e => e.show));
  return (
    <div className="mb-2 flex flex-wrap items-baseline gap-2.5">
      <h3 className="font-serif text-lg font-bold leading-tight text-zinc-50">{label}</h3>
      <span className="text-[11px] text-zinc-500">
        {list.length} episode{list.length === 1 ? '' : 's'}
        {shows.size > 1 ? ` · ${shows.size} shows` : ''}
      </span>
    </div>
  );
}

const ROLE_BADGE: Record<string, string> = {
  Hero: 'border-sky-400/30 bg-sky-400/10 text-sky-300',
  Villain: 'border-red-400/30 bg-red-400/10 text-red-300',
  'Anti-hero': 'border-violet-400/30 bg-violet-400/10 text-violet-300',
  Neutral: 'border-zinc-400/30 bg-zinc-400/10 text-zinc-300',
  Guest: 'border-zinc-600/40 bg-zinc-800/60 text-zinc-400',
};

/** Multi-part arc navigation, resolved by the browser (see arcNav) — the
 *  ids of the previous / next sibling part, however far apart production
 *  order scattered them. */
interface ArcNavInfo { part: number; total: number; prevId?: string; nextId?: string }

function EpisodeRow({ ep, open, onToggle, showKey, seasonTotal, bordered, showShort, part, byId, onOpenEpisode }: {
  ep: EpisodeRecord;
  open: boolean;
  onToggle: () => void;
  showKey: string;
  seasonTotal: number;
  bordered: boolean;
  /** chronology mode only — the episode's show tag (year groups mix shows,
   *  so the S·E badge alone doesn't say which series the row belongs to) */
  showShort?: string;
  /** arc membership, when this episode is part of a multi-part story */
  part?: ArcNavInfo;
  /** the full archive by id — kindred refs resolve against it */
  byId: Map<string, EpisodeRecord>;
  /** shared jump: lift filters, expand + scroll the destination dossier */
  onOpenEpisode: (id: string) => void;
}) {
  const openTrope = useLibrary(s => s.openTrope);
  const openCharacter = useLibrary(s => s.openCharacter);
  const focusCast = ep.characters.filter(c => c.focus);
  const restCast = ep.characters.filter(c => !c.focus);
  // the payload caps trope refs at what the dossier renders (30); tropeCount
  // is the episode's FULL count, so the remainder is an honest label — there
  // is nothing more shipped to expand into (the full recap lives in the
  // trope records themselves). The slice also stays honest against an old
  // pre-diet cached payload that still ships up to 120 refs.
  const shownTropes = ep.tropes.slice(0, 30);
  const moreTropes = (ep.tropeCount ?? ep.tropes.length) - shownTropes.length;

  // shareable deep link — the ?story=show:episodeId contract (the episode's
  // own show key, the same id this row expands on). navigator.clipboard is
  // undefined on non-secure origins — guard so the click handler can't throw
  // synchronously (same pattern as the character dialog's copy buttons)
  const copyLink = () => {
    if (!navigator.clipboard?.writeText) {
      toast.error('Clipboard is not available in this browser');
      return;
    }
    navigator.clipboard.writeText(`${window.location.origin}/?story=${showKey}:${ep.id}`).then(
      () => toast.success('Link copied — it opens this episode\u2019s dossier'),
      () => toast.error('Could not copy')
    );
  };

  return (
    <article className={cn(bordered && 'border-t border-zinc-800/70')}>
      {/* collapsed header — always visible */}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        // the body id exists only while expanded — point aria-controls at it
        // only then, never at a dangling id
        aria-controls={open ? `ep-body-${ep.id}` : undefined}
        className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-zinc-800/30 focus-visible:bg-zinc-800/40 focus-visible:outline-none"
      >
        {showShort && (
          <span className="hidden shrink-0 rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-amber-300 sm:block">
            {showShort}
          </span>
        )}
        <span className="shrink-0 rounded-md border border-zinc-700 bg-zinc-900/80 px-1.5 py-0.5 text-[10px] font-bold tabular-nums tracking-wide text-zinc-400">
          S{ep.season}·E{ep.episode}
        </span>
        {part && (
          <span
            className="shrink-0 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-bold tabular-nums tracking-wide text-emerald-300"
            aria-label={`Part ${part.part} of a ${part.total}-part story`}
            title={`Part ${part.part} of a ${part.total}-part story`}
          >
            {part.part}/{part.total}
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13.5px] font-semibold text-zinc-100">{ep.title}</span>
          {ep.logline ? (
            <span className="mt-0.5 block truncate text-[11.5px] italic leading-snug text-zinc-500">
              {ep.logline}
            </span>
          ) : null}
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10.5px] text-zinc-500">
            <span className={cn('flex items-center gap-1 font-semibold', ratingColor(ep.rating || 0))}>
              <Star className="h-3 w-3 fill-current" aria-hidden />{(typeof ep.rating === 'number' && Number.isFinite(ep.rating) ? ep.rating : 0).toFixed(1)}
            </span>
            {/* under 1000 votes the k-format would render "0.0k votes" —
                hide the line instead (today's data bottoms out at 260) */}
            {(ep.votes || 0) >= 1000 && (
              <span className="tabular-nums">{((ep.votes || 0) / 1000).toFixed(1)}k votes</span>
            )}
            {ep.airDate && (
              <span className="hidden items-center gap-1 sm:flex">
                <Calendar className="h-3 w-3" aria-hidden />{ep.airDate.match(/[A-Z][a-z]+ \d{1,2}, \d{4}/)?.[0] ?? ep.airDate}
              </span>
            )}
            {ep.tropes.length > 0 && (
              <span className="flex items-center gap-1">
                <BookOpen className="h-3 w-3" aria-hidden />{ep.tropeCount ?? ep.tropes.length} tropes
              </span>
            )}
            {ep.characters.length > 0 && (
              <span className="flex items-center gap-1">
                <Users className="h-3 w-3" aria-hidden />{ep.characters.length} in cast
              </span>
            )}
          </span>
        </span>
        <ChevronDown
          className={cn('h-4 w-4 shrink-0 text-zinc-500 transition-transform', open && 'rotate-180')}
          aria-hidden
        />
      </button>

      {/* expanded body — the episode dossier */}
      {open && (
        <div id={`ep-body-${ep.id}`} className="space-y-4 border-t border-zinc-800/70 bg-zinc-950/30 px-3.5 py-4">
          {/* position context */}
          <p className="text-[10.5px] font-medium uppercase tracking-wider text-zinc-400">
            Episode {ep.episode} of {seasonTotal} · Season {ep.season}
            {ep.airDate && ` · Aired ${ep.airDate.match(/[A-Z][a-z]+ \d{1,2}, \d{4}/)?.[0] ?? ep.airDate}`}
          </p>

          {/* multi-part arc — the story continues elsewhere in the list;
              production order scatters the parts, this line bridges them */}
          {part && part.total > 1 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] px-3 py-2">
              <Layers className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden />
              <span className="text-[11.5px] leading-snug text-zinc-300">
                Part <strong className="text-zinc-100">{part.part}</strong> of a{' '}
                <strong className="text-zinc-100">{part.total}</strong>-part story
                <span className="hidden text-zinc-500 sm:inline"> — “{ep.arc?.base}”</span>
              </span>
              <span className="ml-auto flex flex-wrap items-center gap-1.5">
                {part.prevId && byId.get(part.prevId) && (
                  <button
                    type="button"
                    onClick={() => onOpenEpisode(part.prevId!)}
                    aria-label={`Open part ${part.part - 1}, ${byId.get(part.prevId)!.title}`}
                    className="flex items-center gap-1 rounded-full border border-zinc-700/60 bg-zinc-900/60 px-2.5 py-1 text-[10.5px] font-medium text-zinc-400 transition-colors hover:border-emerald-500/40 hover:text-emerald-300"
                  >
                    <ChevronDown className="h-3 w-3 rotate-90" aria-hidden />Part {part.part - 1}
                  </button>
                )}
                {part.nextId && byId.get(part.nextId) && (
                  <button
                    type="button"
                    onClick={() => onOpenEpisode(part.nextId!)}
                    aria-label={`Continue to part ${part.part + 1}, ${byId.get(part.nextId)!.title}`}
                    className="flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/10 px-2.5 py-1 text-[10.5px] font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/20"
                  >
                    Continue: Part {part.part + 1}<ChevronDown className="h-3 w-3 -rotate-90" aria-hidden />
                  </button>
                )}
              </span>
            </div>
          )}

          {/* logline */}
          {ep.logline && (
            <div>
              <h4 className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.15em] text-zinc-500">
                <Quote className="h-3 w-3" aria-hidden /> Logline
              </h4>
              <p className="max-w-4xl text-[14px] italic leading-relaxed text-zinc-200">
                {ep.logline}
              </p>
            </div>
          )}

          {/* genre & tone */}
          {ep.tone.length > 0 && (
            <div>
              <h4 className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.15em] text-zinc-500">
                <Palette className="h-3 w-3" aria-hidden /> Genre &amp; tone
              </h4>
              <div className="flex flex-wrap gap-1.5">
                {ep.tone.map((t, i) => (
                  <span
                    key={t}
                    className={cn(
                      'rounded-full border px-2.5 py-1 text-[11px] font-medium',
                      i === 0
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : 'border-zinc-600/50 bg-zinc-800/50 text-zinc-300'
                    )}
                  >
                    {t}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* what happens — the premise */}
          {ep.synopsis ? (
            <div>
              <h4 className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.15em] text-zinc-500">
                <Drama className="h-3 w-3" aria-hidden /> What happens
              </h4>
              <p className="max-w-4xl whitespace-pre-line text-[13px] leading-relaxed text-zinc-300">
                {ep.synopsis}
              </p>
              <p className="mt-1.5 text-[10px] text-zinc-400">
                {ep.synopsisSource === 'tvtropes'
                  ? 'Synopsis via TVTropes episode recap'
                  : ep.synopsisSource === 'wiki'
                    ? 'Synopsis via the BTAS fan wiki'
                    : null}
              </p>
            </div>
          ) : (
            <p className="text-[12px] italic text-zinc-400">No recap recorded for this episode yet.</p>
          )}

          {/* main characters — name, role, what they want */}
          {ep.characters.length > 0 && (
            <div>
              <div className="mb-1.5 flex flex-wrap items-center gap-2">
                <h4 className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.15em] text-amber-500/90">
                  <Users className="h-3 w-3" aria-hidden /> Main characters: name, role, what they want
                </h4>
                <div className="ml-auto flex shrink-0 flex-wrap items-center gap-1.5">
                  {/* shareable deep link — copies the ?story= URL that reopens
                      this exact dossier, so the row can be sent to a reader */}
                  <button
                    type="button"
                    onClick={copyLink}
                    aria-label={`Copy a shareable link to ${ep.title}`}
                    title="Copy a link that opens this episode's dossier"
                    className="flex items-center gap-1 rounded-full border border-zinc-700/60 bg-zinc-900/60 px-2.5 py-1 text-[10px] font-medium text-zinc-400 transition-colors hover:border-amber-500/40 hover:text-amber-300"
                  >
                    <Link2 className="h-3 w-3" aria-hidden /> Copy link
                  </button>
                  {/* the episode's full lineup is right here — one click moves
                      every slugged character onto the casting desk */}
                  {ep.characters.some(c => c.slug) && (
                    <button
                      type="button"
                      onClick={async () => {
                        const s = useLibrary.getState();
                        const slugs = ep.characters.filter(c => c.slug).map(c => c.slug as string);
                        const added = await s.addSlugsToCast(slugs);
                        if (added > 0) toast.success(`${added} from “${ep.title}” pinned to your cast`);
                        else toast.info('Everyone from this episode is already on the desk');
                        s.setCastingOpen(true);
                      }}
                      className="flex shrink-0 items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[10px] font-semibold text-amber-300 transition-colors hover:bg-amber-500/20"
                      aria-label={`Cast this episode's ensemble onto the casting desk`}
                    >
                      <Plus className="h-3 w-3" aria-hidden /> Cast this ensemble
                    </button>
                  )}
                </div>
              </div>
              <div className="space-y-1.5">
                {focusCast.map(c => (
                  <CastRow key={c.slug || c.name} c={c} onOpen={openCharacter} franchise={ep.show === 'spiderman' ? 'Marvel' : 'DC'} />
                ))}
              </div>
              {restCast.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {restCast.map(c => (
                    <CastChip key={c.slug || c.name} c={c} onOpen={openCharacter} />
                  ))}
                </div>
              )}
              {/* guest voices — one-off performances the vault's character
                  slugs don't cover (celebrity guests, stunt casting) */}
              {ep.guests.length > 0 && (
                <p className="mt-2.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-[11px] leading-snug text-zinc-500">
                  <span className="font-semibold uppercase tracking-wider text-zinc-400">Guest voices</span>
                  <span className="text-zinc-400">{ep.guests.join(' · ')}</span>
                </p>
              )}
            </div>
          )}

          {/* tropes in this episode */}
          {ep.tropes.length > 0 && (
            <div>
              <h4 className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.15em] text-violet-400/90">
                Tropes in this episode
              </h4>
              <div className="flex flex-wrap gap-1.5">
                {shownTropes.map(t => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => openTrope(t.key, t.title)}
                    aria-label={`${t.title}, open the full trope entry`}
                    className="rounded-full border border-violet-500/25 bg-violet-500/[0.07] px-2.5 py-1 text-[11px] text-violet-300/90 transition-colors hover:border-violet-400/50 hover:bg-violet-500/15 hover:text-violet-200"
                  >
                    {t.title}
                  </button>
                ))}
                {moreTropes > 0 && (
                  <span className="rounded-full border border-zinc-700/60 bg-zinc-900/60 px-2.5 py-1 text-[11px] text-zinc-400">
                    +{moreTropes} more in the full recap
                  </span>
                )}
              </div>
            </div>
          )}

          {/* kindred stories — the archive's own episodes that share this
              one's DNA: trope fingerprint, cast co-occurrence, tone. The
              evidence ships with the link ("6 shared tropes · 4 shared
              cast") so the pointer is a fact, not a guess */}
          {ep.kindred && ep.kindred.length > 0 && (
            <div>
              <h4 className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.15em] text-emerald-400/90">
                <Compass className="h-3 w-3" aria-hidden /> If this one hits
              </h4>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                {ep.kindred.map(k => {
                  const t = byId.get(k.id);
                  if (!t) return null;
                  return (
                    <button
                      key={k.id}
                      type="button"
                      onClick={() => onOpenEpisode(k.id)}
                      aria-label={`Open ${t.title}, ${SHOW_META[t.show]?.short || t.show}: ${k.st} shared tropes, ${k.sc} shared cast`}
                      className="group flex flex-col gap-1 rounded-lg border border-zinc-800 bg-zinc-900/40 p-2.5 text-left transition-colors hover:border-emerald-500/40 hover:bg-emerald-500/[0.06]"
                    >
                      <span className="flex items-center gap-1.5">
                        <span className="shrink-0 rounded-md border border-zinc-700 bg-zinc-900/80 px-1.5 py-0.5 text-[9px] font-bold tracking-wide text-zinc-400">
                          {SHOW_META[t.show]?.short || t.show}
                        </span>
                        <span className="ml-auto flex shrink-0 items-center gap-0.5 text-[11px] font-bold tabular-nums text-amber-300">
                          <Star className="h-3 w-3 fill-amber-400 text-amber-400" aria-hidden />{t.rating.toFixed(1)}
                        </span>
                      </span>
                      <span className="truncate text-[12.5px] font-semibold text-zinc-200 group-hover:text-emerald-200" title={t.title}>
                        {t.title}
                      </span>
                      <span className="text-[10px] leading-snug text-zinc-500">
                        {k.st} shared {k.st === 1 ? 'trope' : 'tropes'} · {k.sc} shared {k.sc === 1 ? 'cast' : 'cast'}
                        {k.tone ? ' · kindred tone' : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* The Brain — this episode's node in the vault knowledge graph:
              featured cast, tagged tropes and guest voices as measured wires
              (each chip opens the other side's page), plus the episode's
              Obsidian one-pager note behind the Vault note toggle */}
          <BrainPanel nodeId={`episode:${ep.id}`} hideKinds={['hosts', 'featured', 'tagged', 'guests']} />

          {/* jump to cast */}
          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-zinc-800/60 pt-3">
            <button
              type="button"
              onClick={() => useLibrary.getState().openStoryCast(showKey)}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-[11.5px] font-medium text-zinc-300 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300"
              aria-label="Browse this show's full cast in the library"
            >
              <Clapperboard className="h-3.5 w-3.5 text-zinc-500" aria-hidden />
              Show cast in library
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

/** Feature-film cast card — the wiki cast-sheet integration. Collapsed: the
 *  film's title, year, format and logline. Expanded: the premise plus the
 *  full cast sheet — leads & support as dossier rows (with portraits), the
 *  movie-exclusive one-shots as compact chips — and a jump into the library
 *  filtered to the film's cast. open/onToggle wire the card into the
 *  browser's single shared expanded id, so film deep-links (film-<id>)
 *  arrive expanded exactly like episode deep-links do. */
const FILM_ROLE_BADGE: Record<string, string> = {
  lead: 'border-amber-400/40 bg-amber-500/10 text-amber-300',
  support: 'border-sky-400/30 bg-sky-400/10 text-sky-300',
  oneshot: 'border-zinc-600/40 bg-zinc-800/60 text-zinc-400',
};
const FILM_ROLE_LABEL: Record<string, string> = { lead: 'Lead', support: 'Supporting', oneshot: 'One-shot' };

function FilmCard({ film, open, onToggle }: {
  film: FilmRecord;
  open: boolean;
  onToggle: () => void;
}) {
  const openCharacter = useLibrary(s => s.openCharacter);
  const leads = film.cast.filter(c => c.role === 'lead');
  const support = film.cast.filter(c => c.role === 'support');
  const oneshots = film.cast.filter(c => c.role === 'oneshot');
  const withPortrait = film.cast.filter(c => c.imagePath || c.btvaImage);

  // shareable deep link — the ?story=all:film-<id> contract. navigator.clipboard
  // is undefined on non-secure origins — guard so the click handler can't
  // throw synchronously (same pattern as the character dialog's copy buttons)
  const copyLink = () => {
    if (!navigator.clipboard?.writeText) {
      toast.error('Clipboard is not available in this browser');
      return;
    }
    navigator.clipboard.writeText(`${window.location.origin}/?story=all:film-${film.id}`).then(
      () => toast.success('Link copied — it opens this film\u2019s cast sheet'),
      () => toast.error('Could not copy')
    );
  };

  return (
    <article id={`film-${film.id}`} className="scroll-mt-24 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/30">
      {/* collapsed header */}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        // the body id exists only while expanded — point aria-controls at it
        // only then, never at a dangling id
        aria-controls={open ? `film-body-${film.id}` : undefined}
        className="flex w-full items-start gap-3 px-3.5 py-3 text-left transition-colors hover:bg-zinc-800/30 focus-visible:bg-zinc-800/40 focus-visible:outline-none"
      >
        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-rose-400/30 bg-rose-400/10 text-rose-300">
          <Clapperboard className="h-4 w-4" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-semibold text-zinc-100">{film.title}</span>
          <span className="mt-0.5 block text-[11px] text-zinc-500">
            {film.year} · {film.format} · {film.cast.length} in cast
          </span>
          {film.logline && (
            <span className="mt-1 block line-clamp-2 text-[11.5px] italic leading-snug text-zinc-500">
              {film.logline}
            </span>
          )}
        </span>
        <ChevronDown
          className={cn('mt-1 h-4 w-4 shrink-0 text-zinc-500 transition-transform', open && 'rotate-180')}
          aria-hidden
        />
      </button>

      {/* expanded dossier — the film's cast sheet */}
      {open && (
        <div id={`film-body-${film.id}`} className="space-y-3.5 border-t border-zinc-800/70 bg-zinc-950/30 px-3.5 py-4">
          {film.premise && (
            <div>
              <h4 className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.15em] text-zinc-500">
                <Drama className="h-3 w-3" aria-hidden /> What happens
              </h4>
              <p className="max-w-3xl text-[13px] leading-relaxed text-zinc-300">{film.premise}</p>
            </div>
          )}

          <div>
            <h4 className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.15em] text-amber-500/90">
              <Users className="h-3 w-3" aria-hidden /> Cast sheet
            </h4>
            <div className="space-y-1.5">
              {[...leads, ...support].map(c => (
                <FilmCastRow key={c.slug || c.name} c={c} onOpen={openCharacter} />
              ))}
            </div>
            {oneshots.length > 0 && (
              <>
                <p className="mb-1.5 mt-2.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-400">
                  Movie-exclusive one-shots
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {oneshots.map(c => (
                    <button
                      key={c.slug || c.name}
                      type="button"
                      onClick={() => c.slug && openCharacter(c.slug)}
                      disabled={!c.slug}
                      title={c.note || c.name}
                      aria-label={c.slug ? `${c.name}, open their character page` : c.name}
                      className={cn(
                        'flex items-center gap-1.5 rounded-full border border-zinc-700/60 bg-zinc-900/60 px-2.5 py-1 text-[11px]',
                        c.slug ? 'text-zinc-300 transition-colors hover:border-amber-400/40 hover:bg-amber-500/10 hover:text-amber-200' : 'text-zinc-500'
                      )}
                    >
                      {c.name}
                      <span className={cn('rounded-sm border px-1 py-px text-[8.5px] font-bold uppercase', FILM_ROLE_BADGE.oneshot)}>
                        {FILM_ROLE_LABEL.oneshot}
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800/60 pt-3">
            <span className="text-[10px] text-zinc-400">
              {withPortrait.length} of {film.cast.length} cast portraits in the vault
              {film.source && (
                <>
                  {' · '}
                  <a
                    href={film.source}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline decoration-zinc-700 underline-offset-2 transition-colors hover:text-zinc-400 hover:decoration-zinc-500"
                  >
                    cast research record
                  </a>
                </>
              )}
            </span>
            <span className="flex flex-wrap items-center gap-2">
              {/* shareable deep link — copies the ?story= URL that reopens
                  this exact cast sheet */}
              <button
                type="button"
                onClick={copyLink}
                className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-[11.5px] font-medium text-zinc-300 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300"
                aria-label={`Copy a shareable link to ${film.title}`}
              >
                <Link2 className="h-3.5 w-3.5 text-zinc-500" aria-hidden />
                Copy link
              </button>
              {film.bible && (
                <button
                  type="button"
                  onClick={() => useLibrary.getState().openBible(`film:${film.id}`)}
                  className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-[11.5px] font-medium text-zinc-300 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300"
                  aria-label={`Read the story bible of ${film.title}`}
                >
                  <BookOpen className="h-3.5 w-3.5 text-zinc-500" aria-hidden />
                  Story bible
                </button>
              )}
              <button
                type="button"
                onClick={() => useLibrary.getState().openStoryCast(film.id)}
                className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-[11.5px] font-medium text-zinc-300 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300"
                aria-label={`Browse the cast of ${film.title} in the library`}
              >
                <Clapperboard className="h-3.5 w-3.5 text-zinc-500" aria-hidden />
                Show cast in library
              </button>
            </span>
          </div>
        </div>
      )}
    </article>
  );
}

/** A lead/support row on a film cast sheet: portrait, name (→ character
 *  page), role badge, archetype and the casting note. */
function FilmCastRow({ c, onOpen }: { c: FilmCastRef; onOpen: (slug: string) => void }) {
  const [broken, setBroken] = useState(false);
  const portrait = broken ? null : (c.imagePath || c.btvaImage);
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg border border-zinc-800/70 bg-zinc-900/40 px-3 py-2">
      <span className="h-7 w-7 shrink-0 overflow-hidden rounded-md border border-zinc-700/60 bg-zinc-800">
        {portrait ? (
          <img
            src={portrait}
            alt={c.name}
            loading="lazy"
            className="h-full w-full object-cover object-top"
            onError={() => setBroken(true)}
          />
        ) : (
          <Monogram name={c.name} franchise="DC" />
        )}
      </span>
      <button
        type="button"
        onClick={() => c.slug && onOpen(c.slug)}
        disabled={!c.slug}
        aria-label={c.slug ? `${c.name}, open their character page` : c.name}
        className={cn(
          'text-[13px] font-semibold',
          c.slug ? 'text-amber-200 transition-colors hover:text-amber-100 hover:underline' : 'text-zinc-200'
        )}
      >
        {c.name}
      </button>
      <span className={cn('rounded-sm border px-1.5 py-px text-[9px] font-bold uppercase tracking-wider', FILM_ROLE_BADGE[c.role] || FILM_ROLE_BADGE.oneshot)}>
        {FILM_ROLE_LABEL[c.role] || 'One-shot'}
      </span>
      {c.roleType && <span className="text-[11.5px] text-zinc-400">{c.roleType}</span>}
      {c.note && (
        <span className="basis-full text-[11.5px] italic leading-snug text-zinc-500">{c.note}</span>
      )}
    </div>
  );
}

/** A focus-cast row: portrait (vault-resolved image chain, monogram
 *  fallback), name (→ character page), role badge, archetype, and the
 *  "what they want" line from their story bible. */
function CastRow({ c, onOpen, franchise }: { c: EpisodeCharRef; onOpen: (slug: string) => void; franchise: 'DC' | 'Marvel' }) {
  const role = c.role || 'Guest';
  const [brokenImg, setBrokenImg] = useState(false);
  const portrait = brokenImg ? null : (c.img || null);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-zinc-800/70 bg-zinc-900/40 px-3 py-2">
      <span className="h-7 w-7 shrink-0 overflow-hidden rounded-md border border-zinc-700/60 bg-zinc-800">
        {portrait ? (
          <img
            src={portrait}
            alt={c.name}
            loading="lazy"
            className="h-full w-full object-cover object-top"
            onError={() => setBrokenImg(true)}
          />
        ) : (
          <Monogram name={c.name} franchise={franchise} />
        )}
      </span>
      <button
        type="button"
        onClick={() => c.slug && onOpen(c.slug)}
        disabled={!c.slug}
        aria-label={c.slug ? `${c.name}, open their character page` : c.name}
        className={cn(
          'text-[13px] font-semibold',
          c.slug ? 'text-amber-200 transition-colors hover:text-amber-100 hover:underline' : 'text-zinc-200'
        )}
      >
        {c.name}
      </button>
      <span className={cn('rounded-sm border px-1.5 py-px text-[9px] font-bold uppercase tracking-wider', ROLE_BADGE[role] || ROLE_BADGE.Guest)}>
        {role}
      </span>
      {c.roleType && (
        <span className="text-[11.5px] text-zinc-400">{c.roleType}</span>
      )}
      {c.want && (
        <span className="basis-full ps-9 text-[11.5px] italic leading-snug text-zinc-500">
          Wants: {c.want}
        </span>
      )}
    </div>
  );
}

/** Compact chip for the non-focus cast — a 16px portrait roundel rides
 *  along when the vault has one (chips without an image stay text-only,
 *  they're the designed home of one-off performances). */
function CastChip({ c, onOpen }: { c: EpisodeCharRef; onOpen: (slug: string) => void }) {
  const role = c.role || 'Guest';
  const [brokenImg, setBrokenImg] = useState(false);
  const portrait = brokenImg ? null : (c.img || null);
  return (
    <button
      type="button"
      onClick={() => c.slug && onOpen(c.slug)}
      disabled={!c.slug}
      aria-label={c.slug ? `${c.name} (${role}), open their character page` : `${c.name} (${role})`}
      className={cn(
        'flex items-center gap-1.5 rounded-full border border-zinc-700/60 bg-zinc-900/60 px-2.5 py-1 text-[11px]',
        c.slug ? 'text-zinc-300 transition-colors hover:border-amber-400/40 hover:bg-amber-500/10 hover:text-amber-200' : 'text-zinc-500'
      )}
    >
      {portrait && (
        <span className="h-4 w-4 shrink-0 overflow-hidden rounded-full border border-zinc-700/60">
          <img
            src={portrait}
            alt=""
            loading="lazy"
            className="h-full w-full object-cover object-top"
            onError={() => setBrokenImg(true)}
          />
        </span>
      )}
      {c.name}
      <span className={cn('rounded-sm border px-1 py-px text-[8.5px] font-bold uppercase', ROLE_BADGE[role] || ROLE_BADGE.Guest)}>
        {role}
      </span>
    </button>
  );
}
