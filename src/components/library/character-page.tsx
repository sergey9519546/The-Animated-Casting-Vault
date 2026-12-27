'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, Plus, Check, Copy, Star, Sparkles, Swords, BookOpen,
  Feather, Clapperboard, Tv, Flame, Users2, Loader2, ChevronDown, Link2, Waypoints,
  FlaskConical, TrendingUp, TrendingDown, Scale,
} from 'lucide-react';
import { useLibrary } from '@/store/library';
import { useCharacterProfile } from '@/hooks/use-character-profile';
import { ChemistryCheck } from './chemistry-check';
import { SharedStoriesDialog } from './shared-stories-dialog';
import { SectionTitle, StoryEngine, BibleQueued, LookThumb, PartnerAvatar, buildProfileText } from './character-sections';
import { InCharacterChat } from './character-chat';
import { FetchError } from './fetch-error';
import { Monogram } from './monogram';
import { cn } from '@/lib/utils';
import { ALIGNMENT_META, TIER_META, SHOW_META, SECTION_META } from '@/lib/types';
import { toast } from 'sonner';

/** Episodes shown before the "show all" toggle — the page opens tidy and
 *  expands on demand (Alfred and friends clock in at 60+). */
const FILM_PREVIEW = 16;

/** "September 5, 1992 (Part 1), September 12, 1992 (Part 2)" → "Sep 5, 1992"
 *  for dense filmography row meta — the premiere date of a multi-part block. */
function shortAirDate(d: string): string {
  const m = d.match(/[A-Z][a-z]+ \d{1,2}, \d{4}/);
  if (!m) return d;
  return m[0].replace(/([A-Z][a-z]+) (\d{1,2}, \d{4})/, (_x, mo, rest) => `${mo.slice(0, 3)} ${rest}`);
}

/**
 * The full character page — the complete dossier. The short popup (grid card
 * click) is the preview; this page has everything: fan rating breakdown,
 * looks, powers, backstory, story engine, trope DNA, appearances, filmography,
 * scene partners, and casting types. Rendered in place of the library views
 * while `pageSlug` is set; reachable from the popup's "Open character page"
 * button or a shareable `?c=slug` deep link.
 */
