'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, Search, SearchX, Loader2, Users, Sparkles, Star, Clapperboard } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { VisuallyHidden } from '@radix-ui/react-visually-hidden';
import { cn } from '@/lib/utils';
import { SHOW_META, type CharacterSummary } from '@/lib/types';
import { useLibrary } from '@/store/library';
import { useInfiniteScroll } from '@/hooks/use-character-suggest';
import { Monogram } from './monogram';
import { FetchError } from './fetch-error';
import { CharacterCard } from './character-card';

/**
 * Voice Cast view — browse the vault BY voice actor. Every BTVA credit in
 * the library, aggregated into a voice department: 776 actors voiced this
 * multiverse, and each roster opens straight into the vault (the roster grid
 * reuses CharacterCard, so every character can be previewed and pinned like
 * the main grid). The sleeper trick: one actor, two roles — "voice twins" —
 * is a classic double-role casting move this surface makes findable.
 */

// Response shapes mirror the local types in app/api/voice-actors/route.ts —
// the API owns them (kept out of lib/types.ts), so this is the client copy.
interface VoiceActorEntry {
  name: string;
  characterCount: number;
  shows: string[];
  topCharacter: { slug: string; name: string; imagePath: string | null; btvaImage: string | null; fanScore: number } | null;
}

interface VoiceActorsResponse {
  voiceActors: VoiceActorEntry[];
  total: number;
  page: number;
  pageSize: number;
}

interface RosterCharacter {
  slug: string;
  name: string;
  imagePath: string | null;
  btvaImage: string | null;
  alignment: string;
  roleType: string | null;
  tier: string;
  franchise: string;
  fanScore: number;
  fanLabel: string | null;
  curated: boolean;
  hasImage: boolean;
  shows: { show: string; showName: string }[];
}

/** One of the VA's best vault-linked episodes — the client copy of the
 *  route's VoiceActorEpisode (the API owns the shape, kept out of lib/types). */
interface VoiceActorEpisode {
  id: string;
  show: string;
  showName: string;
  season: number;
  episode: number;
  title: string;
  rating: number;
  votes: number;
  charNames: string[];
}

interface VoiceActorRosterResponse {
  name: string;
  count: number;
  characters: RosterCharacter[];
  voiceTwins: string | null;
  topEpisodes: VoiceActorEpisode[];
}

const PAGE_SIZE = 60;

/** chip label — the vault's short names (BTAS, TNBA…) wherever the full show
 *  name is a known title; anything else renders as-is */
function shortShow(name: string): string {
  for (const m of Object.values(SHOW_META)) if (m.name === name) return m.short;
  return name;
}

/** "2.1k" — the Stories row's vote format; under 1k the raw count reads
 *  cleaner than "0.3k" */
function formatVotes(v: number): string {
  return v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v);
}

/** Fill a roster row out to the CharacterSummary shape the vault's card
 *  renders (and the casting desk's addToCast consumes). Profile-only fields
 *  default to empty — the card never reads them, and opening the character
 *  fetches the full record anyway. */
function toCardCharacter(r: RosterCharacter): CharacterSummary {
  return {
    id: r.slug,
    slug: r.slug,
    name: r.name,
    aliases: [],
    franchise: r.franchise as CharacterSummary['franchise'],
    tier: r.tier as CharacterSummary['tier'],
    roleClass: 'named',
    alignment: r.alignment as CharacterSummary['alignment'],
    roleType: r.roleType,
    backstory: null,
    // the card only reads show/showName; section is shape-filling
    shows: r.shows.map(s => ({ show: s.show, showName: s.showName, section: 'main' as const })),
    incarnations: 0,
    imagePath: r.imagePath,
    hasImage: r.hasImage,
    btvaImage: r.btvaImage,
    gallery: [],
    showCount: r.shows.length,
    curated: r.curated,
    fanScore: r.fanScore,
    fanLabel: r.fanLabel,
    voiceCast: null,
    fanData: null,
  };
}

/** One VA card — their calling-card character's portrait with the actor's
 *  name on the plate, credit count + show chips in the meta strip. */
