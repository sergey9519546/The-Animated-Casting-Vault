/**
 * episodes-template.ts — template-based episode dossiers (2026-11-18).
 *
 * Adapts the "Animated Series Development Template" to the Stories browser.
 * The template's production stages (references, look, production prep) are
 * ignored; what an episode record keeps from it:
 *
 *   Title            — already in episodes-final.json (IMDb)
 *   Logline          — distilled from the TVTropes recap synopsis
 *   Genre and tone   — show base genre + tone tags derived from the
 *                      episode's tropes (deterministic mapping, no LLM)
 *   Premise          — the recap synopsis itself ("What happens")
 *   Main characters  — episode cast enriched with role + archetype +
 *                      "what they want" (Character.narrative.theWant from
 *                      the 26-field story-engine framework)
 *
 * Output: scraper/data/episodes/episodes-template.json
 *   { id, logline, tone: string[], characters:
 *     [{ slug, name, role, roleType, want, focus }] }
 * Merged into the Episode table by the sync pipeline.
 */
import { PrismaClient } from '@prisma/client';
import { readFileSync, writeFileSync, renameSync } from 'fs';
import path from 'path';

const ROOT = process.cwd();
const db = new PrismaClient();

// ---------- tone mapping (deterministic, trope-title → tag) ----------
// Priority order: the more distinctive a story engine, the earlier it wins.
// Max 3 derived tags per episode on top of the show's base genre.
const TONE_RULES: Array<{ tag: string; tropes: string[] }> = [
  {
    tag: 'Time travel',
    tropes: ['Time Travel', 'Accidental Time Travel', 'Time Travel Crossover', 'Time Travel for Fun and Profit',
      "Hitler's Time Travel Exemption Act", "The Time Traveller's Dilemma", 'Bad Future', 'Conqueror from the Future',
      'Timey-Wimey Ball', 'Beethoven Was an Alien Spy', 'Time Travelers Never Die'],
  },
  {
    tag: 'Alien invasion',
    tropes: ['Alien Invasion', 'Cosmic Horror Story', 'Starfish Alien', 'Aliens Are Bastards',
      'Horde of Alien Locusts', 'Apocalypse How', 'Aliens of London', 'Benevolent Alien Invasion',
      'The End of the World as We Know It', 'Alien Sky'],
  },
  {
    tag: 'Mind control',
    tropes: ['Brainwashed and Crazy', 'Mass Hypnosis', 'More than Mind Control', 'Hypnotic Eyes',
      'Not Brainwashed', 'The Mind Is a Plaything of the Body', 'Brainwashed', 'Hypnotize the Captive',
      'Brainwashing for the Greater Good', 'Puppeteer Parasite', 'Grand Theft Me'],
  },
  {
    tag: 'Body swap',
    tropes: ['"Freaky Friday" Flip', 'Personality Swap', 'Body Surf', 'Kill and Replace', 'Body Double',
      'Body Wipe', 'Familial Body Snatcher', 'Body Backup Drive'],
  },
  {
    tag: 'Amnesia',
    tropes: ['Easy Amnesia', 'Laser-Guided Amnesia', 'Amnesia Episode', 'Identity Amnesia',
      'Criminal Amnesiac', 'Amnesiacs Are Innocent', 'Amnesia Danger', 'Amnesiac Liar'],
  },
  {
    tag: 'Dream logic',
    tropes: ['All Just a Dream', 'Dream Within a Dream', 'Daydream Surprise', 'Dream Apocalypse',
      'That Was Not a Dream', 'Dream Intro', 'Dream Walker', 'Dream Sue', 'Acting Out a Daydream'],
  },
  {
    tag: 'Robots & AI',
    tropes: ['Killer Robot', 'Robot Me', 'Deceptively Human Robots', 'Ridiculously Human Robots',
      'Brain Uploading', 'Inside a Computer System', 'Virtual Ghost', 'Cyborg',
      'Turned Against Their Masters', 'AI Is a Crapshoot', 'Robot Buddy', 'Robot Girl',
      'Robot Soldier', 'Do Androids Dream?', 'Matrix Raining Code', 'Mind-Reformat Death'],
  },
  {
    tag: 'Musical',
    tropes: ['Musical Trigger', 'Musicalis Interruptus', 'All Musicals Are Adaptations', 'Musical Episode',
      'Song Parody', 'Crowd Song', '"I Want" Song'],
  },
  {
    tag: 'Holiday',
    tropes: ['Christmas Episode', 'Halloween Episode', 'Holiday Episode'],
  },
  {
    tag: 'Heist',
    tropes: ['Heist Clash', 'Smokescreen Crime', 'Classy Cat-Burglar', 'The Caper', 'Casino Heist'],
  },
  {
    tag: 'Courtroom drama',
    tropes: ['Kangaroo Court', 'Trial of the Mystical Jury', 'Unconventional Courtroom Tactics',
      'Rage Against the Legal System', 'The Courtroom Episode'],
  },
  {
    tag: 'Prison story',
    tropes: ['Cardboard Prison', 'Prison Riot', 'Luxury Prison Suite', 'Tailor-Made Prison',
      'Might as Well Not Be in Prison at All', 'Had to Come to Prison to Be a Crook',
      'Prisons Are Gymnasiums', 'Play-Along Prisoner', 'Trojan Prisoner', 'Put on a Prison Bus',
      'In Prison with the Rogues', 'Never Going Back to Prison'],
  },
  {
    tag: 'Undead horror',
    tropes: ['Our Zombies Are Different', "Everything's Deader with Zombies", 'Zombie Apocalypse',
      'Our Vampires Are Different', 'Vampires Hate Garlic', 'Undead Author', 'Ghostly Goals',
      'Kaiju', 'Vampiric Draining', 'Slain in Their Sleep'],
  },
  {
    tag: 'Dark magic',
    tropes: ['Unexpectedly Real Magic', 'Magic Mirror', 'Vain Sorceress', 'White Magician Girl',
      'Anti-Magic', 'Maybe Magic, Maybe Mundane', 'Stage Magician', 'Squishy Wizard',
      'Magical Eye', 'Deal with the Devil'],
  },
  {
    tag: 'Body horror',
    tropes: ['Body Horror', 'Nightmare Face', 'Facial Horror', 'Transformation Horror', 'Orifice Invasion',
      'Painful Transformation', 'Tainted Veins', 'Face Stealer'],
  },
  {
    tag: 'Horror',
    tropes: ['Jump Scare', 'Psychological Horror', 'Paranoia Fuel', 'Catapult Nightmare',
      'Nightmare Sequence', 'Mirror Scare', 'Mook Horror Show', 'And I Must Scream',
      'Nothing Is Scarier', 'Nightmare Fuel', 'Cat Scare', 'Nightmare Weaver', 'Never Sleep Again'],
  },
  {
    tag: 'Mystery',
    tropes: ['Mystery Episode', 'Great Detective', 'Hardboiled Detective', 'Noir Episode', 'Fantastic Noir',
      'Kid Detective', 'I Never Said It Was Poison', 'Entertainingly Wrong', 'Hidden in Plain Sight',
      'Whodunit', 'The Killer Was Never Caught'],
  },
  {
    tag: 'Origin story',
    tropes: ['Origins Episode', 'Super Hero Origin', 'Superhero Origin', 'Start of Darkness',
      'Create Your Own Villain', 'Death by Origin Story', 'From Nobody to Nightmare',
      'Multiple-Choice Past', 'Where It All Began', 'Freakiness Shame'],
  },
  {
    tag: 'Villain team-up',
    tropes: ['Villain Team-Up', 'Arc Villain', 'Breakout Villain', 'Legion of Doom', 'The Gangster Council'],
  },
  {
    tag: 'Villain spotlight',
    tropes: ['Villain Episode', 'Villain Protagonist', 'Villain Opening Scene', 'Villainous Legacy'],
  },
  {
    tag: 'Enemy mine',
    tropes: ['Enemy Mine', 'Gondor Calls for Aid', 'Teeth-Clenched Teamwork', 'Fire-Forged Friends'],
  },
  {
    tag: 'Romance',
    tropes: ['Ship Tease', 'Bodyguard Crush', 'Ladykiller in Love', 'Love-Interest Traitor',
      'Villainous Crush', 'Amazon Chaser', 'Moment Killer', 'Romantic Rain', 'Caught in the Rain',
      'The Masquerade Will Kill Your Dating Life'],
  },
  {
    tag: 'Dark comedy',
    tropes: ['Deadpan Snarker', 'Arson, Murder, and Jaywalking', 'Cringe Comedy', "Don't Explain the Joke",
      'The Comedy Drop', 'Black Comedy', 'Played for Laughs', 'Lame Pun Reaction',
      '"Everybody Laughs" Ending', 'Comically Missing the Point'],
  },
  {
    tag: 'Twist reveal',
    tropes: ['Wham Line', 'Wham Shot', 'The Reveal', 'Bait-and-Switch', "Didn't See That Coming",
      'Glamour Failure', 'Chair Reveal', 'Robotic Reveal', 'The End... Or Is It?', 'Plot Twist'],
  },
  {
    tag: 'Character study',
    tropes: ['"Not So Different" Remark', 'Villain Has a Point', 'What the Hell, Hero?',
      'Jerkass Has a Point', 'Even Evil Has Standards', 'Everyone Has Standards', 'Pet the Dog',
      'Anti-Villain', 'Villain Respect', 'Morality Chain', 'Not So Stoic',
      'Sympathetic Villain, Despicable Villain', 'Villainous Valor', 'Villains Want Mercy'],
  },
  {
    tag: 'Action spectacle',
    tropes: ['Big Damn Heroes', 'Curb-Stomp Battle', 'Moment of Awesome', 'Offscreen Moment of Awesome',
      'Hero Killer', 'This Means Warpaint', 'Gondor Calls for Aid', 'Roaring Rampage of Revenge'],
  },
  {
    tag: 'Tragedy',
    tropes: ['Bittersweet Ending', 'Downer Ending', 'Alas, Poor Villain', 'My God, What Have I Done?',
      'Despair Event Horizon', 'Together in Death', 'Killed Off for Real', 'A Death in the Limelight',
      'Redemption Equals Death', 'Mercy Kill', 'Manly Tears', 'Single Tear', 'Tragic Villain',
      'Tragic Dream', 'Snow Means Death', 'It Always Rains at Funerals', 'Tear Jerker',
      'The Woobie', 'Broken Tears', 'Berserker Tears', 'Yank the Dog\'s Chain'],
  },
];