export function CharacterPage() {
  const pageSlug = useLibrary(s => s.pageSlug);
  const closeCharacterPage = useLibrary(s => s.closeCharacterPage);
  const openCharacterPage = useLibrary(s => s.openCharacterPage);
  const openStoryCast = useLibrary(s => s.openStoryCast);
  const openStoryEpisode = useLibrary(s => s.openStoryEpisode);
  // the stories payload's film list — film ids double as show keys on
  // appearance rows (motp, rotj…), and those keys have no episode list
  const films = useLibrary(s => s.films);
  const storiesFetched = useLibrary(s => s.storiesFetched);
  const fetchStories = useLibrary(s => s.fetchStories);
  // film detection must not depend on a warm stories cache (a ?c= deep link
  // can land here before the Stories view ever fetches), but once the
  // archive IS in the store the films list is a solid bonus signal
  useEffect(() => {
    if (!storiesFetched) fetchStories();
  }, [storiesFetched, fetchStories]);
  const openTrope = useLibrary(s => s.openTrope);
  const setView = useLibrary(s => s.setView);
  const setConstellationStar = useLibrary(s => s.setConstellationStar);
  const addToCast = useLibrary(s => s.addToCast);
  const cast = useLibrary(s => s.cast);
  const stats = useLibrary(s => s.stats);

  const { profile, loading, failed, retry } = useCharacterProfile(pageSlug);
  const character = profile?.character ?? null;
  const filmography = profile?.filmography ?? [];
  const bestOf = (profile?.bestOf ?? []).filter(e => typeof e.rating === 'number');
  // their earliest aired episode — the on-record debut, now datable because
  // the archive carries original air dates (was undatable before the
  // 2026-12 Wikipedia enrichment)
  const debut = useMemo(() => {
    let best: { title: string; airDate: string } | null = null;
    let bestT = Infinity;
    for (const e of filmography) {
      const m = e.airDate?.match(/[A-Z][a-z]+ \d{1,2}, \d{4}/);
      if (!m) continue;
      const t = Date.parse(m[0]);
      if (Number.isFinite(t) && t < bestT) {
        bestT = t;
        best = { title: e.title, airDate: m[0] };
      }
    }
    return best;
  }, [filmography]);
  const scenePartners = profile?.scenePartners ?? [];
  const similar = profile?.similar ?? [];
  // typed canon-opposition edges from the vault relationship web — data the
  // detail API has always shipped but the page never rendered
  const relationshipWeb = profile?.relationshipWeb ?? [];
  // the character's Ledger block — avg/baseline readout from the same index
  // the boards rank (null when the archive has no linked episodes for them)
  const ledger = profile?.ledger ?? null;
  // the character's fan-ledger block — rank/percentile from the same
  // ordering the favorites boards rank by, so both numbers on this page are
  // board-verifiable (null when the fan pipeline hasn't scored them)
  const fan = profile?.fan ?? null;
  const tropeInfo = useMemo(
    () => Object.fromEntries((profile?.tropeInfo ?? []).map(t => [t.title, t])),
    [profile?.tropeInfo]
  );

  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const [lookIdx, setLookIdx] = useState(0); // 0 = signature portrait, n = gallery[n-1]
  const [allFilm, setAllFilm] = useState(false);
  // pair chemistry check dialog — exploratory readout against any other
  // vault character, opened from the dossier (not the desk's cast readout)
  const [chemOpen, setChemOpen] = useState(false);
  // shared-stories drill-down — the partner whose stories with this character
  // are on the slab; owned here like the chemistry check so it resets per slug
  const [sharedPair, setSharedPair] = useState<{ slug: string; name: string } | null>(null);
  const [sharedOpen, setSharedOpen] = useState(false);
  const openSharedStories = (partner: { slug: string; name: string }) => {
    setSharedPair(partner);
    setSharedOpen(true);
  };

  // every navigation is a fresh page (this component is keyed by slug in the
  // app shell, so lookIdx / film expansion / broken portraits reset for free)
  // — start at the top like a real page load. The grid depth to return to was
  // captured by openCharacterPage at click time (the dialog-close commit can
  // shift scroll before a mount effect gets a clean read); closing back into
  // the grid restores it — jumping to a story, trope, or another view from
  // here starts that view at the top instead.
  useEffect(() => {
    window.scrollTo({ top: 0 });
    return () => {
      const s = useLibrary.getState();
      if (!s.pageSlug && s.view === 'characters') {
        // apply twice — the first paint can trigger Chrome scroll anchoring
        // while the grid remounts, nudging the position; the rAF re-apply
        // wins the final say
        const y = s.returnScrollY;
        window.scrollTo({ top: y, behavior: 'instant' });
        requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'instant' }));
      }
    };
  }, []);

  // a real page deserves a real document title
  useEffect(() => {
    if (!character) return;
    const prev = document.title;
    document.title = `${character.name} · The Animated Casting Vault`;
    return () => { document.title = prev; };
  }, [character]);

  // measure the sticky site header so this page's own sticky bar and the
  // desktop portrait rail tuck under it exactly — the header height varies
  // by viewport (wrapped nav row + stats strip), so it's read, not guessed
  const rootRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const header = document.querySelector('header');
    const root = rootRef.current;
    if (!header || !root) return;
    const sync = () => {
      root.style.setProperty('--hdr-h', `${header.offsetHeight}px`);
      root.style.setProperty('--rail-top', `${header.offsetHeight + 64}px`);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(header);
    return () => ro.disconnect();
  }, []);

  if (!pageSlug) return null;

  const inCast = character ? cast.some(x => x.slug === character.slug) : false;
  const align = character ? (ALIGNMENT_META[character.alignment] || ALIGNMENT_META.unknown) : null;
  const tier = character
    ? (character.roleClass === 'extra' ? TIER_META.extra : TIER_META[character.tier] || TIER_META.guest)
    : null;
  // display name: codename leads, civilian identity goes to the aka line
  const nameParts = (character?.name || '').split(' / ');
  const primaryName = nameParts[0].trim();
  const akaList = character
    ? character.aliases.filter(a => a.toLowerCase() !== primaryName.toLowerCase())
    : [];
  const primarySrc = character?.imagePath || character?.btvaImage || null;
  const activeSrc = character
    ? (lookIdx === 0 ? primarySrc : character.gallery[lookIdx - 1]?.src || primarySrc)
    : null;
  // a portrait is "broken" only while the failed src is the one on screen —
  // switching looks or characters re-arms the image without a reset effect
  const imgBroken = activeSrc !== null && brokenSrc === activeSrc;
  const visibleFilm = allFilm ? filmography : filmography.slice(0, FILM_PREVIEW);
  const biblesWritten = stats?.withBibles ?? 0;

  const copyProfile = () => {
    if (!character) return;
    // navigator.clipboard is undefined on non-secure origins — guard so the
    // click handler can't throw synchronously
    if (!navigator.clipboard?.writeText) {
      toast.error('Clipboard is not available in this browser');
      return;
    }
    navigator.clipboard.writeText(buildProfileText(character, align?.label, tier?.label)).then(
      () => toast.success('Profile copied to clipboard'),
      () => toast.error('Could not copy')
    );
  };

  const pinToCast = () => {
    if (!character || inCast) return;
    addToCast(character);
    toast.success(`${character.name} pinned to your cast`);
  };

  const copyLink = () => {
    if (!character) return;
    if (!navigator.clipboard?.writeText) {
      toast.error('Clipboard is not available in this browser');
      return;
    }
    navigator.clipboard.writeText(`${window.location.origin}/?c=${character.slug}`).then(
      () => toast.success('Link copied — it opens this character\u2019s page'),
      () => toast.error('Could not copy')
    );
  };

  return (
    <main ref={rootRef} className="min-w-0 flex-1 animate-in fade-in duration-300">
      {/* sticky page bar — sits directly under the site header */}
      <div
        className="sticky top-[var(--hdr-h,0px)] z-30 border-b border-zinc-800/70 bg-zinc-950/90 backdrop-blur-md"
      >
        <div className="mx-auto flex h-12 max-w-[1200px] items-center gap-3 px-4 sm:px-6">
          <button
            type="button"
            onClick={closeCharacterPage}
            aria-label="Back to the vault"
            title="Back to the vault"
            className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-[12px] font-semibold text-zinc-400 transition-colors hover:text-amber-300"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> <span className="hidden sm:inline">Back to the vault</span>
          </button>
          <span className="min-w-0 flex-1 truncate text-center font-serif text-sm text-zinc-500">
            {character ? character.name : 'Loading character…'}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            {character && (
              <>
                <button
                  type="button"
                  onClick={pinToCast}
                  disabled={inCast}
                  aria-label={inCast ? 'In your cast' : 'Add to cast'}
                  className={cn(
                    'flex h-8 items-center gap-1.5 rounded-lg px-3 text-[11px] font-semibold transition-[color,background-color] duration-150',
                    inCast ? 'bg-amber-500/15 text-amber-300' : 'bg-amber-500 text-zinc-950 hover:bg-amber-400'
                  )}
                >
                  {inCast
                    ? <><Check className="h-3.5 w-3.5" aria-hidden /> <span className="hidden sm:inline">In your cast</span></>
                    : <><Plus className="h-3.5 w-3.5" aria-hidden /> <span className="hidden sm:inline">Add to cast</span></>}
                </button>
                <button
                  type="button"
                  onClick={copyProfile}
                  aria-label="Copy profile"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900/60 text-zinc-400 transition-colors hover:border-zinc-700 hover:text-amber-300"
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={copyLink}
                  aria-label="Copy link to this character page"
                  title="Copy link"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900/60 text-zinc-400 transition-colors hover:border-zinc-700 hover:text-amber-300"
                >
                  <Link2 className="h-3.5 w-3.5" aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={() => { setConstellationStar(character.slug); setView('constellation'); }}
                  aria-label="View this character's relationships in the Constellation"
                  title="View in Constellation — the relationship graph centered here"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900/60 text-zinc-400 transition-colors hover:border-amber-500/50 hover:text-amber-300"
                >
                  <Waypoints className="h-3.5 w-3.5" aria-hidden />
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="mx-auto w-full max-w-[1200px] px-4 pb-16 pt-6 sm:px-6">
        {failed && !character && (
          <div className="py-16">
            <FetchError
              title="This profile didn't load"
              message="The character page could not be reached. The request failed or was interrupted."
              onRetry={retry}
            />
          </div>
        )}

        {!character && !failed && (
          <div className="animate-pulse" aria-busy="true" aria-label="Loading character page">
            <div className="grid grid-cols-1 gap-7 lg:grid-cols-[340px_minmax(0,1fr)] lg:gap-10">
              <div className="mx-auto aspect-[3/4] w-full max-w-[280px] rounded-xl bg-zinc-900/60 lg:mx-0 lg:max-w-none" />
              <div className="space-y-3.5">
                <div className="mx-auto h-3.5 w-40 rounded bg-zinc-800/60 lg:mx-0" />
                <div className="mx-auto h-10 w-64 rounded bg-zinc-800/70 lg:mx-0" />
                <div className="mx-auto h-3.5 w-52 rounded bg-zinc-800/50 lg:mx-0" />
                <div className="mt-6 h-32 rounded-lg bg-zinc-900/50" />
                <div className="h-14 rounded-lg bg-zinc-900/40" />
              </div>
            </div>
          </div>
        )}

        {character && (
          <>
            {/* full profile in flight over the summary shell — the badge shows
                so a slow network never reads as a finished dossier */}
            {loading && (
              <div className="mb-4 flex justify-end" aria-hidden>
                <span className="flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/60 px-2.5 py-1 text-[10px] text-zinc-400">
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Loading full profile…
                </span>
              </div>
            )}

            {/* hero — sticky portrait rail on desktop, centered on mobile */}
            <div className="grid grid-cols-1 gap-7 lg:grid-cols-[340px_minmax(0,1fr)] lg:gap-10">
              <div className="flex flex-col items-center gap-3 self-start lg:sticky lg:top-[var(--rail-top,96px)] lg:items-stretch">
                {/* lg:max-h caps the portrait on short viewports so the whole
                    rail (portrait + look thumbs) fits between the sticky bars
                    and the fold; taller screens keep the full 3:4 crop */}
                <div className="relative aspect-[3/4] w-full max-w-[280px] overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 lg:max-h-[calc(100vh-var(--rail-top,96px)-170px)] lg:max-w-none">
                  {!imgBroken && activeSrc ? (
                    <img src={activeSrc} alt={character.name} className="h-full w-full object-cover object-top" onError={() => setBrokenSrc(activeSrc)} />
                  ) : (
                    <Monogram name={character.name} franchise={character.franchise} />
                  )}
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-zinc-950/50 via-transparent to-transparent" />
                </div>
                {character.gallery.length > 0 && (
                  <div className="w-full max-w-[280px] lg:max-w-none">
                    <div className="scrollbar-thin flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Portrait looks">
                      <LookThumb
                        active={lookIdx === 0}
                        onClick={() => { setLookIdx(0); setBrokenSrc(null); }}
                        src={primarySrc}
                        label="Signature"
                        name={character.name}
                      />
                      {character.gallery.map((g, i) => (
                        <LookThumb
                          key={`${g.src}-${g.show}`}
                          active={lookIdx === i + 1}
                          onClick={() => { setLookIdx(i + 1); setBrokenSrc(null); }}
                          src={g.src}
                          label={SHOW_META[g.show]?.short || (g.show === 'btva' ? 'Portrait' : g.showName)}
                          name={character.name}
                        />
                      ))}
                    </div>
                    <p className="mt-1.5 text-[10px] text-zinc-600">
                      {character.gallery.length + 1} distinct looks. Tap a look to view it.
                    </p>
                  </div>
                )}
              </div>

              {/* identity + rating + powers */}
              <div className="min-w-0 text-center lg:text-left">
                <div className="flex flex-wrap items-center justify-center gap-2 lg:justify-start">
                  <span className={cn('flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider', align?.color)}>
                    <span className={cn('h-2 w-2 rounded-full', align?.dot)} aria-hidden /> {align?.label}
                  </span>
                  <span className={cn('rounded-sm border px-1.5 py-px text-[9px] font-bold uppercase tracking-wider', tier?.badge)}>{tier?.label}</span>
                  {character.curated && (
                    <span className="flex items-center gap-1 rounded-sm border border-amber-400/30 bg-amber-500/10 px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-amber-300">
                      <Star className="h-2.5 w-2.5 fill-amber-300" aria-hidden /> Curated
                    </span>
                  )}
                  <span className="rounded-sm border border-zinc-700 px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-zinc-400">
                    {character.franchise}
                  </span>
                </div>
                {/* h2, not h1 — the site header owns the page's single h1; the
                    dossier hierarchy stays clean: h1 vault → h2 name → h3 sections */}
                <h2 className="mt-3 font-serif text-3xl font-bold leading-tight text-zinc-50 sm:text-4xl">{primaryName}</h2>
                {akaList.length > 0 && (
                  <p className="mt-1.5 text-sm text-zinc-500">aka {akaList.join(' · ')}</p>
                )}
                {character.roleType && (
                  <p className="mt-3 text-[15px] font-medium text-amber-300/90">{character.roleType}</p>
                )}
                {character.personality && (
                  <p className="mx-auto mt-3 max-w-xl text-[14px] italic leading-relaxed text-zinc-400 lg:mx-0">
                    “{character.personality}”
                  </p>
                )}

                {/* fan rating — researched 0-100 score with full breakdown */}
                {character.fanScore > 0 && (
                  <div className="mt-6 text-left">
                    <SectionTitle icon={<Flame className="h-3.5 w-3.5" />}>Fan Rating</SectionTitle>
                    <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4">
                      <div className="flex items-baseline gap-2.5">
                        <span className="font-serif text-4xl font-bold leading-none text-amber-300 tabular-nums">{character.fanScore}</span>
                        <span className="text-[11px] text-zinc-500">/ 100</span>
                        <span
                          className={cn(
                            'ml-1 rounded-sm border px-1.5 py-px text-[9px] font-bold uppercase tracking-wider',
                            character.fanLabel === 'Cult Favorite'
                              ? 'border-violet-400/40 bg-violet-500/15 text-violet-300'
                              : character.fanScore >= 78
                                ? 'border-amber-400/40 bg-amber-500/15 text-amber-300'
                                : 'border-zinc-600/60 bg-zinc-800/60 text-zinc-300'
                          )}
                        >
                          {character.fanLabel || 'Rated'}
                        </span>
                      </div>
                      {/* score bar */}
                      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-zinc-800" role="img" aria-label={`Fan rating ${character.fanScore} out of 100`}>
                        <div className="h-full rounded-full bg-amber-500" style={{ width: `${Math.min(100, character.fanScore)}%` }} />
                      </div>
                      {/* component bars */}
                      <div className="mt-3.5 grid grid-cols-2 gap-x-5 gap-y-2.5 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
                        {([
                          ['Episode quality', character.fanData?.parts?.episodes],
                          ['Fan buzz', character.fanData?.parts?.buzz],
                          ['Character depth', character.fanData?.parts?.depth],
                          ['Prominence', character.fanData?.parts?.prominence],
                        ] as const).map(([label, val]) => (
                          <div key={label}>
                            <div className="mb-1 flex items-baseline justify-between gap-2">
                              <span className="text-[10px] font-medium text-zinc-400">{label}</span>
                              <span className="text-[10px] font-bold text-zinc-300 tabular-nums">{val ?? 0}</span>
                            </div>
                            <div className="h-1 overflow-hidden rounded-full bg-zinc-800">
                              <div className="h-full rounded-full bg-amber-500/70" style={{ width: `${Math.min(100, val ?? 0)}%` }} />
                            </div>
                          </div>
                        ))}
                      </div>
                      {/* fan-love signals */}
                      {character.fanData?.signals && Object.keys(character.fanData.signals).length > 0 && (
                        <div className="mt-3.5 flex flex-wrap gap-1.5">
                          {Object.keys(character.fanData.signals).map(sig => {
                            const negative = sig.startsWith('neg_');
                            const pretty = sig.replace('neg_', '').replace(/([a-z])([A-Z])/g, '$1 $2');
                            return (
                              <span
                                key={sig}
                                title={negative ? 'Mixed/negative fandom signal' : 'Positive fandom signal (TVTropes YMMV)'}
                                className={cn(
                                  'rounded-full border px-2 py-0.5 text-[10px] font-medium',
                                  negative
                                    ? 'border-zinc-700 bg-zinc-800/50 text-zinc-500'
                                    : 'border-amber-500/25 bg-amber-500/10 text-amber-300/90'
                                )}
                              >
                                {pretty}
                              </span>
                            );
                          })}
                        </div>
                      )}
                      {/* why fans love them — the YMMV prose behind the signals */}
                      {character.fanData?.quotes && character.fanData.quotes.length > 0 && (
                        <figure className="mt-3.5 space-y-2.5">
                          {character.fanData.quotes.slice(0, 2).map((q, i) => (
                            <blockquote key={i} className="text-[11.5px] italic leading-relaxed text-zinc-400">
                              “{q.text}”
                              <figcaption className="mt-0.5 text-[9.5px] font-semibold uppercase tracking-wider not-italic text-amber-500/70">
                                {q.signal.replace(/([a-z])([A-Z])/g, '$1 $2')} · TVTropes fan voice
                              </figcaption>
                            </blockquote>
                          ))}
                        </figure>
                      )}
                      {/* episode anchor + citations */}
                      <p className="mt-3.5 text-[10.5px] leading-relaxed text-zinc-500">
                        {character.fanData?.ep?.n
                          ? <>Anchored by {character.fanData.ep.n} IMDb-tracked episodes · avg {character.fanData.ep.avg?.toFixed(1) ?? '—'}{character.fanData.ep.top ? <> · peak “{character.fanData.ep.topTitle}” ({character.fanData.ep.top.toFixed(1)})</> : null}</>
                          : <>Episode quality from series IMDb averages{character.fanData?.ep?.avg ? <> · {character.fanData.ep.avg.toFixed(1)}</> : null}</>}
                        {(character.fanData?.buzz?.articles ?? 0) > 0 && character.fanData?.buzz && (
                          <> · cited in {character.fanData.buzz.articles} fan ranking{character.fanData.buzz.articles === 1 ? '' : 's'}{character.fanData.buzz.top3 > 0 ? ` (${character.fanData.buzz.top3} podium finishes)` : ''}</>
                        )}
                      </p>
                      {/* rank + the canon cross-read — the two ledgers this
                          dossier scores a character through, referencing each
                          other: where the fans placed them, and whether the
                          episode-quality ledger agrees (same ±0.15 edge the
                          Brain's verdict judgments use) */}
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-zinc-800/70 pt-2.5">
                        <p className="text-[10.5px] leading-relaxed text-zinc-500">
                          {fan ? (
                            <>
                              Vault rank <span className="font-bold tabular-nums text-zinc-300">#{fan.rank}</span> of {fan.scored.toLocaleString('en-US')}
                              {fan.pct <= 25 && (
                                <> · <span className="font-semibold text-amber-400/90">top {fan.pct < 1 ? '<1' : fan.pct}%</span></>
                              )}
                              {typeof ledger?.delta === 'number' && (
                                <>
                                  {' '}— {Math.abs(ledger.delta) >= 0.15
                                    ? ledger.delta > 0
                                      ? <>canon agrees: their episodes run <span className="font-semibold text-emerald-300">+{ledger.delta.toFixed(2)}</span> above their shows&apos; base</>
                                      : <>canon disagrees: their episodes run <span className="font-semibold text-rose-300">{ledger.delta.toFixed(2)}</span> below their shows&apos; base</>
                                    : <>canon is neutral ({ledger.delta >= 0 ? '+' : ''}{ledger.delta.toFixed(2)} vs base)</>}
                                </>
                              )}
                            </>
                          ) : 'Not yet placed in the fan ledger.'}
                        </p>
                        <button
                          type="button"
                          onClick={() => setView('favorites')}
                          aria-label="Open The Favorites — the fan ledger's boards"
                          className="flex shrink-0 items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-600 transition-colors hover:text-amber-300"
                        >
                          <Flame className="h-3 w-3" aria-hidden /> The Favorites
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* powers & skills */}
                {character.powers.length > 0 && (
                  <div className="mt-6 text-left">
                    <SectionTitle icon={<Swords className="h-3.5 w-3.5" />}>Powers & Skills</SectionTitle>
                    <div className="flex flex-wrap gap-1.5">
                      {character.powers.map(p => (
                        <span key={p} className="rounded-full border border-zinc-700/80 bg-zinc-900/70 px-2.5 py-1 text-[11px] text-zinc-300">
                          {p}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

              {/* the full dossier — inside the grid's right column so the
                  sticky rail's containing block spans the whole page; placed
                  outside, the rail un-sticks after the hero row and leaves an
                  empty 380px gutter beside the entire dossier */}
              <div className="mt-10 space-y-9">
              {/* backstory */}
              <div>
                <SectionTitle icon={<BookOpen className="h-3.5 w-3.5" />}>Backstory</SectionTitle>
                <p className="text-[13.5px] leading-relaxed text-zinc-300">
                  {character.backstory || <span className="italic text-zinc-500">Backstory coming soon. This character is queued in the research pipeline.</span>}
                </p>
              </div>

              {/* pro description */}
              {character.proDescription && (
                <div>
                  <SectionTitle icon={<Feather className="h-3.5 w-3.5" />}>Why Cast Them</SectionTitle>
                  <p className="rounded-lg border border-amber-500/20 bg-amber-500/[0.06] p-4 text-[13.5px] leading-relaxed text-zinc-200">
                    {character.proDescription}
                  </p>
                </div>
              )}

              {/* story hooks */}
              {character.storyHooks.length > 0 && (
                <div>
                  <SectionTitle icon={<Sparkles className="h-3.5 w-3.5" />}>Story Hooks</SectionTitle>
                  <ol className="space-y-2.5">
                    {character.storyHooks.map((h, i) => (
                      <li key={i} className="flex gap-2.5 text-[13px] leading-relaxed text-zinc-300">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-amber-500/40 bg-amber-500/10 text-[10px] font-bold text-amber-300">
                          {i + 1}
                        </span>
                        {h}
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              {/* story engine — 26-field episode bible, or the honest queued state */}
              {character.narrative?.logline ? (
                <StoryEngine bible={character.narrative} />
              ) : (
                <BibleQueued written={biblesWritten} total={stats?.characters || 0} />
              )}

              {/* in-character chat — a live scene spoken from the bible's voice
                  print; only mounted when a completed bible exists so an
                  unfinished dossier never gets a generic chatbot */}
              {character.narrative?.logline && (
                <InCharacterChat
                  slug={character.slug}
                  name={character.name}
                  voice={character.narrative.theVoice || undefined}
                />
              )}

              {/* tropes — Trope Codex entries, fully on-site */}
              {character.tropes.length > 0 && (
                <div>
                  <SectionTitle icon={<Clapperboard className="h-3.5 w-3.5" />}>
                    Trope DNA
                    <span className="ml-1 font-normal text-zinc-600">({character.tropes.length})</span>
                  </SectionTitle>
                  <div className="flex flex-wrap gap-1.5">
                    {character.tropes.map(t => {
                      const info = tropeInfo[t];
                      return (
                        <button
                          key={t}
                          type="button"
                          aria-label={`${t}, open the full trope entry`}
                          onClick={() => {
                            // raw title fallback (not a locally mangled key):
                            // findTrope deaccents properly, and characters with
                            // 25+ tropes outrun tropeInfo's 24-entry slice
                            openTrope(info?.key || t, info?.title || t);
                          }}
                          className="rounded-full border border-violet-500/25 bg-violet-500/[0.07] px-2.5 py-1 text-[11px] text-violet-300/90 transition-colors hover:border-violet-400/50 hover:bg-violet-500/15 hover:text-violet-200"
                        >
                          {t}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={() => setView('tropes')}
                    className="mt-2.5 inline-block text-[10.5px] text-zinc-500 transition-colors hover:text-amber-300"
                  >
                    Browse every trope in the Trope Codex
                  </button>
                </div>
              )}

              {/* appearances — each row jumps to that story's cast */}
              {(character.shows.length > 0 || character.variants.length > 0) && (
                <div>
                  <SectionTitle icon={<Tv className="h-3.5 w-3.5" />}>Appearances</SectionTitle>
                  <div className="overflow-hidden rounded-lg border border-zinc-800">
                    {character.shows.map((s, i) => {
                      // film ids double as show keys (motp, rotj…) but carry no
                      // episode list — the TV button on those rows routes to the
                      // film's cast sheet instead of an empty episode grid.
                      // The profile itself marks film cast-sheet billing via
                      // section 'film' (the stats route counts films the same
                      // way); the store's films list is the bonus signal.
                      const isFilmKey = s.section === 'film' || films.some(f => f.id === s.show);
                      return (
                        <div
                          key={s.show}
                          className={cn(
                            'flex w-full items-center gap-1 px-3.5 py-2.5 text-xs',
                            i % 2 === 0 ? 'bg-zinc-900/50' : 'bg-zinc-900/25'
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => openStoryCast(s.show)}
                            aria-label={`Browse the cast of ${s.showName}`}
                            className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 rounded-sm py-0.5 text-left transition-colors hover:text-amber-300"
                          >
                            <span className="min-w-0 flex-1 font-semibold text-zinc-200">{s.showName}</span>
                            <span className={cn(
                              'rounded-sm border px-1.5 py-px text-[9px] font-bold uppercase tracking-wider',
                              (SECTION_META[s.section] || SECTION_META.guest).badge
                            )}>
                              {(SECTION_META[s.section] || SECTION_META.guest).label}
                            </span>
                            <ArrowRight className="h-3 w-3 shrink-0 text-zinc-600" aria-hidden />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              isFilmKey
                                // the film branch of the Stories focus effect
                                // expands film-<id> and scrolls to the sheet
                                ? openStoryEpisode('all', `film-${s.show}`)
                                : openStoryEpisode(s.show, '')
                            }
                            aria-label={`Open ${s.showName} ${isFilmKey ? 'cast sheet' : 'episodes'} in Stories`}
                            title={`${s.showName} ${isFilmKey ? 'cast sheet' : 'episodes'} in Stories`}
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-zinc-800 bg-zinc-900/60 text-zinc-500 transition-colors hover:border-emerald-500/40 hover:text-emerald-300"
                          >
                            <Tv className="h-3.5 w-3.5" aria-hidden />
                          </button>
                        </div>
                      );
                    })}
                    {character.shows.length === 0 && character.incarnations > 0 && (
                      <div className="px-3.5 py-2.5 text-xs text-zinc-400">
                        Listed in the {character.franchise === 'Marvel' ? 'Marvel' : 'DC'} franchise index. {character.incarnations} animated versions across titles.
                      </div>
                    )}
                    {character.variants.length > 0 && (
                      <div className="border-t border-zinc-800 px-3.5 py-2.5 text-[11px] leading-relaxed text-zinc-500">
                        <span className="font-semibold text-zinc-400">Alternate versions:</span>{' '}
                        {character.variants.map(v => `${v.name} (${SHOW_META[v.show]?.short || v.show})`).join(' · ')}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* canon opposition — the vault relationship web. Data the
                  detail API always shipped, now finally rendered: who this
                  character is typed against in canon, with the research note. */}
              {relationshipWeb.length > 0 && (
                <div>
                  <SectionTitle icon={<Swords className="h-3.5 w-3.5" />}>Canon opposition</SectionTitle>
                  <div className="flex flex-wrap gap-1.5">
                    {relationshipWeb.map(r => {
                      const a = ALIGNMENT_META[r.alignment] || ALIGNMENT_META.unknown;
                      return (
                        <button
                          key={`${r.slug}-${r.type}`}
                          type="button"
                          onClick={() => openCharacterPage(r.slug)}
                          title={r.note || `Typed canon opposition (${r.type})`}
                          className="flex items-center gap-1.5 rounded-full border border-rose-500/25 bg-rose-500/[0.06] px-2.5 py-1 text-[11px] text-zinc-300 transition-colors hover:border-rose-400/50 hover:text-rose-200"
                        >
                          <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', a.dot)} aria-hidden />
                          <span className="max-w-[180px] truncate">{r.name}</span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-2 text-[10.5px] leading-relaxed text-zinc-600">
                    Typed from the vault's relationship research — every edge opens the other side's dossier.
                  </p>
                </div>
              )}

              {/* chemistry check — pair this character with anyone in the
                  vault BEFORE pinning either: the exploratory counterpart to
                  the desk's whole-cast readout, which only exists once a
                  cast does. Always rendered — a character with no typed
                  opposition is exactly who you'd want to test against. */}
              <button
                type="button"
                onClick={() => setChemOpen(true)}
                aria-label="Run a chemistry check against another character"
                title="Pair this character with anyone in the vault — shared stories, canon opposition, trope DNA"
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/50 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-400 transition-colors hover:border-amber-500/40 hover:text-amber-300"
              >
                <FlaskConical className="h-3.5 w-3.5" aria-hidden /> Chemistry check
              </button>

              {/* filmography — every produced episode that cast them */}
              {filmography.length > 0 && (
                <div>
                  <SectionTitle icon={<Clapperboard className="h-3.5 w-3.5" />}>
                    Episode Filmography
                    <span className="ml-1 font-normal text-zinc-600">({filmography.length}{filmography.length >= 40 ? '+' : ''} episodes)</span>
                    {debut && (
                      <span className="ml-2 font-normal text-amber-400/90">· debuted {debut.airDate}</span>
                    )}
                  </SectionTitle>
                  {/* the watch thread — their best, ranked over EVERY appearance.
                      The full-join top 3, not the 40-row cap: a newcomer's
                      “where do I start with this character” answered by the
                      archive's own numbers, not by chronology alone. */}
                  {bestOf.length >= 2 && (
                    <div className="mb-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-3" aria-label="Start here — their best-rated episodes">
                      {bestOf.map((e, i) => (
                        <button
                          key={e.id}
                          type="button"
                          onClick={() => openStoryEpisode(e.show, e.id)}
                          aria-label={`Start here #${i + 1}: open ${e.title}, rated ${e.rating?.toFixed(1)}, in Stories`}
                          className={cn(
                            'group flex flex-col gap-1 rounded-lg border p-2.5 text-left transition-colors',
                            i === 0
                              ? 'border-amber-500/40 bg-amber-500/[0.07] hover:border-amber-400/60'
                              : 'border-zinc-800 bg-zinc-900/40 hover:border-amber-500/30'
                          )}
                        >
                          <span className="flex items-center gap-1.5">
                            <span className={cn(
                              'flex h-5 w-5 shrink-0 items-center justify-center rounded font-serif text-[11px] font-bold',
                              i === 0 ? 'bg-amber-500/20 text-amber-300' : 'bg-zinc-800 text-zinc-400'
                            )}>
                              {i + 1}
                            </span>
                            {i === 0 && (
                              <span className="text-[9px] font-bold uppercase tracking-[0.14em] text-amber-400/90">Start here</span>
                            )}
                            <span className="ml-auto flex shrink-0 items-center gap-0.5 text-[11px] font-bold tabular-nums text-amber-300">
                              <Star className="h-3 w-3 fill-amber-400 text-amber-400" aria-hidden />{e.rating!.toFixed(1)}
                            </span>
                          </span>
                          <span className="truncate text-[12.5px] font-semibold text-zinc-200 group-hover:text-amber-200">{e.title}</span>
                          <span className="text-[10px] text-zinc-500">
                            {SHOW_META[e.show]?.short || e.showName} · S{e.season}E{e.episode}
                            {typeof e.votes === 'number' && e.votes > 0 ? ` · ${(e.votes / 1000).toFixed(1)}k votes` : ''}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                  {/* the Ledger strip — what these episodes actually scored.
                      Same index as the boards, so a dossier's numbers can
                      never disagree with the ranking they come from. */}
                  {ledger && (
                    <div className="mb-2.5 rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                        {typeof ledger.avg === 'number' && (
                          <span className="flex items-baseline gap-1.5">
                            <span className="font-serif text-2xl font-bold leading-none tabular-nums text-amber-300">{ledger.avg.toFixed(1)}</span>
                            <span className="text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">IMDb avg</span>
                          </span>
                        )}
                        <span className="text-[10.5px] leading-snug text-zinc-500">
                          {ledger.eps} rated episodes
                          {ledger.delta !== null
                            ? ` · ${ledger.delta >= 0 ? '+' : ''}${ledger.delta.toFixed(2)} vs a ${ledger.base?.toFixed(1)} show base`
                            : ' — too few for a baseline read'}
                        </span>
                        {ledger.delta !== null && (ledger.delta >= 0
                          ? <TrendingUp className="h-3.5 w-3.5 text-amber-400" aria-label="Above their shows' baseline" role="img" />
                          : <TrendingDown className="h-3.5 w-3.5 text-zinc-500" aria-label="Below their shows' baseline" role="img" />
                        )}
                        {ledger.duo && (
                          <button
                            type="button"
                            onClick={() => openSharedStories({
                              slug: ledger.duo!.partner.slug,
                              name: ledger.duo!.partner.name,
                            })}
                            aria-label={`Open the ${ledger.duo.shared} stories this pairing shares`}
                            className="rounded-sm border border-emerald-400/30 bg-emerald-500/10 px-1.5 py-px text-[10.5px] font-medium text-emerald-300 transition-colors hover:border-emerald-400/60"
                          >
                            best pairing: {ledger.duo.partner.name} · {ledger.duo.shared} shared, avg {ledger.duo.avg.toFixed(1)}
                          </button>
                        )}
                        {ledger.top && (
                          <button
                            type="button"
                            onClick={() => openStoryEpisode(ledger.top!.show, ledger.top!.epId)}
                            aria-label={`Open their top episode, ${ledger.top.title}, in Stories`}
                            className="rounded-sm border border-amber-400/30 bg-amber-500/10 px-1.5 py-px text-[10.5px] font-medium text-amber-300 transition-colors hover:border-amber-400/60"
                          >
                            top: “{ledger.top.title}” · {ledger.top.rating.toFixed(1)}
                          </button>
                        )}
                        {fan && (
                          <button
                            type="button"
                            onClick={() => setView('favorites')}
                            aria-label={`The fans rank them #${fan.rank} of ${fan.scored} — open The Favorites`}
                            className="rounded-sm border border-amber-400/30 bg-amber-500/10 px-1.5 py-px text-[10.5px] font-medium text-amber-300 transition-colors hover:border-amber-400/60"
                          >
                            fans: #{fan.rank}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setView('ledger')}
                          aria-label="Open The Ledger boards — the canon's own numbers"
                          className="ml-auto flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-600 transition-colors hover:text-amber-300"
                        >
                          <Scale className="h-3 w-3" aria-hidden /> The Ledger
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {visibleFilm.map(e => (
                      <button
                        key={e.id}
                        type="button"
                        onClick={() => openStoryEpisode(e.show, e.id)}
                        aria-label={`Open ${e.title} in Stories`}
                        className="flex w-full items-center gap-x-2.5 gap-y-0.5 rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-left text-xs transition-colors hover:border-emerald-500/30 hover:bg-emerald-500/[0.06]"
                      >
                        <span className="min-w-0 flex-1 truncate font-semibold text-zinc-200">{e.title}</span>
                        {e.focus && (
                          <span className="shrink-0 rounded-sm border border-amber-500/30 bg-amber-500/10 px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-amber-300">
                            Focus
                          </span>
                        )}
                        {typeof e.rating === 'number' && (
                          <span className={cn(
                            'flex shrink-0 items-center gap-0.5 text-[10px] font-bold',
                            e.rating >= 8.5 ? 'text-amber-300' : 'text-zinc-500'
                          )}>
                            <Star className="h-3 w-3" aria-hidden />{e.rating.toFixed(1)}
                          </span>
                        )}
                        <span className="shrink-0 text-[10px] text-zinc-600">
                          {SHOW_META[e.show]?.short || e.showName} · S{e.season}E{e.episode}
                          {e.airDate ? ` · ${shortAirDate(e.airDate)}` : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                  {filmography.length > FILM_PREVIEW && (
                    <button
                      type="button"
                      onClick={() => setAllFilm(a => !a)}
                      aria-expanded={allFilm}
                      className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/50 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-400 transition-colors hover:border-emerald-500/40 hover:text-emerald-300"
                    >
                      <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', allFilm && 'rotate-180')} aria-hidden />
                      {allFilm ? 'Show fewer episodes' : `Show all ${filmography.length} episodes`}
                    </button>
                  )}
                </div>
              )}

              {/* scene partners — actual screen co-occurrence mined from
                  episode casts + film cast sheets (count = shared stories) */}
              {scenePartners.length > 0 && (
                <div className="min-w-0">
                  <SectionTitle icon={<Users2 className="h-3.5 w-3.5" />}>Scene Partners</SectionTitle>
                  <p className="mb-2.5 text-[10.5px] leading-relaxed text-zinc-600">
                    Shared the screen most often. Co-occurrence mined from every produced episode and film cast sheet.
                  </p>
                  <div className="scrollbar-thin flex gap-2 overflow-x-auto pb-1">
                    {scenePartners.map(s => (
                      /* the card and its stories chip are siblings — nested
                         buttons are invalid HTML. The card opens the partner's
                         dossier; the chip below it opens the shared-stories
                         shelf the avatar's count badge is counting */
                      <div key={s.slug} className="flex w-24 shrink-0 flex-col gap-1">
                        <button
                          type="button"
                          onClick={() => openCharacterPage(s.slug)}
                          aria-label={`Open ${s.name}'s dossier`}
                          className="group/rel flex w-full flex-col items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/40 p-2 transition-colors hover:border-emerald-500/40"
                        >
                          <PartnerAvatar
                            src={s.imagePath || s.btvaImage}
                            name={s.name}
                            franchise={s.franchise}
                            count={s.count}
                          />
                          <span className="line-clamp-2 text-center text-[10px] font-medium leading-tight text-zinc-300 group-hover/rel:text-emerald-300">
                            {s.name}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openSharedStories({ slug: s.slug, name: s.name })}
                          aria-label={`Open the ${s.count} stories ${s.name} shares with ${character.name}`}
                          className="flex w-full items-center justify-center gap-1 rounded-md border border-zinc-800 bg-zinc-900/40 px-1 py-1 text-[10px] font-semibold text-zinc-500 transition-colors hover:border-amber-500/40 hover:text-amber-300"
                        >
                          <Clapperboard className="h-3 w-3 shrink-0" aria-hidden />
                          {s.count} {s.count === 1 ? 'story' : 'stories'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* casting-type twins — "who else could play this role":
                  same archetype + shared trope DNA, not just co-show characters */}
              {similar.length > 0 && (
                <div className="min-w-0">
                  <SectionTitle icon={<Sparkles className="h-3.5 w-3.5" />}>Casting Types</SectionTitle>
                  <p className="mb-2.5 text-[10.5px] leading-relaxed text-zinc-600">
                    If you need a different actor for the same role, matching casting archetype and trope DNA.
                  </p>
                  <div className="scrollbar-thin flex gap-2 overflow-x-auto pb-1">
                    {similar.map(s => (
                      <button
                        key={s.slug}
                        type="button"
                        onClick={() => openCharacterPage(s.slug)}
                        className="group/sim flex w-24 shrink-0 flex-col items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/40 p-2 transition-colors hover:border-amber-500/40"
                      >
                        <PartnerAvatar
                          src={s.imagePath || s.btvaImage}
                          name={s.name}
                          franchise={s.franchise}
                        />
                        <span className="line-clamp-2 text-center text-[10px] font-medium leading-tight text-zinc-300 group-hover/sim:text-amber-300">
                          {s.name}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              </div>
              {/* end dossier */}
            </div>
            {/* end right column */}
            </div>
            {/* end hero grid */}

            {/* pair chemistry dialog — portal-rendered, placement is only
                about owning it inside the character block (resets per slug) */}
            <ChemistryCheck open={chemOpen} onOpenChange={setChemOpen} baseSlug={character.slug} />
            {/* shared-stories drill-down — same ownership pattern: the pair
                rides the dossier block, so it resets when the page does */}
            {sharedPair && (
              <SharedStoriesDialog
                open={sharedOpen}
                onOpenChange={setSharedOpen}
                a={{ slug: character.slug, name: character.name }}
                b={sharedPair}
              />
            )}
          </>
        )}
      </div>
    </main>
  );
}
