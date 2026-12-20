export interface ShowAppearance {
  show: string;
  showName: string;
  /** voice actors billed for this appearance — every API character row ships
   *  it (100% coverage); voice-cast roster rows omit it (the roster IS the
   *  VA, and its cards show only show/showName chips) */
  vas?: string[];
  otherVaCount?: number;
  // main | recurring | guest — BTVA billing; 'wiki' = extended archive
  // (catalogued via the fan-wiki crawl); 'film' = feature-film cast sheet
  // (scraper/data/films.json — Mask of the Phantasm, SubZero)
  section: 'main' | 'recurring' | 'guest' | 'wiki' | 'film';
}

export interface CharacterVariant {
  name: string;
  show: string;
}

/** Extra multi-show portrait (different series design of the same character). */
export interface GalleryImage {
  src: string;
  show: string;
  showName: string;
}

/** 26-field story-engine bible — an episode-level dramatic framework written
 *  for this character as if the writers' room were prepping their showcase
 *  episode (researched hand-authored content, present on detail fetch only). */
export interface StoryBible {
  slug: string;
  logline: string;
  theLie: string;
  theWound: string;
  theWant: string;
  theNeed: string;
  theSkillTrap: string;
  theLine: string;
  theVoice: string;
  theLook: string;
  theMask: string;
  theGhost: string;
  opposition: string;
  pressure: string;
  inciting: string;
  escalation: string;
  stakes: string;
  cost: string;
  breakdown: string;
  theTurn: string;
  climax: string;
  resolution: string;
  motifs: string[];
  ladder: string[];
  signatureMove: string;
  quotable: string;
}

/** Fields a grid card (and an instant dialog placeholder) need — the list API
 *  serves this projection so full profiles are only fetched per character. */
export type CharacterSummary = Omit<
  Character,
  'personality' | 'powers' | 'proDescription' | 'storyHooks' | 'variants' | 'tropes' | 'tropeSource' | 'narrative'
>;

/** Fill the profile-only fields of a summary so it can sit in a full
 *  Character slot while the per-character fetch is in flight. */
export function asCharacter(s: CharacterSummary): Character {
  return {
    ...s,
    personality: null,
    powers: [],
    proDescription: null,
    storyHooks: [],
    variants: [],
    tropes: [],
    tropeSource: null,
    narrative: null,
  };
}

export interface Character {
  id: string;
  slug: string;
  name: string;
  aliases: string[];
  franchise: 'DC' | 'Marvel';
  tier: 'main' | 'recurring' | 'guest';
  /** casting class: 'named' characters vs the unnamed background-extras
   *  pool ("Guard 1", "Doctor (2)") — extras are fully castable, badged
   *  "Background" and browsable via the role-size filter. */
  roleClass: 'named' | 'extra';
  alignment: 'hero' | 'villain' | 'antihero' | 'neutral' | 'unknown';
  roleType: string | null;
  personality: string | null;
  powers: string[];
  backstory: string | null;
  proDescription: string | null;
  narrative: StoryBible | null; // 26-field story-engine bible (detail fetch)
  storyHooks: string[];
  shows: ShowAppearance[];
  variants: CharacterVariant[];
  incarnations: number;
  imagePath: string | null;
  hasImage: boolean;
  btvaImage: string | null; // BTVA portrait hotlink (fallback when no local file)
  gallery: GalleryImage[]; // extra multi-show portraits
  tropes: string[]; // TVTropes trope names
  tropeSource: string | null; // TVTropes page the tropes came from
  showCount: number;
  curated: boolean;
  fanScore: number; // researched 0-100 fan rating (IMDb episode quality + fan buzz + depth + prominence)
  fanLabel: string | null; // e.g. "Fan Favorite", "Cult Favorite", "Icon"
  voiceCast?: { // BTVA voice-actor credits — the casting record for animation
    cast: Array<{ name: string; shows: Array<{ show: string; showName: string }>; count: number }>;
    otherCount: number; // additional one-off VAs (stand-ins, singing voices)
  } | null;
  fanData?: { // full breakdown — present on detail fetch, absent from grid summaries
    label: string;
    ep: { avg: number | null; n: number | null; top: number | null; topTitle: string | null; src: string };
    signals: Record<string, boolean>; // YMMV fan-love signals (EnsembleDarkhorse, EvilIsCool, ...)
    quotes?: Array<{ signal: string; text: string }>; // matched YMMV prose — "why fans love them"
    buzz: { articles: number; top3: number };
    parts: { episodes: number; buzz: number; depth: number; prominence: number };
  } | null;
}

