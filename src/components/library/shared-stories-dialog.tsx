'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Dialog, DialogContent, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { VisuallyHidden } from '@radix-ui/react-visually-hidden';
import { Clapperboard, Film, Star } from 'lucide-react';
import { useLibrary } from '@/store/library';
import { cn } from '@/lib/utils';
import { SHOW_META } from '@/lib/types';
import { FetchError } from './fetch-error';
import type { SharedStoriesResponse } from '@/app/api/shared-stories/route';

/** "September 5, 1992 (Part 1), September 12, 1992 (Part 2)" → "Sep 5, 1992"
 *  for dense row meta — the premiere date of a multi-part block (same read
 *  the dossier's filmography rows make). */
function shortAirDate(d: string): string {
  const m = d.match(/[A-Z][a-z]+ \d{1,2}, \d{4}/);
  if (!m) return d;
  return m[0].replace(/([A-Z][a-z]+) (\d{1,2}, \d{4})/, (_x, mo, rest) => `${mo.slice(0, 3)} ${rest}`);
}

/** Display name for pair headers — codename leads, civilian identity drops. */
const shortName = (n: string) => n.split(' / ')[0].trim();
/** "Focus: {first name}" badge label — "Alfred Pennyworth" → "Alfred". */
const firstName = (n: string) => shortName(n).split(' ')[0];

/**
 * Shared-stories drill-down — the reader behind the Scene Partners count.
 * The strip says "122 shared stories"; this dialog lists the actual episodes
 * and feature films the pair carries together, in air order, with the focus
 * credits flagged. Rows jump straight into the Stories view (episode
 * expanded); the footer offers the partner's dossier as the next hop.
 */
