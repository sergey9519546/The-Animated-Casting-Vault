'use client';

import { useEffect, useState } from 'react';
import {
  Dialog, DialogContent, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { VisuallyHidden } from '@radix-ui/react-visually-hidden';
import {
  BookOpen, BookMarked, ChevronDown, ChevronUp,
  Users, Tv, Film, Link2, Layers, Quote, FileText,
} from 'lucide-react';
import { useLibrary } from '@/store/library';
import { Monogram } from './monogram';
import { FetchError } from './fetch-error';
import { BrainPanel } from './brain-panel';
import { cn } from '@/lib/utils';
import type { TropeDetailResponse } from '@/lib/types';

/** Portrait chain used by every roster tile: local file → BTVA hotlink →
 *  monogram. A broken img must never leave an empty dark box. */
function CarrierPortrait({ imagePath, btvaImage, name, franchise }: { imagePath: string | null; btvaImage: string | null; name: string; franchise: string }) {
  const [broken, setBroken] = useState(false);
  const [fbBroken, setFbBroken] = useState(false);
  const src = !imagePath || broken ? (btvaImage && !fbBroken ? btvaImage : null) : imagePath;
  if (!src) return <Monogram name={name} franchise={franchise} />;
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      onError={() => (imagePath && !broken ? setBroken(true) : setFbBroken(true))}
      className="h-full w-full object-cover object-top"
    />
  );
}

/** The description's max-height clamp: collapsed to keep the codex dialog
 *  scannable, one click opens the full write-up in place. */
const DESC_CLAMP = 'max-h-[9.5rem] overflow-hidden';

/**
 * The Trope Codex entry dialog — one trope, fully in-app. Opened from codex
 * cards, character Trope-DNA chips, episode recap chips, fan-ledger rows and
 * ?t= deep links. Serves the whole research contract from /api/tropes/[key]:
 * laconic line, linkified definition (every trope mention opens its own
 * entry), vault carriers, the series it lives in, the episodes that play it,
 * and the tropes it keeps company with. Fully closed-loop — every definition
 * lives in the vault's own index and browsing never leaves the app.
 */
