'use client';

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { toast } from 'sonner';
import type { CastChemistry, CastEntry, CharacterSummary, CharactersResponse, CostarSuggestion, EpisodesResponse, Facets, FanFavoritesResponse, FilmRecord, LedgerResponse, StatsResponse, TropesResponse, TropeSummary } from '@/lib/types';

export type SortKey = 'relevance' | 'fanScore' | 'name' | 'shows' | 'tier';
export type TropeSort = 'usage' | 'name';

// request-sequence guards — a stale async response (filter changed mid-flight,
// two rapid chip clicks) must never clobber the newer request's data
let tropeReqSeq = 0;
let costarReqSeq = 0;
let castMatchReqSeq = 0;
let charReqSeq = 0;
let premiseReqSeq = 0;
let statsReqSeq = 0;

/** One pinned episode in the marathon queue — the Stories browser's bookmark.
 *  Slim by design: the marathon drawer renders title / show / season-episode /
 *  rating and deep-links back into Stories via (show, id), so the full dossier
 *  stays one openStoryEpisode away. rating is 0 when the archive carries no
 *  IMDb number for the story (the drawer only renders the star for a positive
 *  finite rating). Arrival order is the queue order. */
export interface WatchEntry {
  /** episode id ("{show}-s{season}e{episode}") */
  id: string;
  /** show key (SHOW_META) */
  show: string;
  season: number;
  episode: number;
  title: string;
  /** IMDb 0-10; 0 = no rating on record */
  rating: number;
}

/** Persisted-state write gate (cast + marathon queue). With skipHydration, the
 *  store's initial cast=[] / watchlist=[] is what every early set() (the
 *  mount-time fetchCharacters, a Fast Refresh re-eval) would persist over the
 *  saved shelves BEFORE the mount-effect rehydrate() lands — deterministic
 *  data loss on every reload. Writes are dropped until the first rehydrate
 *  completes. */
let castPersistReady = false;
const castStorage = {
  getItem: (name: string): string | null => {
    try { return typeof window === 'undefined' ? null : window.localStorage.getItem(name); } catch { return null; }
  },
  setItem: (name: string, value: string): void => {
    if (!castPersistReady) return; // pre-rehydrate write = initial state clobber
    try { window.localStorage.setItem(name, value); } catch { /* private mode */ }
  },
  removeItem: (name: string): void => {
    try { window.localStorage.removeItem(name); } catch { /* private mode */ }
  },
};

/** Filter signature the current tropeItems were loaded under (codex remount
 *  check — see trope-codex.tsx). */
export function tropeFilterKey(s: {
  tropeQuery: string; tropeSort: TropeSort; tropeMinUsage: number; tropeHasDesc: boolean; tropeCategory: string;
}): string {
  return `${s.tropeQuery.trim()}|${s.tropeSort}|${s.tropeMinUsage}|${s.tropeHasDesc ? 'desc' : 'all'}|${s.tropeCategory}`;
}

/** Per-fetch error messages — set in each catch (and on non-OK responses),
 *  cleared on the next successful fetch. Components render a Retry panel
 *  when a flag is set and there is no data to show. */
export type LibraryErrors = {
  characters?: string;
  tropes?: string;
  stories?: string;
  fanFavorites?: string;
  costars?: string;
  premise?: string;
  castMatch?: string;
  ledger?: string;
};

/** Cast-a-Story matcher result (audit v4 O3 — local, deterministic). */
export interface MatchEpisodeUi {
  id: string;
  show: string;
  showName: string;
  season: number;
  episode: number;
  title: string;
  logline: string | null;
  rating: number | null;
  tone: string[];
  score: number;
  matched: string[];
  film?: boolean;
  year?: number;
}
export interface MatchPickUi {
  slot: string;
  slotWhy: string;
  /** AI Casting Director's own casting note for this slot — present only
   *  when the LLM re-rank pass applied and this pick is its choice */
  aiWhy?: string;
  reasons: string[];
  epAnchor?: { title: string; rating: number | null; show: string } | null;
  character: CharacterSummary & { storyHooks?: string[]; tropes?: string[] };
}
export interface CastMatchResponse {
  slate: MatchPickUi[];
  alternates: MatchPickUi[];
  episodes: MatchEpisodeUi[];
  tokens: string[];
  toneRead?: string[];
  named?: string[];
  /** AI Casting Director receipt — present whenever the director pass was
   *  attempted; `applied` false means the LLM pass declined/timed out/ran
   *  dry and the deterministic engine's slate shipped untouched */
  aiDirector?: { applied: boolean; note: string };
}

