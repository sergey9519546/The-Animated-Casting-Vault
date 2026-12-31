/**
 * Cast-a-Story matcher — the vault's casting engine.
 *
 * Logline/premise → ranked, archetype-balanced cast slate with explainable
 * reasons. Fully local and deterministic: no LLM, no quota dependency.
 *
 * Signals blended per character:
 *   1. keyword recall — token overlap with the character's indexed fields
 *      (name, roleType, powers, tropes, personality, story hooks, backstory),
 *      semantically expanded through the domain lexicon (src/lib/lexicon.ts):
 *      "gumshoe" reads as detective, "unseen" as invisibility, and the reason
 *      line shows the mapping
 *   2. story-similarity — episodes (and feature films) whose logline/
 *      synopsis/tone share tokens with the premise contribute their focus
 *      casts (proven ensembles for that story shape)
 *   3. fan signal — fanScore/fanLabel as a tie-break "is this character
 *      actually interesting" boost
 *   4. tier prior — main/recurring characters are castable; guests surface
 *      only when the premise strongly matches them
 *   5. tone intents — genre/tone phrases in the premise ("heist comedy",
 *      "tragedy", "villain protagonist") tilt the field toward the
 *      archetypes/alignments that carry that story shape
 *
 * The slate is assembled into ROLE SLOTS (lead, antagonist, mentor…) with
 * three casting-director instincts on top:
 *   - named characters are guaranteed: if the premise names "Harley Quinn",
 *     she's in the slate, period
 *   - canon chemistry: candidates already sharing a show with a picked
 *     member get a bonus (proven pairings surface together)
 *   - every pick carries its evidence
 */
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { db } from '@/lib/db';
import { ensureCache, type CharacterRow } from '@/lib/character-cache';
import { archetypeOf } from '@/lib/archetype';
import { expansionsFor, readIntents, type Intent } from '@/lib/lexicon';

export interface MatchEpisode {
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
  matched: string[]; // tokens that drove the similarity
  film?: boolean;   // feature-film cast sheet, not an episode row
  year?: number;
}

export interface MatchPick {
  slot: string;          // "Lead", "Antagonist", …
  slotWhy: string;       // why they fit the slot
  reasons: string[];     // premise-level evidence
  epAnchor?: { title: string; rating: number | null; show: string }; // story-similar episode they carried
  character: MatchCharacter;
}

/** Character projection for match picks — the response used to ship full
 *  CharacterRows (wikiData, narrative, searchText…), ballooning a 10-pick
 *  slate to multi-megabytes. PickCards render summary fields only; this is
 *  the same projection /api/characters serves for grid cards (+ hooks and
 *  trope DNA, which the declared UI type carries). */
const PICK_FIELDS = [
  'id', 'slug', 'name', 'aliases', 'franchise', 'tier', 'roleClass', 'alignment', 'roleType',
  'shows', 'incarnations', 'imagePath', 'hasImage', 'btvaImage',
  'gallery', 'showCount', 'curated', 'backstory',
  'fanScore', 'fanLabel', 'storyHooks', 'tropes',
] as const;
export type MatchCharacter = Pick<CharacterRow, typeof PICK_FIELDS[number]>;
function toPickCharacter(row: CharacterRow): MatchCharacter {
  const out: any = {};
  for (const k of PICK_FIELDS) out[k] = (row as any)[k] ?? null;
  return out;
}

export interface MatchResult {
  slate: MatchPick[];
  alternates: MatchPick[];
  episodes: MatchEpisode[]; // "stories like yours" (episodes + films)
  tokens: string[];
  toneRead: string[];       // detected genre/tone intents ("heist", "tragedy")
  named: string[];          // premise-named characters locked into the slate
}

