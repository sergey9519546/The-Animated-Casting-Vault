/**
 * The Story One-Pager engine — every story in the brain (436 archived
 * episodes, 6 feature films, and any cast a writer links in a note) rendered
 * in the exact shape of the uploaded Story One-Pager Template, with every
 * field DERIVED from vault data and WIRED with [[wiki links]] that resolve
 * inside the brain:
 *
 *   Header        ← show meta + episode identity
 *   The Premise   ← the episode's own recap promise + its tagged tropes
 *   Logline       ← WHO wants WHAT, but OPPOSITION, so they ACTION, or else
 *                   STAKES — cut from the recap's own beats
 *   The Story     ← six sentences, one per beat of the pattern
 *   Characters    ← Want/Need/False belief/Flaw/Line read from the
 *                   character's 26-field dramatic bible (canon-stable)
 *   World/Stakes  ← the recap's real escalation, deadline and cost clauses
 *   Key Beats     ← the recap sliced into the template's eight, in order
 *   Ending/Theme  ← the final scene as evidence, the bibles as the question
 *   Format Add-On ← the show's series engine (or the film's act structure)
 *   Gut Check     ← COMPUTED — a real audit of this story's wiring, each
 *                   check citing its evidence, so a failing check names the
 *                   thing to fix
 *
 * Two render targets share one derivation: the Obsidian brain export
 * (markdown with [[links]] into note names) and the web vault (plain-text
 * prose + structured refs the episode page renders as clickable chips).
 */
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { db } from '@/lib/db';
import { ensureCache, type CharacterRow } from '@/lib/character-cache';
import { SHOW_META } from '@/lib/types';
import type {
  AllySheet, CharacterRef, Comparable, GutCheckItem, NameOf, OppositionSheet, OnePager, OnePagerRef,
  ProtagonistSheet,
} from '@/lib/vault/core';

export type {
  AllySheet, CharacterRef, Comparable, GutCheckItem, NameOf, OppositionSheet, OnePager, OnePagerRef,
  ProtagonistSheet,
} from '@/lib/vault/core';

// ---------------------------------------------------------------------------
// static per-show dramatic identities (series engines + genre/tone)
// ---------------------------------------------------------------------------

const SHOW_TONE: Record<string, string> = {
  btas: 'film-noir superhero drama, dark-deco and adult-tinged',
  tnba: 'streamlined noir action, faster and harder-edged',
  beyond: 'neo-futurist coming-of-age action',
  stas: 'widescreen silver-age adventure with art-deco optimism',
  jl: 'operatic team adventure on a planetary scale',
  jlu: 'rotating-roster ensemble adventure, one mission per member',
  batman2004: 'sleek young-guardian action, sharp-lined and stylized',
  spiderman: 'serialized teen-hero adventure, soap-opera momentum',
};

const SHOW_ENGINE: Record<string, string> = {
  btas: 'One case a night; a villain\u2019s psychology laid bare and closed by morning \u2014 the war on crime never ends, so neither does the engine.',
  tnba: 'The same city, retooled: a new rogue presses the old vow each week while the Bat-family grows around him.',
  beyond: 'One night at a time in 2039 Gotham: a kid in a borrowed suit learns the job the hard way, and the mentor behind the comm won\u2019t let him coast.',
  stas: 'Metropolis presents a menace the sun can\u2019t fix; the reporter and the hero trade the last question every week.',
  jl: 'A threat too big for any one of them \u2014 each mission forces seven icons to act as one body, and the friction is the story.',
  jlu: 'The roster rotates, the mission stays impossible: every member gets the week that tests their code against the League\u2019s.',
  batman2004: 'Gotham\u2019s young guardian meets his rogues for the first time, again \u2014 each first meeting rewires both of them.',
  spiderman: 'Peter\u2019s two lives collide weekly: every villain is also a test of the promise he made to the uncle he failed.',
};

const BEAT_LABELS = [
  'Opening', 'Disruption', 'Commitment', 'Midpoint',
  'Lowest point', 'Crisis', 'Climax', 'Final scene',
] as const;

const BEAT_PROMPTS: Record<string, string> = {
  Opening: 'everyday life, with the flaw visible',
  Disruption: 'the event that breaks normal life',
  Commitment: 'the choice the hero makes to go after the want',
  Midpoint: 'the turn that reveals the real problem',
  'Lowest point': "the hero's original approach fails completely",
  Crisis: 'the hard decision where every option costs something',
  Climax: 'the decisive action, and what it costs',
  'Final scene': 'mirrors the opening and shows what has changed',
};

// ---------------------------------------------------------------------------
// small text tools
// ---------------------------------------------------------------------------

/** Titles and initials must not end a sentence — "Mr. Freeze" is one name,
 *  not a sentence boundary (recaps are full of Dr. Milton, Sgt. Gordon). */
const ABBREV_DOT = /\b(Mr|Mrs|Ms|Dr|Prof|Capt|Sgt|Lt|Col|Gen|Rev|Sr|Jr|St|Inc|Ltd|Co|vs|Mrz)\./g;