function VoiceActorCard({ entry, onOpen }: { entry: VoiceActorEntry; onOpen: () => void }) {
  const [imgBroken, setImgBroken] = useState(false);
  const top = entry.topCharacter;
  // image chain over the TOP CHARACTER's portrait: local file → BTVA hotlink
  const imgSrc = imgBroken || !top ? null : (top.imagePath || top.btvaImage || null);
  const topName = top ? top.name.split(' / ')[0] : '';

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`Open ${entry.name}'s voice roster, ${entry.characterCount} ${entry.characterCount === 1 ? 'character' : 'characters'}`}
      onClick={onOpen}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}
      className={cn(
        'group relative flex cursor-pointer flex-col overflow-hidden rounded-xl border border-zinc-800/80 bg-zinc-900/60',
        'transition-[border-color,box-shadow] duration-150 hover:border-amber-500/50 hover:shadow-xs',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60'
      )}
    >
      {/* calling-card portrait — the character this voice is known for */}
      <div className="relative aspect-[3/4] w-full overflow-hidden bg-zinc-950">
        {imgSrc ? (
          <img
            src={imgSrc}
            alt=""
            loading="lazy"
            className="h-full w-full object-cover object-top"
            onError={() => setImgBroken(true)}
          />
        ) : (
          <Monogram name={top?.name || entry.name} />
        )}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-zinc-950/90 via-transparent to-transparent" />
        {/* mic badge — the card browses voices, not faces; the portrait is
            the actor's most famous mask */}
        <span className="absolute left-2 top-2 z-10 flex h-8 w-8 items-center justify-center rounded-full border border-amber-400/40 bg-zinc-950/70 text-amber-300 backdrop-blur-sm">
          <Mic className="h-3.5 w-3.5" aria-hidden />
        </span>
        <div className="absolute inset-x-0 bottom-0 p-2.5">
          <h3 className="truncate text-[13px] font-semibold leading-tight text-zinc-50 group-hover:text-amber-200">
            {entry.name}
          </h3>
          {topName && (
            <p className="mt-0.5 truncate text-[10.5px] leading-tight text-zinc-400">
              the voice of {topName}
            </p>
          )}
        </div>
      </div>
      {/* meta strip — credit count + the shows this voice worked on */}
      <div className="flex flex-wrap items-center gap-1 border-t border-zinc-800/60 px-2.5 py-1.5">
        <span className="rounded-sm border border-amber-500/30 bg-amber-500/15 px-1.5 py-px text-[9px] font-semibold uppercase tracking-wider text-amber-300">
          {entry.characterCount} {entry.characterCount === 1 ? 'character' : 'characters'}
        </span>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
          {entry.shows.slice(0, 2).map(s => (
            <span key={s} className="max-w-[92px] truncate rounded-sm bg-zinc-800/80 px-1.5 py-px text-[9px] font-medium text-zinc-400" title={s}>
              {shortShow(s)}
            </span>
          ))}
          {entry.shows.length > 2 && (
            <span className="text-[9px] font-medium text-zinc-500">+{entry.shows.length - 2}</span>
          )}
        </div>
      </div>
    </div>
  );
}