// ---------------------------------------------------------------- tokens

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'at', 'for',
  'with', 'by', 'from', 'into', 'onto', 'is', 'are', 'was', 'were', 'be',
  'been', 'being', 'am', 'has', 'have', 'had', 'do', 'does', 'did', 'will',
  'would', 'could', 'should', 'can', 'may', 'might', 'must', 'shall', 'this',
  'that', 'these', 'those', 'his', 'her', 'their', 'its', 'my', 'your', 'our',
  'he', 'she', 'they', 'it', 'we', 'you', 'i', 'who', 'whom', 'which', 'what',
  'when', 'where', 'why', 'how', 'all', 'any', 'both', 'each', 'few', 'more',
  'most', 'other', 'some', 'such', 'no', 'nor', 'not', 'only', 'own', 'same',
  'so', 'than', 'too', 'very', 'just', 'also', 'now', 'then', 'there', 'here',
  'about', 'after', 'again', 'against', 'before', 'below', 'above', 'up',
  'down', 'out', 'off', 'over', 'under', 'once', 'while', 'during', 'until',
  'must', 'story', 'tale', 'plot', 'character', 'characters', 'series',
  'episode', 'show', 'film', 'movie',
  // logline filler verbs/connectors — they match names & prose everywhere
  'old', 'new', 'young', 'back', 'starts', 'start', 'started', 'gets', 'get',
  'getting', 'goes', 'going', 'comes', 'coming', 'takes', 'take', 'taken',
  'finds', 'find', 'tries', 'try', 'wants', 'need', 'needs', 'makes', 'made',
  'turns', 'turn', 'becomes', 'become', 'learns', 'learn', 'discovers',
  'discover', 'begins', 'begin', 'keeps', 'keep', 'puts', 'put', 'brings',
  'bring', 'sees', 'see', 'knows', 'know', 'tells', 'tell', 'asks', 'ask',
  'gives', 'give', 'helps', 'help', 'saves', 'save', 'fight', 'fights',
  'fighting', 'one', 'two', 'three', 'first', 'last', 'next', 'man', 'woman',
  'men', 'women', 'thing', 'things', 'something', 'someone', 'anything',
  'everything', 'nothing', 'day', 'days', 'night', 'years', 'year', 'time',
  'life', 'world', 'way', 'ways', 'lot', 'really', 'actually', 'even', 'ever',
  'never', 'always', 'still', 'though', 'however', 'meanwhile', 'suddenly',
  'soon', 'later', 'earlier', 'finally', 'eventually', 'together', 'apart',
  'away', 'around', 'upon', 'among', 'between', 'behind', 'every',
  // second sweep: filler motion/causation verbs that survived round one
  'pulled', 'pulling', 'pull', 'pushed', 'pushing', 'targeting', 'targeted',
  'targets', 'forced', 'forcing', 'hired', 'hires', 'sent', 'sends', 'calls',
  'call', 'meets', 'meet', 'leaves', 'left', 'gone', 'goes', 'works', 'working',
  'work', 'job', 'jobs', 'done', 'doing', 'city', 'town', 'place', 'everyone',
  'nobody', 'somebody', 'anybody', 'must',
]);