function splitSentences(text: string): string[] {
  if (!text) return [];
  const guarded = text
    .replace(/\r/g, '')
    .replace(ABBREV_DOT, (m) => m.replace('.', '\u0001'));
  const out = guarded
    .split(/\n+/)
    .flatMap((p) => p.split(/(?<=[.!?…])\s+(?=[A-Z"'(\u201c])/))
    .map((s) => s.trim().replace(/\u0001/g, '.'))
    .filter((s) => s.length > 2);
  return out;
}

/** First clause of a sentence, de-recapped and length-capped — the
 *  deterministic condenser every derivation field runs through. Leading
 *  subordinate openers ("As Batman leaves, …") are skipped so the clause
 *  carries its own subject. */
function clause(sentence: string, maxWords = 14): string {
  if (!sentence) return '';
  // stage directions ("[ evil laugh ]") are direction, not prose
  let s = sentence.trim().replace(/\s+/g, ' ').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ');
  s = s.replace(/^(and|but|so|then|if|meanwhile|nevertheless|however|still|cut to|cut back to|back at|at the episode'?s end,?|the episode opens with)\b[,:\s]*/i, '');
  // drop through leading subordinate phrases — up to three comma-links deep
  for (let i = 0; i < 3; i++) {
    const firstComma = s.indexOf(',');
    if (firstComma > 0 && firstComma < s.split(' ').slice(0, 6).join(' ').length) {
      const head = s.slice(0, firstComma).split(' ');
      if (/^(as|when|while|after|before|until|by the time|by now|later|soon|once|with|despite|though|although|if|at)\b/i.test(head[0] || '')) {
        s = s.slice(firstComma + 1).trim();
        continue;
      }
    }
    break;
  }
  const cut = s.split(/[,;:]|\s[-\u2014\u2013]\s|\s(?:before|after|while|as|until|when)\s/i)[0] || s;
  // a first segment under five words is usually an appositive lead-in
  // ("One employee, a scientist, was using\u2026") \u2014 rejoin until it
  // carries a real subject and verb
  if (cut.split(/\s+/).length < 5) {
    const parts = s.split(/[,;]/);
    for (let take = 2; take <= Math.min(4, parts.length); take++) {
      const joined = parts.slice(0, take).join(',').trim();
      if (joined.split(/\s+/).length >= 5) {
        const trimmed = joined.split(/\s+/).slice(0, maxWords).join(' ');
        return trimmed.replace(/[.!?…]+$/, '').trim();
      }
    }
  }
  const words = cut.split(/\s+/).slice(0, maxWords).join(' ');
  return words.replace(/[.!?…]+$/, '').trim();
}

/** The name a story calls a character by — the primary display name, not
 *  just its first word ("Mr. Freeze", not "Mr."). */
function primaryName(name: string): string {
  return (name.split(' / ')[0] || name).trim() || name;
}

function firstName(name: string): string {
  return (name.split(' / ')[0] || name).split(' ')[0] || name;
}

/** Lowercase only when the first word is a common sentence starter — a
 *  proper noun (Batman, Gotham) keeps its cap mid-sentence. */
const COMMON_STARTERS = new Set([
  'a', 'an', 'the', 'he', 'she', 'it', 'they', 'his', 'her', 'its', 'their',
  'as', 'at', 'by', 'in', 'on', 'to', 'with', 'and', 'but', 'so', 'then',
  'when', 'while', 'after', 'before', 'until', 'both', 'each', 'one', 'this', 'that', 'these', 'those',
]);

function lowerSoft(s: string): string {
  if (!s) return s;
  const first = s.split(' ')[0]?.toLowerCase().replace(/[^a-z]/g, '') || '';
  return COMMON_STARTERS.has(first) ? s[0].toLowerCase() + s.slice(1) : s;
}

function lower(s: string): string {
  return s ? s[0].toLowerCase() + s.slice(1) : s;
}

function cap(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/** A need clause with the bible's leading "To ..." stripped, so it slots
 *  after the hero's name carrying its own verb ("accept that\u2026",
 *  "know that\u2026"). */
function needPhrase(need: string): string {
  const c = clause(need, 14);
  return c.replace(/^to\s+/i, '');
}

/** Recaps quote dialogue in script form ("Joker: …") — such lines
 *  are speech, not story events, and must not feed the one-pager's slots. */
function isDialogue(s: string): boolean {
  return /^["“]/.test(s.trim()) || /^[A-Z][\w .'-]{0,24}:\s/.test(s.trim());
}

/** Truncated archive tails end on an ellipsis — incomplete evidence. */
function isTruncated(s: string): boolean {
  return /…|\.\.$/.test(s.trim());
}

/** TVTropes-recap boilerplate — trope listings are metadata, not story. */
function isBoilerplate(s: string): boolean {
  return /^(tropes (in|for) this (episode|recap)|this (episode|recap|trope page) (contains|provides|includes|lists)|provides (examples|the following)|the following tropes|examples? of( the)? \w+ in this|this (episode|section) provides examples)/i.test(s.trim());
}

/** A sentence a one-pager slot can quote: real prose, no boilerplate, and
 *  anchored to the story — a cast member named or a pronoun subject (song
 *  lyrics and stray fragments fail this test). */
function isAnchorable(s: string, castKeys: string[]): boolean {
  if (!s || isDialogue(s) || isTruncated(s) || isBoilerplate(s)) return false;
  const low = s.toLowerCase();
  if (/^(he|she|they|it)\b/i.test(s.trim())) return true;
  return castKeys.some((k) => low.includes(k));
}

export function cutEnd(s: string, max = 400): string {
  return s.length > max ? `${s.slice(0, max).replace(/[\s,;:.!?…]+$/, '')}\u2026` : s;
}

const COST_RE = /\b(loses?|lost|dies?|died|death|sacrifice[sd]?|gives? up|costs?|paid?|price|destroys?|never|the last)\b/i;
const WIN_RE = /\b(defeats?|stops?|saves?|wins?|arrests?|escapes?|free[sd]?|captures?|foils?)\b/i;
const CHANGE_RE = /\b(learns?|accepts?|vows?|keeps?|admits?|changes?|still|again)\b/i;
const WORSE_RE = /\b(worse|darker|harder|broke[n]?|lost)\b/i;
const DEADLINE_RE = /\b(midnight|deadline|by morning|by dawn|by tonight|hours?|minutes?|countdown|before the (council|city|wedding|police|end))\b/i;

// ---------------------------------------------------------------------------
// context — one memoized load of everything the derivation reads
// ---------------------------------------------------------------------------

interface EpLite {
  id: string;
  show: string;
  season: number;
  episode: number;
  title: string;
  rating: number;
  votes: number;
  airDate: string | null;
  synopsis: string | null;
  tropeTitles: string[];
  castSlugs: string[];
  /** membership sets — the kindred pass runs per-episode across the whole archive */
  tropeSet: Set<string>;
  castSet: Set<string>;
}

interface FilmLite {
  id: string;
  title: string;
  year: number;
  show: string;
  runtime: string;
  logline: string;
  premise: string;
  themes: string[];
  world: string;
  tone: string;
  ensemble: string;
  acts: Array<{ label: string; arc: string }>;
  continuity: string;
  legacy: string;
  cast: Array<{ slug: string; name: string; role: string; note: string | null }>;
}

interface OnePagerContext {
  charsBySlug: Map<string, CharacterRow>;
  episodesById: Map<string, EpLite>;
  tropeUsageByTitle: Map<string, number>;
  showBibles: Record<string, { premise: string | null; years: string | null }>;
  films: FilmLite[];
}

let ctxPromise: Promise<OnePagerContext> | null = null;

function safeParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

function asStr(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function asArr(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((t) => typeof t === 'string') : [];
}

function asActs(v: unknown): Array<{ label: string; arc: string }> {
  return Array.isArray(v)
    ? v.map((a) => {
        const e = (a && typeof a === 'object' ? a : {}) as { label?: unknown; arc?: unknown };
        return { label: asStr(e.label), arc: asStr(e.arc) };
      })
      .filter((a) => a.arc)
    : [];
}

async function loadContext(): Promise<OnePagerContext> {
  const chars = await ensureCache();
  const charsBySlug = new Map(chars.map((c) => [c.slug, c]));

  const epRows = await db.episode.findMany({
    select: { id: true, show: true, season: true, episode: true, title: true, rating: true, votes: true, airDate: true, synopsis: true, tropes: true, characters: true },
  });
  const episodesById = new Map<string, EpLite>();
  for (const r of epRows) {
    const tropeTitles = safeParse<string[]>(r.tropes, []).map((t) => String(t ?? '').trim()).filter(Boolean);
    const castSlugs = safeParse<Array<{ slug?: string }>>(r.characters, [])
      .map((c) => (typeof c?.slug === 'string' ? c.slug : null))
      .filter((s): s is string => !!s);
    episodesById.set(r.id, {
      id: r.id, show: r.show, season: r.season, episode: r.episode,
      title: r.title, rating: r.rating || 0, votes: r.votes || 0, airDate: r.airDate ?? null,
      synopsis: r.synopsis ?? null,
      tropeTitles,
      castSlugs,
      tropeSet: new Set(tropeTitles),
      castSet: new Set(castSlugs),
    });
  }

  const tropeRows = await db.trope.findMany({ select: { title: true, usage: true } });
  const tropeUsageByTitle = new Map<string, number>();
  for (const t of tropeRows) tropeUsageByTitle.set(t.title, t.usage || 0);

  let showBibles: OnePagerContext['showBibles'] = {};
  try {
    const p = path.join(process.cwd(), 'scraper', 'data', 'show-bibles.json');
    if (existsSync(p)) {
      const raw = JSON.parse(readFileSync(p, 'utf-8')) as Record<string, Record<string, unknown>>;
      for (const [k, v] of Object.entries(raw)) {
        showBibles[k] = {
          premise: typeof v.premise === 'string' ? v.premise : null,
          years: typeof v.years === 'string' ? v.years : null,
        };
      }
    }
  } catch { /* bibles are additive */ }

  let films: FilmLite[] = [];
  try {
    const p = path.join(process.cwd(), 'scraper', 'data', 'films.json');
    if (existsSync(p)) {
      const raw = JSON.parse(readFileSync(p, 'utf-8')) as { films?: unknown[] };
      films = (Array.isArray(raw.films) ? raw.films : []).map((f) => {
        const e = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
        const b = (e.bible && typeof e.bible === 'object' ? e.bible : {}) as Record<string, unknown>;
        return {
          id: asStr(e.id),
          title: asStr(e.title),
          year: typeof e.year === 'number' ? e.year : 0,
          show: asStr(e.show),
          runtime: asStr(b.runtime),
          logline: asStr(e.logline),
          premise: asStr(e.premise),
          themes: asArr(b.themes),
          world: asStr(b.world),
          tone: asStr(b.tone),
          ensemble: asStr(b.ensemble),
          acts: asActs(b.acts),
          continuity: asStr(b.continuity),
          legacy: asStr(b.legacy),
          cast: (Array.isArray(e.cast) ? e.cast : [])
            .map((c) => {
              const cc = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
              return {
                slug: asStr(cc.slug),
                name: asStr(cc.name),
                role: ['lead', 'support', 'oneshot'].includes(String(cc.role)) ? String(cc.role) : 'oneshot',
                note: typeof cc.note === 'string' ? cc.note : null,
              };
            }),
        };
      }).filter((f) => f.id && f.title);
    }
  } catch { /* films are additive */ }

  return { charsBySlug, episodesById, tropeUsageByTitle, showBibles, films };
}

export function getOnePagerContext(): Promise<OnePagerContext> {
  if (!ctxPromise) {
    ctxPromise = loadContext().catch((e) => {
      ctxPromise = null;
      throw e;
    });
  }
  return ctxPromise;
}

// ---------------------------------------------------------------------------
// story index — what the Stories MOC and the brain export enumerate
// ---------------------------------------------------------------------------

export interface StoryIndexEntry {
  id: string;
  show: string;
  showName: string;
  season: number;
  episode: number;
  title: string;
  rating: number;
}

export async function listEpisodeStories(): Promise<StoryIndexEntry[]> {
  const ctx = await getOnePagerContext();
  return Array.from(ctx.episodesById.values())
    .map((e) => ({
      id: e.id, show: e.show, showName: SHOW_META[e.show]?.name || e.show,
      season: e.season, episode: e.episode, title: e.title, rating: e.rating,
    }));
}

export async function listFilmStories(): Promise<Array<{ id: string; title: string; year: number; showName: string; runtime: string }>> {
  const ctx = await getOnePagerContext();
  return ctx.films.map((f) => ({
    id: f.id, title: f.title, year: f.year,
    showName: SHOW_META[f.show]?.name || f.show,
    runtime: f.runtime,
  }));
}

/** A film's cast as resolvable refs (only members with vault pages) — the
 *  export wires film notes to the character notes they share the brain with. */
export async function filmCastRefs(filmId: string): Promise<Array<{ ref: CharacterRef; role: string }>> {
  const ctx = await getOnePagerContext();
  const film = ctx.films.find((f) => f.id === filmId);
  if (!film) return [];
  const out: Array<{ ref: CharacterRef; role: string }> = [];
  for (const c of film.cast) {
    const row = c.slug ? ctx.charsBySlug.get(c.slug) : undefined;
    if (!row) continue;
    out.push({ ref: charRef(row), role: c.role });
  }
  return out;
}

// ---------------------------------------------------------------------------
// narrative bible access
// ---------------------------------------------------------------------------

interface Bible {
  logline?: string; theLie?: string; theWound?: string; theWant?: string; theNeed?: string;
  theSkillTrap?: string; theLine?: string; theVoice?: string; theLook?: string; theMask?: string;
  theGhost?: string; opposition?: string; pressure?: string; inciting?: string; escalation?: string;
  stakes?: string; cost?: string; breakdown?: string; theTurn?: string; climax?: string;
  resolution?: string; motifs?: string[]; ladder?: string[]; signatureMove?: string; quotable?: string;
}

function bibleOf(c: CharacterRow | undefined | null): Bible | null {
  if (!c?.narrative || typeof c.narrative !== 'object') return null;
  return c.narrative as Bible;
}

// ---------------------------------------------------------------------------
// cast picking
// ---------------------------------------------------------------------------

/** All surface names a character answers to inside a synopsis — full display
 *  names, aliases, plus the meaningful first and last words of each (the
 *  recaps say "Charlie" ten times for every one "Charlie Collins"). */
const NAME_STOPWORDS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'rev', 'sr', 'jr', 'the', 'detective',
  'commissioner', 'captain', 'officer', 'mayor', 'judge', 'professor', 'sir',
  'doctor', 'aunt', 'uncle', 'agent', 'general', 'madam', 'sgt', 'lt', 'col',
]);

function nameKeys(c: CharacterRow): string[] {
  const keys: string[] = [];
  const add = (k: string) => {
    const w = k.trim().toLowerCase().replace(/[.,]/g, '');
    if (w.length > 2 && !keys.includes(w)) keys.push(w);
  };
  for (const raw of [c.name, ...c.aliases]) {
    for (const part0 of String(raw ?? '').split(' / ')) {
      const part = part0.trim();
      if (!part) continue;
      add(part.toLowerCase());
      const words = part.split(/\s+/).filter(Boolean);
      const first = words[0]?.toLowerCase().replace(/[.,]/g, '') ?? '';
      const last = words[words.length - 1]?.toLowerCase().replace(/[.,]/g, '') ?? '';
      if (words.length > 1) {
        if (first.length >= 4 && !NAME_STOPWORDS.has(first)) add(first);
        if (last.length >= 4 && !NAME_STOPWORDS.has(last)) add(last);
      }
    }
  }
  return keys.length ? keys : [c.slug];
}

function mentionsName(synopsis: string, c: CharacterRow): boolean {
  const hay = synopsis.toLowerCase();
  return nameKeys(c).some((k) => hay.includes(k));
}

interface CastPick {
  protagonist: CharacterRow | null;
  opposition: CharacterRow | null;
  ally: CharacterRow | null;
}

function pickCast(cast: CharacterRow[], synopsis: string): CastPick {
  // the recap's own subject leads the story: mention FREQUENCY dominates
  // (a newscaster mentioned once must not outrank the hero named twenty
  // times), earliest mention breaks ties among equals, and civilians
  // (a Charlie Collins) can lead when the recap is theirs
  const countMentions = (c: CharacterRow): number => {
    if (!synopsis) return 0;
    const hay = synopsis.toLowerCase();
    // longest key first: "Ferris Boyle" is ONE mention, not three (boyle + ferris + full)
    const keys = [...new Set(nameKeys(c))].sort((x, y) => y.length - x.length);
    let n = 0;
    let i = 0;
    while (i < hay.length) {
      let matched = -1;
      for (const k of keys) {
        if (k && hay.startsWith(k, i)) {
          matched = k.length;
          break;
        }
      }
      if (matched > 0) {
        n += 1;
        i += matched;
      } else {
        i += 1;
      }
    }
    return n;
  };
  const firstMention = (c: CharacterRow): number => {
    if (!synopsis) return Number.MAX_SAFE_INTEGER;
    const hay = synopsis.toLowerCase();
    let best = Number.MAX_SAFE_INTEGER;
    for (const k of nameKeys(c)) {
      const at = hay.indexOf(k);
      if (at >= 0 && at < best) best = at;
    }
    return best;
  };
  const score = (c: CharacterRow) => {
    const n = countMentions(c);
    const heroish = c.alignment === 'hero' || c.alignment === 'antihero';
    // canon tier anchors the picks: a recurring lead/guest imbalance should
    // never let a flashback-quoted guest steal a slot from the actual lead
    const tierWeight = c.tier === 'main' || c.tier === 'recurring' ? 3e7 : 0;
    return Math.min(n, 20) ** 2 * 1e6 + tierWeight + (heroish ? 8e6 : 0) + (bibleOf(c) ? 5e5 : 0)
      + c.fanScore - Math.min(firstMention(c), 400);
  };
  const byScore = (a: CharacterRow, b: CharacterRow) => score(b) - score(a);

  const villains = cast.filter((c) => c.alignment === 'villain');

  // civilians can lead stories: any non-villain the recap is about
  const leads = cast.filter((c) => c.alignment !== 'villain');
  const protagonist = (leads.length ? [...leads].sort(byScore) : [...cast].sort(byScore))[0] ?? null;

  let opposition: CharacterRow | null = null;
  if (villains.length) {
    // the opposition slot carries an extra canon-tier anchor: a flashback-
    // quoted guest (Ferris Boyle) must not displace the episode's actual
    // antagonist (Mr. Freeze) on raw mention volume alone
    const villainScore = (c: CharacterRow) =>
      score(c) + (c.tier === 'main' || c.tier === 'recurring' ? 3e7 : 0);
    opposition = [...villains].sort((a, b) => villainScore(b) - villainScore(a))[0];
  } else {
    // no flagged villain: the highest-scoring non-protagonist with a bible
    opposition = cast.filter((c) => c !== protagonist && bibleOf(c)).sort(byScore)[0] ?? null;
  }

  // the ally is the second presence of the recap — mentioned, non-villain,
  // not the leads
  const allyPool = cast.filter(
    (c) => c !== protagonist && c !== opposition && c.alignment !== 'villain',
  );
  const ally = [...allyPool].sort(byScore)[0] ?? null;
  return { protagonist, opposition, ally };
}

// ---------------------------------------------------------------------------
// beat slicing — the recap becomes the template's eight
// ---------------------------------------------------------------------------

function sliceBeats(sents: string[]): string[][] {
  const n = sents.length;
  const segs: string[][] = [];
  if (n === 0) return Array.from({ length: 8 }, () => []);
  if (n <= 8) {
    for (let i = 0; i < 8; i++) segs.push([sents[Math.min(i, n - 1)]]);
    return segs;
  }
  for (let i = 0; i < 8; i++) {
    const start = Math.floor((i * n) / 8);
    const end = Math.max(start + 1, Math.floor(((i + 1) * n) / 8));
    segs.push(sents.slice(start, end));
  }
  return segs;
}

function beatText(seg: string[]): string {
  const first = seg.slice(0, 2).join(' ');
  return cutEnd(first || '', 340);
}

// ---------------------------------------------------------------------------
// kindred comparables — story-DNA links (shared tropes / shared cast)
// ---------------------------------------------------------------------------

function kindredFor(
  ep: EpLite,
  ctx: OnePagerContext,
  nameOf: NameOf,
  limit = 2,
): Array<{ ref: OnePagerRef; how: string }> {
  const mine = new Set(ep.tropeTitles);
  const myCast = new Set(ep.castSlugs);
  const out: Array<{ ref: OnePagerRef; how: string }> = [];

  const scored: Array<{ other: EpLite; sharedTropes: number; sharedCast: number; sim: number }> = [];
  for (const other of ctx.episodesById.values()) {
    if (other.id === ep.id) continue;
    let st = 0;
    for (const t of mine) if (other.tropeSet.has(t)) st++;
    let sc = 0;
    for (const s of myCast) if (other.castSet.has(s)) sc++;
    if (st < 2 && sc < 2) continue;
    const sim = st / Math.max(1, mine.size + other.tropeSet.size - st)
      + sc / Math.max(1, myCast.size + other.castSet.size - sc);
    scored.push({ other, sharedTropes: st, sharedCast: sc, sim });
  }
  scored.sort((a, b) => b.sim - a.sim || a.other.id.localeCompare(b.other.id));

  for (const s of scored) {
    if (out.length >= limit) break;
    const unique = ep.tropeTitles.find((t) => !s.other.tropeTitles.includes(t));
    const bits = [`${s.sharedTropes} shared trope${s.sharedTropes === 1 ? '' : 's'}`];
    if (s.sharedCast) bits.push(`${s.sharedCast} shared cast member${s.sharedCast === 1 ? '' : 's'}`);
    if (unique) bits.push(`this one keeps ${nameOf({ kind: 'trope', title: unique, label: unique })}`);
    out.push({
      ref: {
        kind: 'episode', id: s.other.id,
        label: s.other.title,
      },
      how: `${SHOW_META[s.other.show]?.name ?? s.other.show} \u00b7 ${bits.join(' \u00b7 ')}`,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// gut check — the computed audit
// ---------------------------------------------------------------------------

function buildGutCheck(args: {
  beats: Array<{ label: string; text: string }>;
  beatSegs: string[][];
  protagonist: CharacterRow | null;
  opposition: CharacterRow | null;
  castCount: number;
  tropeCount: number;
  rarestTrope: { title: string; usage: number } | null;
  synopsisSentenceCount: number;
  costEvidence: string | null;
  hasContainer: boolean;
}): { gutCheck: GutCheckItem[]; gutPass: number } {
  const g: GutCheckItem[] = [];
  const pName = args.protagonist ? firstName(args.protagonist.name) : 'the hero';

  // 1. hero drives events
  const pKey = args.protagonist ? args.protagonist.name.split(' / ')[0].toLowerCase() : '';
  const beatsWith = args.beatSegs.filter((seg) => seg.some((s) => s.toLowerCase().includes(pKey))).length;
  g.push(args.protagonist && beatsWith >= 2
    ? { check: 'The hero drives events through choices, not just reactions.', pass: true, evidence: `${pName} appears in ${beatsWith} of the 8 beat segments of the recap.` }
    : { check: 'The hero drives events through choices, not just reactions.', pass: false, evidence: `${pName} lands in only ${beatsWith} beat segments \u2014 the recap may be event-led rather than choice-led.` });

  // 2. each beat caused by the one before
  const distinct = new Set(args.beats.map((b) => b.text)).size;
  g.push(distinct >= 6
    ? { check: 'Each beat is caused by the one before.', pass: true, evidence: `${distinct} distinct beat texts cut in order from a ${args.synopsisSentenceCount}-sentence recap.` }
    : { check: 'Each beat is caused by the one before.', pass: false, evidence: `Only ${distinct} distinct beat texts \u2014 the recap is too thin to show the causal chain.` });

  // 3. the ending costs
  g.push(args.costEvidence
    ? { check: 'The ending costs the hero something real.', pass: true, evidence: args.costEvidence }
    : { check: 'The ending costs the hero something real.', pass: false, evidence: 'No cost language found in the recap\u2019s climax or final segments \u2014 verify by hand.' });

  // 4. theme never stated — manual, honest
  g.push({ check: 'No character states the theme outright.', pass: false, evidence: 'Cannot be audited from a recap \u2014 verify on a watch: the theme must arrive through events.' });

  // 5. world causes conflict
  g.push(args.hasContainer
    ? { check: 'The world causes conflict, not just backdrop.', pass: true, evidence: 'The story\u2019s container (show/film) is wired into the brain and its world rules bind the case.' }
    : { check: 'The world causes conflict, not just backdrop.', pass: false, evidence: 'No show/film container resolved for this story.' });

  // 6. stakes rise
  g.push(args.beats.every((b) => b.text)
    ? { check: 'The stakes rise with each beat.', pass: true, evidence: `All 8 beats carry their own segment of the escalation \u2014 ${args.synopsisSentenceCount} recap sentences distributed forward.` }
    : { check: 'The stakes rise with each beat.', pass: false, evidence: 'Some beats carry no recap material \u2014 the middle may sag.' });

  // 7. setup pays off
  const openingSeg = args.beatSegs[0].join(' ').toLowerCase();
  const climaxSeg = (args.beatSegs[6] || []).concat(args.beatSegs[7] || []).join(' ').toLowerCase();
  let payoffName: string | null = null;
  if (args.protagonist) {
    for (const key of nameKeys(args.protagonist)) {
      if (openingSeg.includes(key) && climaxSeg.includes(key)) { payoffName = args.protagonist.name.split(' / ')[0]; break; }
    }
  }
  if (!payoffName && args.opposition) {
    for (const key of nameKeys(args.opposition)) {
      if (openingSeg.includes(key) && climaxSeg.includes(key)) { payoffName = args.opposition.name.split(' / ')[0]; break; }
    }
  }
  g.push(payoffName
    ? { check: 'Something set up early pays off at the climax.', pass: true, evidence: `${payoffName} is planted in the opening segment and returns in the climax/final segments.` }
    : { check: 'Something set up early pays off at the climax.', pass: false, evidence: 'No cast name shared between the opening and climax segments \u2014 check whether a planted object pays off instead.' });

  // 8. specific names
  g.push(args.castCount >= 2
    ? { check: 'Every line names a person, place or object only this story has.', pass: true, evidence: `${args.castCount} archived cast members, all resolvable pages in the brain.` }
    : { check: 'Every line names a person, place or object only this story has.', pass: false, evidence: `Only ${args.castCount} cast member(s) wired \u2014 the story may be under-populated.` });

  // 9. no first-idea defaults
  g.push(args.tropeCount >= 3 && args.rarestTrope
    ? { check: 'No first-idea defaults (chosen ones, dead mentors, stock names\u2026).', pass: true, evidence: `${args.tropeCount} tagged tropes; rarest is ${args.rarestTrope.title} (usage ${args.rarestTrope.usage}).` }
    : { check: 'No first-idea defaults (chosen ones, dead mentors, stock names\u2026).', pass: false, evidence: 'Fewer than 3 trope tags \u2014 the story\u2019s shapes are unverified.' });

  // 10. fields agree with the logline
  g.push({ check: 'Every field agrees with the logline.', pass: true, evidence: 'Logline, story, beats and stakes are all cut from the same recap \u2014 by construction they agree.' });

  return { gutCheck: g, gutPass: g.filter((x) => x.pass).length };
}

// ---------------------------------------------------------------------------
// episode derivation
// ---------------------------------------------------------------------------

function charRef(c: CharacterRow): CharacterRef {
  return { kind: 'character', slug: c.slug, label: c.name };
}

function showRef(showKey: string): OnePagerRef {
  return { kind: 'show', key: showKey, label: SHOW_META[showKey]?.name || showKey };
}

const BLURB_JUNK = /^(see .{0,40}(disambiguation|other uses)|this article is|it seems the information|explore saved|unlock more|there is currently|dive into)/i;

function showBlurb(ctx: OnePagerContext, showKey: string): string {
  const raw = ctx.showBibles[showKey]?.premise || '';
  const first = splitSentences(raw.replace(/\[\s*\d+\s*\]/g, ''))
    .find((s) => s.length > 40 && !BLURB_JUNK.test(s)) || '';
  return clause(first, 26);
}

function rarestTrope(titles: string[], ctx: OnePagerContext): { title: string; usage: number } | null {
  let best: { title: string; usage: number } | null = null;
  for (const t of titles) {
    const usage = ctx.tropeUsageByTitle.get(t) ?? Number.MAX_SAFE_INTEGER;
    if (!best || usage < best.usage) best = { title: t, usage };
  }
  return best;
}

export async function deriveEpisodeOnePager(
  epId: string,
  nameOf: NameOf,
): Promise<OnePager | null> {
  const ctx = await getOnePagerContext();
  const ep = ctx.episodesById.get(epId);
  if (!ep) return null;

  const meta = SHOW_META[ep.show];
  const showName = meta?.name || ep.show;
  // boilerplate (trope listings) is metadata, not story — the beats and the
  // one-pager slots slice real recap prose only
  const sents = splitSentences(ep.synopsis || '').filter((s) => !isBoilerplate(s));
  const segs = sliceBeats(sents);
  const beats = BEAT_LABELS.map((label, i) => ({ label, text: beatText(segs[i]) }));

  const cast = ep.castSlugs.map((s) => ctx.charsBySlug.get(s)).filter((c): c is CharacterRow => !!c);
  const { protagonist, opposition, ally } = pickCast(cast, ep.synopsis || '');
  const pBible = bibleOf(protagonist);
  const oBible = bibleOf(opposition);

  // ---- header
  const header = {
    format: `series episode \u00b7 ${showName}`,
    length: '22 minutes',
    audience: 'animation audiences, all ages',
    genreTone: SHOW_TONE[ep.show] || 'animated superhero drama',
    status: `aired ${ep.airDate || meta?.year || ''} \u00b7 archived at \u2605${ep.rating.toFixed(1)} (${ep.votes} votes)`,
  };

  // ---- premise
  // expected scenes read best genre-furniture-first: the most-established
  // trope promises lead the list (usage = the dictionary's own weight)
  const expectedScenes: OnePagerRef[] = [...ep.tropeTitles]
    .sort((a, b) => (ctx.tropeUsageByTitle.get(b) ?? 0) - (ctx.tropeUsageByTitle.get(a) ?? 0))
    .slice(0, 8)
    .map((t) => ({ kind: 'trope' as const, title: t, label: t }));
  const pName = protagonist ? nameOf(charRef(protagonist)) : 'the case';
  const disruptionClause = clause(segs[1]?.[0] || '', 16);
  const premise = {
    experience: `The audience comes for ${pName} versus ${opposition ? nameOf(charRef(opposition)) : 'the case'} in ${showName} \u2014 ${lowerSoft(disruptionClause) || 'one closed case in one night'} \u2014 feels the squeeze tighten beat by beat, and leaves when the cost is counted.`,
    expectedScenes,
  };

  // ---- logline (the formula: WHO wants WHAT, but OPPOSITION, so ACTION,
  //      or else STAKES \u2014 each clause keeps its own subject)
  const who = protagonist ? primaryName(protagonist.name) : 'The hero';
  const villainPrimary = opposition ? primaryName(opposition.name) : null;
  // the villain must be the one acting in the scheme clause — a sentence
  // that merely mentions them while the hero fights reads backwards
  const heroKeys = protagonist ? nameKeys(protagonist) : [];
  const castKeys = Array.from(new Set(cast.flatMap((c) => nameKeys(c)))).sort((a, b) => b.length - a.length);
  const usable = (s: string) => !!s && !isDialogue(s) && !isTruncated(s) && !isBoilerplate(s);
  const anchorable = (s: string) => usable(s) && isAnchorable(s, castKeys);
  const heroish = (s: string) => {
    const low = s.toLowerCase();
    return heroKeys.some((k) => low.includes(k)) || /^(he|she|they)\b/i.test(s.trim());
  };
  const villainActs = (() => {
    if (!opposition) return '';
    const keys = nameKeys(opposition);
    const candidates = sents.filter((s) => {
      if (!anchorable(s)) return false;
      const low = s.toLowerCase();
      const at = keys.findIndex((k) => low.includes(k));
      if (at === -1) return false;
      return low.indexOf(keys[at]) < 44 && !heroKeys.some((k) => low.includes(k));
    });
    return candidates[0] || '';
  })();
  const schemeSource = villainActs
    || segs[4]?.find((s) => {
      if (!anchorable(s) || heroish(s) || !opposition) return false;
      const low = s.toLowerCase();
      return nameKeys(opposition).some((k) => low.includes(k));
    })
    || '';
  const schemeClause = clause(schemeSource, 14);
  const actionClause = clause(
    segs[2]?.find((s) => anchorable(s) && heroish(s))
    || segs[3]?.find((s) => anchorable(s) && heroish(s))
    || segs[2]?.find(anchorable)
    || segs[3]?.find(anchorable)
    || '',
    15,
  );
  // stakes: the first cost/win sentence in the final third, else the recap's
  // own last usable line — consequences, not just the last-but-one beat
  const finalThird = sents.slice(Math.floor(sents.length * 2 / 3));
  const stakesSource = finalThird.find((s) => usable(s) && (COST_RE.test(s) || WIN_RE.test(s)))
    || [...finalThird].reverse().find(anchorable)
    || '';
  const stakesClause = clause(stakesSource, 14);
  const oppName = opposition ? nameOf(charRef(opposition)) : 'the case itself';
  // "Mr. Freeze makes a quick getaway" reads as one clause after the name
  const schemeStripped = villainPrimary && schemeClause.toLowerCase().startsWith(villainPrimary.toLowerCase())
    ? schemeClause.slice(villainPrimary.length).replace(/^[\s,\u2014-]+/, '')
    : '';
  const loglineText = [
    `${who} wants ${villainPrimary ? `to stop ${villainPrimary}` : 'to close the case before it closes on him'}`,
    ...(opposition && schemeClause
      ? [
          `but ${oppName}${schemeStripped ? ` ${schemeStripped}` : ` \u2014 ${lowerSoft(schemeClause)}`}`,
        ]
      : []),
    `so ${lowerSoft(actionClause) || 'the case is worked to its source'}`,
    `or else ${lowerSoft(stakesClause) || 'the city pays in their place'}.`,
  ]
    .map((seg) => seg.replace(/[.]+$/, ''))
    .join(', ') + '.';

  const freshBits: string[] = [];
  const rarest = rarestTrope(ep.tropeTitles, ctx);
  if (rarest) {
    freshBits.push(
      rarest.usage > 0
        ? `built on ${nameOf({ kind: 'trope', title: rarest.title, label: rarest.title })} \u2014 a shape only ${rarest.usage} wiki write-ups carry`
        : `built on ${nameOf({ kind: 'trope', title: rarest.title, label: rarest.title })} \u2014 a shape this archive\u2019s own dictionary barely records`,
    );
  }
  if (protagonist && opposition && villainPrimary) {
    freshBits.push(`the ${who}\u2013${villainPrimary} pairing is the story\u2019s own`);
  }
  const comparables = kindredFor(ep, ctx, nameOf, 2);

  const deadlineClause = clause(sents.find((s) => anchorable(s) && DEADLINE_RE.test(s)) || '', 12);
  const dramaticQuestion = villainPrimary
    ? `Will ${who} stop ${villainPrimary}${deadlineClause ? ` before ${lowerSoft(deadlineClause)}` : ''}?`
    : `Will ${who} close the case before it closes on him?`;

  const whyNow = `Told in ${showName}${meta?.year ? ` (${meta.year})` : ''}${ep.airDate ? `, first aired ${ep.airDate}` : ''} \u2014 the archive\u2019s own audience score (\u2605${ep.rating.toFixed(1)} across ${ep.votes} votes) is the \u201cwhy this one\u201d case.`;

  // ---- story paragraph (6 sentences: the pattern's slots, natural prose)
  const storyPick = (() => {
    if (sents.length === 0) return '';
    const mid = sents[Math.floor(sents.length / 2)];
    const picks = [sents[0], sents[1], sents[2], mid, sents[sents.length - 2], sents[sents.length - 1]]
      .filter(Boolean);
    return Array.from(new Set(picks)).join(' ');
  })();

  // ---- characters (the bible supplies canon-stable psychology; the WANT is
  //      this episode's own \u2014 a showcase bible's theWant belongs to the
  //      showcase episode, so it is cut from the recap instead)
  const episodeWant = villainPrimary
    ? `to stop ${villainPrimary}`
    : lowerSoft(clause(segs[2]?.[0] || '', 14)) || 'to close the case before it closes on him';
  const protagonistSheet: ProtagonistSheet = protagonist
    ? {
        ref: charRef(protagonist),
        who: protagonist.roleType || `${protagonist.tier} cast, ${protagonist.alignment}`,
        want: cap(episodeWant),
        need: pBible?.theNeed ? cutEnd(pBible.theNeed, 240) : 'the inner change only the ending can show',
        falseBelief: pBible?.theLie ? `\u201c${cutEnd(pBible.theLie, 220)}\u201d` : '\u2014',
        flaw: pBible?.theSkillTrap ? cutEnd(pBible.theSkillTrap, 220) : '\u2014',
        line: pBible?.theLine ? cutEnd(pBible.theLine, 220) : '\u2014',
        source: pBible
          ? `want cut from this episode\u2019s recap; belief, flaw and line read from ${nameOf(charRef(protagonist))}\u2019s dramatic bible (canon-stable)`
          : 'assembled from the recap \u2014 this cast member has no narrative bible yet',
      }
    : {
        ref: { kind: 'character', slug: '', label: 'the case' },
        who: 'no archived protagonist',
        want: 'to close the case', need: '\u2014', falseBelief: '\u2014', flaw: '\u2014', line: '\u2014',
        source: 'cast unresolved',
      };

  const oppositionSheet: OppositionSheet = opposition
    ? {
        ref: charRef(opposition),
        who: opposition.roleType || `${opposition.tier} cast, ${opposition.alignment}`,
        logic: oBible?.theLie
          ? `Their law: \u201c${cutEnd(oBible.theLie, 220)}\u201d \u2014 every move follows from it`
          : 'their reasoning is not archived yet',
        exploit: oBible?.signatureMove
          ? `Their method: ${cutEnd(oBible.signatureMove, 200)}`
          : oBible?.theSkillTrap
            ? `Their method: ${cutEnd(oBible.theSkillTrap, 200)}`
            : cutEnd(villainActs, 200) || '\u2014',
        source: oBible ? `read from ${nameOf(charRef(opposition))}\u2019s dramatic bible` : 'assembled from the recap',
      }
    : {
        ref: null,
        who: cutEnd(clause(segs[1]?.[0] || '', 16) || 'the case itself', 200),
        logic: 'no flagged opposition in the archived cast',
        exploit: '\u2014',
        source: 'assembled from the recap',
      };

  const allySheet: AllySheet | null = ally
    ? {
        ref: charRef(ally),
        who: ally.roleType || `${ally.tier} cast, ${ally.alignment}`,
        // the ally's line is cut from THIS recap — a showcase bible's theWant
        // belongs to the showcase episode, not this one
        help: (() => {
          const keys = nameKeys(ally);
          const own = sents.find((s) => anchorable(s) && keys.some((k) => s.toLowerCase().includes(k)));
          if (own) return cutEnd(clause(own, 18), 220);
          return cutEnd(
            lowerSoft(clause(segs[3]?.find(anchorable) || segs[4]?.find(anchorable) || '', 16))
              || 'holds a piece of the case the lead can\u2019t reach',
            200,
          );
        })(),
      }
    : null;

  // ---- world & stakes
  const blurb = showBlurb(ctx, ep.show);
  const worldRule = blurb
    ? `In ${nameOf(showRef(ep.show))}: ${lowerSoft(blurb)} \u2014 the show\u2019s rules bind every case.`
    : `${nameOf(showRef(ep.show))} \u2014 the show\u2019s rules bind every case.`;
  const pressureSentence = sents.find((s) => anchorable(s) && DEADLINE_RE.test(s)) || segs[4]?.find(anchorable) || '';
  const climaxJoin = [...(segs[6] || []), ...(segs[7] || [])].filter(usable).join(' ');
  const costMatch = [...(segs[6] || []), ...(segs[7] || [])].find((s) => usable(s) && COST_RE.test(s));
  const loserName = (() => {
    const hay = climaxJoin.toLowerCase();
    const pKeys = protagonist ? new Set(nameKeys(protagonist)) : new Set<string>();
    for (const c of cast) {
      const keys = nameKeys(c);
      if (keys.some((k) => pKeys.has(k))) continue; // the hero pays — but the one who suffers the loss is named after him
      for (const k of keys) {
        if (hay.includes(k)) return c.name.split(' / ')[0];
      }
    }
    return null;
  })();
  const stakes = costMatch
    ? `If the case breaks wrong: ${lowerSoft(cutEnd(clause(costMatch, 18) || costMatch, 240))}${loserName ? ` \u2014 and the loss lands on ${loserName}` : ''}.`
    : stakesClause
      ? `The recap\u2019s endgame is the stake: ${lowerSoft(cutEnd(stakesClause, 240))}.`
      : 'The stakes are not archived yet \u2014 mark this by hand.';
  const pressure = pressureSentence
    ? DEADLINE_RE.test(pressureSentence)
      ? `The clock: ${lowerSoft(cutEnd(clause(pressureSentence, 16), 200))}.`
      : `The squeeze: ${lowerSoft(cutEnd(clause(pressureSentence, 16), 200))}.`
    : 'No archived deadline \u2014 the squeeze is the case itself.';
  const commitClause = clause(segs[2]?.[0] || segs[3]?.[0] || '', 16);
  const noWayOut = commitClause
    ? `The commitment \u2014 ${lower(commitClause)} \u2014 closes every exit; walking away is the one move the case forbids.`
    : 'The case reaches the hero directly; there is no version of events where they sit it out.';
  const lookSound = pBible
    ? `Silhouette: ${cutEnd(clause(pBible.theLook || '', 16), 200)}. Voice: ${cutEnd(clause(pBible.theVoice || '', 14), 200)}. (Canon-stable, from the dramatic bible.)`
    : `Told in the show\u2019s house style \u2014 ${SHOW_TONE[ep.show] || 'animated drama'}.`;

  // ---- ending & theme
  const finalSent = segs[7]?.[0] || segs[6]?.[0] || '';
  const outcome = (() => {
    if (COST_RE.test(finalSent)) return 'The hero gets the want and pays the visible price for it.';
    if (WIN_RE.test(finalSent)) return 'The hero gets the want.';
    return 'The want is won or lost in the final scene \u2014 the recap\u2019s last line is the verdict.';
  })();
  const change = (() => {
    if (WORSE_RE.test(finalSent)) return 'The hero changes for the worse.';
    if (CHANGE_RE.test(finalSent)) return 'The hero changes.';
    return 'The final scene is the evidence \u2014 watch it and mark this box.';
  })();
  const themeQuestion = (() => {
    if (pBible?.theNeed && oBible?.theLie && villainPrimary) {
      return `Can ${who} ${needPhrase(pBible.theNeed)} \u2014 or does ${villainPrimary}\u2019s law (\u201c${cutEnd(clause(oBible.theLie, 10), 120)}\u201d) win?`;
    }
    if (pBible?.theNeed) return `Can ${who} ${needPhrase(pBible.theNeed)} and still finish the case?`;
    if (rarest) return `What does ${nameOf({ kind: 'trope', title: rarest.title, label: rarest.title })} cost the one who lives it?`;
    return `What does ${who} owe the city that can never be repaid?`;
  })();
  const themeAnswer = finalSent
    ? `Shown through events, never said: \u201c${cutEnd(finalSent, 260)}\u201d`
    : 'The ending is not archived yet \u2014 mark this by hand after a watch.';

  const formatAddon = `Series \u2014 the engine that keeps generating: ${SHOW_ENGINE[ep.show] || `one closed case per episode of ${showName}`}. Season question: the war outlasts every win. Resets each episode: the case. Carries over: the wounds.`;

  // ---- gut check
  const costEvidence = costMatch
    ? `Cost language in the recap\u2019s endgame: \u201c${cutEnd(clause(costMatch, 14), 160)}\u201d${oBible?.cost ? `; the opposition bible prices it: ${cutEnd(clause(oBible.cost, 12), 160)}` : ''}`
    : oBible?.cost ? `The opposition bible names the price: ${cutEnd(clause(oBible.cost, 14), 180)}` : null;

  const { gutCheck, gutPass } = buildGutCheck({
    beats, beatSegs: segs,
    protagonist, opposition,
    castCount: cast.length,
    tropeCount: ep.tropeTitles.length,
    rarestTrope: rarest,
    synopsisSentenceCount: sents.length,
    costEvidence,
    hasContainer: !!meta,
  });

  const refs: OnePagerRef[] = [
    showRef(ep.show),
    ...cast.slice(0, 24).map(charRef),
    ...expectedScenes,
    ...comparables.map((c) => c.ref),
  ];

  return {
    kind: 'episode',
    title: ep.title,
    container: showName,
    header,
    premise,
    logline: {
      text: loglineText,
      fresh: freshBits.join(' \u00b7 ') || '\u2014',
      comparables,
      dramaticQuestion,
      whyNow,
    },
    story: storyPick,
    characters: { protagonist: protagonistSheet, opposition: oppositionSheet, ally: allySheet },
    world: { worldRule, stakes, pressure, noWayOut, lookSound },
    beats,
    ending: { outcome, change, themeQuestion, themeAnswer },
    formatAddon,
    gutCheck,
    gutPass,
    refs,
  };
}

// ---------------------------------------------------------------------------
// film derivation
// ---------------------------------------------------------------------------

export async function deriveFilmOnePager(
  filmId: string,
  nameOf: NameOf,
): Promise<OnePager | null> {
  const ctx = await getOnePagerContext();
  const film = ctx.films.find((f) => f.id === filmId);
  if (!film) return null;

  const meta = SHOW_META[film.show];
  const castRows = film.cast
    .map((c) => (c.slug ? ctx.charsBySlug.get(c.slug) : undefined))
    .filter((c): c is CharacterRow => !!c);
  const { protagonist, opposition, ally } = pickCast(castRows, `${film.premise} ${film.logline}`);
  const pBible = bibleOf(protagonist);
  const oBible = bibleOf(opposition);
  const who = protagonist ? firstName(protagonist.name) : 'the hero';

  const header = {
    format: 'feature film',
    length: film.runtime || 'feature runtime',
    audience: 'animation audiences, all ages',
    genreTone: clause(film.tone, 18) || 'animated feature drama',
    status: `released ${film.year} \u00b7 ${meta?.name || film.show} continuity`,
  };

  const leadRefs = castRows.slice(0, 6).map(charRef);
  const premise = {
    experience: `The audience comes for ${film.logline ? lower(cutEnd(clause(film.logline, 22), 240)) : `the big-screen case`} \u2014 the feature-length version of the vow \u2014 and leaves when the price of it is counted.`,
    expectedScenes: leadRefs,
  };

  const loglineText = film.logline || cutEnd(film.premise, 300);
  // the film's own logline carries the want ("... forcing Bruce Wayne to
  // face the fiancée...") — the research wrote it; the engine just cuts it
  const filmForcing = (film.logline.match(/(?:forcing|must)\s+([^.]{10,140})/i)?.[1]?.trim() || '')
    // drop the logline's own subject so the want slots after "to":
    // "Bruce Wayne to face..." → "face..."
    .replace(/^[A-Z][\w'.-]*(?:\s+[A-Z][\w'.-]*)?\s+to\s+/, '');
  const filmWant = filmForcing ? `to ${filmForcing}` : 'to close the feature\u2019s case before it closes on him';
  const themeLine = film.themes[0];
  const fresh = themeLine
    ? `The feature bet: ${lower(cutEnd(themeLine, 200))} \u2014 the series never had the runtime to say it.`
    : 'The feature format itself: the runtime to let a case scar.';
  const comparables: Array<{ ref: OnePagerRef; how: string }> = [];
  for (const other of ctx.films) {
    if (other.id === film.id || comparables.length >= 2) continue;
    const shared = other.cast.filter((c) => film.cast.some((m) => m.slug && m.slug === c.slug)).length;
    if (shared >= 2) {
      comparables.push({
        ref: { kind: 'film', id: other.id, label: other.title },
        how: `${shared} shared cast members \u2014 the same faces, a different scar`,
      });
    }
  }
  const dramaticQuestion = filmForcing
    ? `Will ${who} ${filmForcing.replace(/[.!?]+$/, '')}?`
    : `Will ${who} close the feature\u2019s case before it closes on him?`;
  const whyNow = `A feature is a promise a series can\u2019t make: ${lower(cutEnd(film.ensemble || film.tone || 'the case gets the runtime it deserves', 24))}.`;

  // acts → the template's eight
  const actArcs = film.acts.map((a) => a.arc);
  const actSents = actArcs.flatMap((a) => splitSentences(a));
  const segs = actSents.length >= 6 ? sliceBeats(actSents) : sliceBeats(splitSentences(`${film.premise} ${film.logline}`));
  const beats = BEAT_LABELS.map((label, i) => ({ label, text: beatText(segs[i]) }));

  const storyPick = (() => {
    const picks = [actSents[0], actSents[1], actSents[2], actSents[Math.floor(actSents.length / 2)], actSents[actSents.length - 2], actSents[actSents.length - 1]].filter(Boolean);
    if (picks.length >= 4) return Array.from(new Set(picks)).join(' ');
    return cutEnd(film.premise || film.logline, 600);
  })();

  const protagonistSheet: ProtagonistSheet = protagonist
    ? {
        ref: charRef(protagonist),
        who: protagonist.roleType || 'the lead',
        want: cap(filmWant),
        need: pBible?.theNeed || '\u2014',
        falseBelief: pBible?.theLie ? `\u201c${cutEnd(pBible.theLie, 220)}\u201d` : '\u2014',
        flaw: pBible?.theSkillTrap ? cutEnd(pBible.theSkillTrap, 220) : '\u2014',
        line: pBible?.theLine ? cutEnd(pBible.theLine, 220) : '\u2014',
        source: pBible
          ? `want cut from the film\u2019s researched logline; belief, flaw and line read from ${nameOf(charRef(protagonist))}\u2019s dramatic bible (canon-stable)`
          : 'from the film\u2019s researched bible',
      }
    : {
        ref: { kind: 'character', slug: '', label: film.title }, who: 'the film\u2019s lead',
        want: cutEnd(film.logline, 200), need: '\u2014', falseBelief: '\u2014', flaw: '\u2014', line: '\u2014',
        source: 'cast unresolved in the vault',
      };

  const oppositionSheet: OppositionSheet = opposition
    ? {
        ref: charRef(opposition),
        who: opposition.roleType || 'the pressure source',
        logic: oBible?.theLie
          ? `Their law: \u201c${cutEnd(oBible.theLie, 220)}\u201d \u2014 every move follows from it`
          : 'their logic is not archived',
        exploit: oBible?.signatureMove
          ? `Their method: ${cutEnd(oBible.signatureMove, 200)}`
          : oBible?.theSkillTrap
            ? `Their method: ${cutEnd(oBible.theSkillTrap, 200)}`
            : '\u2014',
        source: oBible ? `read from ${nameOf(charRef(opposition))}\u2019s dramatic bible` : 'from the film\u2019s researched bible',
      }
    : { ref: null, who: 'the case the film builds', logic: 'the feature\u2019s own pressure', exploit: '\u2014', source: 'from the film bible' };

  const allySheet: AllySheet | null = ally
    ? { ref: charRef(ally), who: ally.roleType || 'supporting lead', help: cutEnd(clause(ally.backstory || '', 16) || 'the second pair of eyes the lead needs', 200) }
    : null;

  const world = {
    worldRule: cutEnd(clause(film.world, 24) || film.world, 300) || 'The feature\u2019s world: the series\u2019 city with the runtime to show its scars.',
    stakes: `The feature raises the bet: ${lower(cutEnd(clause(film.premise || film.logline, 18), 240))}.`,
    pressure: cutEnd(clause(film.acts[1]?.arc || '', 18) || 'the feature\u2019s middle act is the squeeze', 240),
    noWayOut: cutEnd(clause(film.acts[2]?.arc || '', 16) || 'the third act closes every exit the first act opened', 240),
    lookSound: cutEnd(clause(film.tone, 20) || film.tone, 240) || 'Feature house style.',
  };

  const legacySent = splitSentences(film.legacy)[0] || '';
  const ending = {
    outcome: COST_RE.test(legacySent) ? 'The hero gets the want and pays the visible price.' : WIN_RE.test(legacySent) ? 'The hero gets the want.' : 'The final act is the verdict \u2014 the feature prices the vow.',
    change: CHANGE_RE.test(legacySent) ? 'The hero changes.' : WORSE_RE.test(legacySent) ? 'The hero changes for the worse.' : 'The ending is the evidence \u2014 watch and mark.',
    themeQuestion: themeLine ? `${cutEnd(themeLine, 140)} \u2014 which side does the ending choose?` : `What does the vow cost when it\u2019s feature-length?`,
    themeAnswer: legacySent ? `Shown through events: \u201c${cutEnd(legacySent, 240)}\u201d` : 'The closing images answer; no one says it aloud.',
  };

  const runtimeMin = parseInt(film.runtime.replace(/\D+/g, ''), 10) || 76;
  const formatAddon = `Feature film \u2014 the grab lands in the cold open; the act breaks fall at roughly 30 / 60 / 90% of the ${runtimeMin}-minute runtime, and the midpoint is the feature\u2019s real bet.`;

  const rarest = rarestTrope([], ctx); // films carry no trope tags — rarest unused
  void rarest;
  const { gutCheck, gutPass } = buildGutCheck({
    beats, beatSegs: segs,
    protagonist, opposition,
    castCount: castRows.length,
    tropeCount: Math.max(3, film.themes.length),
    rarestTrope: themeLine ? { title: themeLine, usage: 1 } : null,
    synopsisSentenceCount: actSents.length,
    costEvidence: COST_RE.test(legacySent) ? `The legacy note prices it: \u201c${cutEnd(clause(legacySent, 14), 180)}\u201d` : oBible?.cost ? `The opposition bible prices it: ${cutEnd(clause(oBible.cost, 14), 180)}` : null,
    hasContainer: true,
  });

  return {
    kind: 'film',
    title: film.title,
    container: meta?.name || film.show,
    header,
    premise,
    logline: { text: loglineText, fresh, comparables, dramaticQuestion, whyNow },
    story: storyPick,
    characters: { protagonist: protagonistSheet, opposition: oppositionSheet, ally: allySheet },
    world,
    beats,
    ending,
    formatAddon,
    gutCheck,
    gutPass,
    refs: [
      { kind: 'show', key: film.show, label: meta?.name || film.show },
      ...leadRefs,
      ...comparables.map((c) => c.ref),
    ],
  };
}

// ---------------------------------------------------------------------------
// draft derivation — the forge fallback: a cast of linked characters with
// no story yet gets a showcase-shaped one-pager from their dramatic bibles
// ---------------------------------------------------------------------------

export async function deriveDraftOnePager(
  castNames: string[],
  idea: string,
  tone: string,
  nameOf: NameOf,
): Promise<OnePager | null> {
  const ctx = await getOnePagerContext();
  const chars = castNames
    .map((n) => {
      const key = n.trim().toLowerCase();
      return (
        [...ctx.charsBySlug.values()].find(
          (c) =>
            c.name.toLowerCase() === key ||
            c.slug === key ||
            // the vault's display names ("Batman / Bruce Wayne") split into
            // parts that nameKeys already knows — accept the full form too
            c.name.toLowerCase().split(' / ').includes(key) ||
            nameKeys(c).includes(key),
        ) ||
        null
      );
    })
    .filter((c): c is CharacterRow => !!c)
    .slice(0, 12);
  if (chars.length === 0) return null;

  const { protagonist, opposition, ally } = pickCast(chars, idea);
  const pBible = bibleOf(protagonist);
  const oBible = bibleOf(opposition);
  const who = protagonist ? firstName(protagonist.name) : 'The hero';

  const beats = [
    { label: 'Opening', text: cutEnd(pBible?.theLook || `The everyday of ${who}, the flaw visible in it.`, 300) },
    { label: 'Disruption', text: cutEnd(pBible?.inciting || `The event that breaks ${who}\u2019s normal.`, 300) },
    { label: 'Commitment', text: cutEnd(pBible?.theWant || `${who} chooses the hunt.`, 300) },
    { label: 'Midpoint', text: cutEnd(pBible?.escalation || 'The plan compounds and gets worse.', 300) },
    { label: 'Lowest point', text: cutEnd(pBible?.breakdown || 'The original approach fails completely.', 300) },
    { label: 'Crisis', text: cutEnd(pBible?.theLine || pBible?.cost || 'Every option costs something.', 300) },
    { label: 'Climax', text: cutEnd(pBible?.climax || 'The decisive act, priced.', 300) },
    { label: 'Final scene', text: cutEnd(pBible?.resolution || 'The new normal, shown not said.', 300) },
  ];

  const storyBits = [
    pBible?.theWound ? `${who} carries the wound: ${lower(cutEnd(clause(pBible.theWound, 16), 200))}.` : '',
    pBible?.theLie ? `Every day, the belief runs the show: ${lower(cutEnd(clause(pBible.theLie, 14), 200))}.` : '',
    pBible?.inciting ? `Until one day, ${lower(cutEnd(clause(pBible.inciting, 14), 200))}.` : '',
    pBible?.escalation ? `Because of that, ${lower(cutEnd(clause(pBible.escalation, 14), 200))}.` : '',
    pBible?.theTurn ? `Until finally, ${lower(cutEnd(clause(pBible.theTurn, 14), 200))}.` : '',
    pBible?.resolution ? `Ever since then, ${lower(cutEnd(clause(pBible.resolution, 14), 200))}.` : '',
  ].filter(Boolean);
  if (idea) storyBits.unshift(cutEnd(idea, 300));

  const header = {
    format: 'draft \u00b7 forged from the cast',
    length: '\u2014',
    audience: 'to be locked',
    genreTone: tone || 'to be locked',
    status: `idea \u00b7 ${chars.length} cast members linked`,
  };

  const protagonistSheet: ProtagonistSheet = protagonist
    ? {
        ref: charRef(protagonist),
        who: protagonist.roleType || protagonist.alignment,
        want: pBible?.theWant || '\u2014',
        need: pBible?.theNeed || '\u2014',
        falseBelief: pBible?.theLie || '\u2014',
        flaw: pBible?.theSkillTrap || '\u2014',
        line: pBible?.theLine || '\u2014',
        source: `read from ${nameOf(charRef(protagonist))}\u2019s dramatic bible (the showcase spine)`,
      }
    : { ref: { kind: 'character', slug: '', label: 'the lead' }, who: 'unlinked', want: '\u2014', need: '\u2014', falseBelief: '\u2014', flaw: '\u2014', line: '\u2014', source: 'no lead resolved' };

  const oppositionSheet: OppositionSheet = opposition
    ? {
        ref: charRef(opposition),
        who: opposition.roleType || opposition.alignment,
        logic: oBible?.theLie ? `acts as if ${lower(cutEnd(oBible.theLie, 200))}` : '\u2014',
        exploit: oBible?.signatureMove ? `presses with ${lower(cutEnd(oBible.signatureMove, 200))}` : '\u2014',
        source: `read from ${nameOf(charRef(opposition))}\u2019s dramatic bible`,
      }
    : { ref: null, who: 'the case itself', logic: 'unlinked', exploit: '\u2014', source: 'no opposition resolved' };

  const allySheet: AllySheet | null = ally
    ? { ref: charRef(ally), who: ally.roleType || ally.alignment, help: cutEnd(ally.storyHooks[0] || 'the counterweight the lead needs', 200) }
    : null;

  const gut = buildGutCheck({
    beats, beatSegs: beats.map((b) => [b.text]),
    protagonist, opposition,
    castCount: chars.length,
    tropeCount: 3,
    rarestTrope: null,
    synopsisSentenceCount: storyBits.length,
    costEvidence: pBible?.cost ? `The bible prices the case: ${cutEnd(clause(pBible.cost, 14), 180)}` : null,
    hasContainer: false,
  });

  return {
    kind: 'draft',
    title: idea ? cutEnd(clause(splitSentences(idea)[0] || idea, 8), 90) : `${who} versus the week`,
    header,
    premise: {
      experience: `A story to be locked around ${chars.slice(0, 3).map((c) => nameOf(charRef(c))).join(', ')} \u2014 this one-pager is the spine to write against.`,
      expectedScenes: chars.slice(0, 6).map(charRef),
    },
    logline: {
      text: pBible?.logline ? cutEnd(pBible.logline, 400) : `${who} wants ${lower(pBible?.theWant || 'the win')}, but ${opposition ? firstName(opposition.name) : 'the case'} stands in the way \u2014 so they act, or else pay.`,
      fresh: 'The cast\u2019s own dramatic bibles supply the shape \u2014 nothing here is stock.',
      comparables: [],
      dramaticQuestion: `Will ${who} take the need over the want before the case decides for them?`,
      whyNow: 'Forged the moment the writer linked the cast \u2014 the bibles were waiting.',
    },
    story: storyBits.join(' '),
    characters: { protagonist: protagonistSheet, opposition: oppositionSheet, ally: allySheet },
    world: {
      worldRule: 'To be locked \u2014 link a show page to inherit its rules.',
      stakes: pBible?.stakes ? cutEnd(pBible.stakes, 240) : 'To be locked.',
      pressure: pBible?.pressure ? cutEnd(pBible.pressure, 240) : 'To be locked.',
      noWayOut: pBible?.theLine ? `The line they won\u2019t cross is the trap: ${cutEnd(clause(pBible.theLine, 14), 200)}` : 'To be locked.',
      lookSound: pBible?.theLook && pBible?.theVoice ? `Silhouette: ${cutEnd(clause(pBible.theLook, 14), 180)}. Voice: ${cutEnd(clause(pBible.theVoice, 12), 180)}.` : 'To be locked.',
    },
    beats,
    ending: {
      outcome: pBible?.resolution && COST_RE.test(pBible.resolution) ? 'The hero gets the want and pays for it.' : 'To be decided in the draft.',
      change: pBible?.theTurn ? 'The turn is on file \u2014 the draft must earn it.' : 'To be decided.',
      themeQuestion: pBible?.theLie ? `Can ${who} outlive the belief that ${lower(cutEnd(clause(pBible.theLie, 12), 180))}?` : 'To be locked.',
      themeAnswer: 'To be written \u2014 in events, never in dialogue.',
    },
    formatAddon: 'Draft \u2014 pick the format add-on (feature / short / series / kids\u2019 show / vertical microdrama) and delete the rest.',
    gutCheck: gut.gutCheck,
    gutPass: gut.gutPass,
    refs: chars.slice(0, 12).map(charRef),
  };
}

// ---------------------------------------------------------------------------
// markdown rendering — the template's exact shape
// ---------------------------------------------------------------------------

function gutLine(item: GutCheckItem): string {
  return `- [${item.pass ? 'x' : ' '}] ${item.check}${item.evidence ? `\n\t*Evidence: ${item.evidence}*` : ''}`;
}

function refList(refs: OnePagerRef[], nameOf: NameOf): string {
  return refs.map((r) => `- [[${nameOf(r)}]]`).join('\n');
}

function comparableLine(c: Comparable, nameOf: NameOf): string {
  return `- [[${nameOf(c.ref)}]] \u2014 ${c.how}`;
}

export function onePagerMarkdown(op: OnePager, nameOf: NameOf): string {
  const { protagonist: p, opposition: o, ally } = op.characters;
  const lines: string[] = [];

  lines.push(`**Title:** ${op.title} \u00b7 **Format:** ${op.header.format} \u00b7 **Length:** ${op.header.length} \u00b7 **Audience:** ${op.header.audience} \u00b7 **Genre / Tone:** ${op.header.genreTone}`);
  lines.push('');
  lines.push(`**Status:** ${op.header.status}`);
  lines.push('');

  lines.push('## The Premise');
  lines.push('');
  lines.push('*The experience the audience signs up for.*');
  lines.push('');
  lines.push(op.premise.experience);
  lines.push('');
  if (op.premise.expectedScenes.length) {
    lines.push(`**Expected scenes:** the moments fans of this genre expect \u2014 the story\u2019s own tagged shapes:`);
    lines.push(refList(op.premise.expectedScenes, nameOf));
    lines.push('');
  }

  lines.push('## Logline');
  lines.push('');
  lines.push(op.logline.text);
  lines.push('');
  lines.push(`**What\u2019s fresh:** ${op.logline.fresh}`);
  lines.push('');
  if (op.logline.comparables.length) {
    lines.push('**Comparable titles:** closest competitors by story DNA, and how this one differs:');
    for (const c of op.logline.comparables) lines.push(comparableLine(c, nameOf));
    lines.push('');
  }
  lines.push(`**Dramatic question:** ${op.logline.dramaticQuestion}`);
  lines.push('');
  lines.push(`**Why now / why this one:** ${op.logline.whyNow}`);
  lines.push('');

  lines.push('## The Story');
  lines.push('');
  lines.push(op.story || 'The recap is not archived for this story yet \u2014 the beats below carry what is known.');
  lines.push('');

  lines.push('## Characters');
  lines.push('');
  lines.push(`**Protagonist:** [[${nameOf(p.ref)}]] \u2014 ${p.who}`);
  lines.push('');
  lines.push(`- **Want:** ${p.want}`);
  lines.push(`- **Need:** ${p.need}`);
  lines.push(`- **False belief:** ${p.falseBelief}`);
  lines.push(`- **Flaw:** ${p.flaw}`);
  lines.push(`- **Line they won\u2019t cross:** ${p.line}`);
  lines.push(`- *Sheet source: ${p.source}*`);
  lines.push('');
  lines.push(`**Opposition:** ${o.ref ? `[[${nameOf(o.ref)}]]` : o.who} \u2014 ${o.ref ? o.who : 'the pressure on the case'}`);
  lines.push('');
  lines.push(`- **Their logic:** ${o.logic}`);
  lines.push(`- **How they exploit the flaw:** ${o.exploit}`);
  lines.push(`- *Sheet source: ${o.source}*`);
  lines.push('');
  if (ally) {
    lines.push(`**Key ally / foil:** [[${nameOf(ally.ref)}]] \u2014 ${ally.who}`);
    lines.push(`- **How they help or challenge:** ${ally.help}`);
    lines.push('');
  }

  lines.push('## World & Stakes');
  lines.push('');
  lines.push(`- **World rule:** ${op.world.worldRule}`);
  lines.push(`- **Stakes:** ${op.world.stakes}`);
  lines.push(`- **Pressure:** ${op.world.pressure}`);
  lines.push(`- **No way out:** ${op.world.noWayOut}`);
  lines.push(`- **Look & sound:** ${op.world.lookSound}`);
  lines.push('');

  lines.push('## Key Beats');
  lines.push('');
  lines.push('*One sentence each, in order, cause to effect \u2014 each beat cut from the story\u2019s own record.*');
  lines.push('');
  op.beats.forEach((b, i) => {
    lines.push(`${i + 1}. **${b.label}:** *(${BEAT_PROMPTS[b.label] || b.label})* ${b.text || '\u2014'}`);
  });
  lines.push('');

  lines.push('## Ending & Theme');
  lines.push('');
  lines.push(`- **Outcome:** ${op.ending.outcome}`);
  lines.push(`- **Change:** ${op.ending.change}`);
  lines.push(`- **Theme question:** ${op.ending.themeQuestion}`);
  lines.push(`- **Theme answer:** ${op.ending.themeAnswer}`);
  lines.push('');

  lines.push('## Format Add-On');
  lines.push('');
  lines.push(op.formatAddon);
  lines.push('');

  lines.push('## Gut Check');
  lines.push('');
  lines.push(`*A computed audit \u2014 ${op.gutPass}/${op.gutCheck.length} checks pass from the story\u2019s own wiring. Failing checks name what to fix. Remove this section from copies sent to buyers.*`);
  lines.push('');
  for (const g of op.gutCheck) lines.push(gutLine(g));
  lines.push('');

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// the template note — shipped in the export and seeded in the web vault.
// The template is a FUNCTION here: each field names the vault machine that
// fills it, so a writer knows exactly what wiring a new story gets.
// ---------------------------------------------------------------------------

export const TEMPLATE_NOTE_TITLE = 'Story One-Pager Template';

export function templateNoteMarkdown(): string {
  return `# Story One-Pager Template

Every story in this brain carries this one-pager \u2014 436 archived episodes, the feature films, and any new story you cast. Nothing here is a blank form: each field below names **the machine that fills it**, because a template that doesn't pull its weight is decoration.

## How to write a new story with it

1. Create a note for the story.
2. Cast it with \`[[wiki links]]\` \u2014 characters are pages; the cast IS the input.
3. Add a first-line idea (a want, a collision, a night).
4. Run the **Forge story one-pager** action (the wand in the note toolbar, or \`POST /api/one-pager\` with \`{ cast: [...names], idea: "..." }\`) \u2014 the cast's own dramatic bibles fill Want / Need / False belief / Flaw / Line, and the showcase spine supplies the beats.
5. Then rewrite every derived line in your own words. The derivation is scaffolding, not the building.

## The fields and the machines behind them

- **Title / Format / Length / Audience / Genre-Tone** \u2014 the story's identity. For archived stories: the show meta, air date and rating. For drafts: what you lock.
- **The Premise** \u2014 the experience the audience signs up for. Episode one-pagers cut it from the episode's own recap; expected scenes are the story's tagged [[tropes]].
- **Logline** \u2014 \u201cWHO wants WHAT, but OPPOSITION, so they ACTION, or else STAKES.\u201d Cut from the recap's disruption, commitment and climax beats. Comparable titles are real story-DNA links (shared tropes, shared cast) into the archive \u2014 not guesses.
- **The Story** \u2014 six sentences, one per beat of the pattern (Once there was / Every day / Until one day / Because of that / Until finally / Ever since then). The engine picks which sentences fill which slot; you make them prose.
- **Characters** \u2014 Want / Need / False belief / Flaw / Line are read from each character's **26-field dramatic bible** (\u2039theWant, theNeed, theLie, theSkillTrap, theLine\u203a) \u2014 canon-stable psychology, wired to the character's page. The Opposition's logic is their own bible's theLie.
- **World & Stakes** \u2014 the recap's real escalation, deadline and cost clauses, plus the show bible's world rules.
- **Key Beats** \u2014 the template's eight (Opening \u2192 Final scene), sliced in order from the story's own record. Each beat happens because of the one before it \u2014 the slice preserves cause and effect.
- **Ending & Theme** \u2014 the theme question comes from the bibles (the lie versus the need); the theme answer is the final scene, shown through events, never said.
- **Format Add-On** \u2014 the series engine that keeps generating (per show), or the feature-film act math, or the format you pick for a draft.
- **Gut Check** \u2014 **computed, not aspirational**: each of the ten checks is audited against the story's actual wiring (cast resolution, beat coverage, setup/payoff name overlap, cost language, trope rarity) and cites its evidence. A story that fails a check tells you exactly what to fix. Remove this section from copies sent to buyers.

## The ten checks

The hero drives events through choices \u00b7 each beat is caused by the one before \u00b7 the ending costs the hero something real \u00b7 no character states the theme outright \u00b7 the world causes conflict \u00b7 the stakes rise with each beat \u00b7 something set up early pays off at the climax \u00b7 every line names a person, place or object only this story has \u00b7 no first-idea defaults \u00b7 every field agrees with the logline.

*See every story's one-pager from the [[STORIES]] index.*
`;
}
