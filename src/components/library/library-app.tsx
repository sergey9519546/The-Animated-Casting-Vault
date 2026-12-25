'use client';

import { useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import { useLibrary } from '@/store/library';
import { VaultHeader } from './header';
import { FilterRail } from './filter-rail';
import { CharacterGrid } from './character-grid';
import { CharacterDialog } from './character-dialog';
import { CharacterPage } from './character-page';
import { CastingDrawer } from './casting-drawer';
import { TropeCodex } from './trope-codex';
import { TropeDialog } from './trope-dialog';
import { StoryBibleDialog } from './story-bible-dialog';
import { StoryBrowser } from './story-browser';
import { FanFavorites } from './fan-favorites';
import { CastStory } from './cast-story';
import { Constellation } from './constellation';
import { BrainView } from './brain-view';
import { VoiceCast } from './voice-cast';
import { DevelopmentRoom } from './room';
import { Ledger } from './ledger';
import { VaultFooter } from './footer';

const FILTER_KEYS = ['show', 'franchise', 'alignment', 'tier', 'roleGroup', 'sort'] as const;
const BOOL_KEYS: [string, string][] = [
  ['multiShowOnly', 'multiShow'], ['hasImageOnly', 'hasImage'],
  ['backstoryOnly', 'hasBackstory'], ['curatedOnly', 'curated'],
];

/** Apply the URL's navigation params to the store. Shared by the mount
 *  deep-link parser (fromPop=false) and the history Back/Forward handler
 *  (fromPop=true — which additionally closes whatever the URL no longer
 *  carries: the back button must close overlays and the character page, not
 *  just switch views). Idempotent — every branch checks current state first,
 *  so re-running it against an already-applied URL is a no-op. */
function applyNavParams(sp: URLSearchParams, fromPop: boolean) {
  const st = useLibrary.getState();
  const t = sp.get('t');
  const v = sp.get('view');
  const premise = sp.get('premise');
  if (t) {
    if (st.view !== 'tropes') st.setView('tropes');
    // a prettified title fallback — the not-found panel needs SOMETHING to
    // label the entry and build the TVTropes link-out from; keys split
    // cleanly at camelCase/dashes ("evilIsCool" → "Evil Is Cool")
    const prettyTitle = t
      .replace(/[-_]+/g, ' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/\b\w/g, c => c.toUpperCase())
      .trim();
    if (st.tropeKey !== t) st.openTrope(t, prettyTitle);
  } else {
    // a trope dialog the URL no longer carries is closed on history
    // navigation (both the codex deep-link and a transient chip dialog)
    if (fromPop && st.tropeKey) st.openTrope(null);
    if (v === 'tropes' || v === 'stories' || v === 'favorites' || v === 'cast' || v === 'constellation' || v === 'brain' || v === 'room' || v === 'ledger' || v === 'voices' || v === 'characters') {
      if (st.view !== v) st.setView(v);
    } else if (fromPop && st.view !== 'characters') {
      // an entry without ?view= is the character library (the front door default)
      st.setView('characters');
    }
  }
  // ?star=slug — the Constellation seed (shareable ego graphs); hydrated
  // only when the constellation view itself is deep-linked
  if (v === 'constellation') {
    const star = sp.get('star');
    if (star && st.constellationStar !== star) st.setConstellationStar(star);
  }
  // ?brain=<nodeId> — the Brain center (shareable local graphs), hydrated
  // only when the brain view itself is deep-linked
  if (v === 'brain') {
    const brain = sp.get('brain');
    const bc = brain || null;
    if (st.brainCenter !== bc) st.setBrainCenter(bc);
  } else if (fromPop && st.view === 'brain' && !sp.get('brain') && st.brainCenter) {
    st.setBrainCenter(null);
  }
  const b = sp.get('b');
  // ?b= is skipped when ?t= also traveled — a compound link used to open
  // the trope dialog AND the bible dialog stacked on top of each other
  if (b && !t) {
    if (st.view !== 'stories') st.setView('stories');
    if (st.bibleShow !== b) st.openBible(b);
  } else if (fromPop && st.bibleShow) {
    st.openBible(null);
  }
  // ?story=show:epId — a shareable episode dossier (or film cast sheet,
  // all:film-<id>). epIds are colon-free (btas-s1e35), so the FIRST colon
  // is the show/epId split.
  const story = sp.get('story');
  if (story) {
    const i = story.indexOf(':');
    if (i > 0) {
      st.openStoryEpisode(story.slice(0, i), story.slice(i + 1));
    }
  } else if (fromPop && st.view === 'stories' && st.storyFocus) {
    st.setStoryFocus(null);
  }
  if (premise) {
    const size = Number(sp.get('size')) || 6;
    if (st.view !== 'cast') st.setView('cast');
    // re-running an identical match on every back-navigation would churn
    // the engine for nothing — only run when the results aren't on screen
    if (st.castMatchPremise !== premise.trim() || !st.castMatch) {
      void st.runCastMatch(premise, size);
    }
  }
  // ?c=slug — the full character page (shareable dossier link). Applied
  // last so a character link beats any view param it traveled with.
  const c = sp.get('c');
  if (c) {
    st.openCharacterPage(c);
  } else if (fromPop && st.pageSlug) {
    st.closeCharacterPage();
  }
}

export function LibraryApp() {
  const fetchCharacters = useLibrary(s => s.fetchCharacters);
  const fetchStats = useLibrary(s => s.fetchStats);
  const searchParams = useSearchParams();

  // single load effect: hydrate filters from the URL (shareable views) ONCE on
  // mount, then refetch whenever any filter changes — one fetch per change.
  // The hydration patch must never re-run later: the URL always lags the store
  // by one commit, so re-hydrating mid-session would revert fresh filter
  // changes (e.g. hopping JL → JLU while ?show=jl is still in the URL)
  const hydratedRef = useRef(false);
  const query = useLibrary(s => s.query);
  const show = useLibrary(s => s.show);
  const franchise = useLibrary(s => s.franchise);
  const alignment = useLibrary(s => s.alignment);
  const tier = useLibrary(s => s.tier);
  const roleGroup = useLibrary(s => s.roleGroup);
  const multiShowOnly = useLibrary(s => s.multiShowOnly);
  const hasImageOnly = useLibrary(s => s.hasImageOnly);
  const backstoryOnly = useLibrary(s => s.backstoryOnly);
  const curatedOnly = useLibrary(s => s.curatedOnly);
  const sort = useLibrary(s => s.sort);

  useEffect(() => {
    const state = useLibrary.getState();
    const sp = new URLSearchParams(window.location.search);
    const patch: Record<string, any> = {};
    if (!hydratedRef.current) {
      hydratedRef.current = true;
      for (const k of FILTER_KEYS) {
        const v = sp.get(k);
        if (v && (state as any)[k] !== v) patch[k] = v;
      }
      for (const [key, param] of BOOL_KEYS) {
        if (sp.get(param) === 'true' && !(state as any)[key]) patch[key] = true;
      }
      const q = sp.get('q');
      if (q && state.query !== q) patch.query = q;
    }

    // keep the URL in sync with active filters (shareable/bookmarkable views)
    const syncUrl = () => {
      const s = useLibrary.getState();
      const out = new URLSearchParams();
      if (s.view !== 'characters') out.set('view', s.view);
      if (s.tropeKey) out.set('t', s.tropeKey);
      if (s.query.trim()) out.set('q', s.query.trim());
      for (const k of FILTER_KEYS) {
        const v = (s as any)[k];
        if (k === 'sort' ? v !== 'relevance' : v !== 'all') out.set(k, v);
      }
      for (const [key, param] of BOOL_KEYS) {
        if ((s as any)[key]) out.set(param, 'true');
      }
      // shareable Cast-a-Story results — premise + size round-trip
      if (s.view === 'cast' && s.castMatchPremise.trim()) {
        out.set('premise', s.castMatchPremise.trim());
        if (s.castMatchSize !== 6) out.set('size', String(s.castMatchSize));
      }
      // shareable constellations — the seed star round-trips alongside view
      if (s.view === 'constellation' && s.constellationStar) out.set('star', s.constellationStar);
      // params owned by other systems (character page, story focus, codex +
      // fan-ledger filters, story bible) survive this from-scratch rebuild —
      // the second URL effect re-derives them from store state, but only when
      // its own deps fire, so they are carried explicitly
      const prev = new URLSearchParams(window.location.search);
      for (const k of ['c', 'story', 'tq', 'ts', 'tm', 'b', 'fb', 'fs', 'ff', 'fq']) {
        const v = prev.get(k);
        if (v) out.set(k, v);
      }
      const qs = out.toString();
      window.history.replaceState(null, '', qs ? `/?${qs}` : '/');
    };

    if (Object.keys(patch).length > 0) {
      // URL carried filters the store doesn't have yet: apply them; the state
      // change refires this effect with hydrated deps and the fetch happens there
      useLibrary.setState(patch);
      syncUrl();
      return;
    }
    fetchCharacters();
    if (!state.stats) fetchStats();
    syncUrl();
  }, [show, franchise, alignment, tier, roleGroup, multiShowOnly, hasImageOnly, backstoryOnly, curatedOnly, sort, query, fetchCharacters, fetchStats]);

  // deep links: ?view=tropes|stories switches views, ?t=key opens a trope
  // entry on top of it, ?b=show opens a story bible (with the Stories view),
  // ?premise= (+ optional ?size=) restores a shared Cast-a-Story run, and
  // ?c=slug opens the full character page. Runs ONCE on mount — Back/
  // Forward navigations re-apply the same parser via applyNavParams (the
  // popstate effect below) with close semantics for params that vanished.
  useEffect(() => {
    // persisted cast: rehydrate AFTER mount (skipHydration in the persist
    // config) so the first client paint matches the SSR markup (cast=[]) —
    // no hydration mismatch — then the saved slate appears one frame later
    void useLibrary.persist.rehydrate();
    applyNavParams(searchParams, false);
    // codex filter hydration (?tq/?ts/?tm) — applied here, in the once-only
    // deep-link effect, so the character fetch in the filter effect above
    // already ran unpatched and the codex's own key-watching effect (or its
    // mount, which happens after this effect) sees the hydrated filters
    {
      const tq = searchParams.get('tq');
      if (tq && useLibrary.getState().tropeQuery !== tq) {
        useLibrary.setState({ tropeQuery: tq });
      }
      const ts = searchParams.get('ts');
      if ((ts === 'usage' || ts === 'name') && useLibrary.getState().tropeSort !== ts) {
        useLibrary.setState({ tropeSort: ts });
      }
      const tmRaw = searchParams.get('tm');
      if (tmRaw) {
        const tm = Number(tmRaw);
        if (Number.isFinite(tm) && tm >= 0) {
          // snap to a rendered pill (0/2/5/10) — ?tm=3 would otherwise
          // hydrate a filter strength no chip highlights
          const snapped = [0, 2, 5, 10].reduce((a, b) => Math.abs(b - tm) < Math.abs(a - tm) ? b : a, 0);
          if (useLibrary.getState().tropeMinUsage !== snapped) {
            useLibrary.setState({ tropeMinUsage: snapped });
          }
        }
      }
    }
    // fan-ledger explorer hydration (?fb/?fs/?ff/?fq) — same once-only
    // discipline; the favorites view reads the store so a hydrated lens
    // opens exactly where the shared URL left it
    {
      const fb = searchParams.get('fb');
      if (fb && useLibrary.getState().fanBoard !== fb) useLibrary.setState({ fanBoard: fb });
      const fsParam = searchParams.get('fs');
      if (fsParam && useLibrary.getState().fanShow !== fsParam) useLibrary.setState({ fanShow: fsParam });
      const ff = searchParams.get('ff');
      if (ff && useLibrary.getState().fanFranchise !== ff) useLibrary.setState({ fanFranchise: ff });
      const fq = searchParams.get('fq');
      if (fq && useLibrary.getState().fanQuery !== fq) useLibrary.setState({ fanQuery: fq });
    }
    // ?cast=slug,slug — a shared casting-desk slate. Rehydrate the persisted
    // cast first, then let hydrateCastFromUrl decide: an empty desk adopts
    // the shared slate, a desk with pins keeps the user's own.
    const castParam = searchParams.get('cast');
    if (castParam) {
      const slugs = castParam.split(',').map(s => s.trim()).filter(Boolean).slice(0, 30);
      // rehydrate() types as void | Promise<void> (overloads) — settle both
      Promise.resolve(useLibrary.persist.rehydrate()).then(() => {
        void useLibrary.getState().hydrateCastFromUrl(slugs);
      });
    }
  }, []);

  // history integration — the browser Back/Forward button now steps
  // through the app instead of leaving it. Each history entry was written
  // by the URL-sync effect below (a pushState per nav-worthy change); pop
  // re-applies that entry's URL to the store via the same parser mount
  // uses, closing anything the URL no longer carries.
  const restoringRef = useRef(false);
  useEffect(() => {
    const onPop = () => {
      // a popstate-driven application must NEVER push a new entry (it would
      // destroy the forward chain) — the URL-sync effect reads this flag
      restoringRef.current = true;
      try {
        applyNavParams(new URLSearchParams(window.location.search), true);
      } finally {
        // clear on the next macrotask: the store changes above synchronously
        // trigger the URL-sync effect (before this fires); if nothing
        // changed, no effect runs and the flag still clears
        setTimeout(() => { restoringRef.current = false; }, 0);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // periodic stats refresh (backstory/image pipeline keeps improving the library)
  useEffect(() => {
    const t = setInterval(() => fetchStats(), 60_000);
    return () => clearInterval(t);
  }, [fetchStats]);

  const view = useLibrary(s => s.view);
  const tropeKey = useLibrary(s => s.tropeKey);
  const pageSlug = useLibrary(s => s.pageSlug);
  const bibleShow = useLibrary(s => s.bibleShow);
  // fires when a matcher run lands so the shareable premise URL updates
  const castMatch = useLibrary(s => s.castMatch);
  // re-syncs the ?star= param when the Constellation seed changes
  const constellationStar = useLibrary(s => s.constellationStar);
  // re-syncs the ?brain= param when the Brain center changes
  const brainCenter = useLibrary(s => s.brainCenter);

  // load story profiles when the Stories view opens (cached in the store)
  useEffect(() => {
    if (view === 'stories') useLibrary.getState().fetchStories();
  }, [view]);

  // per-view document title — tabs and browser history read like the
  // destination, not five identical "Casting Vault" entries. The character
  // page owns the title while open (it sets `${name} · ${base}` and restores
  // on close, which lands back on whatever this effect last wrote).
  useEffect(() => {
    if (pageSlug) return;
    const base = 'The Animated Casting Vault';
    const suffix = view === 'characters' ? '' : view === 'tropes'
      ? 'Trope Codex'
      : view === 'stories' ? 'Stories'
      : view === 'favorites' ? 'Fan Favorites'
      : view === 'ledger' ? 'The Ledger'
      : view === 'constellation' ? 'Constellation'
      : view === 'brain' ? 'The Brain'
      : view === 'voices' ? 'Voice Department'
      : view === 'room' ? 'Development Room'
      : 'Cast a Story';
    document.title = suffix ? `${base} · ${suffix}` : base;
  }, [view, pageSlug]);

  // re-syncs the URL when the view / open trope / open character page changes
  // (shareable codex links + character-page deep links — ?c= is consumed on
  // mount above, so it round-trips: written when a page opens, removed on
  // close; the preview popup is transient and never touches the URL)
  const storyFocus = useLibrary(s => s.storyFocus);
  const tropeQuery = useLibrary(s => s.tropeQuery);
  const tropeSort = useLibrary(s => s.tropeSort);
  const tropeMinUsage = useLibrary(s => s.tropeMinUsage);
  // fan-ledger explorer round-trip deps (?fb/?fs/?ff/?fq)
  const fanBoard = useLibrary(s => s.fanBoard);
  const fanShow = useLibrary(s => s.fanShow);
  const fanFranchise = useLibrary(s => s.fanFranchise);
  const fanQuery = useLibrary(s => s.fanQuery);
  // premise round-trip: without this dep, editing the textarea after a run
  // left the URL (and the Share button's copy) pointing at the OLD premise
  const castMatchPremise = useLibrary(s => s.castMatchPremise);
  // last applied nav snapshot (view / character page / bible dialog) — the
  // URL-sync effect diffs against it to decide push vs replace
  const navPrevRef = useRef<{ view: string; pageSlug: string | null; bibleShow: string | null } | null>(null);
  useEffect(() => {
    const out = new URLSearchParams(window.location.search);
    const s = useLibrary.getState();
    if (s.view !== 'characters') out.set('view', s.view); else out.delete('view');
    // ?t= is written only while the codex view is open — a trope dialog opened
    // over another view (a character card's Trope DNA chip) is transient, and
    // its URL must reload where the user actually is: the mount parser treats
    // ?t= as beating ?view=, so a stray ?t= would bounce a shared link into
    // the codex instead of round-tripping
    if (s.view === 'tropes' && s.tropeKey) out.set('t', s.tropeKey); else out.delete('t');
    if (s.pageSlug) out.set('c', s.pageSlug); else out.delete('c');
    if (s.bibleShow) out.set('b', s.bibleShow); else out.delete('b');
    // Cast-a-Story premise round-trip (shareable results)
    if (s.view === 'cast' && s.castMatchPremise.trim()) {
      out.set('premise', s.castMatchPremise.trim());
      if (s.castMatchSize !== 6) out.set('size', String(s.castMatchSize)); else out.delete('size');
    } else {
      out.delete('premise');
      out.delete('size');
    }
    // Constellation seed round-trip — ?star= lives only while the view is open
    if (s.view === 'constellation' && s.constellationStar) out.set('star', s.constellationStar);
    else out.delete('star');
    // Brain center round-trip — ?brain= lives only while the brain view is
    // open (null center = the overview hub graph, no param)
    if (s.view === 'brain' && s.brainCenter) out.set('brain', s.brainCenter);
    else out.delete('brain');
    // Codex filter round-trip — shareable codex searches (?tq/?ts/?tm live
    // only while the codex view is open; hydrated once on mount above)
    if (s.view === 'tropes') {
      if (s.tropeQuery.trim()) out.set('tq', s.tropeQuery.trim()); else out.delete('tq');
      if (s.tropeSort !== 'usage') out.set('ts', s.tropeSort); else out.delete('ts');
      if (s.tropeMinUsage > 0) out.set('tm', String(s.tropeMinUsage)); else out.delete('tm');
    } else {
      out.delete('tq');
      out.delete('ts');
      out.delete('tm');
    }
    // Fan-ledger explorer round-trip — ?fb/?fs/?ff/?fq live only while the
    // favorites view is open (hydrated once on mount above)
    if (s.view === 'favorites') {
      if (s.fanBoard !== 'top') out.set('fb', s.fanBoard); else out.delete('fb');
      if (s.fanShow !== 'all') out.set('fs', s.fanShow); else out.delete('fs');
      if (s.fanFranchise !== 'all') out.set('ff', s.fanFranchise); else out.delete('ff');
      if (s.fanQuery.trim()) out.set('fq', s.fanQuery.trim()); else out.delete('fq');
    } else {
      out.delete('fb');
      out.delete('fs');
      out.delete('ff');
      out.delete('fq');
    }
    // Story-focus round-trip — written while a cross-view episode jump is
    // in flight; kept afterward (the focus is consumed by the episode
    // browser, but the URL shouldn't flicker) until the user leaves Stories
    if (s.view === 'stories' && s.storyFocus) {
      out.set('story', `${s.storyFocus.show}:${s.storyFocus.epId}`);
    } else if (s.view !== 'stories') {
      out.delete('story');
    }
    const qs = out.toString();
    // history discipline: a nav-worthy change (view switch, character page
    // open/close, bible dialog open/close) creates a real history entry so
    // Back steps through the app instead of leaving it; everything else
    // (filters, premise text, seeds, codex lenses) still replaces the
    // current entry — no history spam per keystroke. A popstate-driven
    // application never pushes (it would destroy the forward chain).
    const nav = { view: s.view, pageSlug: s.pageSlug, bibleShow: s.bibleShow };
    const prev = navPrevRef.current;
    const navChanged = !!prev
      && (prev.view !== nav.view || prev.pageSlug !== nav.pageSlug || prev.bibleShow !== nav.bibleShow);
    navPrevRef.current = nav;
    if (navChanged && !restoringRef.current) {
      window.history.pushState(null, '', qs ? `/?${qs}` : '/');
    } else {
      window.history.replaceState(null, '', qs ? `/?${qs}` : '/');
    }
  }, [view, tropeKey, pageSlug, bibleShow, castMatch, castMatchPremise, constellationStar, brainCenter, storyFocus, tropeQuery, tropeSort, tropeMinUsage, fanBoard, fanShow, fanFranchise, fanQuery]);

  return (
    <div className="flex min-h-screen flex-col bg-zinc-950 text-zinc-100">
      {/* keyboard users get a jump straight past the filters into the grid —
          only rendered where the target exists (#library-grid is characters
          view only; elsewhere it would be a dead anchor) */}
      {view === 'characters' && !pageSlug && (
        <a
          href="#library-grid"
          className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-amber-500 focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-zinc-950"
        >
          Skip to characters
        </a>
      )}
      <div className="relative z-10 flex min-h-screen flex-col">
        <VaultHeader />
        {pageSlug ? (
          /* the full character page replaces the library views while open;
             keyed by slug so every character is a fresh page (scroll, looks,
             filmography expansion all reset) */
          <CharacterPage key={pageSlug} />
        ) : (
          <>
            {view === 'characters' && (
              <>
                <FilterRail />
                <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 sm:px-6">
                  <CharacterGrid />
                </main>
              </>
            )}
            {view === 'tropes' && (
              <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 sm:px-6">
                <TropeCodex />
              </main>
            )}
            {view === 'stories' && (
              <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 sm:px-6">
                <StoryBrowser />
              </main>
            )}
            {view === 'voices' && (
              <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 sm:px-6">
                <VoiceCast />
              </main>
            )}
            {view === 'favorites' && (
              <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 sm:px-6">
                <FanFavorites />
              </main>
            )}
            {view === 'ledger' && (
              <main className="mx-auto w-full max-w-[1100px] flex-1 px-4 py-5 sm:px-6">
                <Ledger />
              </main>
            )}
            {view === 'cast' && (
              <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 sm:px-6">
                <CastStory />
              </main>
            )}
            {view === 'constellation' && (
              <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 sm:px-6">
                <Constellation />
              </main>
            )}
            {view === 'brain' && (
              <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 sm:px-6">
                <BrainView />
              </main>
            )}
            {view === 'room' && (
              <main className="mx-auto w-full max-w-[1200px] flex-1 px-4 py-5 sm:px-6">
                <DevelopmentRoom />
              </main>
            )}
          </>
        )}
        <VaultFooter />
      </div>

      <CharacterDialog />
      <TropeDialog />
      <StoryBibleDialog />
      <CastingDrawer />
    </div>
  );
}