export function tokenize(premise: string): string[] {
  // deaccent first: "protégé" → "protege" so accented premise words join the
  // lexicon instead of shattering into "prot" + "g" + "s"
  const raw = premise
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, ' ')
    .split(/\s+/);
  const out: string[] = [];
  const seen = new Set<string>();
  for (let t of raw) {
    t = t.replace(/^['-]+|['-]+$/g, '');
    if (t.length < 3 || STOPWORDS.has(t)) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

// ------------------------------------------------------- episode corpus

interface EpisodeRow {
  id: string; show: string; showName: string; season: number; episode: number;
  title: string; logline: string | null; synopsis: string | null;
  rating: number | null; votes: number; tone: string[]; tropes: string[];
  airDate: string | null;
  cast: Array<{ slug?: string; name?: string; role?: string; focus?: boolean }>;
}

interface EpisodeCacheState {
  at: number;
  rows: EpisodeRow[] | null;
  /** bumped by invalidate — a load in flight when sync lands must not commit
   *  its pre-sync rows afterwards (would pin stale data for a full TTL) */
  gen: number;
}

declare global {
  var __episodeCache: EpisodeCacheState | undefined;
}

const EP_CACHE_TTL = 5 * 60 * 1000; // same cadence as the /api/stories cache

const SHOW_ORDER: Record<string, number> = {
  btas: 0, tnba: 1, beyond: 2, stas: 3, jl: 4, jlu: 5, batman2004: 6, spiderman: 7,
};

function epState(): EpisodeCacheState {
  if (!globalThis.__episodeCache) globalThis.__episodeCache = { at: 0, rows: null, gen: 0 };
  return globalThis.__episodeCache;
}

export function invalidateEpisodeCache() {
  const s = epState();
  s.gen = (s.gen || 0) + 1;
  s.rows = null;
  s.at = 0;
  const f = filmState();
  f.gen = (f.gen || 0) + 1;
  f.rows = null;
  f.at = 0;
}

function parseJson<T>(v: string | null, fallback: T): T {
  if (!v) return fallback;
  try { return JSON.parse(v); } catch { return fallback; }
}

/** Episode corpus (cached) — shared with the scene-partner index. */
export async function loadEpisodes(): Promise<EpisodeRow[]> {
  const s = epState();
  if (s.rows && Date.now() - s.at < EP_CACHE_TTL) return s.rows;
  const gen = s.gen || 0;
  const rows = await db.episode.findMany();
  // sync invalidated while the query was out — commit nothing, reload with
  // the fresh generation instead of pinning pre-sync rows for a full TTL
  if (gen !== (s.gen || 0)) return loadEpisodes();
  s.rows = rows
    .map(r => ({
      id: r.id, show: r.show,
      showName: SHOW_NAME[r.show] || r.show,
      season: r.season, episode: r.episode, title: r.title,
      logline: r.logline, synopsis: r.synopsis, rating: r.rating,
      votes: r.votes, airDate: r.airDate,
      tone: parseJson<string[]>(r.tone, []),
      tropes: parseJson<string[]>(r.tropes, []),
      cast: parseJson<any[]>(r.characters, []),
    }))
    .sort((a, b) =>
      (SHOW_ORDER[a.show] ?? 9) - (SHOW_ORDER[b.show] ?? 9) || a.season - b.season || a.episode - b.episode);
  s.at = Date.now();
  return s.rows;
}

const SHOW_NAME: Record<string, string> = {
  btas: 'Batman: The Animated Series',
  tnba: 'The New Batman Adventures',
  beyond: 'Batman Beyond',
  stas: 'Superman: The Animated Series',
  jl: 'Justice League',
  jlu: 'Justice League Unlimited',
  batman2004: 'The Batman (2004)',
  spiderman: 'Spider-Man (1994)',
};

// ---------------------------------------------------------- film corpus

/** Feature films as pseudo-episodes for story-similarity: their logline +
 *  premise join the episode corpus, and their lead/support cast contributes
 *  proven picks ("stories like yours" now spans the vault's films too). */
interface FilmCacheState { at: number; rows: EpisodeRow[] | null; gen: number }
declare global { var __filmCache: FilmCacheState | undefined }
function filmState(): FilmCacheState {
  if (!globalThis.__filmCache) globalThis.__filmCache = { at: 0, rows: null, gen: 0 };
  return globalThis.__filmCache;
}

/** Film corpus (cached) — shared with the scene-partner index. */
export function loadFilmCorpusPublic(): EpisodeRow[] {
  return loadFilmCorpus();
}

function loadFilmCorpus(): EpisodeRow[] {
  const s = filmState();
  if (s.rows && Date.now() - s.at < EP_CACHE_TTL) return s.rows;
  const rows: EpisodeRow[] = [];
  try {
    const p = path.join(process.cwd(), 'scraper', 'data', 'films.json');
    if (existsSync(p)) {
      const raw = JSON.parse(readFileSync(p, 'utf-8')) as {
        films: Array<{
          id: string; title: string; logline?: string | null; premise?: string | null;
          cast: Array<{ slug: string; role?: string }>;
        }>;
      };
      for (const f of raw.films || []) {
        rows.push({
          id: `film-${f.id}`,
          show: f.id,
          showName: f.title,
          season: 0, episode: 0,
          title: f.title,
          logline: f.logline ?? null,
          synopsis: f.premise ?? null,
          rating: null,
          votes: 0,
          airDate: null,
          tone: [], tropes: [],
          cast: (f.cast || [])
            .filter(c => c.slug && c.role !== 'oneshot')
            .map(c => ({ slug: c.slug, focus: c.role === 'lead' })),
        });
      }
    }
  } catch { /* unreadable films file — films simply sit out the corpus */ }
  s.rows = rows;
  s.at = Date.now();
  return s.rows;
}

/** Reverse index: slug → filmography rows (shared with the detail API). */
export async function filmographyFor(slug: string) {
  const eps = await loadEpisodes();
  const out: Array<{
    id: string; show: string; showName: string; season: number; episode: number;
    title: string; logline: string | null; rating: number | null; votes: number; tone: string[];
    role: string | null; focus: boolean; airDate: string | null;
  }> = [];
  for (const e of eps) {
    const ref = e.cast.find(c => c.slug === slug);
    if (!ref) continue;
    out.push({
      id: e.id, show: e.show, showName: e.showName, season: e.season,
      episode: e.episode, title: e.title, logline: e.logline,
      rating: e.rating, votes: e.votes, tone: e.tone,
      role: ref.role || null, focus: ref.focus === true, airDate: e.airDate,
    });
  }
  return out;
}

// ----------------------------------------------------- precomputed fields

interface MatchField { w: number; t: string; label: string }
type FieldBundle = MatchField[];

/** Per-character field strings are expensive to rebuild (10 fields × the
 *  whole vault) — cache them per cache load. The character cache hands back
 *  the same array instance until invalidated, so a WeakMap keyed on it stays
 *  fresh across syncs. */
const bundleCache = new WeakMap<object, Map<string, FieldBundle>>();

function buildFields(c: CharacterRow): FieldBundle {
  return [
    { w: 120, label: 'name', t: (c.name || '').toLowerCase() },
    { w: 70, label: 'aliases', t: (c.aliases || []).join(' ').toLowerCase() },
    { w: 48, label: 'role', t: (c.roleType || '').toLowerCase() },
    { w: 34, label: 'powers', t: (c.powers || []).join(' ').toLowerCase() },
    { w: 30, label: 'tropes', t: (c.tropes || []).join(' ').toLowerCase() },
    { w: 22, label: 'shows', t: (c.shows || []).map((s: any) => s.showName || '').join(' ').toLowerCase() },
    { w: 14, label: 'personality', t: (c.personality || '').toLowerCase() },
    { w: 12, label: 'story hooks', t: (c.storyHooks || []).join(' ').toLowerCase() },
    { w: 8, label: 'backstory', t: (c.backstory || '').toLowerCase().slice(0, 4000) },
    { w: 8, label: 'casting notes', t: (c.proDescription || '').toLowerCase().slice(0, 3000) },
  ];
}

function fieldBundles(rows: CharacterRow[]): Map<string, FieldBundle> {
  let m = bundleCache.get(rows);
  if (!m) {
    m = new Map();
    for (const c of rows) m.set(c.slug, buildFields(c));
    bundleCache.set(rows, m);
  }
  return m;
}

// -------------------------------------------------------- named entities

/** Generic name words that must never trigger the name guarantee — dozens of
 *  vault characters are literally named "Doctor", "Detective", "Guard"… */
const GENERIC_NAME_WORDS = new Set([
  'doctor', 'detective', 'guard', 'reporter', 'pilot', 'captain', 'general',
  'judge', 'teacher', 'mother', 'father', 'master', 'mister', 'commissioner',
  'nurse', 'officer', 'professor', 'mayor', 'doctor', 'wayne', 'pennyworth',
]);

interface NameIndex {
  phrases: Array<{ phrase: string; slug: string }>; // multi-word names ("harley quinn")
  words: Map<string, string>;                        // distinctive single words ("joker")
}
const nameIndexCache = new WeakMap<object, NameIndex>();

function buildNameIndex(rows: CharacterRow[]): NameIndex {
  const bySlugPrev = new Map(rows.map(r => [r.slug, r] as [string, CharacterRow]));
  const phrases: NameIndex['phrases'] = [];
  const words = new Map<string, string>();
  const clean = (s: string) => s
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  for (const c of rows) {
    if (c.roleClass === 'extra') continue; // "Guard 1" is not a nameable lead
    const primary = (c.name || '').split(' / ')[0].trim();
    const names = [primary, ...(c.aliases || []).slice(0, 6)];
    for (const n of names) {
      const t = clean(String(n));
      if (!t) continue;
      if (t.includes(' ') || t.length >= 8) {
        if (t.length >= 6) phrases.push({ phrase: t, slug: c.slug });
      } else if (t.length >= 5 && !GENERIC_NAME_WORDS.has(t) && !STOPWORDS.has(t)) {
        // 2026-12-31: a shared name word ("batman" is claimed by the main
        // Batman AND one-shot variants like "Batman (Kirk Langstrom)") must
        // resolve to the most prominent bearer — main > recurring > guest,
        // then fanScore. The old first-row-wins rule trusted the cache's
        // row order, letting a guest-tier variant steal the name guarantee
        // while the real character landed in a lesser slot.
        const prev = words.get(t);
        if (!prev) {
          words.set(t, c.slug);
        } else {
          const tierRank = (tier: string) => tier === 'main' ? 0 : tier === 'recurring' ? 1 : 2;
          const prevRow = bySlugPrev.get(prev);
          if (prevRow && (
            tierRank(c.tier) < tierRank(prevRow.tier) ||
            (tierRank(c.tier) === tierRank(prevRow.tier) && c.fanScore > prevRow.fanScore)
          )) {
            words.set(t, c.slug);
          }
        }
      }
    }
  }
  return { phrases, words };
}

function nameIndex(rows: CharacterRow[]): NameIndex {
  let idx = nameIndexCache.get(rows);
  if (!idx) {
    idx = buildNameIndex(rows);
    nameIndexCache.set(rows, idx);
  }
  return idx;
}

/** Characters the premise names outright — they get guaranteed slate slots. */
function detectNamed(premise: string, rows: CharacterRow[]): string[] {
  const idx = nameIndex(rows);
  const text = premise
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9\s'-]/g, ' ');
  const found: string[] = [];
  const seen = new Set<string>();
  // full-name phrases first (highest precision)
  for (const { phrase, slug } of idx.phrases) {
    if (found.length >= 3) break;
    if (seen.has(slug)) continue;
    if (new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text)) {
      found.push(slug);
      seen.add(slug);
    }
  }
  // distinctive single words ("joker", "harley", "alfred") for the rest
  if (found.length < 3) {
    for (const tok of text.split(/\s+/)) {
      if (found.length >= 3) break;
      const slug = idx.words.get(tok.replace(/^['-]+|['-]+$/g, ''));
      if (slug && !seen.has(slug)) {
        found.push(slug);
        seen.add(slug);
      }
    }
  }
  return found;
}

