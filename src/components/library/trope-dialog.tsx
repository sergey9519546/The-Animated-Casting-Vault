'use client';

import { useEffect, useState } from 'react';
import {
  Dialog, DialogContent, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { VisuallyHidden } from '@radix-ui/react-visually-hidden';
import { BookOpen, ExternalLink } from 'lucide-react';
import { useLibrary } from '@/store/library';
import { Monogram } from './monogram';
import { FetchError } from './fetch-error';
import { cn } from '@/lib/utils';
import type { CharacterSummary } from '@/lib/types';

interface TropeDetail {
  key: string;
  title: string;
  laconic: string | null;
  usage: number;
  category: string | null;
}

/** Portrait chain used by every roster tile: local file → BTVA hotlink →
 *  monogram. A broken img must never leave an empty dark box. */
function CarrierPortrait({ c }: { c: CharacterSummary }) {
  const [broken, setBroken] = useState(false);
  const [fbBroken, setFbBroken] = useState(false);
  const src = !c.imagePath || broken
    ? (c.btvaImage && !fbBroken ? c.btvaImage : null)
    : c.imagePath;
  if (!src) return <Monogram name={c.name} franchise={c.franchise} />;
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      onError={() => (c.imagePath && !broken ? setBroken(true) : setFbBroken(true))}
      className="h-full w-full object-cover object-top"
    />
  );
}

/**
 * The trope entry dialog — the codex's read-out panel, opened from codex
 * cards, character Trope-DNA chips, fan-ledger rows and ?t= deep links.
 * Self-fetches the dictionary entry + its carriers; a key the dictionary
 * doesn't confirm still renders a not-found panel with the TV Tropes
 * link-out built from the raw key.
 */
export function TropeDialog() {
  const tropeKey = useLibrary(s => s.tropeKey);
  const tropeTitle = useLibrary(s => s.tropeTitle);
  const openTrope = useLibrary(s => s.openTrope);
  const openCharacterPage = useLibrary(s => s.openCharacterPage);

  const [detail, setDetail] = useState<TropeDetail | null>(null);
  const [carriers, setCarriers] = useState<CharacterSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    if (!tropeKey) {
      setDetail(null);
      setCarriers([]);
      setFailed(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setFailed(false);
    (async () => {
      try {
        const res = await fetch(`/api/tropes?key=${encodeURIComponent(tropeKey)}`);
        if (!alive) return;
        if (!res.ok) throw new Error('trope request failed');
        const d = await res.json();
        if (!alive) return;
        setDetail(d.trope ?? null);
        setCarriers(d.carriers || []);
      } catch {
        if (alive) { setFailed(true); setDetail(null); setCarriers([]); }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [tropeKey, retryToken]);

  const displayTitle = detail?.title || tropeTitle || tropeKey || '';
  const tvLink = tropeKey ? `https://tvtropes.org/pmwiki/pmwiki.php/Main/${tropeKey}` : null;

  return (
    <Dialog open={!!tropeKey} onOpenChange={o => { if (!o) openTrope(null); }}>
      <DialogContent className="max-h-[85vh] gap-0 overflow-y-auto border-zinc-800 bg-zinc-950 p-0 text-zinc-200 sm:max-w-lg md:max-w-xl">
        <VisuallyHidden>
          <DialogTitle>Trope entry</DialogTitle>
        </VisuallyHidden>
        <DialogDescription asChild>
          <div className="sr-only">The codex entry for this trope and the vault characters that carry it.</div>
        </DialogDescription>

        {/* header */}
        <div className="border-b border-zinc-800/70 px-5 py-4">
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-amber-500/90">
            <BookOpen className="h-3.5 w-3.5" aria-hidden /> Trope Codex
          </div>
          <h2 className="mt-1 font-serif text-lg font-semibold leading-snug text-zinc-100">{displayTitle}</h2>
          {detail?.category && (
            <span className="mt-1.5 inline-block rounded-full border border-zinc-800 bg-zinc-900/60 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              {detail.category}
            </span>
          )}
        </div>

        <div className="px-5 py-4">
          {loading && (
            <div className="animate-pulse space-y-3" aria-busy="true" aria-label="Loading the trope entry">
              <div className="h-16 rounded-lg bg-zinc-800/50" />
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {[0, 1, 2, 3, 4, 5].map(i => <div key={i} className="h-12 rounded-lg bg-zinc-800/40" />)}
              </div>
            </div>
          )}

          {!loading && failed && (
            <FetchError
              title="The trope entry didn't load"
              message="The codex request failed or was interrupted."
              onRetry={() => setRetryToken(t => t + 1)}
            />
          )}

          {!loading && !failed && detail && (
            <div className="space-y-4">
              {detail.laconic && (
                <blockquote className="rounded-lg border-l-2 border-amber-500/60 bg-amber-500/[0.05] px-4 py-3 font-serif text-[13.5px] italic leading-relaxed text-zinc-200">
                  {detail.laconic}
                </blockquote>
              )}
              <p className="text-[11.5px] text-zinc-500">
                Carried by <span className="font-semibold tabular-nums text-zinc-300">{detail.usage}</span> vault character{detail.usage === 1 ? '' : 's'}
              </p>

              {carriers.length > 0 && (
                <div>
                  <h3 className="mb-2 text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">Top carriers</h3>
                  <ul className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                    {carriers.map(c => (
                      <li key={c.slug}>
                        <button
                          type="button"
                          onClick={() => { openTrope(null); openCharacterPage(c.slug); }}
                          aria-label={`Open the dossier for ${c.name}`}
                          className="flex w-full items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/40 p-1.5 text-left transition-colors hover:border-amber-500/40 hover:bg-amber-500/10"
                        >
                          <span className="h-9 w-9 shrink-0 overflow-hidden rounded-md bg-zinc-800">
                            <CarrierPortrait c={c} />
                          </span>
                          <span className="min-w-0 truncate text-[11.5px] font-medium text-zinc-300">{c.name}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {!loading && !failed && !detail && (
            <div className="space-y-3 rounded-lg border border-dashed border-zinc-800 p-4 text-center">
              <p className="text-[12.5px] text-zinc-400">
                No codex entry for <span className="font-semibold text-zinc-200">{displayTitle}</span> yet.
              </p>
              <p className="text-[11px] leading-relaxed text-zinc-600">
                The trope appears on character pages, but the dictionary has no confirmed write-up — TV Tropes is the authority on the full definition.
              </p>
            </div>
          )}

          {tvLink && (
            <a
              href={tvLink}
              target="_blank"
              rel="noreferrer"
              className={cn('mt-4 flex h-9 items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 text-[12px] font-semibold text-zinc-300 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300')}
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden /> View on TV Tropes
            </a>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