interface LibraryState {
  // filters
  query: string;
  show: string;
  franchise: string;
  alignment: string;
  tier: string;
  roleGroup: string;
  multiShowOnly: boolean;
  hasImageOnly: boolean;
  backstoryOnly: boolean;
  curatedOnly: boolean;
  sort: SortKey;
  // results
  items: CharacterSummary[];
  total: number;
  page: number;
  pageSize: number;
  facets: Facets | null;
  stats: StatsResponse | null;
  loading: boolean;
  loadingMore: boolean;
  errors: LibraryErrors;
  // ui
  selectedSlug: string | null;
  /** full character page open when set — replaces the library views while
   *  active (the popup is the preview; this is the dossier). Deep-linkable
   *  via ?c=slug. */
  pageSlug: string | null;
  /** grid scroll depth captured when a character page opens — restored when
   *  the page closes back into the grid (captured at open time, not page
   *  mount: the dialog-close commit can shift scroll before a mount effect
   *  gets a clean read) */
  returnScrollY: number;
  openCharacterPage: (slug: string) => void;
  closeCharacterPage: () => void;
  castingOpen: boolean;
  filtersOpen: boolean;
  // view mode: character library, Trope Codex (on-site trope encyclopedia),
  // Stories (series profiles), Fan Favorites (researched leaderboard),
  // Cast a Story (logline → matched cast slate), Constellation (interactive
  // relationship graph + six-degrees pathfinder) or The Ledger
  // (deterministic canon analytics)
  view: 'characters' | 'tropes' | 'stories' | 'favorites' | 'cast' | 'constellation' | 'brain' | 'room' | 'ledger' | 'voices';
  tropeKey: string | null; // trope dialog open when set
  tropeTitle: string | null; // display title for the dialog's not-found link-out
  openTrope: (key: string | null, title?: string | null) => void;
  bibleShow: string | null; // story-bible dialog open when set (show key)
  openBible: (showKey: string | null) => void;
  setView: (v: 'characters' | 'tropes' | 'stories' | 'favorites' | 'cast' | 'constellation' | 'brain' | 'room' | 'ledger' | 'voices') => void;
  /** Constellation view seed — the character the ego graph centers on.
   *  Round-trips through ?star= (deep-linkable constellations). */
  constellationStar: string;
  setConstellationStar: (slug: string) => void;
  /** The Brain view center — the graph node the local graph radiates from
   *  ('character:joker', 'trope:eviliscool', 'show:btas'; null = the overview
   *  hub graph). Round-trips through ?brain= (deep-linkable brains). */
  brainCenter: string | null;
  setBrainCenter: (id: string | null) => void;
  // cast-a-story matcher (audit v4 O3)
  castMatch: CastMatchResponse | null;
  castMatchLoading: boolean;
  castMatchPremise: string;
  castMatchSize: number;
  /** AI Casting Director toggle — re-rank the deterministic slate with the
   *  LLM when the quota window is wet (deterministic engine always ships as
   *  the floor; the receipt explains whenever the pass declined) */
  castMatchAi: boolean;
  setCastMatchAi: (on: boolean) => void;
  setCastMatchPremise: (p: string) => void;
  setCastMatchSize: (n: number) => void;
  runCastMatch: (premise: string, size?: number) => Promise<void>;
  /** deep-link into the Stories view: filter to a show and expand an episode */
  storyFocus: { show: string; epId: string } | null;
  setStoryFocus: (f: { show: string; epId: string } | null) => void;
  openStoryEpisode: (show: string, epId: string) => void;
  // fan favorites leaderboard (researched 0-100 fan ratings)
  fanFavorites: FanFavoritesResponse | null;
  fanFavoritesLoading: boolean;
  fetchFanFavorites: () => Promise<void>;
  // the Ledger (deterministic canon analytics — rating magnets, proven
  // duos, trope × quality; computed server-side, zero LLM)
  ledger: LedgerResponse | null;
  ledgerLoading: boolean;
  fetchLedger: () => Promise<void>;
  // fan-ledger explorer lens — store-owned so the board/show/franchise/query
  // survive view switches; round-trips through ?fb/?fs/?ff/?fq deep links.
  // NOTE: the setter takes the FAN-PREFIXED keys (fanBoard/fanShow/…), never
  // the bare board/show/franchise/query — those collide with the character
  // grid's own filter fields and a root set(patch) would clobber the rail
  fanBoard: string;
  fanShow: string;
  fanFranchise: string;
  fanQuery: string;
  setFanExplorer: (patch: Partial<Pick<LibraryState, 'fanBoard' | 'fanShow' | 'fanFranchise' | 'fanQuery'>>) => void;
  // stories (episode browser): every aired episode + show rollups + feature
  // films (wiki cast-sheet integration). storiesFetched latches on ANY
  // successful response — including an empty one — so a 200-with-zero-episodes
  // payload can't send the browser's mount effect into a refetch loop.
  episodes: EpisodesResponse['episodes'];
  showRollups: EpisodesResponse['shows'];
  films: FilmRecord[];
  storiesLoading: boolean;
  storiesFetched: boolean;
  fetchStories: () => Promise<void>;
  /** jump to the cast of one story — wires every story chip back to the library */
  openStoryCast: (showKey: string) => void;
  // trope codex browse state (store-owned so effects can fetch without
  // synchronous setState — same pattern as fetchCharacters)
  tropeItems: TropeSummary[];
  tropeTotal: number;
  tropeWithDesc: number;
  tropePage: number;
  tropeLoading: boolean;
  tropeLoadingMore: boolean;
  tropeQuery: string;
  tropeSort: TropeSort;
  tropeMinUsage: number;
  /** write-ups-only filter — entries with a full description */
  tropeHasDesc: boolean;
  /** Trope Atlas category lens — "" = all categories */
  tropeCategory: string;
  /** distinct categories from the last load (drives the lens select) */
  tropeCategories: string[];
  /** filter signature tropeItems were last loaded with (remount guard) */
  tropeLoadedKey: string | null;
  /** false once an append page added nothing new (dedupe ate every row or the
   *  page came back empty) — stops the infinite-scroll observer from
   *  re-triggering fetchTropes forever when usage-sorted pagination shifts */
  tropeHasMore: boolean;
  setTropeQuery: (q: string) => void;
  setTropeSort: (s: TropeSort) => void;
  setTropeMinUsage: (n: number) => void;
  setTropeHasDesc: (b: boolean) => void;
  setTropeCategory: (c: string) => void;
  fetchTropes: (opts?: { append?: boolean; silent?: boolean }) => Promise<void>;
  // marathon queue (persisted) — episodes pinned from the Stories browser,
  // ordered by add-time; the right-side marathon drawer (marathon-drawer.tsx)
  // reads it. "Sort by rating" reorders the drawer's VIEW only — pins keep
  // their arrival order here.
  watchlist: WatchEntry[];
  /** marathon drawer open when true */
  watchOpen: boolean;
  setWatchOpen: (open: boolean) => void;
  /** pin an episode to the queue — a no-op when it is already pinned */
  addToWatch: (entry: WatchEntry) => void;
  /** the episode-card bookmark: pin when absent, unpin when present. Returns
   *  the entry's pinned state after the call so a chip can toast the outcome. */
  toggleWatch: (entry: WatchEntry) => boolean;
  removeFromWatch: (id: string) => void;
  clearWatch: () => void;
  // casting desk (persisted)
  cast: CastEntry[];
  // co-star suggestions (server-derived from cast)
  costars: CostarSuggestion[];
  costarsLoading: boolean;
  chemistry: CastChemistry | null;
  // premise forge
  premiseOpen: boolean;
  premiseLoading: boolean;
  premises: string[];
  premiseSource: 'llm' | 'local' | null;
  // actions
  setQuery: (q: string) => void;
  setFilter: (key: 'show' | 'franchise' | 'alignment' | 'tier' | 'roleGroup', value: string) => void;
  setSort: (s: SortKey) => void;
  toggleFilter: (key: 'multiShowOnly' | 'hasImageOnly' | 'backstoryOnly' | 'curatedOnly') => void;
  clearFilters: () => void;
  fetchCharacters: (opts?: { append?: boolean }) => Promise<void>;
  fetchStats: () => Promise<void>;
  openCharacter: (slug: string | null) => void;
  setCastingOpen: (open: boolean) => void;
  setFiltersOpen: (open: boolean) => void;
  // structural (not Pick<CharacterSummary>): co-star suggestions and match
  // picks carry a plain-string alignment, and CastEntry stores it that way
  addToCast: (c: { slug: string; name: string; imagePath: string | null; btvaImage?: string | null; alignment: string; roleType: string | null }) => void;
  removeFromCast: (slug: string) => void;
  updateCastNote: (slug: string, note: string) => void;
  moveCast: (slug: string, dir: -1 | 1) => void;
  clearCast: () => void;
  /** pin a batch of characters by slug (episode ensembles, shared slates) —
   *  hydrates the summaries the desk needs via the ?slugs endpoint */
  addSlugsToCast: (slugs: string[]) => Promise<number>;
  /** adopt a shared cast (?cast= deep link). With an empty desk the slate is
   *  adopted wholesale; with a populated desk the shared members the reader
   *  is missing are offered as a one-click merge (the reader's own pins always
   *  win — a shared link never silently overwrites a live desk). */
  hydrateCastFromUrl: (slugs: string[], append?: boolean) => Promise<void>;
  fetchCostars: () => Promise<void>;
  forgePremise: (genre?: string) => Promise<void>;
  setPremiseOpen: (open: boolean) => void;
}