export function VoiceCast() {
  // ---- VA index (browse grid) ----
  const [entries, setEntries] = useState<VoiceActorEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [localQuery, setLocalQuery] = useState('');
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  // request-sequence guard — a slow earlier page must never clobber a newer
  // query's list (same pattern as the store's fetch actions)
  const listSeq = useRef(0);
  // in-flight mirror of loading/loadingMore — state lands a render later, and
  // two queued intersection callbacks must never double-fetch the same page
  const busyRef = useRef(false);

  const fetchPage = useCallback(async (p: number, append: boolean) => {
    const seq = ++listSeq.current;
    busyRef.current = true;
    if (append) setLoadingMore(true);
    else { setLoading(true); setError(null); }
    try {
      const params = new URLSearchParams({ page: String(p), pageSize: String(PAGE_SIZE) });
      const q = query.trim().toLowerCase();
      if (q) params.set('q', q);
      const res = await fetch(`/api/voice-actors?${params.toString()}`);
      if (!res.ok) throw new Error(`voice actors request failed (${res.status})`);
      const data: VoiceActorsResponse = await res.json();
      if (seq !== listSeq.current) return; // a newer query owns the list now
      setEntries(prev => (append ? [...prev, ...data.voiceActors] : data.voiceActors));
      setTotal(data.total);
      setPage(data.page);
      setError(null);
    } catch {
      if (seq !== listSeq.current) return;
      setError('The voice department could not be reached. The request failed or was interrupted.');
    } finally {
      if (seq === listSeq.current) { busyRef.current = false; setLoading(false); setLoadingMore(false); }
    }
  }, [query]);

  // debounce the search box into the committed query — the fetch effect below
  // is driven by the commit, not the keystroke (no fetch per character typed)
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => setQuery(localQuery), 320);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [localQuery]);

  // a Brain va: node arrives with the actor's name — seed the search and
  // commit it immediately (skip the debounce) so the view lands filtered on
  // the person the graph just showed; the focus is consumed exactly once
  const voiceFocus = useLibrary(s => s.voiceFocus);
  const setVoiceFocus = useLibrary(s => s.setVoiceFocus);
  useEffect(() => {
    if (!voiceFocus) return;
    setLocalQuery(voiceFocus);
    setQuery(voiceFocus);
    setVoiceFocus(null);
  }, [voiceFocus, setVoiceFocus]);

  // (re)fetch page 1 whenever the committed query changes (mount included)
  useEffect(() => { fetchPage(1, false); }, [fetchPage]);

  // "/" jumps to the VA search — the header's global shortcut only reaches
  // the characters box (unmounted in this view), so the view owns one too
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || t?.isContentEditable) return;
      if (document.querySelector('[role="dialog"], [data-state="open"]')) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const hasMore = entries.length < total;

  // infinite scroll — a sentinel div just past the last row loads the next
  // page when it enters the viewport (the Load more button stays as the
  // keyboard/fallback path); busyRef guards against queued intersections
  const sentinelRef = useInfiniteScroll(
    () => fetchPage(page + 1, true),
    hasMore && !loading && !loadingMore,
  );

  // ---- roster dialog (one VA's characters) ----
  const [rosterVa, setRosterVa] = useState<string | null>(null);
  const [roster, setRoster] = useState<VoiceActorRosterResponse | null>(null);
  const [rosterLoading, setRosterLoading] = useState(false);
  const [rosterError, setRosterError] = useState<string | null>(null);
  const rosterSeq = useRef(0);
  // served rosters are kept — reopening a VA is instant and re-clicking
  // during a slow fetch can't show a stale roster under a new name
  const rosterCache = useRef(new Map<string, VoiceActorRosterResponse>());

  const openRoster = useCallback((name: string) => {
    const cached = rosterCache.current.get(name);
    if (cached) {
      setRosterVa(name);
      setRoster(cached);
      setRosterError(null);
      setRosterLoading(false);
      return;
    }
    const seq = ++rosterSeq.current;
    setRosterVa(name);
    setRoster(null);
    setRosterError(null);
    setRosterLoading(true);
    fetch(`/api/voice-actors?va=${encodeURIComponent(name)}`)
      .then(async res => {
        if (!res.ok) throw new Error(`roster request failed (${res.status})`);
        return res.json() as Promise<VoiceActorRosterResponse>;
      })
      .then(data => {
        if (seq !== rosterSeq.current) return;
        rosterCache.current.set(name, data);
        setRoster(data);
        setRosterLoading(false);
      })
      .catch(() => {
        if (seq !== rosterSeq.current) return;
        setRosterError('This voice roster could not be reached. The request failed or was interrupted.');
        setRosterLoading(false);
      });
  }, []);

  const closeRoster = () => { setRosterVa(null); setRoster(null); setRosterError(null); setRosterLoading(false); };

  return (
    <div className="flex flex-col gap-4">
      {/* intro */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-serif text-xl font-bold text-zinc-100">
            <Mic className="h-5 w-5 text-amber-400" aria-hidden /> Voice Cast
          </h2>
          <p className="mt-1 max-w-2xl text-[12.5px] leading-relaxed text-zinc-400">
            The vault&apos;s voice department — {total > 0 ? `${total.toLocaleString()} actors` : 'hundreds of actors'} voiced this
            multiverse. Cast a voice, then meet its characters; one actor, two roles is the classic
            double-role trick hiding in plain sight.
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
            placeholder="Search voice actors…  ( / )"
            aria-label="Search voice actors"
            className="h-9 border-zinc-800 bg-zinc-900/70 pl-9 text-[13px] text-zinc-200 placeholder:text-zinc-500 focus-visible:border-amber-500/50 focus-visible:ring-amber-500/30"
          />
        </div>
        <span className="ml-auto text-[11px] tabular-nums text-zinc-500" role="status">
          {loading ? 'Searching…' : `${total.toLocaleString()} ${total === 1 ? 'voice actor' : 'voice actors'}`}
        </span>
      </div>

      {/* grid */}
      {loading && entries.length === 0 ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5" aria-busy="true">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="animate-pulse overflow-hidden rounded-xl border border-zinc-800/60 bg-zinc-900/40">
              <div className="aspect-[3/4] bg-zinc-800/40" />
              <div className="h-9 bg-zinc-800/20" />
            </div>
          ))}
        </div>
      ) : error && entries.length === 0 ? (
        <FetchError
          title="The voice department didn't load"
          message={error}
          onRetry={() => fetchPage(1, false)}
        />
      ) : entries.length === 0 ? (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 px-6 py-12 text-center">
          <SearchX className="mx-auto h-6 w-6 text-zinc-600" aria-hidden />
          <p className="mt-2 text-sm text-zinc-400">No voice actors match “{query}”.</p>
          <p className="mt-1 text-xs text-zinc-600">Try a surname, e.g. “Conroy”, “Hale”, “Burton”.</p>
        </div>
      ) : (
        <div className={cn('grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5', loading && 'opacity-60 transition-opacity')}>
          {entries.map(va => (
            <VoiceActorCard key={va.name} entry={va} onOpen={() => openRoster(va.name)} />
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
              onClick={() => fetchPage(page + 1, true)}
              className="h-9 border-zinc-700 bg-zinc-900/60 text-zinc-300 hover:border-amber-500/50 hover:text-amber-300"
            >
              <Users className="mr-1.5 h-3.5 w-3.5" aria-hidden />
              Load more ({(total - entries.length).toLocaleString()} remaining)
            </Button>
          )}
        </div>
      )}
      {!hasMore && total > PAGE_SIZE && (
        <p className="text-center text-xs text-zinc-600">
          You have heard the whole department. {total.toLocaleString()} voice actors shown
        </p>
      )}

      {/* roster dialog — one VA's characters, as standard vault cards */}
      <Dialog open={!!rosterVa} onOpenChange={o => { if (!o) closeRoster(); }}>
        <DialogContent className="max-h-[92vh] gap-0 overflow-y-auto border-zinc-800 bg-zinc-950 p-0 text-zinc-200 sm:max-w-5xl">
          <VisuallyHidden>
            <DialogTitle>Voice roster: {rosterVa}</DialogTitle>
          </VisuallyHidden>
          <DialogDescription asChild>
            <div className="sr-only">
              The characters {rosterVa} voiced in the vault, ranked by fan rating.
            </div>
          </DialogDescription>

          {rosterLoading ? (
            <div className="flex items-center gap-2.5 p-8 text-sm text-zinc-500" role="status">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Pulling the roster…
            </div>
          ) : rosterError ? (
            <div className="p-5 sm:p-6">
              <FetchError
                title="This roster didn't load"
                message={rosterError}
                onRetry={() => { if (rosterVa) openRoster(rosterVa); }}
              />
            </div>
          ) : roster ? (
            <div className="flex flex-col gap-4 p-5 sm:p-6">
              {/* header */}
              <div>
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <span className="flex items-center gap-1.5 rounded-sm border border-amber-500/30 bg-amber-500/10 px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-amber-300">
                    <Mic className="h-2.5 w-2.5" aria-hidden /> Voice Department
                  </span>
                  <span className="rounded-sm border border-zinc-700 px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-zinc-400">
                    {roster.count} {roster.count === 1 ? 'character' : 'characters'}
                  </span>
                </div>
                <h3 className="font-serif text-2xl font-bold leading-tight text-zinc-50">{roster.name}</h3>
                {/* voice-twins hint — one actor, two roles: the double-role trick */}
                {roster.voiceTwins && (
                  <p className="mt-2 flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/[0.07] px-3 py-2 text-[12px] leading-snug text-amber-200/90">
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden />
                    {roster.voiceTwins}
                  </p>
                )}
              </div>

              {/* roster grid — the vault's own cards, so every character opens,
                  previews and pins exactly like the main library */}
              {roster.characters.length > 0 ? (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                  {roster.characters.map(c => (
                    <CharacterCard key={c.slug} character={toCardCharacter(c)} />
                  ))}
                </div>
              ) : (
                <p className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4 text-[13px] text-zinc-400">
                  No vault characters carry this credit yet.
                </p>
              )}

              {/* best episodes — this roster's characters joined to the rated
                  archive; every row deep-links into Stories with the episode
                  expanded (the same (show, id) contract filmography rows use) */}
              <section aria-label={`Best episodes featuring ${roster.name}'s characters`} className="flex flex-col gap-2">
                <h4 className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                  <Clapperboard className="h-3 w-3 shrink-0 text-amber-400" aria-hidden />
                  Best Episodes
                </h4>
                {roster.topEpisodes.length > 0 ? (
                  <ul className="flex flex-col gap-1.5">
                    {roster.topEpisodes.map(ep => (
                      <li key={ep.id}>
                        <button
                          type="button"
                          onClick={() => {
                            // the store's jump clears ITS dialogs; this roster
                            // dialog is local state, so close it here or it
                            // would sit on top of the Stories view
                            closeRoster();
                            useLibrary.getState().openStoryEpisode(ep.show, ep.id);
                          }}
                          aria-label={`Open ${ep.title}, ${ep.showName} season ${ep.season} episode ${ep.episode}, rated ${ep.rating.toFixed(1)} on IMDb, in Stories`}
                          className="group flex w-full items-center gap-x-3 gap-y-1 rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-left transition-colors hover:border-amber-500/40 hover:bg-zinc-900/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60"
                        >
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="flex min-w-0 items-center gap-2">
                              <span className="truncate text-[13px] font-semibold text-zinc-100 group-hover:text-amber-200">
                                {ep.title}
                              </span>
                              <span className="shrink-0 rounded-sm border border-zinc-700 bg-zinc-900/80 px-1 py-px text-[9px] font-bold tabular-nums tracking-wide text-zinc-400">
                                S{ep.season}E{ep.episode}
                              </span>
                            </span>
                            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="text-[10.5px] text-zinc-500">{ep.showName}</span>
                              {ep.charNames.map(n => (
                                <span
                                  key={n}
                                  className="rounded-sm border border-zinc-700/70 bg-zinc-800/50 px-1.5 py-px text-[9.5px] font-medium text-zinc-400"
                                >
                                  as {n}
                                </span>
                              ))}
                            </span>
                          </span>
                          <span className="flex shrink-0 flex-col items-end gap-0.5">
                            <span className={cn(
                              'flex items-center gap-1 text-[12px] font-bold tabular-nums',
                              ep.rating >= 8.5 ? 'text-amber-300' : 'text-zinc-500'
                            )}>
                              <Star className="h-3 w-3 fill-current" aria-hidden />
                              {ep.rating.toFixed(1)}
                            </span>
                            <span className="text-[10px] tabular-nums text-zinc-500">
                              {formatVotes(ep.votes)} votes
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4 text-[12.5px] text-zinc-500">
                    No linked episodes yet — this cast is credited outside the vault&apos;s linked episodes.
                  </p>
                )}
              </section>
              <p className="text-[11px] text-zinc-500">
                Credits from Behind the Voice Actors, ranked by the vault&apos;s researched fan rating.
              </p>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
