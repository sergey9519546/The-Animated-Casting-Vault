/**
 * episodes-build.ts — merge every episode source into the final episode
 * records for the Stories (episodes) browser.
 *
 * Sources:
 *   scraper/data/imdb/episodes.json          base list + ratings (436 eps)
 *   scraper/data/episodes/recap-parsed.json  TVTropes recap: synopsis,
 *                                             tropes, air date, guests
 *   scraper/data/episodes/cast-imdb.json     IMDb principals cast per episode
 *   upload/batman_animated_series_scrape (1).json — BTAS wiki episode pages
 *                                             (fallback synopsis + cast)
 *   db Character rows                        vault slugs for episode cast
 *
 * Matching:
 *   recap ↔ IMDb   season+episode for season-numbered shows; title for
 *                  BTAS/TNBA (recap uses production order, IMDb airdate)
 *   cast name → slug   in-show name/alias match, actor-verified, tier +
 *                  fanScore tiebreak; generic credits skipped
 *
 * Output: scraper/data/episodes/episodes-final.json
 *   { episodes: [{ id, show, season, episode, title, rating, votes, airDate,
 *                  synopsis, synopsisSource, tropes[], guests[],
 *                  characters: [{ slug?, name }] }] }
 *
 * Second-wave BTAS episodes (aired s2e6–s4e5: House & Garden, Sideshow,
 * Avatar, Trial, Harlequinade, Bane, Second Chance, Riddler's Reform,
 * Baby-Doll, Time Out of Joint, Harley's Holiday, Make 'Em Laugh, Batgirl
 * Returns, Lock-Up, Deep Freeze, The Terrible Trio, Showdown, Catwalk,
 * A Bullet for Bullock, The Lion and the Unicorn) have their recaps under
 * TVTropes' "The Adventures of Batman & Robin" page family (own E1–E20
 * numbering, no season marker). They parse with show=btas, season=null and
 * match vault episodes by base title — same path as every other BTAS recap.
 *
 * Run: bun scraper/episodes-build.ts
 */
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { PrismaClient } from '@prisma/client';

const ROOT = '/home/z/my-project';
const prisma = new PrismaClient();

const EPS_FILE = path.join(ROOT, 'scraper/data/imdb/episodes.json');
const RECAP_FILE = path.join(ROOT, 'scraper/data/episodes/recap-parsed.json');
const CAST_FILE = path.join(ROOT, 'scraper/data/episodes/cast-imdb.json');
const WIKI_UPLOAD = path.join(ROOT, 'upload/batman_animated_series_scrape (1).json');
const WIKI_APPEAR = path.join(ROOT, 'scraper/data/wiki-data.json');
const OUT = path.join(ROOT, 'scraper/data/episodes/episodes-final.json');

const SHOW_ORDER = ['btas', 'tnba', 'beyond', 'stas', 'jl', 'jlu', 'batman2004', 'spiderman'];

// ---------------------------------------------------------------- normalize
/** Title normalization for matching (handles "Part I/II/1/One" variants). */
function normTitle(t: string): string {
  let s = (t || '')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/judgement/g, 'judgment') // TVTropes "Judgement Day" vs IMDb "Judgment Day"
    .replace(/\(.*?\)/g, ' ');
  const romans: Record<string, string> = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10' };
  let m = s.match(/part\s*([ivxl]+)\b(?![a-z])/);
  if (m && romans[m[1]]) s = s.replace(m[0], `part ${romans[m[1]]}`);
  const words: Record<string, string> = { one: '1', two: '2', three: '3', four: '4', five: '5' };
  m = s.match(/\bpart\s*(one|two|three|four|five)\b/);
  if (m) s = s.replace(m[0], `part ${words[m[1]]}`);
  return s.replace(/[^a-z0-9]/g, '');
}

/** Base title (multi-part stripped): "thecatandtheclawpart1" → "thecatandtheclaw". */
function baseTitle(n: string): string {
  return n.replace(/part\d+$/, '');
}

/** Character name normalization for vault matching. Only unambiguous
 *  honorifics are stripped — "Captain Atom" / "Captain Cold" keep their
 *  rank (it is part of the name), but "Dr. Hugo Strange" loses the "Dr." */