// ------------------------------------------------------------ matching

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Compiled word-boundary regexes, cached — expansion multiplies the number
 *  of distinct words tested per request into the tens of thousands and
 *  recompiling them every time dominated the whole match. Bounded FIFO
 *  (2k entries): premise text is attacker-shaped free text and an unbounded
 *  cache would grow for the process lifetime. */
const RE_CACHE_MAX = 2000;
const reCache = new Map<string, RegExp>();
function wordRe(w: string): RegExp {
  let re = reCache.get(w);
  if (!re) {
    re = new RegExp(`\\b${esc(w)}`);
    reCache.set(w, re);
    if (reCache.size > RE_CACHE_MAX) {
      reCache.delete(reCache.keys().next().value as string);
    }
  }
  return re;
}

function hits(field: string, tok: string): boolean {
  // substring pre-check first — the regex can only match if the plain
  // substring exists, and includes() is ~50x cheaper than a regex test
  if (!field.includes(tok)) return false;
  return wordRe(tok).test(field);
}

/** Score one character's field bundle against the premise tokens (with
 *  lexicon expansions). OR semantics (any hit counts; more + rarer-field hits
 *  rank higher). Returns score + human-readable evidence. */
function scoreCharacter(bundle: FieldBundle, tokens: string[]) {
  let score = 0;
  const byLabel = new Map<string, string[]>();
  for (const tok of tokens) {
    // semantic expansion: a lexicon token tests every sibling in its concept
    const words = expansionsFor(tok);
    let best = 0; let bestLabel = ''; let hitWord = '';
    for (const f of bundle) {
      for (const w of words) {
        if (hits(f.t, w)) {
          const expanded = w !== tok;
          // expansion is a semantic bridge, not a literal match — discount it
          // so a guest literally named "Robber" can't outrank Catwoman's
          // literal thief roleType off a "heist" token. Names discount
          // hardest (their literal weight is the highest).
          const weight = expanded
            ? (f.label === 'name' || f.label === 'aliases' ? 45 : Math.round(f.w * 0.65))
            : f.w;
          if (weight > best) { best = weight; bestLabel = f.label; hitWord = w; }
          break;
        }
      }
    }
    if (best > 0) {
      score += best;
      const arr = byLabel.get(bestLabel) || [];
      arr.push(hitWord !== tok ? `${tok} → ${hitWord}` : tok);
      byLabel.set(bestLabel, arr);
    }
  }
  const reasons: string[] = [];
  const labelOrder = ['name', 'aliases', 'role', 'powers', 'tropes', 'story hooks', 'personality', 'casting notes', 'shows', 'backstory'];
  for (const label of labelOrder) {
    const toks = byLabel.get(label);
    if (toks?.length) {
      const shown = toks.slice(0, 3).map(t => `"${t}"`).join(', ');
      reasons.push(
        label === 'name' || label === 'aliases'
          ? `name matches ${shown}`
          : label === 'role'
            ? `casting type: ${shown}`
            : `${label} echo ${shown}`
      );
    }
  }
  return { score, reasons };
}

