/**
 * episodes-want-match.ts v5 — anchor each character's story-bible want to
 * the episode it actually describes, precision-first.
 *
 * Bibles (Character.narrative) are "showcase episode" premises built around
 * the character's canon defining story (Batman → the Jazzman hunt of
 * "I Am the Night", Robin → Tony Zucco in "Robin's Reckoning"). Showing
 * that want under a different episode is factually wrong, so the want may
 * only render on the episode the bible actually describes.
 *
 * Signals (v5):
 *  - consistent normalization both sides (strip possessive 's, drop
 *    apostrophes/dashes): Gordon's→gordon, Bat-Signal→batsignal
 *  - proper nouns from STORY fields only (logline, theWant, opposition,
 *    pressure, inciting, escalation, stakes, climax, theTurn, breakdown) —
 *    origin/setting fields (theWound, motifs…) carry lore place nouns
 *    (Crime Alley, Batcomputer) that hit random episodes
 *  - df-tiered proper-noun points: df≤3 → 3, df≤10 → 2, df≤40 → 1
 *  - cast-name bonus +3 (Jazzman IS in the "I Am the Night" cast)
 *  - rare common-noun confirmation (df≤8, +2 each, cap +4): "missile",
 *    "terrorist" are what separate Alfred's "The Lion and the Unicorn"
 *    from his other Red Claw episodes — never counts toward MIN_HITS
 *  - two-parters sharing an identical TVTropes recap synopsis are one
 *    story group; group score = MAX over members (v4 summed, letting a
 *    two-parter double-count its way past the true episode)
 *  - accept only when: ≥2 distinct proper-noun hits, score ≥ 5, margin ≥ 2.
 *    When in doubt: no match — the want stays hidden (false negatives are
 *    safe, false positives are not).
 */
import { readFileSync, writeFileSync, renameSync, existsSync } from 'fs';
import path from 'path';
import { db } from '@/lib/db';

const ROOT = process.cwd();
const EPS = path.join(ROOT, 'scraper', 'data', 'episodes', 'episodes-final.json');
const OUT = path.join(ROOT, 'scraper', 'data', 'episodes', 'want-map.json');

const MAX_DF = 40;
const MIN_SCORE = 5;
const MIN_HITS = 2;
const MIN_MARGIN = 2;
const AFFINITY = 1;
const CAST_BONUS = 3;
const CONFIRM_CAP = 4;

const STOP_PROPER = new Set([
  'batman', 'superman', 'spiderman', 'robin', 'batgirl', 'superboy', 'supergirl',
  'nightwing', 'batwoman', 'huntress', 'zatanna', 'green', 'lantern', 'flash',
  'aquaman', 'wonder', 'woman', 'hawkgirl', 'martian', 'manhunter',
  'gotham', 'metropolis', 'bludhaven', 'arkham', 'wayne', 'kent', 'parker',
  'gordon', 'alfred', 'joker', 'harley', 'quinn', 'lex', 'luthor', 'lois',
  'lane', 'jimmy', 'olsen', 'perry', 'white', 'mary', 'jane', 'watson',
  'justice', 'league', 'unlimited', 'watchtower', 'daily', 'planet',
  'america', 'american', 'british', 'english', 'french', 'german', 'russian',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'january', 'february', 'march', 'april', 'june', 'july', 'august',
  'september', 'october', 'november', 'december', 'noir', 'zorro',
  'the', 'and', 'but', 'his', 'her', 'their', 'its', 'when', 'while', 'after',
  'before', 'during', 'because', 'with', 'without', 'from', 'into', 'onto',
  'over', 'under', 'again', 'still', 'just', 'only', 'even', 'both', 'either',
  'neither', 'every', 'each', 'other', 'another', 'same', 'this', 'that',
  'these', 'those', 'there', 'here', 'then', 'than', 'once', 'upon', 'what',
  'which', 'where', 'why', 'how', 'who', 'whose', 'whom', 'cold', 'open',
  'part', 'act', 'scene', 'episode', 'season', 'series',
]);

