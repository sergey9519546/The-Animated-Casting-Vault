'use client';

import { useEffect, useState } from 'react';
import {
  Dialog, DialogContent, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { VisuallyHidden } from '@radix-ui/react-visually-hidden';
import { BookOpen } from 'lucide-react';
import { useLibrary } from '@/store/library';
import { FetchError } from './fetch-error';
import { BrainPanel } from './brain-panel';
import type { EpisodesResponse, ShowBible, FilmBible } from '@/lib/types';

/** One fact-sheet cell — skipped entirely when the field is empty. */
function Fact({ label, value }: { label: string; value: string | number | null | undefined }) {
  if (value === null || value === undefined || value === '' || value === 0) return null;
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2">
      <p className="text-[9.5px] font-bold uppercase tracking-[0.14em] text-zinc-600">{label}</p>
      <p className="mt-0.5 truncate text-[12px] font-medium text-zinc-200" title={String(value)}>{value}</p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-[10px] font-bold uppercase tracking-[0.16em] text-amber-500/80">{title}</h3>
      {children}
    </section>
  );
}

/**
 * The story-bible dialog — the researched series bible for one show
 * (bibleShow = show key) or one feature film (bibleShow = "film:<id>"),
 * opened from the Stories view's Bible buttons. Pulls the shared /api/stories
 * archive (server-cached) and lifts the matching bible out of it; a missing
 * bible renders the honest empty state, never a blank dialog.
 */