/** Episode/film similarity: token hits across logline/title/synopsis/tone,
 *  with a light IMDb-rating tilt toward beloved episodes. */
function scoreEpisode(e: EpisodeRow, tokens: string[]) {
  const hay = {
    logline: (e.logline || '').toLowerCase(),
    title: (e.title || '').toLowerCase(),
    synopsis: (e.synopsis || '').toLowerCase().slice(0, 3000),
    tone: e.tone.join(' ').toLowerCase(),
    tropes: e.tropes.join(' ').toLowerCase().slice(0, 1500),
  };
  let score = 0;
  const matched: string[] = [];
  for (const tok of tokens) {
    const words = expansionsFor(tok);
    let hit = 0;
    for (const w of words) {
      if (hits(hay.logline, w)) hit += 6;
      if (hits(hay.title, w)) hit += 4;
      if (hits(hay.tone, w)) hit += 3;
      if (hits(hay.synopsis, w)) hit += 2;
      if (hits(hay.tropes, w)) hit += 2;
      if (hit > 0) break;
    }
    if (hit > 0) { score += hit; matched.push(tok); }
  }
  if (score > 0 && typeof e.rating === 'number') score += (e.rating - 7) * 0.8;
  return { score, matched };
}

// ----------------------------------------------------------- slot model

