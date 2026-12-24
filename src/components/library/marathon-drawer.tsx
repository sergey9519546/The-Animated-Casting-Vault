'use client';

import { useMemo, useEffect, useState } from 'react';
import { Bookmark, BookmarkCheck, ExternalLink, Trash2, X, Star, Timer } from 'lucide-react';
import { useLibrary } from '@/store/library';
import { toast } from 'sonner';
import { SHOW_META } from '@/lib/types';
import { cn } from '@/lib/utils';

/** Right-side drawer for the marathon queue — the persisted watchlist of
 *  episodes pinned from the Stories browser. Mirrors the casting desk's
 *  drawer language (amber-on-zinc, pill buttons) so the two shelves read as
 *  siblings. The queue is ordered by add-time; "Sort by rating" reorders
 *  the VIEW only — pins keep their arrival order in storage. */

// ~21 min is the standard animated half-hour slot without ads
const MINUTES_PER_EP = 21;

function fmtRuntime(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function MarathonDrawer() {
  const watchlist = useLibrary(s => s.watchlist);
  const watchOpen = useLibrary(s => s.watchOpen);
  const setWatchOpen = useLibrary(s => s.setWatchOpen);
  const removeFromWatch = useLibrary(s => s.removeFromWatch);
  const clearWatch = useLibrary(s => s.clearWatch);
  const openStoryEpisode = useLibrary(s => s.openStoryEpisode);

  // Escape closes the shelf, same as every other overlay in the vault
  useEffect(() => {
    if (!watchOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setWatchOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [watchOpen, setWatchOpen]);

  const [sortedOn, setSortedOn] = useState(false);
  const entries = useMemo(() => {
    const list = [...watchlist];
    if (sortedOn) {
      list.sort((a, b) => (Number.isFinite(b.rating) ? b.rating : 0) - (Number.isFinite(a.rating) ? a.rating : 0));
    }
    return list;
  }, [watchlist, sortedOn]);

  const totalMinutes = watchlist.length * MINUTES_PER_EP;
  const avgRating = useMemo(() => {
    const rated = watchlist.filter(w => Number.isFinite(w.rating) && w.rating > 0);
    if (rated.length === 0) return null;
    return rated.reduce((a, w) => a + w.rating, 0) / rated.length;
  }, [watchlist]);

  return (
    <>
      {/* scrim — click closes */}
      <div
        className={cn(
          'fixed inset-0 z-40 bg-zinc-950/70 backdrop-blur-sm transition-opacity',
          watchOpen ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
        onClick={() => setWatchOpen(false)}
        aria-hidden
      />

      <aside
        role="dialog"
        aria-label="Marathon queue"
        className={cn(
          'fixed right-0 top-0 z-50 flex h-dvh w-full max-w-md flex-col border-l border-amber-500/25 bg-zinc-950 shadow-2xl transition-transform duration-300',
          watchOpen ? 'translate-x-0' : 'translate-x-full',
        )}
      >
        {/* header */}
        <div className="flex items-start justify-between gap-3 border-b border-zinc-800 px-5 py-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-bold text-amber-200">
              <Bookmark className="h-4 w-4 text-amber-400" aria-hidden />
              Marathon Queue
            </h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              {watchlist.length === 0
                ? 'Pin episodes from the Stories browser to build a watch session.'
                : `${watchlist.length} episode${watchlist.length === 1 ? '' : 's'} · about ${fmtRuntime(totalMinutes)}${avgRating !== null ? ` · avg ★ ${avgRating.toFixed(1)}` : ''}`}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {watchlist.length > 0 && (
              <button
                type="button"
                onClick={() => setSortedOn(v => !v)}
                className={cn(
                  'flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-semibold transition-colors',
                  sortedOn
                    ? 'border-amber-500/60 bg-amber-500/20 text-amber-200'
                    : 'border-zinc-700 text-zinc-400 hover:text-zinc-200',
                )}
                aria-pressed={sortedOn}
              >
                <Star className="h-3 w-3" aria-hidden /> By rating
              </button>
            )}
            <button
              type="button"
              onClick={() => setWatchOpen(false)}
              className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
              aria-label="Close marathon queue"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>

        {/* list */}
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {watchlist.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
              <BookmarkCheck className="h-10 w-10 text-zinc-700" aria-hidden />
              <p className="text-sm font-semibold text-zinc-300">Nothing queued yet</p>
              <p className="text-xs leading-relaxed text-zinc-500">
                Open the Stories view and tap the bookmark on any episode card — your
                queue survives reloads and container restarts.
              </p>
              <button
                type="button"
                onClick={() => {
                  setWatchOpen(false);
                  useLibrary.getState().setView('stories');
                }}
                className="mt-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-3.5 py-1.5 text-xs font-semibold text-amber-300 transition-colors hover:bg-amber-500/20"
              >
                Browse Stories
              </button>
            </div>
          ) : (
            <ol className="flex flex-col gap-2">
              {entries.map((w, i) => (
                <li
                  key={w.id}
                  className="group flex items-start gap-3 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2.5 transition-colors hover:border-amber-500/30"
                >
                  <span
                    className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-[11px] font-bold text-zinc-400"
                    aria-hidden
                  >
                    {i + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => {
                        setWatchOpen(false);
                        openStoryEpisode(w.show, w.id);
                      }}
                      className="block w-full truncate text-left text-sm font-semibold text-zinc-100 transition-colors hover:text-amber-200"
                    >
                      {w.title}
                    </button>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-zinc-500">
                      <span>{SHOW_META[w.show]?.name ?? w.show}</span>
                      <span aria-hidden>·</span>
                      <span>S{w.season}E{w.episode}</span>
                      {Number.isFinite(w.rating) && w.rating > 0 && (
                        <>
                          <span aria-hidden>·</span>
                          <span className="inline-flex items-center gap-0.5 text-amber-300/90">
                            <Star className="h-3 w-3 fill-amber-300/90" aria-hidden />
                            {w.rating.toFixed(1)}
                          </span>
                        </>
                      )}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5 opacity-70 transition-opacity group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={() => {
                        setWatchOpen(false);
                        openStoryEpisode(w.show, w.id);
                      }}
                      className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-amber-200"
                      aria-label={`Open “${w.title}” in Stories`}
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeFromWatch(w.id)}
                      className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-red-500/15 hover:text-red-300"
                      aria-label={`Remove “${w.title}” from the marathon queue`}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>

        {/* footer */}
        {watchlist.length > 0 && (
          <div className="flex items-center justify-between gap-3 border-t border-zinc-800 px-5 py-3">
            <p className="flex items-center gap-1.5 text-[11px] text-zinc-500">
              <Timer className="h-3.5 w-3.5" aria-hidden />
              Session runtime ≈ {fmtRuntime(totalMinutes)}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const ids = watchlist.map(w => w.id).join(',');
                  const url = `${window.location.origin}/?watch=${ids}`;
                  if (!navigator.clipboard?.writeText) {
                    toast.error('Clipboard is not available in this browser');
                    return;
                  }
                  navigator.clipboard.writeText(url).then(
                    () => toast.success('Marathon link copied — it opens this queue anywhere'),
                    () => toast.error('Could not copy the link')
                  );
                }}
                className="rounded-full border border-zinc-700 px-3 py-1 text-[11px] font-semibold text-zinc-300 transition-colors hover:border-amber-500/40 hover:text-amber-300"
              >
                Share queue
              </button>
              <button
                type="button"
                onClick={() => {
                  clearWatch();
                  setSortedOn(false);
                }}
                className="rounded-full border border-red-500/30 px-3 py-1 text-[11px] font-semibold text-red-300/90 transition-colors hover:bg-red-500/15"
              >
                Clear queue
              </button>
            </div>
          </div>
        )}
      </aside>
    </>
  );
}