export interface Facets {
  shows: Record<string, number>;
  franchises: Record<string, number>;
  alignments: Record<string, number>;
  tiers: Record<string, number>;
  roleGroups: Record<string, number>;
}

export interface CharactersResponse {
  characters: CharacterSummary[];
  total: number;
  page: number;
  pageSize: number;
  facets: Facets | null;
}

export interface StatsResponse {
  characters: number;
  extras: number; // background-extras casting class
  films: number; // feature-film cast sheets
  episodes?: number; // produced episodes in the Stories archive
  datedEpisodes?: number; // episodes with an original air date (timeline-ready)
  withImages: number;
  withBackstories: number;
  curated: number;
  multiShow: number;
  shows: number;
  showList: { key: string; name: string }[];
  looks: number; // total extra portraits across the vault
  withGalleries: number; // characters with 2+ looks
  heroes: number;
  villains: number;
  antiheroes: number;
  withBibles: number; // characters with a 26-field story-engine bible
}

export interface CastEntry {
  slug: string;
  name: string;
  imagePath: string | null;
  /** BTVA hotlink portrait — a cast pick with no local jpg still shows its
   *  card face in the drawer (imagePath → btvaImage → monogram fallback) */
  btvaImage?: string | null;
  alignment: string;
  roleType: string | null;
  note: string;
}

export interface CostarSuggestion {
  slug: string;
  name: string;
  franchise: string;
  tier: string;
  alignment: string;
  roleType: string | null;
  imagePath: string | null;
  btvaImage?: string | null; // BTVA hotlink — drawer keeps the card face when no local jpg exists
  hasImage: boolean;
  sharedShows: string[];
  sharedWith: number;
  sharedStories?: number; // actual co-occurred stories with the cast (episodes + films)
  via?: string | null;    // cast member they shared the most screen time with
}

export interface CastChemistry {
  alignments: Record<string, number>;
  franchises: Record<string, number>;
  archetypes: Record<string, number>;
  tiers: Record<string, number>;
  sharedPairs: { a: string; b: string; shows: string[] }[];
  sharedTropes: { trope: string; members: string[] }[];
  /** graph-aware addition (constellation adjacency): direct canon opposition
   * edges inside the cast */
  canonOppositions?: { a: string; b: string; note: string }[];
  advice: string[];
}

// ---- Trope Codex (on-site trope encyclopedia; no external redirects) ----

export interface TropeSummary {
  key: string;
  title: string;
  laconic: string | null;
  usage: number;
  hasDesc: boolean;
  /** Trope Atlas collection bucket ("Characters", "Plots & Conflict", …) */
  category?: string | null;
  /** top vault carriers by fan rating (codex card preview; the full roster
   *  lives in the trope detail view) */
  carriers?: Array<{ slug: string; name: string; fanScore: number }>;
  /** usage split — how many vault characters carry it vs. how many episode
   *  recaps play it (usage is the blended total) */
  charUsage?: number;
  epUsage?: number;
}

/** Co-occurrence companion — "often plays with" (shared carriers / episodes) */
export interface TropeRelated {
  key: string;
  title: string;
  /** number of shared carriers + episode co-occurrences */
  count: number;
}

/** One description segment — plain text, or a mention of another trope
 *  (rendered as an in-codex link opening that trope's entry) */
export interface TropeDescSegment {
  text: string;
  tropeKey?: string;
}

export interface TropeDetail {
  key: string;
  title: string;
  laconic: string | null;
  description: string | null;
  usage: number;
  hasDesc: boolean;
  charUsage?: number;
  epUsage?: number;
  /** canonical TVTropes source URL (attribution link-out) */
  url?: string | null;
  /** top co-occurring tropes (characters + episodes) */
  related?: TropeRelated[];
  /** description split into plain text + linked trope mentions; null when
   *  the description has no links (or none was built) */
  descSegments?: TropeDescSegment[] | null;