// common-noun stoplist for the confirmation signal — function words, DC lore
// nouns, and TVTropes recap vocabulary that appear everywhere
const STOP_COMMON = new Set(`the a an and or but if then else when while after before during because with
without from into onto over under above below again still just only even also both either neither
every each other another same different own one two three four five six seven eight nine ten
who whose whom what which where why how that this these those there here now soon once upon
was were has had have having be been being am are is do does did doing he she they them than
thing things something someone anything nothing much many more most less least very own
first second last next new old young man woman girl boy men women night day week year
episode episodes part series season story tale arc act scene cold open opening flashback
meanwhile later back batman superman gotham metropolis batcave watchtower daily planet
police officer villain hero sidekick team plan plans city town world earth planet
father mother son daughter wife husband brother sister uncle aunt friend partner boss
goon goons thug thugs cop cops henchman henchmen escape escapes plan plans plot plots
secret secrets truth lie lies mask cowl cape suit power powers war battle fight fights
crime criminal criminals law justice league unlimited spider peter parker clark kent
bruce wayne dick grayson barbara tim jason terry max ace jimmy jim perry mason
alan joseph sarah waller eiling hardcastle
decides decide must wants want needs need finds find tries try keep keeps gets getting
make makes made take takes took come comes came goes going turn turns turned learns learn
begins begin starts start ends end opens close closes tells tell asks ask says said
looks look seems seem appears appear becomes become becomes becomes
everyone anyone nobody somebody everybody everything nothing something anything
hand hands eye eyes face head arm arms leg legs door doors room rooms window windows
street streets building buildings car cars truck trucks ship ships plane planes
money cash gold jewel jewels diamond diamonds gun guns knife blade bomb bombs
hospital hospital-bed doctor doctors nurse patient patients police-station
jail prison cell cells cage chains rope wires
friend friends family home house apartment office
night morning afternoon evening midnight dawn dusk
red blue green black white yellow purple grey gray orange pink brown
big small large tiny huge giant little old new
good bad evil mad crazy sick well fine okay
yes okay okay really actually finally eventually suddenly unfortunately luckily
literally simply merely mostly partly entirely completely totally absolutely
probably possibly maybe perhaps definitely certainly surely clearly obviously
`.trim().split(/\s+/));

const TITLES = new Set([
  'commissioner', 'detective', 'doctor', 'dr', 'judge', 'officer', 'captain',
  'mrs', 'mr', 'ms', 'general', 'professor', 'mayor', 'sergeant', 'lieutenant',
  'warden', 'nurse', 'secretary', 'senator', 'chief', 'inspector', 'constable',
  'principal', 'president', 'governor', 'colonel', 'major', 'private', 'madame',
  'sir', 'lord', 'lady', 'saint', 'father', 'sister', 'brother', 'uncle', 'aunt',
  'count', 'countess', 'baron', 'duke',
]);

interface EpChar { slug?: string; name: string }
interface Ep {
  id: string; show: string; season: number; episode: number;
  title: string; synopsis: string | null; characters: EpChar[];
}

const STORY_KEYS = [
  'logline', 'theWant', 'opposition', 'pressure', 'inciting', 'escalation',
  'stakes', 'climax', 'theTurn', 'breakdown',
];