interface SlotSpec {
  label: string;
  why: string;
  satisfies: (c: CharacterRow, arch: string) => boolean;
}

const isVillain = (c: CharacterRow) => c.alignment === 'villain' || c.alignment === 'antihero';
const isHero = (c: CharacterRow) => c.alignment === 'hero' || c.alignment === 'antihero';

/** Ordered slot templates — the first N are used for a cast of size N,
 *  so small casts keep the essentials (lead + antagonist + wildcard). */
const SLOTS: SlotSpec[] = [
  {
    label: 'Lead', why: 'carries the premise',
    satisfies: c => isHero(c) && ['main', 'recurring'].includes(c.tier),
  },
  {
    label: 'Antagonist', why: 'gives the premise its pressure',
    satisfies: c => isVillain(c) && ['main', 'recurring'].includes(c.tier),
  },
  {
    label: 'Wildcard', why: 'unpredictable energy to disrupt the middle',
    satisfies: c => isVillain(c) || c.alignment === 'neutral' || ['thieves', 'monsters', 'mystic'].includes(archetypeOf(c.roleType)),
  },
  {
    label: 'Heart', why: 'emotional grounding for the lead',
    satisfies: c => isHero(c) || c.alignment === 'neutral',
  },
  {
    label: 'Mentor', why: 'seasoned voice the lead measures against',
    satisfies: c => ['main', 'recurring'].includes(c.tier) && ['law-order', 'science', 'medicine', 'business', 'royalty', 'civilians'].includes(archetypeOf(c.roleType)),
  },
  {
    label: 'Comic relief', why: 'pacing valve between the heavy scenes',
    satisfies: c => ['arts', 'media', 'civilians', 'youth'].includes(archetypeOf(c.roleType)) || c.alignment === 'neutral',
  },
  {
    label: 'Wildcard', why: 'a second destabilizer for the back half',
    satisfies: () => true,
  },
  {
    label: 'Ensemble', why: 'reliable presence to anchor subplots',
    satisfies: () => true,
  },
  {
    label: 'Deep cut', why: 'fan-press favorite the faithful will talk about',
    satisfies: () => true,
  },
  {
    label: 'Ensemble', why: 'rounds out the world',
    satisfies: () => true,
  },
];

interface Candidate {
  row: CharacterRow;
  base: number;            // keyword recall score (with intent tilts)
  reasons: string[];       // premise evidence
  epAnchor?: { title: string; rating: number | null; show: string };
  epBoost: number;         // story-similarity boost
  fanBoost: number;
  total: number;
}

/** Intent tilts for one candidate — archetype/alignment bonuses from the
 *  detected genre/tone intents, plus the crossover special case. */
function intentTiltFor(row: CharacterRow, intents: Intent[]): { pts: number; labels: string[] } {
  const arch = archetypeOf(row.roleType);
  let pts = 0;
  const labels: string[] = [];
  for (const it of intents) {
    let p = 0;
    p += it.tilt.archetypes?.[arch] || 0;
    p += it.tilt.alignments?.[row.alignment] || 0;
    if (it.key === 'crossover' && (row.showCount >= 2 || row.incarnations >= 2)) p += 12;
    if (p >= 10) { pts += p; labels.push(it.label); }
  }
  return { pts, labels };
}

/** Blend: recall is the spine; episode provenance and fan signal tilt ties. */
function blended(c: Candidate) {
  const tierPrior = c.row.tier === 'main' ? 30 : c.row.tier === 'recurring' ? 14 : 0;
  return c.base + c.epBoost + c.fanBoost + tierPrior;
}