  // ---- Trope Atlas research corpus (scraper/atlas-import.py) ----
  /** atlas collection bucket */
  category?: string | null;
  /** TVTropes index memberships, "; "-separated */
  memberships?: string | null;
  /** typed, evidence-bearing relationships to other tropes */
  atlasRels?: AtlasTropeRel[];
  /** real works that play the trope, [title, note?] */
  works?: Array<[string, string?]>;
  /** full captured source text (the deepest entries) */
  fullText?: string;
  /** authored narrative-function definition */
  narrativeFn?: string;
  /** authored research note */
  researchNote?: string;
  /** media scope (which media the trope was evidenced in) */
  mediaScope?: string;
  /** an alternate captured definition + its source */
  altSource?: { s?: string; t?: string };
}

/** One typed Trope Atlas relationship edge. */
export interface AtlasTropeRel {
  /** destination trope title (opens its codex entry) */
  title: string;
  /** relationship type (contrast, parent/child, sibling, inversion…) */
  type: string;
  /** confidence measure from the atlas research */
  conf: string | number;
  /** how the edge was proven (index co-membership, cue sentence…) */
  proof: string;
  /** evidence cue sentence, when the research kept one */
  cue?: string;
}

export interface TropesResponse {
  tropes: TropeSummary[];
  total: number;
  page: number;
  pageSize: number;
  withDesc: number;
  /** distinct Trope Atlas categories (for the UI lens) */
  categories?: string[];
}

export interface TropeCarrier {
  slug: string;
  name: string;
  franchise: string;
  tier: string;
  alignment: string;
  imagePath: string | null;
  btvaImage: string | null;
  hasImage: boolean;
  showCount: number;
}

export interface TropeDetailResponse {
  trope: TropeDetail;
  characters: TropeCarrier[];
  /** total distinct carriers (characters.length may be capped for payload) */
  characterCount?: number;
  /** stories (series) where this trope shows up — aggregated across every carrier */
  stories: TropeStory[];
  /** episodes that play this trope (episode-recap trope lists) */
  episodes: TropeEpisode[];
  episodeCount: number;
}

export interface TropeStory {
  show: string;
  showName: string;
  short: string;
  count: number;
}

export interface TropeEpisode {
  id: string;
  show: string;
  showName: string;
  short: string;
  season: number;
  episode: number;
  title: string;
}

// ---- Stories (episode browser): every aired episode of the vault's shows ----

export interface EpisodeTropeRef {
  key: string; // Trope Codex key (opens the on-site trope entry)
  title: string;
  /** dropped from the payload (the dialog fetches its own record) — kept
   *  optional so the stories API can omit it without a type break */
  hasDesc?: boolean;
}

export interface EpisodeCharRef {
  slug: string | null; // vault character slug (null = display-only name)
  name: string;
  role?: string; // Hero | Villain | Anti-hero | Neutral | Guest
  roleType?: string | null; // casting archetype ("The Clown Prince of Crime …")
  want?: string | null; // what they're after (character story-bible theWant)
  focus?: boolean; // top-billed / star of this episode
  /** resolved portrait chain (imagePath || btvaImage), hydrated from the
   *  vault at serve time so story rows render faces, not just names */
  img?: string | null;
}

export interface EpisodeRecord {
  id: string; // "{show}-s{season}e{episode}"
  show: string;
  season: number;
  episode: number;
  title: string;
  rating: number; // IMDb 0-10
  votes: number;
  airDate: string | null;
  logline: string | null; // one-sentence dramatic essence
  tone: string[]; // [base genre, ...derived tone tags]
  synopsis: string | null; // what happens (TVTropes recap / BTAS wiki)
  synopsisSource: 'tvtropes' | 'wiki' | 'none';
  /** capped for payload (the UI shows ~30 chips + a count); tropeCount is the
   *  honest full number so "+N more" stays truthful without shipping every ref */
  tropes: EpisodeTropeRef[];
  tropeCount?: number;
  guests: string[]; // guest voice actors — one-off performances the vault's character slugs don't cover
  characters: EpisodeCharRef[]; // who is in the episode (name, role, want)
  /** multi-part arc membership — "Feat of Clay: Part 2" style titles grouped
   *  by base story. Computed in /api/stories; the browser resolves sibling
   *  part ids from this (same show + base) to build Continue/Previous jumps. */
  arc?: { part: number; total: number; base: string };
  /** story-to-story DNA links — top matches by shared trope fingerprint /
   *  shared cast / kindred tone, computed in /api/stories (never persisted:
   *  a pure function of the episode table, so it survives every sync).
   *  Slim refs by design: the browser already holds the full episode list
   *  and resolves title/rating/show from the id. */
  kindred?: EpisodeKindredRef[];
}