const HONORIFICS = /^(dr|mrs?|prof|professor|sir)\s+/;
function normName(t: string): string {
  let s = (t || '')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // strip leading honorifics: "Dr. Curt Conners" → "curt connors"
  for (let i = 0; i < 3 && HONORIFICS.test(s); i++) s = s.replace(HONORIFICS, '');
  // drop leading "the": "The Joker" → "joker"
  s = s.replace(/^the\s+/, '');
  return s;
}

// Generic credits that are never a real vault character
const GENERIC = new Set([
  'additional voices', 'various', 'narrator', 'himself', 'herself', 'voice',
  'announcer', 'thug', 'thugs', 'goon', 'goons', 'henchman', 'henchmen',
  'cop', 'cops', 'officer', 'detective', 'guard', 'pilot', 'reporter',
  'newscaster', 'anchor', 'various voices', 'extra', 'boy', 'girl', 'man',
  'woman', 'voice on phone', 'radio announcer', 'tv announcer', 'crowd',
  'minion', 'soldier', 'screaming man', 'screaming woman',
]);

interface ImdbEp { t: string; s: number; e: number; r: number; v: number }
interface RecapRec {
  show: string; page: string; season: number | null; eps: number[];
  title: string; airDate: string | null; guests: string[];
  synopsis: string; tropes: string[];
}
interface CastRow { actor: string; chars: string[] }
interface WikiAppear { ep: string; roles: string[] }