export function StoryBibleDialog() {
  const bibleShow = useLibrary(s => s.bibleShow);
  const openBible = useLibrary(s => s.openBible);

  const [archive, setArchive] = useState<EpisodesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    if (!bibleShow) {
      setArchive(null);
      setFailed(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setFailed(false);
    (async () => {
      try {
        const res = await fetch('/api/stories');
        if (!alive) return;
        if (!res.ok) throw new Error('stories archive request failed');
        const d = await res.json();
        if (!alive) return;
        setArchive(d as EpisodesResponse);
      } catch {
        if (alive) { setFailed(true); setArchive(null); }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [bibleShow, retryToken]);

  const isFilm = !!bibleShow && bibleShow.startsWith('film:');
  const rollup = !isFilm ? archive?.shows.find(s => s.key === bibleShow) : undefined;
  const film = isFilm ? archive?.films.find(f => `film:${f.id}` === bibleShow) : undefined;
  const showBible: ShowBible | null = rollup?.bible ?? null;
  const filmBible: FilmBible | null = film?.bible ?? null;
  const title = isFilm ? film?.title : rollup?.name;

  return (
    <Dialog open={!!bibleShow} onOpenChange={o => { if (!o) openBible(null); }}>
      <DialogContent className="max-h-[85vh] gap-0 overflow-y-auto border-zinc-800 bg-zinc-950 p-0 text-zinc-200 sm:max-w-lg md:max-w-2xl">
        <VisuallyHidden>
          <DialogTitle>Story bible</DialogTitle>
        </VisuallyHidden>
        <DialogDescription asChild>
          <div className="sr-only">The researched series bible for this title.</div>
        </DialogDescription>

        {/* header */}
        <div className="border-b border-zinc-800/70 px-5 py-4">
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-amber-500/90">
            <BookOpen className="h-3.5 w-3.5" aria-hidden /> Story bible
          </div>
          <h2 className="mt-1 font-serif text-lg font-semibold text-zinc-100">{title || '…'}</h2>
        </div>

        <div className="space-y-5 px-5 py-4">
          {loading && (
            <div className="animate-pulse space-y-3" aria-busy="true" aria-label="Loading the story bible">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {[0, 1, 2, 3, 4, 5].map(i => <div key={i} className="h-14 rounded-lg bg-zinc-800/40" />)}
              </div>
              <div className="h-24 rounded-lg bg-zinc-800/30" />
            </div>
          )}

          {!loading && failed && (
            <FetchError
              title="The story bible didn't load"
              message="The archive request failed or was interrupted."
              onRetry={() => setRetryToken(t => t + 1)}
            />
          )}

          {!loading && !failed && !showBible && !filmBible && (
            <div className="rounded-lg border border-dashed border-zinc-800 p-5 text-center">
              <p className="text-[12.5px] text-zinc-400">No researched bible yet for this title.</p>
              <p className="mt-1 text-[11px] leading-relaxed text-zinc-600">
                The bibles are hand-maintained research documents (premise, world, tone, themes, season arcs); this one hasn&rsquo;t been written up.
              </p>
            </div>
          )}

          {!loading && !failed && showBible && (
            <>
              {showBible.tagline && (
                <p className="border-l-2 border-amber-500/50 pl-3 font-serif text-[13.5px] italic text-zinc-300">{showBible.tagline}</p>
              )}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <Fact label="Franchise" value={showBible.franchise} />
                <Fact label="Years" value={showBible.years} />
                <Fact label="Aired" value={showBible.aired} />
                <Fact label="Network" value={showBible.network} />
                <Fact label="Studio" value={showBible.studio} />
                <Fact label="Creators" value={showBible.creators} />
                <Fact label="Format" value={showBible.format} />
                <Fact label="Episodes" value={showBible.episodes} />
                <Fact label="Seasons" value={showBible.seasons} />
              </div>
              {showBible.premise && (
                <Section title="Premise">
                  <p className="text-[12.5px] leading-relaxed text-zinc-300">{showBible.premise}</p>
                </Section>
              )}
              {showBible.world && (
                <Section title="World">
                  <p className="text-[12.5px] leading-relaxed text-zinc-300">{showBible.world}</p>
                </Section>
              )}
              {showBible.tone && (
                <Section title="Tone">
                  <p className="text-[12.5px] leading-relaxed text-zinc-300">{showBible.tone}</p>
                </Section>
              )}
              {showBible.themes.length > 0 && (
                <Section title="Themes">
                  <div className="flex flex-wrap gap-1.5">
                    {showBible.themes.map(t => (
                      <span key={t} className="rounded-full border border-zinc-800 bg-zinc-900/60 px-2.5 py-1 text-[10.5px] font-medium text-zinc-400">{t}</span>
                    ))}
                  </div>
                </Section>
              )}
              {showBible.ensemble && (
                <Section title="Ensemble">
                  <p className="text-[12.5px] leading-relaxed text-zinc-300">{showBible.ensemble}</p>
                </Section>
              )}
              {showBible.seasonArcs.length > 0 && (
                <Section title="Season arcs">
                  <ul className="space-y-1.5">
                    {showBible.seasonArcs.map(a => (
                      <li key={a.label} className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">{a.label}</p>
                        <p className="mt-0.5 text-[12px] leading-relaxed text-zinc-300">{a.arc}</p>
                      </li>
                    ))}
                  </ul>
                </Section>
              )}
              {showBible.continuity && (
                <Section title="Continuity">
                  <p className="text-[12.5px] leading-relaxed text-zinc-300">{showBible.continuity}</p>
                </Section>
              )}
              {showBible.legacy && (
                <Section title="Legacy">
                  <p className="text-[12.5px] leading-relaxed text-zinc-300">{showBible.legacy}</p>
                </Section>
              )}
            </>
          )}

          {!loading && !failed && filmBible && film && (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <Fact label="Year" value={film.year} />
                <Fact label="Format" value={film.format} />
                <Fact label="Franchise" value={film.franchise} />
                <Fact label="Directors" value={filmBible.directors} />
                <Fact label="Writers" value={filmBible.writers} />
                <Fact label="Music" value={filmBible.music} />
                <Fact label="Runtime" value={filmBible.runtime} />
                <Fact label="Released" value={filmBible.released} />
              </div>
              {film.logline && (
                <p className="border-l-2 border-amber-500/50 pl-3 font-serif text-[13.5px] italic text-zinc-300">{film.logline}</p>
              )}
              {filmBible.world && (
                <Section title="World">
                  <p className="text-[12.5px] leading-relaxed text-zinc-300">{filmBible.world}</p>
                </Section>
              )}
              {filmBible.tone && (
                <Section title="Tone">
                  <p className="text-[12.5px] leading-relaxed text-zinc-300">{filmBible.tone}</p>
                </Section>
              )}
              {filmBible.themes.length > 0 && (
                <Section title="Themes">
                  <div className="flex flex-wrap gap-1.5">
                    {filmBible.themes.map(t => (
                      <span key={t} className="rounded-full border border-zinc-800 bg-zinc-900/60 px-2.5 py-1 text-[10.5px] font-medium text-zinc-400">{t}</span>
                    ))}
                  </div>
                </Section>
              )}
              {filmBible.ensemble && (
                <Section title="Ensemble">
                  <p className="text-[12.5px] leading-relaxed text-zinc-300">{filmBible.ensemble}</p>
                </Section>
              )}
              {filmBible.acts.length > 0 && (
                <Section title="Acts">
                  <ul className="space-y-1.5">
                    {filmBible.acts.map(a => (
                      <li key={a.label} className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">{a.label}</p>
                        <p className="mt-0.5 text-[12px] leading-relaxed text-zinc-300">{a.arc}</p>
                      </li>
                    ))}
                  </ul>
                </Section>
              )}
              {filmBible.continuity && (
                <Section title="Continuity">
                  <p className="text-[12.5px] leading-relaxed text-zinc-300">{filmBible.continuity}</p>
                </Section>
              )}
              {filmBible.legacy && (
                <Section title="Legacy">
                  <p className="text-[12.5px] leading-relaxed text-zinc-300">{filmBible.legacy}</p>
                </Section>
              )}
            </>
          )}

          {/* The Brain — this show's node in the vault knowledge graph:
              cast, tropes played and episodes hosted, every chip opening
              the other side's page. Films live in the vault as one-pager
              notes, not graph nodes, so the panel is show-only. */}
          {!loading && !failed && !isFilm && bibleShow && (
            <div className="pt-1">
              <BrainPanel nodeId={`show:${bibleShow}`} hideKinds={['appears', 'hosts']} />
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