function buildParams(s: LibraryState, page: number): string {
  const p = new URLSearchParams();
  if (s.query.trim()) p.set('q', s.query.trim());
  if (s.show !== 'all') p.set('show', s.show);
  if (s.franchise !== 'all') p.set('franchise', s.franchise);
  if (s.alignment !== 'all') p.set('alignment', s.alignment);
  if (s.tier !== 'all') p.set('tier', s.tier);
  if (s.roleGroup !== 'all') p.set('role', s.roleGroup);
  if (s.multiShowOnly) p.set('multiShow', 'true');
  if (s.hasImageOnly) p.set('hasImage', 'true');
  if (s.backstoryOnly) p.set('hasBackstory', 'true');
  if (s.curatedOnly) p.set('curated', 'true');
  p.set('sort', s.sort);
  p.set('page', String(page));
  p.set('pageSize', String(s.pageSize));
  p.set('fields', 'summary');
  return p.toString();
}

export const useLibrary = create<LibraryState>()(
  persist(
    (set, get) => ({
      query: '',
      show: 'all',
      franchise: 'all',
      alignment: 'all',
      tier: 'all',
      roleGroup: 'all',
      multiShowOnly: false,
      hasImageOnly: false,
      backstoryOnly: false,
      curatedOnly: false,
      sort: 'relevance',
      items: [],
      total: 0,
      page: 1,
      pageSize: 60,
      facets: null,
      stats: null,
      loading: false,
      loadingMore: false,
      errors: {},
      selectedSlug: null,
      pageSlug: null,
      returnScrollY: 0,
      castingOpen: false,
      filtersOpen: false,
      castMatch: null,
      castMatchLoading: false,
      castMatchPremise: '',
      castMatchSize: 6,
      castMatchAi: true,
      view: 'characters',
      tropeKey: null,
      tropeTitle: null,
      bibleShow: null,
      fanFavorites: null,
      fanFavoritesLoading: false,
      ledger: null,
      ledgerLoading: false,
      // fan-ledger explorer lens (defaults: Overall board, every show/franchise)
      fanBoard: 'top',
      fanShow: 'all',
      fanFranchise: 'all',
      fanQuery: '',
      episodes: [],
      showRollups: [],
      films: [],
      storiesLoading: false,
      storiesFetched: false,
      tropeItems: [],
      tropeTotal: 0,
      tropeWithDesc: 0,
      tropePage: 1,
      tropeLoading: true,
      tropeLoadingMore: false,
      tropeQuery: '',
      tropeSort: 'usage',
      tropeLoadedKey: null,
      tropeHasMore: true,
      // 0 = "All" chip — the default must match a rendered filter chip,
      // otherwise the codex opens with a filter silently applied and no
      // chip lit (unused dictionary tropes still sink to the bottom under
      // the usage sort)
      tropeMinUsage: 0,
      tropeHasDesc: false,
      tropeCategory: '',
      tropeCategories: [],
      watchlist: [],
      watchOpen: false,
      cast: [],
      costars: [],
      costarsLoading: false,
      chemistry: null,
      premiseOpen: false,
      premiseLoading: false,
      premises: [],
      premiseSource: null,

      setQuery: (q) => set({ query: q, page: 1 }),
      setFilter: (key, value) => set({ [key]: value, page: 1 } as any),
      setSort: (sort) => set({ sort, page: 1 }),
      toggleFilter: (key) => set({ [key]: !get()[key], page: 1 } as any),
      clearFilters: () => set({
        query: '', show: 'all', franchise: 'all', alignment: 'all', tier: 'all', roleGroup: 'all',
        multiShowOnly: false, hasImageOnly: false, backstoryOnly: false, curatedOnly: false, sort: 'relevance', page: 1,
      }),

      fetchCharacters: async (opts) => {
        // race guard — two rapid filter changes (or an append racing a fresh
        // load) must not let the slower stale response clobber the newer one
        const seq = ++charReqSeq;
        const state = get();
        if (opts?.append) {
          set({ loadingMore: true });
        } else {
          set({ loading: true });
        }
        try {
          const res = await fetch(`/api/characters?${buildParams(state, opts?.append ? state.page + 1 : 1)}`);
          if (!res.ok) throw new Error(`library request failed (${res.status})`);
          const data: CharactersResponse = await res.json();
          if (seq !== charReqSeq) return; // a newer request owns the list now
          if (opts?.append) {
            // a sync can re-sort the vault between page fetches — an appended
            // page could repeat an already-rendered card; dedupe by slug
            const seen = new Set(get().items.map(c => c.slug));
            const fresh = data.characters.filter(c => !seen.has(c.slug));
            set({
              items: [...get().items, ...fresh],
              page: get().page + 1,
              total: data.total,
              facets: data.facets,
              loadingMore: false,
              errors: { ...get().errors, characters: undefined },
            });
          } else {
            set({ items: data.characters, page: 1, total: data.total, facets: data.facets, loading: false, errors: { ...get().errors, characters: undefined } });
          }
        } catch {
          if (seq !== charReqSeq) return;
          // a failed load-more over a populated grid is invisible to the
          // error panel (which only renders when the list is empty) — toast it
          if (opts?.append) toast.error('The next shelf of characters could not be loaded — check the connection and try again.');
          set({
            loading: false,
            loadingMore: false,
            errors: { ...get().errors, characters: 'The character shelves could not be reached. The request failed or was interrupted.' },
          });
        }
      },

      fetchStats: async () => {
        // race guard — a slow failed 60s refresh must not clobber a newer
        // success; the strip just keeps the last good numbers on failure
        const seq = ++statsReqSeq;
        try {
          const res = await fetch('/api/stats');
          if (!res.ok) throw new Error(`stats request failed (${res.status})`);
          const data: StatsResponse = await res.json();
          if (seq !== statsReqSeq) return;
          set({ stats: data });
        } catch {
          // silent by design — stats is a background refresh, not a user action
        }
      },

      openCharacter: (slug) => set({ selectedSlug: slug }),
      // the full character page: closes the preview popup and any stacked
      // trope dialog — the page is the destination, not another layer
      openCharacterPage: (slug) => set({
        pageSlug: slug,
        returnScrollY: typeof window !== 'undefined' ? window.scrollY : 0,
        selectedSlug: null,
        tropeKey: null,
        tropeTitle: null,
      }),
      closeCharacterPage: () => set({ pageSlug: null }),
      openTrope: (key, title) => set({ tropeKey: key, tropeTitle: key ? (title ?? null) : null }),
      openBible: (showKey) => set({ bibleShow: showKey }),
      // switching views always leaves the character page (the nav is the way
      // out). Leaving Stories also drops a pending episode focus and closes
      // the bible dialog — otherwise a focus set in one visit resets the
      // filters and scrolls on some later visit, and a compound deep-link
      // can stack both modals. The trope dialog closes too: it's a modal
      // layer, and leaving its view with it open would both leak the dialog
      // onto the next view and write a ?t= the deep-link parser treats as
      // beating ?view= (a shared URL must reload where it was shared from)
      setView: (v) => set(v === 'stories'
        ? { view: v, pageSlug: null, tropeKey: null, tropeTitle: null }
        : { view: v, pageSlug: null, storyFocus: null, bibleShow: null, tropeKey: null, tropeTitle: null }),
      constellationStar: 'batman-bruce-wayne',
      setConstellationStar: (slug) => set({ constellationStar: slug }),
      brainCenter: null,
      setBrainCenter: (id) => set({ brainCenter: id }),

      fetchFanFavorites: async () => {
        if (get().fanFavorites || get().fanFavoritesLoading) return;
        set({ fanFavoritesLoading: true });
        try {
          const res = await fetch('/api/fan-favorites');
          if (res.ok) {
            const data: FanFavoritesResponse = await res.json();
            set({ fanFavorites: data, fanFavoritesLoading: false, errors: { ...get().errors, fanFavorites: undefined } });
            return;
          }
          throw new Error(`fan favorites request failed (${res.status})`);
        } catch {
          set({ fanFavoritesLoading: false, errors: { ...get().errors, fanFavorites: 'The fan ledger could not be reached. The rating research is not loading right now.' } });
        }
      },

      // pure patch over the fan-prefixed fields — board switches that want
      // to reset show/franchise/query pass them explicitly (the component
      // decides the reset policy)
      setFanExplorer: (patch) => set(patch),

      fetchLedger: async () => {
        if (get().ledger || get().ledgerLoading) return;
        set({ ledgerLoading: true });
        try {
          const res = await fetch('/api/ledger');
          if (res.ok) {
            const data: LedgerResponse = await res.json();
            set({ ledger: data, ledgerLoading: false, errors: { ...get().errors, ledger: undefined } });
            return;
          }
          throw new Error(`ledger request failed (${res.status})`);
        } catch {
          set({ ledgerLoading: false, errors: { ...get().errors, ledger: 'The Ledger could not be balanced. The canon numbers are not loading right now.' } });
        }
      },

      fetchStories: async () => {
        if (get().storiesFetched || get().storiesLoading) return;
        set({ storiesLoading: true });
        try {
          const res = await fetch('/api/stories');
          if (res.ok) {
            const data: EpisodesResponse = await res.json();
            set({ episodes: data.episodes || [], showRollups: data.shows || [], films: data.films || [], storiesLoading: false, storiesFetched: true, errors: { ...get().errors, stories: undefined } });
            return;
          }
          throw new Error(`stories request failed (${res.status})`);
        } catch {
          set({ storiesLoading: false, errors: { ...get().errors, stories: 'The episode archive could not be reached. The request itself failed, not the pipeline.' } });
        }
      },

      openStoryCast: (showKey) => {
        set({
          view: 'characters',
          show: showKey,
          page: 1,
          selectedSlug: null,
          pageSlug: null,
          tropeKey: null,
          tropeTitle: null,
          bibleShow: null,
          // drop any pending episode focus — a later Stories visit must not
          // yank the user back to an old deep-linked episode
          storyFocus: null,
        });
      },

      setTropeQuery: (q) => set({ tropeQuery: q }),
      setTropeSort: (s) => set({ tropeSort: s }),
      setTropeMinUsage: (n) => set({ tropeMinUsage: n }),
      setTropeHasDesc: (b) => set({ tropeHasDesc: b }),
      setTropeCategory: (c) => set({ tropeCategory: c }),
      fetchTropes: async (opts) => {
        const seq = ++tropeReqSeq;
        const s = get();
        const page = opts?.append ? s.tropePage + 1 : 1;
        if (opts?.append) set({ tropeLoadingMore: true });
        else if (!opts?.silent) set({ tropeLoading: true });
        try {
          const p = new URLSearchParams({
            sort: s.tropeSort,
            minUsage: String(s.tropeMinUsage),
            page: String(page),
            pageSize: '60',
          });
          if (s.tropeQuery.trim()) p.set('q', s.tropeQuery.trim());
          if (s.tropeHasDesc) p.set('hasDesc', '1');
          if (s.tropeCategory) p.set('category', s.tropeCategory);
          const res = await fetch(`/api/tropes?${p.toString()}`);
          if (res.ok) {
            const data: TropesResponse = await res.json();
            // stale response (a filter change or another append raced us) —
            // committing would mix old-filter items into the new list
            if (seq !== tropeReqSeq) return;
            // append dedupe (same discipline as fetchCharacters): the 5-minute
            // silent refresh lands new write-ups mid-scroll, usage-sorted
            // pagination shifts, and an appended page can repeat a row the
            // list already holds — duplicate React keys corrupt the grid
            let merged: TropeSummary[];
            let added = data.tropes.length;
            if (opts?.append) {
              const seen = new Set(s.tropeItems.map(t => t.key));
              const fresh = data.tropes.filter(t => !seen.has(t.key));
              added = fresh.length;
              merged = [...s.tropeItems, ...fresh];
            } else {
              merged = data.tropes;
            }
            set({
              tropeItems: merged,
              tropeTotal: data.total,
              tropeWithDesc: data.withDesc,
              tropePage: page,
              tropeCategories: data.categories || s.tropeCategories,
              tropeLoading: false,
              tropeLoadingMore: false,
              tropeLoadedKey: tropeFilterKey(s),
              // an append that added nothing new means the list is exhausted
              // (or the ordering shifted and dedupe ate the whole page) —
              // stop the scroll observer instead of looping requests forever
              tropeHasMore: merged.length < data.total && added > 0,
              errors: { ...get().errors, tropes: undefined },
            });
            return;
          }
          throw new Error(`tropes request failed (${res.status})`);
        } catch {
          if (seq !== tropeReqSeq) return;
          // a failed load-more over a populated grid is invisible to the error
          // panel (rendered only when the list is empty) — toast it
          if (opts?.append) toast.error('The codex shelf could not be extended — check the connection and try again.');
          set({ errors: { ...get().errors, tropes: 'The Trope Codex could not be reached right now.' } });
        }
        if (seq === tropeReqSeq) set({ tropeLoading: false, tropeLoadingMore: false });
      },
      setCastingOpen: (open) => set({ castingOpen: open }),
      setFiltersOpen: (open) => set({ filtersOpen: open }),

      setWatchOpen: (open) => set({ watchOpen: open }),
      addToWatch: (entry) => {
        // dedupe on the episode id — the same story pinned from two cards is
        // still one night's episode
        if (!entry?.id || get().watchlist.some(w => w.id === entry.id)) return;
        set({ watchlist: [...get().watchlist, entry] });
      },
      toggleWatch: (entry) => {
        const { watchlist } = get();
        if (!entry?.id) return false;
        if (watchlist.some(w => w.id === entry.id)) {
          set({ watchlist: watchlist.filter(w => w.id !== entry.id) });
          return false;
        }
        set({ watchlist: [...watchlist, entry] });
        return true;
      },
      removeFromWatch: (id) => {
        set({ watchlist: get().watchlist.filter(w => w.id !== id) });
      },
      clearWatch: () => set({ watchlist: [] }),

      addToCast: (c) => {
        const { cast } = get();
        if (cast.some(x => x.slug === c.slug)) return;
        set({
          cast: [...cast, {
            slug: c.slug, name: c.name, imagePath: c.imagePath,
            btvaImage: c.btvaImage ?? null,
            alignment: c.alignment, roleType: c.roleType, note: '',
          }],
        });
      },
      removeFromCast: (slug) => {
        set({ cast: get().cast.filter(x => x.slug !== slug) });
      },
      updateCastNote: (slug, note) => {
        set({ cast: get().cast.map(x => x.slug === slug ? { ...x, note } : x) });
      },
      moveCast: (slug, dir) => {
        const cast = [...get().cast];
        const i = cast.findIndex(x => x.slug === slug);
        const j = i + dir;
        if (i < 0 || j < 0 || j >= cast.length) return;
        [cast[i], cast[j]] = [cast[j], cast[i]];
        set({ cast });
      },
      clearCast: () => set({ cast: [], costars: [], chemistry: null }),

      addSlugsToCast: async (slugs) => {
        if (slugs.length === 0) return 0;
        try {
          const res = await fetch(`/api/characters?slugs=${encodeURIComponent(slugs.slice(0, 30).join(','))}`);
          if (!res.ok) return 0;
          const data: CharactersResponse = await res.json();
          const bySlug = new Map(data.characters.map((c: any) => [c.slug, c]));
          let added = 0;
          for (const s of slugs) {
            const c = bySlug.get(s);
            if (c && !get().cast.some(x => x.slug === s)) {
              get().addToCast(c);
              added++;
            }
          }
          return added;
        } catch { /* hydrate failed — nothing gets pinned */ return 0; }
      },

      hydrateCastFromUrl: async (slugs, append = false) => {
        if (slugs.length === 0) return;
        const existing = get().cast;
        if (!append && existing.length > 0) {
          // desk is busy — don't silently no-op a shared link; offer a merge
          // of only the members the reader doesn't already have
          const missing = slugs.filter(s => !existing.some(c => c.slug === s)).slice(0, 30);
          if (missing.length === 0) return;
          toast(`Shared cast: ${missing.length} member${missing.length > 1 ? 's' : ''} not on your desk`, {
            description: 'Your pinned cast stays untouched — merge adds only the missing members.',
            action: {
              label: 'Merge',
              onClick: () => { void get().hydrateCastFromUrl(missing, true); },
            },
          });
          return;
        }
        try {
          const res = await fetch(`/api/characters?slugs=${encodeURIComponent(slugs.slice(0, 30).join(','))}`);
          if (!res.ok) return;
          const data: CharactersResponse = await res.json();
          const bySlug = new Map(data.characters.map((c: any) => [c.slug, c]));
          const cast: CastEntry[] = [];
          for (const s of slugs) {
            if (append && existing.some(c => c.slug === s)) continue;
            const c = bySlug.get(s);
            if (c) cast.push({
              slug: c.slug, name: c.name, imagePath: c.imagePath ?? null,
              btvaImage: c.btvaImage ?? null, alignment: c.alignment,
              roleType: c.roleType ?? null, note: '',
            });
          }
          if (cast.length > 0) {
            set(append ? { cast: [...existing, ...cast] } : { cast });
            if (append) toast.success(`Merged ${cast.length} member${cast.length > 1 ? 's' : ''} into your cast`);
          }
        } catch { /* shared link with a failed hydrate — desk stays as-is */ }
      },

      fetchCostars: async () => {
        const seq = ++costarReqSeq;
        const slugs = get().cast.map(c => c.slug);
        if (slugs.length === 0) { set({ costars: [], chemistry: null }); return; }
        set({ costarsLoading: true });
        try {
          const res = await fetch('/api/costars', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ slugs }),
          });
          if (res.ok) {
            const data = await res.json();
            // cast changed while the request was out — don't clobber with
            // suggestions computed for the old roster
            if (seq !== costarReqSeq) return;
            set({ costars: data.suggestions || [], chemistry: data.chemistry || null, errors: { ...get().errors, costars: undefined } });
          } else {
            throw new Error(`costars request failed (${res.status})`);
          }
        } catch {
          if (seq !== costarReqSeq) return;
          set({ errors: { ...get().errors, costars: 'Scene partners could not be surfaced. The casting readout request failed.' } });
        }
        if (seq === costarReqSeq) set({ costarsLoading: false });
      },

      forgePremise: async (genre?: string) => {
        const cast = get().cast;
        if (cast.length === 0) return;
        // race guard — the LLM call can take ~25s; two rapid forges must not
        // let the slower response overwrite the newer premises
        const seq = ++premiseReqSeq;
        set({ premiseOpen: true, premiseLoading: true, premises: [], premiseSource: null });
        try {
          const res = await fetch('/api/premise', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              cast: cast.map(c => ({
                slug: c.slug, name: c.name, roleType: c.roleType,
                alignment: c.alignment, note: c.note,
              })),
              genre: genre || undefined,
            }),
          });
          if (seq !== premiseReqSeq) return; // a newer forge owns the desk now
          if (res.ok) {
            const data = await res.json();
            set({ premises: data.premises || [], premiseSource: data.source || null, errors: { ...get().errors, premise: undefined } });
          } else {
            throw new Error(`premise request failed (${res.status})`);
          }
        } catch {
          if (seq !== premiseReqSeq) return;
          set({ premises: [], errors: { ...get().errors, premise: 'The premise forge misfired. The request failed before any sparks were written.' } });
        }
        if (seq === premiseReqSeq) set({ premiseLoading: false });
      },

      setPremiseOpen: (open) => set({ premiseOpen: open }),

      setCastMatchPremise: (p) => {
        set({ castMatchPremise: p });
      },
      setCastMatchSize: (n) => set({ castMatchSize: n }),
      setCastMatchAi: (on) => set({ castMatchAi: on }),
      storyFocus: null,
      setStoryFocus: (f) => set({ storyFocus: f }),
      openStoryEpisode: (show, epId) => set({
        view: 'stories',
        storyFocus: { show, epId },
        selectedSlug: null, // close the character popup so Stories is visible
        pageSlug: null,    // and leave the character page, if it was open
        tropeKey: null,
        tropeTitle: null,
        bibleShow: null,   // never stack the bible dialog under a jump
      }),

      runCastMatch: async (premise, size = 6) => {
        const seq = ++castMatchReqSeq;
        const p = premise.trim();
        if (p.length < 8) {
          set({ errors: { ...get().errors, castMatch: 'Give the premise a little more to work with: a sentence or two.' } });
          return;
        }
        set({ castMatchLoading: true, castMatchPremise: p, castMatchSize: size, errors: { ...get().errors, castMatch: undefined } });
        try {
          const res = await fetch('/api/match', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ premise: p, size, ai: get().castMatchAi }),
          });
          if (res.status === 422 || res.status === 400) {
            const data = await res.json().catch(() => ({}));
            if (seq !== castMatchReqSeq) return;
            set({ castMatch: null, errors: { ...get().errors, castMatch: data.error || 'No characters matched those words. Try naming a theme, power, or role.' } });
          } else if (res.ok) {
            const data: CastMatchResponse = await res.json();
            // a newer run (example chips fire immediately) owns the view now
            if (seq !== castMatchReqSeq) return;
            set({ castMatch: data, errors: { ...get().errors, castMatch: undefined } });
          } else {
            throw new Error(`match request failed (${res.status})`);
          }
        } catch {
          if (seq !== castMatchReqSeq) return;
          set({ castMatch: null, errors: { ...get().errors, castMatch: 'The casting engine could not be reached. Check the connection and try again.' } });
        }
        if (seq === castMatchReqSeq) set({ castMatchLoading: false });
      },
    }),
    {
      name: 'casting-vault',
      version: 3,
      // A persisted cast rehydrates synchronously BEFORE React hydrates the
      // SSR markup (cast=[] on the server) — every pin badge and the header
      // count would mismatch. Skip automatic hydration; library-app calls
      // useLibrary.persist.rehydrate() in a mount effect instead, so the
      // first client paint matches the server and the cast appears right
      // after (one intentional re-render, no hydration error).
      skipHydration: true,
      storage: createJSONStorage(() => castStorage),
      // the persisted shelves are the desk cast and the marathon queue —
      // named projects moved to the server-backed Development Room (v2
      // stripped the abandoned local-projects payload from old slates; v3
      // adds the watchlist to the persisted shape)
      partialize: (s) => ({ cast: s.cast, watchlist: s.watchlist }) as any,
      migrate: (persisted: any) => {
        // malformed rows (no slug / no episode id) are dropped rather than
        // crashing the desk or the drawer; a pre-watchlist slate (v2) simply
        // starts with an empty queue
        const cast = Array.isArray(persisted?.cast)
          ? persisted.cast.filter((c: any) => c && typeof c.slug === 'string')
          : [];
        const watchlist: WatchEntry[] = Array.isArray(persisted?.watchlist)
          ? persisted.watchlist
            .filter((w: any) => w && typeof w.id === 'string' && typeof w.show === 'string' && typeof w.title === 'string')
            .map((w: any) => ({
              id: w.id, show: w.show, title: w.title,
              season: Number.isFinite(w.season) ? w.season : 0,
              episode: Number.isFinite(w.episode) ? w.episode : 0,
              rating: typeof w.rating === 'number' && Number.isFinite(w.rating) ? w.rating : 0,
            }))
          : [];
        return { cast, watchlist } as any;
      },
      // rehydrate finished (mount effect or ?cast= flow) — open the write gate
      onRehydrateStorage: () => () => { castPersistReady = true; },
    }
  )
);