const BASE_GENRE: Record<string, string> = {
  btas: 'Crime noir',
  tnba: 'Crime noir',
  beyond: 'Cyberpunk noir',
  stas: 'Sci-fi adventure',
  jl: 'Superhero ensemble',
  jlu: 'Superhero ensemble',
  batman2004: 'Action comedy',
  spiderman: 'Action adventure',
};

function deriveTone(show: string, tropes: string[], baseGenre: string): string[] {
  const set = new Set(tropes);
  const tags: string[] = [];
  for (const rule of TONE_RULES) {
    if (tags.length >= 3) break;
    if (rule.tropes.some(t => set.has(t))) tags.push(rule.tag);
  }
  return [baseGenre, ...tags];
}

// ---------- logline extraction from TVTropes recap synopses ----------
function cleanWikiText(s: string): string {
  return s
    .replace(/\((?:[^()]|\([^()]*\))*\)/g, match => (match.length <= 4 ? match : '')) // drop long asides, keep "(1)"-style refs noise out too
    .replace(/\s*\[\s*\d+\s*\]/g, '')   // [ 1 ] citation refs
    .replace(/[“”]/g, '"')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const LEAD_PATTERNS = [
  /^(the (episode|story|film|show) (opens|begins|starts) (with|on|as)[:\s]*)/i,
  /^(we open (with|on)[:\s]*)/i,
  /^(the scene (opens|shifts) (with|to)[:\s]*)/i,
  /^(this (episode|story) provides examples of:?\s*)/i,
  /^(opening (text|narration):?\s*)/i,
  /^(cold open:?\s*)/i,
  /^[-–—]?\s*(written|story|directed|animated) by[:\s]+.*$/im,
];

// fan-speak meta openers ("The episode everyone remembers") and adaptation
// notes ("This episode was adapted from the Eisner-winning one-shot…")
// describe the episode's REPUTATION, not its story — skip to the next
// sentence.
const META_SENTENCE = /^(the|one of the|a|an|this)\b.*\b(episode|installment|story)\b.*\b(everyone|most|widely|considered|famous|remember|acclaimed|known|beloved|iconic|landmark|best|greatest|adapted|based)\b/i;

function extractLoglineFromPara(para: string): string | null {
  let text = cleanWikiText(para);
  // drop leading quoted epigraph: " ... " with optional attribution after
  if (text.startsWith('"')) {
    const close = text.indexOf('"', 1);
    if (close !== -1 && close < 160) {
      const rest = text.slice(close + 1).replace(/^\s*(—|–|-)?\s*/, '');
      // attribution-only remainder ("Brainiac to Flash") → nothing usable
      text = rest.length > 60 ? rest : '';
    }
  }
  for (const p of LEAD_PATTERNS) text = text.replace(p, '');
  text = text.trim();
  if (text.length < 30) return null;
  // sentence split (naive but works on recap prose)
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z*"'])/g).filter(Boolean);
  const usable = sentences.filter(s => !META_SENTENCE.test(s) && s.length > 25);
  if (usable.length === 0) return null;
  const capAt = (s: string, limit: number): string => {
    if (s.length <= limit) return s;
    const cut = s.slice(0, limit);
    const sp = cut.lastIndexOf(' ');
    return (sp > 60 ? cut.slice(0, sp) : cut).replace(/[,;:\s]+$/, '') + '…';
  };
  let logline = usable[0];
  if (logline.length < 90 && usable.length > 1) {
    const two = `${logline} ${usable[1]}`;
    if (two.length <= 250) logline = two;
    else logline = capAt(logline, 250);
  } else {
    logline = capAt(logline, 250);
  }
  logline = logline.trim();
  if (logline.length < 30) return null;
  // normalize a lowercase opening left over from strip ("a sweeping shot…")
  logline = logline.charAt(0).toUpperCase() + logline.slice(1);
  return logline;
}

function extractLogline(synopsis: string | null | undefined): string | null {
  if (!synopsis) return null;
  // try paragraphs in order until one yields a story sentence — skips
  // quoted epigraphs, "Written by:" credits and attribution stubs
  for (const raw of synopsis.split(/\n+/)) {
    const para = raw.trim();
    if (para.length < 40) continue;
    const ll = extractLoglineFromPara(para);
    if (ll) return ll;
  }
  return null;
}

// ---------- cast enrichment ----------
const ROLE_LABEL: Record<string, string> = {
  hero: 'Hero', villain: 'Villain', antihero: 'Anti-hero', neutral: 'Neutral',
};

function trimWant(want: string | undefined | null): string | null {
  if (!want) return null;
  const w = want.trim();
  if (w.length < 8) return null;
  if (w.length <= 200) return w;
  const cut = w.slice(0, 200);
  const sp = cut.lastIndexOf(' ');
  return (sp > 80 ? cut.slice(0, sp) : cut).replace(/[,;:\s]+$/, '') + '…';
}

async function main() {
  const epsPath = path.join(ROOT, 'scraper', 'data', 'episodes', 'episodes-final.json');
  const epsData = JSON.parse(readFileSync(epsPath, 'utf-8')) as {
    episodes: Array<{
      id: string; show: string; season: number; episode: number;
      synopsis: string | null; tropes: string[];
      characters: Array<{ slug?: string; name: string }>;
    }>;
  };

  // gather every cast slug → character profile
  const slugSet = new Set<string>();
  for (const e of epsData.episodes) for (const c of e.characters) if (c.slug) slugSet.add(c.slug);
  const chars = await db.character.findMany({
    where: { slug: { in: [...slugSet] } },
    select: { slug: true, name: true, alignment: true, tier: true, roleType: true, fanScore: true, narrative: true },
  });
  const bySlug = new Map(chars.map(c => [c.slug, c]));
  // bible want text …
  const wantBySlug = new Map<string, string>();
  for (const c of chars) {
    if (!c.narrative) continue;
    try {
      const n = JSON.parse(c.narrative);
      const w = trimWant(n?.theWant);
      if (w) wantBySlug.set(c.slug, w);
    } catch { /* malformed narrative — skip */ }
  }
  // …but a want may only render on the episode the bible actually describes
  // (scraper/episodes-want-match.ts): showing Batman's Jazzman-hunt want
  // under *Heart of Ice* would be factually wrong.
  let wantAnchor: Record<string, string> = {};
  try {
    wantAnchor = JSON.parse(readFileSync(path.join(ROOT, 'scraper', 'data', 'episodes', 'want-map.json'), 'utf-8')).map || {};
  } catch { /* no anchor map — no wants render (safe) */ }

  const out: Array<{
    id: string; logline: string | null; tone: string[];
    characters: Array<{ slug: string | null; name: string; role: string; roleType: string | null; want: string | null; focus: boolean }>;
  }> = [];

  for (const e of epsData.episodes) {
    const logline = extractLogline(e.synopsis);
    const tone = deriveTone(e.show, e.tropes || [], BASE_GENRE[e.show] || 'Animated drama');
    const focusSlugs = new Set<string>();
    e.characters.slice(0, 3).forEach(c => { if (c.slug) focusSlugs.add(c.slug); });
    const characters = e.characters.map(c => {
      const p = c.slug ? bySlug.get(c.slug) : undefined;
      const focus = !!c.slug && (focusSlugs.has(c.slug) || (p?.fanScore ?? 0) >= 85);
      return {
        slug: c.slug || null,
        name: p?.name || c.name,
        role: p ? (ROLE_LABEL[p.alignment] || (p.tier === 'guest' ? 'Guest' : 'Ally')) : 'Guest',
        roleType: p?.roleType || null,
        want: c.slug && wantAnchor[c.slug] === e.id ? (wantBySlug.get(c.slug) || null) : null,
        focus,
      };
    });
    out.push({ id: e.id, logline, tone, characters });
  }

  const withLogline = out.filter(o => o.logline).length;
  const withWant = out.reduce((a, o) => a + (o.characters.some(c => c.want) ? 1 : 0), 0);
  const distinctTones = new Set<string>();
  for (const o of out) for (const t of o.tone) distinctTones.add(t);

  const outPath = path.join(ROOT, 'scraper', 'data', 'episodes', 'episodes-template.json');
  writeFileSync(outPath + '.tmp', JSON.stringify(out, null, 1));
  renameSync(outPath + '.tmp', outPath);

  console.log(`episodes-template: ${out.length} episodes`);
  console.log(`  loglines: ${withLogline}/${out.length}`);
  console.log(`  episodes with >=1 want: ${withWant}/${out.length}`);
  console.log(`  distinct tone tags: ${distinctTones.size}`);
  console.log(`  → ${outPath}`);
  await db.$disconnect();
}

main().catch(e => { console.error(e); process.exit(1); });