export interface EpisodeKindredRef {
  id: string; // target episode id
  st: number; // shared trope count (the evidence)
  sc: number; // shared cast count
  tone: boolean; // kindred tone tags
}

/** The researched story bible for one show — scraper/data/show-bibles.json,
 *  built by scraper/build-show-bibles.py from verified Wikipedia leads (air
 *  dates, episode counts, networks, studios, creators, awards) plus
 *  established canon for season arcs and rosters. Rendered by the Stories
 *  view's Story Bible dialog. */
export interface ShowBible {
  show: string;
  short: string | null;
  franchise: string;
  years: string;
  aired: string;
  network: string;
  studio: string;
  creators: string;
  episodes: number;
  seasons: number;
  format: string;
  tagline: string | null;
  premise: string | null; // full premise (also the LLM backstory grounding)
  world: string | null;
  tone: string | null;
  themes: string[];
  ensemble: string | null;
  seasonArcs: { label: string; arc: string }[];
  continuity: string | null;
  legacy: string | null;
}

export interface EpisodeShowRollup {
  key: string;
  name: string;
  short: string;
  year: string;
  /** dropped from the payload (rendered nowhere) — optional so the API can omit */
  franchise?: string;
  episodes: number;
  seasons: number;
  avgRating: number;
  topEpisode: { id: string; title: string; rating: number } | null;
  premise: string | null; // world blurb (show bible) — the "World rules" line
  format: string; // episode format, e.g. "22-min episodes"
  bible: ShowBible | null; // full researched story bible (Stories "Bible" dialog)
}

// ---- Feature films (wiki cast-sheet integration) ----

/** One cast member on a film's cast sheet — hydrated from the vault at serve
 *  time (portrait, alignment, casting archetype). slug null = the roster
 *  entry has no vault character (display-only name). */
export interface FilmCastRef {
  slug: string | null;
  name: string;
  role: 'lead' | 'support' | 'oneshot';
  note: string | null;
  imagePath: string | null;
  btvaImage: string | null;
  /** hasImage/alignment dropped from the payload (rendered nowhere) */
  hasImage?: boolean;
  alignment?: string | null;
  roleType: string | null;
}

/** The researched story bible of one feature film (films.json "bible"
 *  object) — production facts verified against the film's Wikipedia record
 *  plus the writer-craft sections (world, tone, themes, ensemble, acts,
 *  continuity, legacy). Mirrors ShowBible's shape: aired→released,
 *  episodes/seasons→runtime, seasonArcs→acts. */
export interface FilmBible {
  directors: string;
  writers: string;
  music: string;
  runtime: string;
  released: string;
  world: string;
  tone: string;
  themes: string[];
  ensemble: string;
  acts: { label: string; arc: string }[];
  continuity: string;
  legacy: string;
}

/** A feature film of the animated universe (scraper/data/films.json) — the
 *  wiki aggregate cast pages ("Mask of the Phantasm Characters") integrated
 *  as structured cast sheets, plus the researched feature-film additions
 *  (Return of the Joker, Mystery of the Batwoman, The Batman vs. Dracula,
 *  Brainiac Attacks). id doubles as the library show key, so a film
 *  is a browsable title: Title chip, character Appearances row, cast filter. */
export interface FilmRecord {
  id: string; // e.g. 'motp' — library show key
  title: string;
  year: number;
  show: string; // continuity anchor (btas)
  franchise: string;
  format: string; // e.g. "Feature film · 76 min · theatrical"
  logline: string | null;
  premise: string | null;
  source: string | null; // cast-page / Wikipedia URL (attribution)
  cast: FilmCastRef[];
  /** researched story bible — null when the film has none yet */
  bible: FilmBible | null;
}

export interface EpisodesResponse {
  shows: EpisodeShowRollup[];
  episodes: EpisodeRecord[];
  /** feature-film cast sheets (wiki cast-page integration) */
  films: FilmRecord[];
}

/** One leaderboard row in the Fan Favorites view — a character with its
 *  researched 0-100 fan rating and the evidence behind it. */