export function SharedStoriesDialog({ open, onOpenChange, a, b }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  a: { slug: string; name: string };
  b: { slug: string; name: string };
}) {
  const [data, setData] = useState<SharedStoriesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  // stale-response guards (pair swaps while open, rapid retries)
  const reqSeq = useRef(0);
  // the pair this dialog already carries — reopening the same pair keeps the
  // loaded list; only a new pair (or a retry after failure) refetches
  const fetchedPair = useRef('');

  const pairKey = `${a.slug}::${b.slug}`;

  useEffect(() => {
    if (!open) return;
    if (fetchedPair.current === pairKey) return;
    const seq = ++reqSeq.current;
    setLoading(true);
    setFailed(false);
    setData(null);
    (async () => {
      try {
        const res = await fetch(`/api/shared-stories?a=${encodeURIComponent(a.slug)}&b=${encodeURIComponent(b.slug)}`);
        const d = await res.json();
        if (seq !== reqSeq.current) return;
        if (!res.ok) throw new Error('shared stories request failed');
        setData(d as SharedStoriesResponse);
        fetchedPair.current = pairKey;
      } catch {
        if (seq === reqSeq.current) setFailed(true);
      } finally {
        if (seq === reqSeq.current) setLoading(false);
      }
    })();
  }, [open, pairKey, a.slug, b.slug, retryToken]);

  const openEpisode = (show: string, epId: string) => {
    useLibrary.getState().openStoryEpisode(show, epId);
    onOpenChange(false);
  };

  const openPartnerDossier = () => {
    useLibrary.getState().openCharacterPage(b.slug);
    onOpenChange(false);
  };

  const total = (data?.episodes.length ?? 0) + (data?.films.length ?? 0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] grid-cols-[minmax(0,1fr)] gap-0 overflow-y-auto border-zinc-800 bg-zinc-950 p-0 text-zinc-200 w-[calc(100vw-2rem)] sm:max-w-md">
        <VisuallyHidden>
          <DialogTitle>Shared stories: {shortName(a.name)} and {shortName(b.name)}</DialogTitle>
        </VisuallyHidden>
        <DialogDescription asChild>
          <div className="sr-only">
            Every recorded episode and film {shortName(a.name)} shares with {shortName(b.name)}.
          </div>
        </DialogDescription>

        {/* header — the pair, and the size of their shared shelf */}
        <div className="border-b border-zinc-800/70 px-5 py-4">
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-amber-500/90">
            <Clapperboard className="h-3.5 w-3.5" aria-hidden /> Shared stories
          </div>
          <h2 className="mt-1 truncate font-serif text-lg font-bold leading-tight text-zinc-100">
            {shortName(a.name)} × {shortName(b.name)}
          </h2>
          {data && (
            <p className="mt-0.5 text-[11px] text-zinc-500">
              {data.episodes.length} shared {data.episodes.length === 1 ? 'episode' : 'episodes'}
              {data.films.length > 0
                ? ` · ${data.films.length} ${data.films.length === 1 ? 'film' : 'films'}`
                : ''}
            </p>
          )}
        </div>

        <div className="px-5 py-4">
          {loading && (
            <div className="animate-pulse space-y-1.5 p-0.5" aria-busy="true" aria-label="Pulling the shared stories">
              {[0, 1, 2, 3, 4, 5].map(i => (
                <div key={i} className="h-9 rounded-lg bg-zinc-800/40" />
              ))}
            </div>
          )}

          {!loading && failed && (
            <FetchError
              title="The shared stories didn't load"
              message="The pair's shelf could not be reached. The request failed or was interrupted."
              onRetry={() => setRetryToken(t => t + 1)}
            />
          )}

          {!loading && !failed && data && total === 0 && (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 px-6 py-8 text-center text-[12.5px] italic leading-relaxed text-zinc-500">
              They never shared the screen in the recorded archive.
            </div>
          )}

          {!loading && !failed && data && total > 0 && (
            <>
              {data.episodes.length > 0 && (
                <div className="scrollbar-thin max-h-96 space-y-1 overflow-y-auto p-0.5">
                  {data.episodes.map(e => (
                    <button
                      key={e.id}
                      type="button"
                      onClick={() => openEpisode(e.show, e.id)}
                      aria-label={`Open ${e.title} in Stories`}
                      className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-zinc-800 bg-zinc-900/40 px-2.5 py-1.5 text-left transition-colors hover:border-amber-500/30 hover:bg-amber-500/[0.05]"
                    >
                      {/* wrap-aware at every width: on phones the title owns
                          the full first line and the meta badges wrap below;
                          on desktop the row stays single-line while the meta
                          fits, and only when rare double-Focus meta outgrows
                          the row does the trailing air date wrap to a second
                          line — the row grows taller instead of wider, never
                          wider than the list */}
                      <span className="min-w-0 w-full truncate text-[12.5px] font-semibold text-zinc-200 sm:w-auto sm:flex-1">
                        {e.title}
                      </span>
                      {e.focusA && (
                        <span className="shrink-0 rounded-sm border border-amber-500/30 bg-amber-500/10 px-1.5 py-px text-[9px] font-bold tracking-wider text-amber-300">
                          Focus: {firstName(a.name)}
                        </span>
                      )}
                      {e.focusB && (
                        <span className="shrink-0 rounded-sm border border-amber-500/30 bg-amber-500/10 px-1.5 py-px text-[9px] font-bold tracking-wider text-amber-300">
                          Focus: {firstName(b.name)}
                        </span>
                      )}
                      <span className={cn(
                        'flex shrink-0 items-center gap-0.5 text-[10px] font-bold tabular-nums',
                        e.rating >= 8.5 ? 'text-amber-300' : 'text-zinc-500'
                      )}>
                        <Star className="h-3 w-3" aria-hidden />{e.rating.toFixed(1)}
                      </span>
                      <span className="shrink-0 rounded-md border border-zinc-700 bg-zinc-900/80 px-1.5 py-0.5 text-[10px] font-bold tabular-nums tracking-wide text-zinc-400">
                        {SHOW_META[e.show]?.short || e.showName} · S{e.season}E{e.episode}
                      </span>
                      {e.airDate && (
                        <span className="shrink-0 text-[10px] text-zinc-600">{shortAirDate(e.airDate)}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}

              {data.films.length > 0 && (
                <div className={cn(data.episodes.length > 0 && 'mt-3')}>
                  <p className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.15em] text-zinc-500">Films</p>
                  <div className="space-y-1">
                    {data.films.map(f => (
                      <button
                        key={f.id}
                        type="button"
                        // the film branch of the Stories focus effect expands
                        // film-<id> and scrolls to the cast sheet
                        onClick={() => openEpisode('all', `film-${f.id}`)}
                        aria-label={`Open ${f.title} in Stories`}
                        className="flex w-full min-w-0 items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/40 px-2.5 py-1.5 text-left transition-colors hover:border-amber-500/30 hover:bg-amber-500/[0.05]"
                      >
                        <Film className="h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden />
                        <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-zinc-200">
                          {f.title}
                        </span>
                        <span className="shrink-0 text-[10px] font-bold tabular-nums text-zinc-500">{f.year}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {/* footer — the natural next hop from this dossier */}
          <div className="mt-4 flex justify-center">
            <button
              type="button"
              onClick={openPartnerDossier}
              aria-label={`Open ${b.name}'s dossier`}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3.5 py-1.5 text-[11.5px] font-semibold text-zinc-300 transition-colors hover:border-amber-500/40 hover:text-amber-300"
            >
              Open {shortName(b.name)}&apos;s dossier
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