export async function matchCast(premise: string, size = 6): Promise<MatchResult> {
  const tokens = tokenize(premise);
  const intents = readIntents(premise);
  const n = Math.max(3, Math.min(10, Math.round(size)));
  const empty: MatchResult = { slate: [], alternates: [], episodes: [], tokens, toneRead: intents.labels, named: [] };
  if (tokens.length === 0) return empty;

  const allChars = await ensureCache();
  const episodes = await loadEpisodes();
  const films = loadFilmCorpus();
  const bundles = fieldBundles(allChars);

  // all match tokens: premise tokens + concept tokens contributed by intents
  const allTokens = [...tokens];
  for (const t of intents.tokens) {
    if (!allTokens.includes(t)) allTokens.push(t);
  }

  // 0) premise-named characters — guaranteed slate members
  const namedSlugs = detectNamed(premise, allChars);

  // 1) story-similar episodes + films
  const epScores = [...episodes, ...films]
    .map(e => ({ e, ...scoreEpisode(e, allTokens) }))
    .filter(s => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  // focus casts of similar stories: proven picks for this story shape
  const epCastScore = new Map<string, { score: number; anchor: { title: string; rating: number | null; show: string } }>();
  for (const s of epScores) {
    const anchor = { title: s.e.title, rating: s.e.rating, show: s.e.showName };
    const focus = s.e.cast.filter(c => c.focus && c.slug);
    const carry = s.e.cast.filter(c => c.slug && !c.focus);
    for (const c of focus) {
      const prev = epCastScore.get(c.slug!);
      const add = 55 * (s.score / Math.max(1, epScores[0].score));
      epCastScore.set(c.slug!, {
        score: (prev?.score || 0) + add,
        anchor: prev && prev.score >= add ? prev.anchor : anchor,
      });
    }
    for (const c of carry) {
      const prev = epCastScore.get(c.slug!);
      const add = 18 * (s.score / Math.max(1, epScores[0].score));
      // carry cast (non-focus) gets the modest 18-weight best-episode boost —
      // the old code computed `add` then stored 0, so these entries carried
      // zero boost yet still claimed "carried a similar story" in reasons
      if (!prev || prev.score < add) epCastScore.set(c.slug!, { score: Math.max(prev?.score || 0, add), anchor: prev?.anchor || anchor });
    }
  }

  // 2) vault-wide recall + intent tilts + boosts
  const candidates: Candidate[] = [];
  for (const row of allChars) {
    const { score, reasons } = scoreCharacter(bundles.get(row.slug) || buildFields(row), allTokens);
    const ep = epCastScore.get(row.slug);
    const epBoost = ep ? ep.score : 0;
    const tilt = intentTiltFor(row, intents.intents);
    if (score === 0 && epBoost === 0 && tilt.pts === 0) continue;

    const fan = row.fanScore || 0;
    const fanBoost = fan >= 78 ? 26 : fan >= 60 ? 12 : fan >= 45 ? 5 : 0;
    const fanReasons: string[] = [];
    const fd: any = row.fanData;
    if (fd?.label && ['Fan Favorite', 'Beloved', 'Cult Favorite', 'Fan-Approved'].includes(fd.label)) {
      fanReasons.push(`fan research: ${fd.label.toLowerCase()} (score ${fan})`);
    }
    if (ep) {
      reasons.unshift(
        `carried a similar story, "${ep.anchor.title}"${ep.anchor.rating ? ` (${ep.anchor.rating.toFixed(1)} IMDb)` : ''}`
      );
    }
    if (tilt.labels.length > 0) {
      reasons.push(`tone fit: ${tilt.labels.join(' + ')}`);
    }
    const cand: Candidate = {
      row, base: score + tilt.pts, reasons: [...reasons, ...fanReasons].slice(0, 4),
      epAnchor: ep?.anchor, epBoost, fanBoost, total: 0,
    };
    cand.total = blended(cand);
    candidates.push(cand);
  }

  candidates.sort((a, b) => b.total - a.total);

  const matchedEpisodes: MatchEpisode[] = epScores.map(s => ({
    id: s.e.id, show: s.e.show, showName: s.e.showName, season: s.e.season,
    episode: s.e.episode, title: s.e.title, logline: s.e.logline,
    rating: s.e.rating, tone: s.e.tone, score: Math.round(s.score),
    matched: s.matched.slice(0, 4),
    film: s.e.id.startsWith('film-') || undefined,
  }));

  // 3) slate assembly.
  // Zero candidates and no named characters = the premise shared no
  // vocabulary with the vault — the caller should tell the user (422) rather
  // than fake a fan-favorite slate.
  if (candidates.length === 0 && namedSlugs.length === 0) {
    return { ...empty, episodes: matchedEpisodes };
  }
  const candBySlug = new Map(candidates.map(c => [c.row.slug, c]));
  const picked = new Set<string>();
  const slate: MatchPick[] = [];
  let slotIdx = 0;

  // 3a) named characters first — the writer asked for them by name. They
  // count INSIDE the requested size (the hard cap below), never on top of
  // it: detectNamed stops at 3 names and n ≥ 3, so the slice is an invariant
  // guard, not a trim the reader can ever see.
  for (const slug of namedSlugs.slice(0, n)) {
    const row = allChars.find(c => c.slug === slug);
    if (!row) continue;
    const scored = candBySlug.get(slug);
    const slot = SLOTS[Math.min(slotIdx, SLOTS.length - 1)];
    slotIdx++;
    picked.add(slug);
    slate.push({
      slot: slot.label,
      slotWhy: 'you named them in the premise',
      reasons: ['named in your premise', ...(scored ? scored.reasons.slice(0, 2) : [])].slice(0, 3),
      epAnchor: scored?.epAnchor,
      character: toPickCharacter(row),
    });
  }

  // 3b) slot fill with progressive relaxation + canon-chemistry bonus:
  //     candidates sharing a show with an already-picked member get a boost —
  //     proven pairings surface together, and the reason says so
  const pickedPartners = new Map<string, string>(); // showKey → picked member's first name
  // picks project to MatchCharacter (slim), so syncPartners takes the
  // structural minimum it actually reads
  const syncPartners = (c: { shows?: any[]; name?: string }) => {
    for (const s of c.shows || []) {
      if (s?.show && !pickedPartners.has(s.show)) {
        pickedPartners.set(s.show, String(c.name || '').split(' / ')[0]);
      }
    }
  };
  for (const p of slate) syncPartners(p.character);

  // hard cap: the requested size IS the slate's final length — named picks
  // count inside it, never on top of it. The UI's 4/6/8 chips promise those
  // exact sizes, and the old max(n, slate.length, slate.length + 3) inflated
  // a "4" with two named characters into a 5-pick slate. The fill loop
  // starts at slotIdx (already advanced past the named picks), so it fills
  // exactly the remaining n − slate.length slots; the slot labels stay the
  // first-N template ("the first N are used for a cast of size N").
  const nFinal = n;
  const pool = candidates.slice(0, 120); // deep enough for constraint slack
  for (; slotIdx < nFinal && slotIdx < SLOTS.length; slotIdx++) {
    const slot = SLOTS[slotIdx];
    const adjust = (c: Candidate) => {
      let bonus = 0;
      const withNames: string[] = [];
      for (const s of c.row.shows || []) {
        const partner = s?.show ? pickedPartners.get(s.show) : undefined;
        if (partner && !withNames.includes(partner)) withNames.push(partner);
      }
      bonus = Math.min(2, withNames.length) * 22;
      return { c, adj: c.total + bonus, withNames: withNames.slice(0, 2) };
    };
    const ranked = pool
      .filter(c => !picked.has(c.row.slug))
      .map(adjust)
      .sort((a, b) => b.adj - a.adj);
    let choice = ranked.find(r => slot.satisfies(r.c.row, archetypeOf(r.c.row.roleType)))
      || ranked.find(r => isHero(r.c.row) || isVillain(r.c.row))
      || ranked[0];
    // last resort (tiny premise): highest fanSignal characters, slot-agnostic
    if (!choice) {
      const row = allChars
        .filter(c => !picked.has(c.slug) && ['main', 'recurring'].includes(c.tier))
        .sort((a, b) => (b.fanScore || 0) - (a.fanScore || 0))[0];
      if (!row) break;
      const cand: Candidate = {
        row, base: 0,
        reasons: [`vault favorite, ${row.fanData?.label?.toLowerCase() || 'fan-rated'} (score ${row.fanScore})`],
        epBoost: 0, fanBoost: 0, total: 0,
      };
      choice = { c: cand, adj: 0, withNames: [] };
    }
    picked.add(choice.c.row.slug);
    syncPartners(choice.c.row);
    const reasons = choice.c.reasons.length ? [...choice.c.reasons] : ['strong overall fit for the premise'];
    if (choice.withNames.length > 0) {
      reasons.splice(1, 0, `canon history with ${choice.withNames.join(' & ')}`);
    }
    slate.push({
      slot: slot.label,
      slotWhy: slot.why,
      reasons: reasons.slice(0, 4),
      epAnchor: choice.c.epAnchor,
      character: toPickCharacter(choice.c.row),
    });
  }

  // alternates: next-best, archetype-diverse, never duplicating the slate
  const alternates: MatchPick[] = [];
  const archSeen = new Set<string>(slate.map(p => archetypeOf(p.character.roleType)));
  for (const c of candidates) {
    if (alternates.length >= 6) break;
    if (picked.has(c.row.slug)) continue;
    const arch = archetypeOf(c.row.roleType);
    if (archSeen.has(arch)) continue;
    archSeen.add(arch);
    alternates.push({
      slot: 'Alternate',
      slotWhy: 'swap-in if the slate skews too familiar',
      reasons: c.reasons.length ? c.reasons : ['nearby match'],
      epAnchor: c.epAnchor,
      character: toPickCharacter(c.row),
    });
  }

  return {
    slate,
    alternates,
    episodes: matchedEpisodes,
    tokens,
    toneRead: intents.labels,
    named: namedSlugs,
  };
}