export interface FanRow {
  slug: string;
  name: string;
  franchise: string | null;
  /** tier/alignment/roleType/hasImage are server-side board ingredients —
   *  optional because the payload trims them (the ledger UI never renders
   *  them; the portrait chain is imagePath || btvaImage) */
  tier?: 'main' | 'recurring' | 'guest';
  alignment?: string;
  roleType?: string | null;
  imagePath: string | null;
  hasImage?: boolean;
  btvaImage: string | null;
  fanScore: number;
  fanLabel: string | null;
  shows: string[];
  ep: { avg: number; top: number | null; topTitle: string | null; n: number | null; src?: string } | null;
  signals: string[];
  /** the four-part score breakdown (episodes / buzz / depth / prominence),
   *  each 0-100 — the composite's ingredients, for the transparency bar */
  parts?: { episodes: number; buzz: number; depth: number; prominence: number } | null;
  /** best matched YMMV quote — the actual "why fans love them" prose */
  quote?: string | null;
  /** fan-press citation count (buzz evidence) */
  articles?: number;
  /** rank + percentile among all scored vault characters (1 = highest) */
  rank?: number;
  pct?: number;
  /** 'extra' for background cast — lets boards separate named from unnamed */
  roleClass?: string;
}

export interface FanEpisode {
  title: string;
  rating: number;
  slug: string;
  name: string;
  /** unused by the UI — optional so the payload can trim it */
  fanScore?: number;
  tier: string;
  /** server-side join against the Episode table — the exact show key +
   *  episode id, so clicks deep-link without client-side title guessing */
  show?: string;
  epId?: string;
}

export interface FanTropeStat {
  key: string;
  title: string;
  count: number;
  lift: number;
  fans: string[];
  hasDesc: boolean;
}

export interface FanFavoritesResponse {
  methodology: {
    blurb: string;
    weights: { key: string; label: string; pct: number; hint: string }[];
    sources: string[];
    counts: { scored: number; withEpisodeData: number; withFanSignals: number; withArticleMentions: number };
    labelCounts: Record<string, number>;
    boosts: string[];
  };
  labelScale: { label: string; min: number }[];
  top: FanRow[];
  villains: FanRow[];
  heroes: FanRow[];
  oneOffs: FanRow[];
  antiheroes: FanRow[];
  cult: FanRow[];
  episodes: FanEpisode[];
  tropes: FanTropeStat[];
}

// ---- The Ledger (deterministic canon analytics) ----
// Route-local vocabulary for /api/ledger — shared here because the store,
// the component and the API must agree on the same projection.

/** A character on the Ledger's boards — identity + portrait chain. */
export interface LedgerCharLite {
  slug: string;
  name: string;
  franchise: string;
  tier: string;
  alignment: string;
  imagePath: string | null;
  btvaImage: string | null;
}

/** A cited episode — exact show key + episode id joined server-side, so a
 *  row deep-links straight into Stories without client-side title guessing. */
export interface LedgerEpisodeRef {
  title: string;
  rating: number;
  show: string;
  epId: string;
}

/** "Draws a Crowd" / counterweight row — a named character's linked-episode
 *  average measured against the episode-weighted baseline of the shows they
 *  appear in (Harley Quinn: avg 8.5 vs base 7.8 → delta +0.66). */
export interface LedgerMagnet extends LedgerCharLite {
  /** linked episodes in the Stories archive (board gate: ≥ 6) */
  eps: number;
  /** avg IMDb rating of those linked episodes */
  avg: number;
  /** their shows' episode-weighted average */
  base: number;
  /** avg − base, in IMDb points */
  delta: number;
  shows: string[];
}

/** "Proven Duos" row — two characters who share real screen time, ranked by
 *  how well their shared episodes rate (board gate: ≥ 3 shared episodes). */
export interface LedgerDuo {
  a: LedgerCharLite;
  b: LedgerCharLite;
  shared: number;
  avg: number;
  best: LedgerEpisodeRef | null;
}

/** "Story Patterns That Pay" row — an episode-tagged trope measured against
 *  the whole rated corpus (board gate: ≥ 8 tagged episodes). */
export interface LedgerTrope {
  key: string;
  title: string;
  count: number;
  avg: number;
  /** avg ÷ corpus average — 1.08 = +8% over baseline */
  lift: number;
  hasDesc: boolean;
  example: LedgerEpisodeRef | null;
}