export function TropeDialog() {
  const tropeKey = useLibrary(s => s.tropeKey);
  const tropeTitle = useLibrary(s => s.tropeTitle);
  const openTrope = useLibrary(s => s.openTrope);
  const openCharacterPage = useLibrary(s => s.openCharacterPage);
  const openBible = useLibrary(s => s.openBible);
  const openStoryEpisode = useLibrary(s => s.openStoryEpisode);
  const setView = useLibrary(s => s.setView);

  const [data, setData] = useState<TropeDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [descOpen, setDescOpen] = useState(false);
  const [researchOpen, setResearchOpen] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    if (!tropeKey) {
      setData(null);
      setFailed(false);
      setNotFound(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setFailed(false);
    setNotFound(false);
    setDescOpen(false);
    setResearchOpen(false);
    (async () => {
      try {
        // [key] accepts the codex key OR a raw title — findTrope's loose
        // ladder (exact title, deaccented, normalized) resolves chips whose
        // dictionary entry was keyed differently
        const res = await fetch(`/api/tropes/${encodeURIComponent(tropeKey)}`);
        if (!alive) return;
        if (res.status === 404) {
          if (alive) { setNotFound(true); setData(null); }
          return;
        }
        if (!res.ok) throw new Error('trope request failed');
        const d: TropeDetailResponse = await res.json();
        if (!alive) return;
        setData(d);
      } catch {
        if (alive) { setFailed(true); setData(null); }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [tropeKey, retryToken]);

  const trope = data?.trope ?? null;
  const displayTitle = trope?.title || tropeTitle || tropeKey || '';
  const characters = data?.characters ?? [];
  const characterCount = data?.characterCount ?? characters.length;
  const stories = data?.stories ?? [];
  const episodes = data?.episodes ?? [];
  const episodeCount = data?.episodeCount ?? 0;
  const related = trope?.related ?? [];
  const segments = trope?.descSegments ?? null;
  const description = trope?.description ?? null;

  // research corpus — rendered as an expandable block so a long write-up
  // doesn't bury the vault connections below it
  const researchBits = [
    trope?.memberships, trope?.mediaScope, trope?.narrativeFn,
    trope?.researchNote, trope?.fullText,
  ].filter(Boolean) as string[];
  const works = trope?.works ?? [];
  const altSource = trope?.altSource;

  return (
    <Dialog open={!!tropeKey} onOpenChange={o => { if (!o) openTrope(null); }}>
      <DialogContent className="max-h-[85vh] gap-0 overflow-y-auto border-zinc-800 bg-zinc-950 p-0 text-zinc-200 sm:max-w-lg md:max-w-xl">
        <VisuallyHidden>
          <DialogTitle>Trope entry</DialogTitle>
        </VisuallyHidden>
        <DialogDescription asChild>
          <div className="sr-only">The codex entry for this trope, the vault characters that carry it, and the stories that play it.</div>
        </DialogDescription>

        {/* header */}
        <div className="border-b border-zinc-800/70 px-5 py-4">
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-amber-500/90">
            <BookOpen className="h-3.5 w-3.5" aria-hidden /> Trope Codex
          </div>
          <h2 className="mt-1 font-serif text-lg font-semibold leading-snug text-zinc-100">{displayTitle}</h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {trope?.category && (
              <span className="inline-block rounded-full border border-zinc-800 bg-zinc-900/60 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                {trope.category}
              </span>
            )}
            {trope && (trope.charUsage != null || trope.epUsage != null) ? (
              <span className="inline-flex items-center gap-1 text-[10.5px] tabular-nums text-zinc-500">
                <Users className="h-3 w-3 text-amber-500/70" aria-hidden />
                <span className="font-semibold text-zinc-300">{trope.charUsage ?? 0}</span> carrier{(trope.charUsage ?? 0) === 1 ? '' : 's'}
                <span className="mx-0.5 text-zinc-700">·</span>
                <Tv className="h-3 w-3 text-amber-500/70" aria-hidden />
                <span className="font-semibold text-zinc-300">{trope.epUsage ?? 0}</span> episode{(trope.epUsage ?? 0) === 1 ? '' : 's'}
              </span>
            ) : trope && (
              <span className="text-[10.5px] tabular-nums text-zinc-500">
                <span className="font-semibold text-zinc-300">{trope.usage}</span> use{trope.usage === 1 ? '' : 's'} across the vault
              </span>
            )}
          </div>
        </div>

        <div className="px-5 py-4">
          {loading && (
            <div className="animate-pulse space-y-3" aria-busy="true" aria-label="Loading the trope entry">
              <div className="h-16 rounded-lg bg-zinc-800/50" />
              <div className="h-24 rounded-lg bg-zinc-800/40" />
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

          {!loading && !failed && notFound && (
            <div className="space-y-3 rounded-lg border border-dashed border-zinc-800 p-4 text-center">
              <BookOpen className="mx-auto h-6 w-6 text-zinc-600" aria-hidden />
              <p className="text-[12.5px] text-zinc-400">
                No codex entry for <span className="font-semibold text-zinc-200">{displayTitle}</span> yet.
              </p>
              <p className="text-[11px] leading-relaxed text-zinc-600">
                The pipeline keeps merging new dictionary write-ups — this entry will gain its definition shortly.
              </p>
              <button
                type="button"
                onClick={() => {
                  openTrope(null);
                  setView('tropes');
                }}
                className="mx-auto flex h-9 items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 text-[12px] font-semibold text-amber-300 transition-colors hover:border-amber-400/60 hover:bg-amber-500/20"
              >
                <BookMarked className="h-3.5 w-3.5" aria-hidden /> Search the Trope Codex
              </button>
            </div>
          )}

          {!loading && !failed && trope && (
            <div className="space-y-4">
              {/* laconic — the one-line definition */}
              {trope.laconic && (
                <blockquote className="rounded-lg border-l-2 border-amber-500/60 bg-amber-500/[0.05] px-4 py-3 font-serif text-[13.5px] italic leading-relaxed text-zinc-200">
                  {trope.laconic}
                </blockquote>
              )}

              {/* definition — every trope mention is an in-codex link */}
              {(description || segments) && (
                <div>
                  <h3 className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">Definition</h3>
                  <div className={cn('relative space-y-2.5 text-[12.5px] leading-relaxed text-zinc-300', !descOpen && DESC_CLAMP)}>
                    {segments ? (
                      <p>
                        {segments.map((seg, i) => seg.tropeKey ? (
                          <button
                            key={i}
                            type="button"
                            onClick={() => openTrope(seg.tropeKey!, seg.text)}
                            className="font-medium text-violet-300 underline decoration-violet-400/40 underline-offset-2 transition-colors hover:text-violet-200 hover:decoration-violet-300"
                          >
                            {seg.text}
                          </button>
                        ) : (
                          <span key={i}>{seg.text}</span>
                        ))}
                      </p>
                    ) : (
                      <p>{description}</p>
                    )}
                  </div>
                  {description && description.length > 320 && (
                    <button
                      type="button"
                      onClick={() => setDescOpen(v => !v)}
                      aria-expanded={descOpen}
                      className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-amber-500/90 transition-colors hover:text-amber-300"
                    >
                      {descOpen ? <>Show less <ChevronUp className="h-3 w-3" aria-hidden /></> : <>Read the full write-up <ChevronDown className="h-3 w-3" aria-hidden /></>}
                    </button>
                  )}
                </div>
              )}

              {/* Trope Atlas research corpus */}
              {(researchBits.length > 0 || works.length > 0 || altSource) && (
                <div className="rounded-lg border border-zinc-800 bg-zinc-900/40">
                  <button
                    type="button"
                    onClick={() => setResearchOpen(v => !v)}
                    aria-expanded={researchOpen}
                    className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left"
                  >
                    <Layers className="h-3.5 w-3.5 text-violet-400" aria-hidden />
                    <span className="flex-1 text-[11px] font-bold uppercase tracking-[0.14em] text-zinc-400">Atlas research</span>
                    {researchOpen ? <ChevronUp className="h-3.5 w-3.5 text-zinc-500" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5 text-zinc-500" aria-hidden />}
                  </button>
                  {researchOpen && (
                    <div className="space-y-3 border-t border-zinc-800/70 px-3.5 py-3">
                      {trope?.memberships && (
                        <p className="text-[11.5px] leading-relaxed text-zinc-400">
                          <span className="font-semibold text-zinc-300">Index memberships: </span>{trope.memberships}
                        </p>
                      )}
                      {trope?.mediaScope && (
                        <p className="text-[11.5px] leading-relaxed text-zinc-400">
                          <span className="font-semibold text-zinc-300">Media scope: </span>{trope.mediaScope}
                        </p>
                      )}
                      {trope?.narrativeFn && (
                        <p className="rounded-lg border border-violet-500/20 bg-violet-500/[0.06] px-3 py-2 text-[12px] leading-relaxed text-zinc-200">
                          <span className="font-semibold text-violet-300">Narrative function — </span>{trope.narrativeFn}
                        </p>
                      )}
                      {trope?.researchNote && (
                        <p className="text-[11.5px] leading-relaxed text-zinc-500">
                          <FileText className="mr-1 inline h-3 w-3" aria-hidden />{trope.researchNote}
                        </p>
                      )}
                      {works.length > 0 && (
                        <div>
                          <h4 className="mb-1 text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">Plays in the wild</h4>
                          <div className="flex flex-wrap gap-1.5">
                            {works.map((w, i) => (
                              <span key={i} className="rounded-full border border-zinc-700 bg-zinc-800/60 px-2 py-0.5 text-[10.5px] text-zinc-300">
                                {w[0]}{w[1] ? <span className="text-zinc-600"> · {w[1]}</span> : null}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                      {altSource?.t && (
                        <p className="border-l border-zinc-700 pl-2.5 text-[11.5px] italic leading-relaxed text-zinc-500">
                          “{altSource.t}”{altSource.s ? <span className="not-italic text-zinc-600"> — {altSource.s}</span> : null}
                        </p>
                      )}
                      {trope?.fullText && trope.fullText.length > 200 && (
                        <details className="text-[11.5px] text-zinc-500">
                          <summary className="cursor-pointer select-none font-semibold text-zinc-400">Full captured text</summary>
                          <p className="mt-1.5 max-h-52 overflow-y-auto whitespace-pre-wrap leading-relaxed">{trope.fullText}</p>
                        </details>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* carriers — the vault characters carrying this trope */}
              {characters.length > 0 && (
                <div>
                  <h3 className="mb-2 text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">
                    Carried by
                    {characterCount > characters.length && (
                      <span className="ml-1.5 font-normal normal-case tracking-normal text-zinc-600">+{characterCount - characters.length} more in the vault</span>
                    )}
                  </h3>
                  <ul className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                    {characters.map(c => (
                      <li key={c.slug}>
                        <button
                          type="button"
                          onClick={() => openCharacterPage(c.slug)}
                          aria-label={`Open the dossier for ${c.name}`}
                          className="flex w-full items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/40 p-1.5 text-left transition-colors hover:border-amber-500/40 hover:bg-amber-500/10"
                        >
                          <span className="h-9 w-9 shrink-0 overflow-hidden rounded-md bg-zinc-800">
                            <CarrierPortrait imagePath={c.imagePath} btvaImage={c.btvaImage} name={c.name} franchise={c.franchise} />
                          </span>
                          <span className="min-w-0 truncate text-[11.5px] font-medium text-zinc-300">{c.name}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* stories — the series where the trope lives */}
              {stories.length > 0 && (
                <div>
                  <h3 className="mb-2 text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">Lives in</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {stories.slice(0, 8).map(s => (
                      <button
                        key={s.show}
                        type="button"
                        onClick={() => { openTrope(null); openBible(s.show); }}
                        aria-label={`Open the ${s.showName} story bible`}
                        className="inline-flex items-center gap-1.5 rounded-full border border-zinc-700 bg-zinc-900/60 px-2.5 py-1 text-[11px] text-zinc-300 transition-colors hover:border-amber-500/50 hover:bg-amber-500/10 hover:text-amber-200"
                      >
                        <Tv className="h-3 w-3 text-amber-500/70" aria-hidden />
                        {s.short || s.showName}
                        <span className="tabular-nums text-zinc-500">×{s.count}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* episodes — the recaps that play it */}
              {episodes.length > 0 && (
                <div>
                  <h3 className="mb-2 text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">
                    Played in
                    {episodeCount > episodes.length && (
                      <span className="ml-1.5 font-normal normal-case tracking-normal text-zinc-600">+{episodeCount - episodes.length} more episodes</span>
                    )}
                  </h3>
                  <ul className="max-h-64 space-y-1 overflow-y-auto pr-1">
                    {episodes.map(ep => (
                      <li key={ep.id}>
                        <button
                          type="button"
                          onClick={() => openStoryEpisode(ep.show, ep.id)}
                          aria-label={`Open the episode ${ep.title} in the Stories view`}
                          className="flex w-full items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/40 px-2.5 py-1.5 text-left transition-colors hover:border-amber-500/40 hover:bg-amber-500/10"
                        >
                          <Film className="h-3.5 w-3.5 shrink-0 text-amber-500/70" aria-hidden />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[11.5px] font-medium text-zinc-300">{ep.title}</span>
                            <span className="block truncate text-[10px] text-zinc-500">
                              {ep.short || ep.showName} · S{ep.season}E{ep.episode}
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* companions — tropes that share carriers and episodes */}
              {related.length > 0 && (
                <div>
                  <h3 className="mb-2 text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">Often plays with</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {related.map(r => (
                      <button
                        key={r.key}
                        type="button"
                        onClick={() => openTrope(r.key, r.title)}
                        aria-label={`${r.title}, open its trope entry — shared by ${r.count} carriers and episodes`}
                        className="inline-flex items-center gap-1.5 rounded-full border border-violet-500/25 bg-violet-500/[0.07] px-2.5 py-1 text-[11px] text-violet-300/90 transition-colors hover:border-violet-400/50 hover:bg-violet-500/15 hover:text-violet-200"
                      >
                        <Link2 className="h-3 w-3 text-violet-400/70" aria-hidden />
                        {r.title}
                        <span className="tabular-nums text-zinc-500">×{r.count}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* atlas typed relations */}
              {trope?.atlasRels && trope.atlasRels.length > 0 && (
                <div>
                  <h3 className="mb-2 text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">Connected tropes</h3>
                  <ul className="space-y-1">
                    {trope.atlasRels.slice(0, 8).map((r, i) => (
                      <li key={i}>
                        <button
                          type="button"
                          onClick={() => openTrope(r.title, r.title)}
                          className="flex w-full items-baseline gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-zinc-900/60"
                        >
                          <span className="shrink-0 rounded border border-zinc-700 bg-zinc-800/60 px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-zinc-400">{r.type}</span>
                          <span className="min-w-0 flex-1 truncate text-[11.5px] text-zinc-300 hover:text-violet-200">{r.title}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* dead-end state — dictionary entry exists but nothing in the vault carries it yet */}
              {characters.length === 0 && stories.length === 0 && episodes.length === 0 && (
                <p className="rounded-lg border border-dashed border-zinc-800 px-3.5 py-3 text-[11.5px] italic text-zinc-500">
                  No vault character carries this pattern yet — it lives in the dictionary as story-engine vocabulary.
                </p>
              )}

              {/* The Brain — this trope's node in the vault knowledge graph:
                  carried-by, companion tropes, plays-in and tagged-episodes
                  wires, each chip opening the other side's page */}
              {tropeKey && (
                <div className="mt-4">
                  <BrainPanel nodeId={`trope:${tropeKey}`} hideKinds={['carries', 'pairs', 'plays', 'tagged']} />
                </div>
              )}
            </div>
          )}
        </div>

        {/* source citation — plain text: the codex entry is fully in-app and
         *  browsing never leaves the vault */}
        {trope?.url && (
          <div className="border-t border-zinc-800/70 px-5 py-2.5">
            <span className="inline-flex items-center gap-1 text-[10px] text-zinc-600">
              <Quote className="h-3 w-3" aria-hidden /> Codex entry adapted from TV Tropes — definitions merged into the vault's own index
            </span>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