function norm(w: string): string {
  return w.toLowerCase().replace(/['’]s$/, '').replace(/['’\-]/g, '');
}
function tokens(text: string): string[] {
  return text.split(/[^A-Za-z0-9'’\-]+/).map(norm).filter(w => w.length >= 3);
}

/** Mid-sentence capitalized tokens from story fields = proper-noun candidates. */
function bibleNouns(n: any): { proper: string[]; common: string[] } {
  const parts: string[] = [];
  for (const k of STORY_KEYS) if (typeof n?.[k] === 'string') parts.push(n[k]);
  const text = parts.join(' ');
  const proper = new Set<string>();
  const common = new Set<string>();
  for (const s of text.split(/(?<=[.!?])\s+/)) {
    const words = s.split(/\s+/);
    for (let i = 1; i < words.length; i++) { // skip sentence-initial token
      const w = words[i];
      const m = w.match(/^([A-Z][a-z'’\-]{2,})(?:['’]s)?[.,;:!?)"]*$/);
      if (m) {
        const k = norm(m[1]);
        if (k.length >= 3 && !STOP_PROPER.has(k)) proper.add(k);
      } else {
        const lm = w.match(/^([a-z][a-z'’\-]{4,})(?:['’]s)?[.,;:!?)"]*$/);
        if (lm) {
          const k = norm(lm[1]);
          if (k.length >= 5 && !STOP_COMMON.has(k)) common.add(k);
        }
      }
    }
  }
  return { proper: [...proper], common: [...common] };
}

// Hand-verified anchors. The matcher is precision-first, so it occasionally
// misses a bible whose true episode it can't quite separate (Clayface's
// "Mudslide": his Daggett opposition-nouns drag in "Feat of Clay") or whose
// story details are common nouns only. These were read and verified by hand.
const CURATED_OVERRIDES: Record<string, string> = {
  'clayface-matt-hagen': 'btas-s2e3', // Mudslide — bible: isotope decay, Stella's clinic, offshore rig
  'armory': 'beyond-s2e17',           // Armory — bible: Big Jim Tate, Jared, Lorraine, Paxton's layoff memo
  'nelson-nash': 'beyond-s1e4',       // Golem — bible: bullied classmate hijacks a construction mech
  'ollie': 'beyond-s1e10',            // Shreeve sound-lab story (air-order "Spellbound"); not in its cast → want simply never displays
};
// Hand-verified non-matches: bible premises are original inventions — no
// episode describes them, so the want must not render anywhere.
const CURATED_REMOVALS = new Set([
  'matt-mcginnis', // toy-patrol/flashlight premise — no such episode
]);

async function main() {
  const epsData = JSON.parse(readFileSync(EPS, 'utf-8')) as { episodes: Ep[] };
  const eps = epsData.episodes;

  const df = new Map<string, number>();
  const epTokens = eps.map(e => {
    const set = new Set(tokens(`${e.title} ${e.synopsis || ''}`));
    for (const w of set) df.set(w, (df.get(w) || 0) + 1);
    return set;
  });
  const epCastTokens = eps.map(e => {
    const set = new Set<string>();
    for (const c of e.characters) {
      for (const t of tokens(c.name)) if (!TITLES.has(t)) set.add(t);
    }
    return set;
  });

  // story groups: two-parters sharing an identical synopsis
  const groupOf = new Map<number, number>();
  const groupMembers = new Map<number, number[]>();
  eps.forEach((e, i) => {
    const sig = (e.synopsis || `#${i}`).trim();
    let rep = -1;
    for (let j = 0; j < i; j++) {
      if (eps[j].show !== e.show) continue;
      if ((eps[j].synopsis || '').trim() === sig) { rep = groupOf.get(j)!; break; }
    }
    if (rep === -1) { rep = i; groupMembers.set(i, [i]); }
    else groupMembers.get(rep)!.push(i);
    groupOf.set(i, rep);
  });

  const castIndex = new Map<string, number[]>();
  const showCount = new Map<string, Map<string, number>>();
  eps.forEach((e, i) => {
    for (const c of e.characters) {
      if (!c.slug) continue;
      if (!castIndex.has(c.slug)) castIndex.set(c.slug, []);
      castIndex.get(c.slug)!.push(i);
      if (!showCount.has(c.slug)) showCount.set(c.slug, new Map());
      const m = showCount.get(c.slug)!;
      m.set(e.show, (m.get(e.show) || 0) + 1);
    }
  });
  const primaryShow = new Map<string, string>();
  for (const [slug, m] of showCount) {
    let best = '', n = -1;
    for (const [show, k] of m) if (k > n) { n = k; best = show; }
    primaryShow.set(slug, best);
  }

  const chars = await db.character.findMany({
    where: { narrative: { not: null } },
    select: { slug: true, name: true, narrative: true },
  });
  console.log(`bibles: ${chars.length}, episodes: ${eps.length} (${groupMembers.size} story groups)`);

  const map: Record<string, string> = {};
  const detail: Array<{ slug: string; name: string; ep: string; score: number; hits: string[]; runnerUp: string; runnerScore: number }> = [];
  let matched = 0;

  const scoreChar = (c: { slug: string; name: string; narrative: string | null }) => {
    let n: any;
    try { n = JSON.parse(c.narrative!); } catch { return null; }
    const own = new Set(tokens(c.name));
    const { proper, common } = bibleNouns(n);
    const rareProper = proper.filter(w => !own.has(w)).map(w => {
      const d = df.get(w) || 0;
      return { w, pts: d > 0 && d <= 3 ? 3 : d <= 10 ? 2 : d <= MAX_DF ? 1 : 0 };
    }).filter(x => x.pts > 0);
    const rareCommon = common.filter(w => !own.has(w) && (df.get(w) || 999) > 0 && (df.get(w) || 999) <= 8);
    if (rareProper.length === 0) return null;
    const appearsIn = castIndex.get(c.slug) || [];
    if (appearsIn.length === 0) return null;
    const prim = primaryShow.get(c.slug);

    // group score with NOUN DEDUP: each distinct noun counts once per group
    // (points if hit by any member; cast bonus if in ANY member's cast) —
    // summing per member let two-parters double-count past the true episode
    const groupScores = new Map<number, { score: number; hit: Set<string> }>();
    for (const i of appearsIn) {
      const g = groupOf.get(i)!;
      if (!groupScores.has(g)) {
        groupScores.set(g, { score: 0, hit: new Set() });
        // affinity once per group: any member in the character's primary show
        if (eps[i].show === prim) groupScores.get(g)!.score += AFFINITY;
      }
      const gs = groupScores.get(g)!;
      const toks = epTokens[i];
      const cast = epCastTokens[i];
      for (const r of rareProper) {
        if (toks.has(r.w)) {
          if (!gs.hit.has(r.w)) { // first member to hit this noun → its points
            gs.score += r.pts;
            gs.hit.add(r.w);
            gs.score += CAST_BONUS; // provisional; undone below if no cast hit
            (gs as any).castPending = (gs as any).castPending || new Set();
            (gs as any).castPending.add(r.w);
          }
          if ((gs as any).castPending?.has(r.w) && cast.has(r.w)) {
            (gs as any).castPending.delete(r.w); // noun IS a cast name — keep bonus
          }
        }
      }
    }
    // undo provisional cast bonuses for nouns never found in any cast
    for (const gs of groupScores.values()) {
      const pending = (gs as any).castPending as Set<string> | undefined;
      if (pending) gs.score -= CAST_BONUS * pending.size;
    }

    const sortGroups = (extra?: Map<number, number>) =>
      [...groupScores.entries()]
        .map(([g, v]) => ({ g, score: v.score + (extra?.get(g) || 0), hits: [...v.hit], properScore: v.score }))
        .sort((a, b) => b.score - a.score || a.g - b.g);

    let scored = sortGroups();
    let best = scored[0];
    let runner = scored[1];
    let usedConfirm = false;

    // tie-window: solid margins accept directly; tight ones may be resolved
    // by rare common nouns (Alfred's "missile"/"terrorist") — applied
    // symmetrically, and the winner may not overtake on confirm alone
    if (best && best.hits.length >= MIN_HITS && best.score >= MIN_SCORE &&
        runner && best.score - runner.score < MIN_MARGIN) {
      const confirm = new Map<number, number>();
      for (const [g] of groupScores) {
        let cPts = 0;
        for (const i of groupMembers.get(g)!) {
          for (const w of rareCommon) if (epTokens[i].has(w)) cPts += 2;
        }
        if (cPts > 0) confirm.set(g, Math.min(cPts, CONFIRM_CAP));
      }
      const augmented = sortGroups(confirm);
      const nb = augmented[0];
      if (nb && nb.score >= MIN_SCORE && nb.hits.length >= MIN_HITS &&
          (!augmented[1] || nb.score - augmented[1].score >= MIN_MARGIN) &&
          nb.properScore >= scored[1].properScore) { // no overtaking on confirm alone
        best = nb; runner = augmented[1]; usedConfirm = true;
      }
    }
    if (!best || best.hits.length < MIN_HITS || best.score < MIN_SCORE) return null;
    if (runner && best.score - runner.score < MIN_MARGIN) return null;
    return { best, runner, usedConfirm };
  };

  for (const c of chars) {
    if (CURATED_REMOVALS.has(c.slug)) continue;
    const r = scoreChar(c);
    const override = CURATED_OVERRIDES[c.slug];
    if (override) {
      map[c.slug] = override;
      detail.push({ slug: c.slug, name: c.name, ep: override, score: 999, hits: ['curated'], runnerUp: '-', runnerScore: 0 });
      matched++;
      continue;
    }
    if (!r) continue;
    const { best, runner } = r;
    map[c.slug] = eps[best.g].id;
    detail.push({
      slug: c.slug, name: c.name, ep: eps[best.g].id, score: best.score,
      hits: best.hits.slice(0, 8),
      runnerUp: runner ? eps[runner.g].id : '-', runnerScore: runner ? runner.score : 0,
    });
    matched++;
  }

  console.log(`matched: ${matched}/${chars.length} bibles to a defining episode`);

  // diff vs previous map (audit what the v6 changes added/removed)
  if (existsSync(OUT)) {
    try {
      const prev = JSON.parse(readFileSync(OUT, 'utf-8')).map || {};
      const added = detail.filter(d => prev[d.slug] !== d.ep);
      const removed = Object.keys(prev).filter(s => !map[s]);
      const changed = Object.keys(prev).filter(s => map[s] && prev[s] !== map[s]);
      console.log(`vs previous: +${added.length} added, ${changed.length} changed, -${removed.length} removed`);
      for (const a of added.slice(0, 40)) console.log(`  + ${a.name} → ${a.ep} (${a.score}; ${a.hits.join(', ')})`);
      for (const s of changed.slice(0, 20)) {
        const d = detail.find(x => x.slug === s)!;
        console.log(`  ~ ${d.name}: ${prev[s]} → ${d.ep} (${d.score}; ${d.hits.join(', ')})`);
      }
      for (const s of removed.slice(0, 20)) console.log(`  - ${s} (was ${prev[s]})`);
    } catch { /* first run */ }
  }

  for (const probe of ['batman-bruce-wayne', 'robin-dick-grayson', 'mr-freeze-victor-fries', 'joker', 'two-face-harvey-dent', 'superman-clark-kent', 'alfred-pennyworth', 'catwoman-selina-kyle', 'poison-ivy-pamela-isley', 'commissioner-james-gordon']) {
    const d = detail.find(x => x.slug === probe);
    if (d) console.log(`  ${d.name} → ${d.ep} (${d.score} vs ${d.runnerUp} ${d.runnerScore}; ${d.hits.join(', ')})`);
    else console.log(`  ${probe} → no match`);
  }

  writeFileSync(OUT + '.tmp', JSON.stringify({ map, detail }, null, 1));
  renameSync(OUT + '.tmp', OUT);
  console.log(`→ ${OUT}`);
  await db.$disconnect();
}

main().catch(e => { console.error(e); process.exit(1); });