export interface LedgerResponse {
  magnets: LedgerMagnet[];
  counterweights: LedgerMagnet[];
  duos: LedgerDuo[];
  tropes: LedgerTrope[];
  methodology: {
    blurb: string;
    counts: { episodes: number; rated: number; votes: number; appearanceRecords: number; duosIndexed: number };
    gates: string[];
    sources: string[];
  };
}

/** A single character's Ledger block, served on their dossier — the same
 *  numbers the boards rank, read out for one character. base/delta are null
 *  below the reliability gate (a two-episode delta is noise). */
export interface LedgerProfile {
  /** linked episodes in the Stories archive */
  eps: number;
  /** avg IMDb rating of those episodes */
  avg: number | null;
  /** their shows' episode-weighted average (null under the gate) */
  base: number | null;
  /** avg − base in IMDb points (null under the gate) */
  delta: number | null;
  /** their highest-rated linked episode */
  top: LedgerEpisodeRef | null;
  /** best-rated recurring screen partner (≥ 3 shared episodes) */
  duo: { partner: LedgerCharLite; shared: number; avg: number; best: LedgerEpisodeRef | null } | null;
}

export const SHOW_META: Record<string, { name: string; short: string; year: string }> = {
  btas: { name: 'Batman: The Animated Series', short: 'BTAS', year: '1992' },
  motp: { name: 'Batman: Mask of the Phantasm', short: 'Phantasm', year: '1993' },
  tnba: { name: 'The New Batman Adventures', short: 'TNBA', year: '1997' },
  subzero: { name: 'Batman & Mr. Freeze: SubZero', short: 'SubZero', year: '1998' },
  motb: { name: 'Batman: Mystery of the Batwoman', short: 'Batwoman', year: '2003' },
  beyond: { name: 'Batman Beyond', short: 'Beyond', year: '1999' },
  rotj: { name: 'Batman Beyond: Return of the Joker', short: 'ROTJ', year: '2000' },
  stas: { name: 'Superman: The Animated Series', short: 'STAS', year: '1996' },
  brainiac: { name: 'Superman: Brainiac Attacks', short: 'Brainiac', year: '2006' },
  spiderman: { name: 'Spider-Man (1994)', short: 'Spider-Man', year: '1994' },
  jl: { name: 'Justice League', short: 'JL', year: '2001' },
  batman2004: { name: 'The Batman', short: 'The Batman', year: '2004' },
  bvd: { name: 'The Batman vs. Dracula', short: 'vs. Dracula', year: '2005' },
  jlu: { name: 'Justice League Unlimited', short: 'JLU', year: '2004' },
  franchise: { name: 'DC / Batman Franchise', short: 'Franchise', year: '' },
};

export const ALIGNMENT_META: Record<string, { label: string; color: string; dot: string }> = {
  hero: { label: 'Hero', color: 'text-emerald-400', dot: 'bg-emerald-400' },
  villain: { label: 'Villain', color: 'text-rose-400', dot: 'bg-rose-400' },
  antihero: { label: 'Anti-Hero', color: 'text-amber-400', dot: 'bg-amber-400' },
  neutral: { label: 'Neutral', color: 'text-sky-300', dot: 'bg-sky-300' },
  unknown: { label: 'Unclassified', color: 'text-zinc-400', dot: 'bg-zinc-500' },
};

export const TIER_META: Record<string, { label: string; badge: string }> = {
  main: { label: 'Main Cast', badge: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  recurring: { label: 'Recurring', badge: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25' },
  guest: { label: 'Guest', badge: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/25' },
  // background-extras casting class (roleClass 'extra') — the unnamed pool
  extra: { label: 'Background', badge: 'bg-zinc-800/60 text-zinc-500 border-zinc-700/60' },
};

/** Appearances section badge — the role a character plays on a title:
 *  BTVA billing (main/recurring/guest), the film cast sheet, or the
 *  fan-wiki extended archive (one-shots, groups, creatures). */
export const SECTION_META: Record<string, { label: string; badge: string }> = {
  main: { label: 'Main Cast', badge: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  recurring: { label: 'Recurring', badge: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25' },
  guest: { label: 'Guest', badge: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/25' },
  film: { label: 'Film', badge: 'bg-rose-400/10 text-rose-300 border-rose-400/30' },
  wiki: { label: 'Extended Archive', badge: 'bg-zinc-800/60 text-zinc-500 border-zinc-700/60' },
};