async function main() {
  const imdb = JSON.parse(readFileSync(EPS_FILE, 'utf-8')) as Record<string, ImdbEp[]>;
  const recap = JSON.parse(readFileSync(RECAP_FILE, 'utf-8')) as Record<string, RecapRec>;
  const cast = JSON.parse(readFileSync(CAST_FILE, 'utf-8')) as Record<string, { t: string; s: number | null; e: number | null; cast: CastRow[] }[]>;

  // ---- BTAS wiki: episode synopsis + canonical appearances ----
  const wikiUpload = JSON.parse(readFileSync(WIKI_UPLOAD, 'utf-8'));
  const wikiEpSynopsis = new Map<string, string>(); // normTitle → synopsis text
  for (const ep of wikiUpload.episodes || []) {
    const c = String(ep.content || '');
    const i = c.indexOf('Synopsis\n');
    if (i >= 0) {
      let seg = c.slice(i + 'Synopsis\n'.length);
      for (const stop of ['\nPlot\n', '\nCast\n', 'This article uses material']) {
        const j = seg.indexOf(stop);
        if (j >= 0) seg = seg.slice(0, j);
      }
      const text = seg.replace(/\s+/g, ' ').trim();
      if (text.length > 60) wikiEpSynopsis.set(normTitle(ep.title), text.slice(0, 2400));
    }
  }
  const wikiAppear = JSON.parse(readFileSync(WIKI_APPEAR, 'utf-8')) as Record<string, { appearances?: WikiAppear[] }>;
  // normTitle(wiki episode title) → Set(slug)
  const wikiEpCast = new Map<string, Set<string>>();
  for (const [slug, wd] of Object.entries(wikiAppear)) {
    for (const ap of wd.appearances || []) {
      const k = normTitle(ap.ep);
      if (!k) continue;
      if (!wikiEpCast.has(k)) wikiEpCast.set(k, new Set());
      wikiEpCast.get(k)!.add(slug);
    }
  }

  // ---- vault characters: match index per show ----
  const chars = await prisma.character.findMany({
    select: { slug: true, name: true, aliases: true, shows: true, voiceActors: true, fanScore: true, tier: true },
  });
  interface CharIdx { slug: string; name: string; normNames: Set<string>; vas: Set<string>; tier: string; fanScore: number }
  const byShow = new Map<string, CharIdx[]>();
  const norm = (s: string) => normName(s);
  for (const c of chars) {
    let shows: any[] = [];
    let vas: string[] = [];
    try { shows = JSON.parse(c.shows || '[]'); } catch { /* ignore */ }
    try { vas = JSON.parse(c.voiceActors || '[]'); } catch { /* ignore */ }
    const showKeys = new Set<string>(shows.map((s: any) => s.show));
    for (const sk of showKeys) {
      if (!byShow.has(sk)) byShow.set(sk, []);
      byShow.get(sk)!.push({
        slug: c.slug,
        name: c.name,
        normNames: new Set([norm(c.name), ...((JSON.parse(c.aliases || '[]') as string[]) || []).map(norm)].filter(Boolean)),
        vas: new Set(vas.map((v: string) => norm(v))),
        tier: c.tier,
        fanScore: c.fanScore ?? 0,
      });
    }
  }
  const TIER_RANK: Record<string, number> = { main: 0, recurring: 1, guest: 2 };

  /** IMDb char name (+actor) → vault slug | null, scoped to a show. */
  function matchSlug(show: string, rawName: string, actor: string | null): CharIdx | null {
    const n = norm(rawName);
    if (!n || GENERIC.has(n)) return null;
    const pool = byShow.get(show) || [];
    const hits = pool.filter(p => p.normNames.has(n));
    let candidates = hits;
    if (candidates.length === 0) {
      // IMDb bare-name fallbacks — collect BOTH conventions into one pool
      // and let the actor-verified tiebreak below pick, so "Gordon" (Bob
      // Hastings) lands on Commissioner Gordon rather than the Gordon
      // Duplicant:
      //   given-name: "Alfred" → "Alfred Pennyworth"
      //   surname:    "Landon" → "Herbert Landon"
      const single = n.split(' ').length === 1;
      const pref = pool.filter(p =>
        [...p.normNames].some(x => x.startsWith(n + ' ') && x.split(' ').length === n.split(' ').length + 1));
      const suf = single ? pool.filter(p => [...p.normNames].some(x => x.endsWith(' ' + n))) : [];
      const merged = [...new Set([...pref, ...suf])];
      if (merged.length >= 1) candidates = merged;
    }
    if (candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0];
    // tiebreak: actor match → tier → fanScore
    const an = actor ? norm(actor) : '';
    const scored = candidates.map(h => ({
      h,
      score: (an && h.vas.has(an) ? 100 : 0) + (10 - (TIER_RANK[h.tier] ?? 9)) * 5,
    })).sort((a, b) => b.score - a.score || b.h.fanScore - a.h.fanScore);
    // if two same-named chars share the score, drop as ambiguous
    if (scored.length > 1 && scored[0].score === scored[1].score && scored[0].score < 100) return null;
    return scored[0].h;
  }

  // ---- recap index: per show, by (s,e) and by title ----
  interface RecapHit { recap: RecapRec; imdbEps: Set<string> }
  const recapByEp = new Map<string, RecapRec>(); // "show|s|e" → recap
  const recapByBase = new Map<string, RecapRec[]>(); // "show|baseTitle" → recaps
  for (const rec of Object.values(recap)) {
    const eps = imdb[rec.show] || [];
    // season+episode assignment
    if (rec.season != null) {
      for (const e of rec.eps) {
        const hit = eps.find(x => x.s === rec.season && x.e === e);
        if (hit) recapByEp.set(`${rec.show}|${hit.s}|${hit.e}`, rec);
      }
    }
    const bt = baseTitle(normTitle(rec.title));
    if (!recapByBase.has(`${rec.show}|${bt}`)) recapByBase.set(`${rec.show}|${bt}`, []);
    recapByBase.get(`${rec.show}|${bt}`)!.push(rec);
  }

  // ---- assemble ----
  const episodes: any[] = [];
  let recapMatched = 0, wikiSyn = 0, charLinks = 0;

  for (const show of SHOW_ORDER) {
    const eps = imdb[show] || [];
    const castList = cast[show] || [];
    const castIdx = new Map<string, CastRow[]>();
    for (const cr of castList) castIdx.set(normTitle(cr.t), cr.cast);

    for (const ep of eps) {
      const id = `${show}-s${ep.s}e${ep.e}`;
      const nt = normTitle(ep.t);
      const bt = baseTitle(nt);

      // recap: (s,e) direct, else base-title
      let rec = recapByEp.get(`${show}|${ep.s}|${ep.e}`);
      if (!rec) {
        const cands = recapByBase.get(`${show}|${bt}`) || [];
        // prefer a recap whose eps/season don't contradict this episode
        rec = cands.find(r =>
          (r.season == null || r.season === ep.s) &&
          (r.season == null || ep.e >= Math.min(...r.eps) && ep.e <= Math.max(...r.eps))
        ) || cands.find(r => r.season == null || r.season === ep.s) || null;
      }

      // synopsis: recap → BTAS wiki → none. A recap stub (<200 chars) loses
      // to a fuller wiki synopsis when one exists.
      let synopsis = '';
      let synopsisSource = 'none';
      const wikiSynText = wikiEpSynopsis.get(nt) || wikiEpSynopsis.get(bt) || '';
      if (rec?.synopsis && rec.synopsis.length >= 200) {
        synopsis = rec.synopsis;
        synopsisSource = 'tvtropes';
        recapMatched++;
      } else if (wikiSynText.length > (rec?.synopsis?.length || 0)) {
        synopsis = wikiSynText;
        synopsisSource = 'wiki';
        wikiSyn++;
      } else if (rec?.synopsis) {
        synopsis = rec.synopsis;
        synopsisSource = 'tvtropes';
        recapMatched++;
      }

      // characters: IMDb principals (all shows) + BTAS wiki canonical cast.
      // Rows are grouped by actor — once an actor's superhero ID linked
      // (e.g. "Green Arrow"), their civilian name ("Ollie Queen") is dropped
      // instead of surfacing as a redundant plain name.
      const seenSlug = new Map<string, string>(); // slug → display name
      const plainNames: string[] = [];
      const rows = castIdx.get(nt) || castIdx.get(bt) || [];
      const byActor = new Map<string, CastRow[]>();
      for (const row of rows) {
        const k = norm(row.actor);
        if (!byActor.has(k)) byActor.set(k, []);
        byActor.get(k)!.push(row);
      }
      const actorLinked = new Set<string>();
      for (const [ak, arows] of byActor) {
        if (arows.some(r => r.chars.some(ch => matchSlug(show, ch, r.actor)))) actorLinked.add(ak);
      }
      for (const [ak, arows] of byActor) {
        const linkedHere: CharIdx[] = [];
        const plainHere: string[] = [];
        for (const row of arows) {
          for (const ch of row.chars) {
            const m = matchSlug(show, ch, row.actor);
            if (m) {
              linkedHere.push(m);
            } else if (!actorLinked.has(ak)) {
              // actor has no linked identity at all → keep as plain name
              const n = normName(ch);
              if (n && !GENERIC.has(n) && n.length > 2) plainHere.push(ch);
            }
          }
        }
        for (const m of linkedHere) {
          if (!seenSlug.has(m.slug)) { seenSlug.set(m.slug, m.name); charLinks++; }
        }
        for (const ch of plainHere) if (!plainNames.includes(ch)) plainNames.push(ch);
      }
      // BTAS wiki appearance overlay (canonical slugs)
      const wikiSlugs = wikiEpCast.get(nt) || wikiEpCast.get(bt);
      if (wikiSlugs) {
        for (const slug of wikiSlugs) {
          if (!seenSlug.has(slug)) {
            const c = chars.find(x => x.slug === slug);
            if (c) { seenSlug.set(slug, c.name); charLinks++; }
          }
        }
      }

      const characters = [...seenSlug.entries()].map(([slug, name]) => ({ slug, name }));
      // plain display names (no vault page) after linked ones, capped
      for (const pn of plainNames.slice(0, 8)) characters.push({ name: pn });

      episodes.push({
        id,
        show,
        season: ep.s,
        episode: ep.e,
        title: ep.t,
        rating: ep.r,
        votes: ep.v,
        airDate: rec?.airDate || null,
        synopsis,
        synopsisSource,
        tropes: rec?.tropes || [],
        guests: rec?.guests || [],
        characters: characters.sort((a, b) => (a.slug ? 0 : 1) - (b.slug ? 0 : 1)),
      });
    }
  }

  writeFileSync(OUT, JSON.stringify({ episodes }, null, 1));
  const withSyn = episodes.filter(e => e.synopsis).length;
  const withTropes = episodes.filter(e => e.tropes.length > 0).length;
  const withChars = episodes.filter(e => e.characters.length > 0).length;
  console.log(`episodes: ${episodes.length}`);
  console.log(`with synopsis: ${withSyn} (recap ${recapMatched}, wiki ${wikiSyn})`);
  console.log(`with tropes: ${withTropes}`);
  console.log(`with characters: ${withChars} (slug links: ${charLinks})`);
  const byShowCount: Record<string, number> = {};
  for (const e of episodes) byShowCount[e.show] = (byShowCount[e.show] || 0) + 1;
  console.log('by show:', JSON.stringify(byShowCount));
}

main().catch(e => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
