/**
 * Dedupe & merge characters across shows + franchise pages. v2
 *
 * Identity model:
 *  - Parse "Hero / Civilian / Other" names into alias sets.
 *  - CIVILIAN identity (the person) is the primary merge key:
 *    "Robin / Dick Grayson" (BTAS) + "Nightwing / Dick Grayson" (TNBA)
 *    = ONE character: Dick Grayson.
 *  - Pure-codename characters ("Joker") merge on the codename.
 *  - Variants ("(Kid)", "50s", "Stage") fold into same-show base char.
 *  - Franchise entries merge via codename-alias match.
 */
const RAW = JSON.parse(await Bun.file(`${import.meta.dir}/data/characters-raw.json`).text());

interface Appearance {
  show: string; showName: string; section: string;
  vas: string[]; otherVaCount: number; slug: string; btvaImage: string;
}
interface Variant { name: string; show: string; vas: string[]; }
interface MergedChar {
  canonicalName: string;       // preferred display name
  aliases: string[];           // all names (codenames + civilians)
  civilians: string[];
  codenames: string[];
  appearances: Appearance[];
  variants: Variant[];
  franchise: 'DC' | 'Marvel';
  fromFranchise?: string[];
  incarnations?: number;
  tier: 'main' | 'recurring' | 'guest';
}

/** Kids shows excluded per user instruction (slug fragments of image source titles) */
const KIDS_SHOW_SLUGS = [
  'teen-titans-go', 'dc-super-hero-girls', 'super-hero-girls', 'batwheels',
  'krypto-the-superdog', 'batman-unlimited', 'super-pets', 'dc-league-of-super-pets',
  'super-friends', 'merry-little-batman', 'little-batman', 'bat-family',
  'lego-batman', 'lego-dc', 'lego', 'justice-league-action', 'dc-super-heroes',
];
const isKidsTitle = (slug: string) => KIDS_SHOW_SLUGS.some(k => slug && (slug.startsWith(k) || slug.includes(k)));

/** Known codenames (hero/villain masks) — aliases here are NOT civilian identities */
const CODENAMES = new Set([
  'batman', 'robin', 'nightwing', 'batgirl', 'oracle', 'red robin', 'spoiler',
  'superman', 'supergirl', 'superboy', 'power girl', 'steel',
  'wonder woman', 'donna troy', 'wonder girl',
  'green lantern', 'flash', 'kid flash', 'reverse-flash', 'reverse flash',
  'aquaman', 'ares', 'aqua',
  'green arrow', 'speedy', 'arsenal', 'red arrow', 'connor hawke',
  'hawkman', 'hawkgirl', 'hawkwoman', 'hawk',
  'atom', 'atom-smasher',
  'martian manhunter', 'miss martian',
  'shazam', 'captain marvel', 'mary marvel', 'captain marvel jr',
  'black canary', 'wildcat', 'dr. mid-nite', 'doctor mid-nite', 'mr. terrific',
  'zatanna', 'zatara', 'doctor fate', 'dr. fate', 'fate', 'hourman', 'dr. fate',
  'etrigan', 'the demon', 'demon',
  'metamorpho', 'plastic man', 'elongated man',
  'blue beetle', 'booster gold', 'fire', 'ice', 'vixen', 'vibe', 'gypsy', 'steel',
  'black lightning', 'static', 'static shock', 'gear',
  'cyborg', 'beast boy', 'raven', 'starfire', 'robin', 'terra', 'aqualad',
  'joker', 'riddler', 'penguin', 'two-face', 'two face', 'mr. freeze', 'mr freeze',
  'poison ivy', 'harley quinn', 'scarecrow', 'mad hatter', 'killer croc',
  'clayface', 'man-bat', 'man bat', 'ventriloquist', 'scarface', 'firefly',
  'bane', 'ras al ghul', "ra's al ghul", 'talia al ghul', 'nyssa',
  'deadshot', 'deathstroke', 'copperhead', 'clock king', 'calendar man',
  'killer moth', 'catwoman', 'catman', 'the phantasm', 'phantasm',
  'hugo strange', 'professor pyg', 'mr. toad',
  'lex luthor', 'brainiac', 'bizarro', 'metallo', 'parasite', 'toyman', 'toy man',
  'livewire', 'volcana', 'mxyzptlk', 'mr. mxyzptlk', 'darkseid', 'granny goodness',
  'kalibak', 'steppenwolf', 'desaad', 'big barda', 'miracle', 'mister miracle',
  'kanto', 'vermin vundabar', 'mad harriet', 'bernice', 'gilotina', 'stompa',
  'luma lynai', 'tyr', 'malice vundabar', 'kanto',
  'doomsday', 'general zod', 'faora', 'uru', 'jax-ur', 'mala',
  'maxima', 'gorilla grodd', 'grodd', 'captain cold', 'mirror master',
  'weather wizard', 'trickster', 'pied piper', 'heat wave', 'captain boomerang',
  'top', 'abracadabra', 'dr. alchemy', 'gorilla city',
  'sinestro', 'parallax', 'atrocitus', 'larfleeze', 'star sapphire', 'carol ferris',
  'manhunters', 'manhunter', 'kanjar ro', 'despero', 'mongul', 'mogo',
  'cronella', 'legion of doom',
  'cheetah', 'circe', 'giganta', 'doctor cyber', 'devastation', 'areshka',
  'dr. psycho', 'silver swan', 'sebastian ballesteros',
  'faust', 'felix faust', 'tala', 'tsukuri', 'achilles', 'hades', 'hera',
  'black adam', 'sabbac', 'oggar', 'ibac', 'mr. mind', 'sivana',
  'solaris', 'mordru', 'wotan', 'enchantress', 'circe',
  'solomon grundy', 'gentleman ghost', 'james craddock', 'cyclone',
  'parasite', 'neutron', 'fusion', 'turbulence',
  'spider-man', 'spider man', 'spider-carnage', 'scarlet spider', 'venom',
  'carnage', 'black cat', 'doctor octopus', 'dr. octopus', 'doc ock',
  'green goblin', 'hobgoblin', 'rhino', 'scorpion', 'chameleon', 'shocker',
  'sandman', 'mysterio', 'electro', 'vulture', 'kraven', 'kraven the hunter',
  'kingpin', 'hammerhead', 'silvermane', 'big man', 'tombstone', 'prowler',
  'lizard', 'dr. connors', 'doctor connors', 'punisher', 'blade', 'nick fury',
  'captain america', 'iron man', 'war machine', 'thor', 'hulk', 'hawkeye',
  'black widow', 'daredevil', 'matt murdock', 'foresight',
  'dr. doom', 'doctor doom', 'magneto', 'quicksilver', 'scarlet witch',
  'wizard', 'spot', 'hydroman', 'hydro-man', 'smoke', 'smythe', 'spencer smythe',
  'baron mordo', 'dormammu', 'mjolnir',
  'madame web', 'web mistress', 'the beyonder', 'beyonder',
  'storm', 'cyclops', 'jean grey', 'professor x', 'wolverine', 'rogue', 'gambit',
  'jubilee', 'beast', 'iceman', 'archangel', 'psylocke', 'bishop', 'goblin queen',
  'red skull', 'crossbones', 'baron strucker', 'armin zola',
  'whirlwind', 'crimson dynamo', 'titanium man', 'crimson cowl',
  'the hood', 'rocket racer', 'puma', 'will o the wisp', 'wandagubas',
  'spider slayers', 'spider-slayers', 'nano spiders',
  'insidious six', 'sinister six',
  'cat', 'black widow', 'silver sable', 'chameleon',
  'terrible tinkerer', 'tinkerer',
]);

/** Single-word or unusual civilian identities that need explicit mapping */
const CODE_TO_IDENTITY: Record<string, string> = {
  'wonder woman': 'id:diana', 'diana': 'id:diana', 'diana prince': 'id:diana',
  'supergirl': 'id:kara in-ze', 'kara in-ze': 'id:kara in-ze', 'kara in-zee': 'id:kara in-ze', 'kara kent': 'id:kara in-ze', 'kara zor-el': 'id:kara in-ze', 'kara': 'id:kara in-ze',
  'superman': 'id:clark kent|kal-el', 'clark kent': 'id:clark kent|kal-el', 'kal-el': 'id:clark kent|kal-el', 'kal el': 'id:clark kent|kal-el',
  'batman': 'id:bruce wayne', 'bruce wayne': 'id:bruce wayne',
  'flash': 'id:wally west', 'wally west': 'id:wally west', 'barry allen': 'id:barry allen',
  'green lantern': 'id:john stewart',
  'hawkgirl': 'id:shayera hol', 'shayera hol': 'id:shayera hol', 'shayera': 'id:shayera hol',
  'martian manhunter': "id:j'onn j'onzz", "j'onn j'onzz": "id:j'onn j'onzz", "jonn jonnz": "id:j'onn j'onzz", "j'onn": "id:j'onn j'onzz",
  'aquaman': 'id:arthur curry', 'arthur curry': 'id:arthur curry',
  'green arrow': 'id:oliver queen', 'oliver queen': 'id:oliver queen',
  'lex luthor': 'id:lex luthor', 'alexander luthor': 'id:lex luthor',
  'commissioner james gordon': 'id:james gordon', 'commissioner gordon': 'id:james gordon',
  'jim gordon': 'id:james gordon', 'james gordon': 'id:james gordon',
  'captain marvel': 'id:billy batson', 'billy batson': 'id:billy batson', 'shazam': 'id:billy batson',
  'black canary': 'id:dinah lance', 'dinah lance': 'id:dinah lance',
  'doctor fate': 'id:kent nelson', 'kent nelson': 'id:kent nelson', 'dr. fate': 'id:kent nelson', 'inza nelson': 'id:inza nelson',
  'the atom': 'id:ray palmer', 'ray palmer': 'id:ray palmer', 'atom': 'id:ray palmer',
  'metamorpho': 'id:rex mason', 'rex mason': 'id:rex mason',
  'big barda': 'id:barda', 'barda': 'id:barda', 'mister miracle': 'id:scott free', 'scott free': 'id:scott free',
  'eternal youth poison ivy': 'id:pamela isley',
  'question': 'id:victor sage', 'victor sage': 'id:victor sage',
  'huntress': 'id:helena bertinelli', 'helena bertinelli': 'id:helena bertinelli',
  'spider-man': 'id:peter parker', 'spider man': 'id:peter parker', 'peter parker': 'id:peter parker',
  'venom': 'id:eddie brock', 'eddie brock': 'id:eddie brock',
  'carnage': 'id:cletus kasady', 'cletus kasady': 'id:cletus kasady',
  'sandman': 'id:flint marko', 'flint marko': 'id:flint marko',
  'doctor octopus': 'id:otto octavius', 'dr. octopus': 'id:otto octavius', 'doc ock': 'id:otto octavius', 'otto octavius': 'id:otto octavius',
  'green goblin': 'id:norman osborn', 'norman osborn': 'id:norman osborn',
  'hobgoblin': 'code:hobgoblin',
  'lizard': 'id:curt connors', 'curt connors': 'id:curt connors', 'dr. connors': 'id:curt connors', 'doctor connors': 'id:curt connors',
  'kingpin': 'id:wilson fisk', 'wilson fisk': 'id:wilson fisk',
  'mysterio': 'id:quentin beck', 'quentin beck': 'id:quentin beck',
  'kraven': 'id:sergei kravinoff', 'kraven the hunter': 'id:sergei kravinoff', 'sergei kravinoff': 'id:sergei kravinoff',
  'electro': 'id:maxwell dillon|max dillon', 'max dillon': 'id:max dillon', 'maxwell dillon': 'id:max dillon',
  'scorpion': 'id:mac gargan', 'mac gargan': 'id:mac gargan',
  'rhino': 'id:aleksi sytsevich', 'aleksandr syntsevich': 'id:aleksi sytsevich',
  'chameleon': 'id:dmitri smerdyakov', 'dmitri smerdyakov': 'id:dmitri smerdyakov',
  'matt murdock': 'id:matt murdock', 'daredevil': 'id:matt murdock',
  'silver sable': 'id:silver sablinova', 'silver sablinova': 'id:silver sablinova',
  'black cat': 'id:felicia hardy', 'felicia hardy': 'id:felicia hardy',
  'captain america': 'id:steve rogers', 'steve rogers': 'id:steve rogers',
  'iron man': 'id:tony stark', 'tony stark': 'id:tony stark',
  'nick fury': 'id:nick fury',
  'madame web': 'id:cassandra webb', 'cassandra webb': 'id:cassandra webb',
  'dr. doom': 'id:victor von doom', 'doctor doom': 'id:victor von doom', 'victor von doom': 'id:victor von doom',
  'baron mordo': 'id:karl mordo', 'karl mordo': 'id:karl mordo',
  'mary jane watson': 'id:mary jane watson', 'mj': 'id:mary jane watson',
  'glorious godfrey': 'id:g. gordon godfrey',
};

function normAlias(a: string): string {
  return a.toLowerCase().replace(/["''`]/g, '').replace(/\s+/g, ' ').replace(/^the\s+/, '').replace(/[.]/g, '').trim();
}

/** pre-normalize lookup tables so map keys match normAlias() output */
const CODE_MAP_NORM: Record<string, string> = {};
for (const [k, v] of Object.entries(CODE_TO_IDENTITY)) CODE_MAP_NORM[normAlias(k)] = v;
const CODENAMES_NORM = new Set([...CODENAMES].map(normAlias));

function parseName(name: string): { aliases: string[]; variantOf: string | null } {
  let n = (name || '').trim().replace(/\s+/g, ' ');
  let variantOf: string | null = null;
  const paren = n.match(/^(.*?)\s*\((Kid|Young|Teen|Old|Baby|Evil|Alternate|Alt|Adult)(\s[^)]*)?\)$/i);
  if (paren) { variantOf = paren[1].trim(); n = variantOf; }
  const era = n.match(/^(.*?)\s+\d{2}'?s?$/);
  if (era && variantOf === null && /^(batman|robin|joker|superman|green lantern|flash|wonder woman|spider-man)/i.test(era[1])) { variantOf = era[1].trim(); n = variantOf; }
  if (/^stage\s+/i.test(n)) { variantOf = n.replace(/^stage\s+/i, '').trim(); n = variantOf; }
  if (/^fake\s+/i.test(n)) { variantOf = n.replace(/^fake\s+/i, '').trim(); n = variantOf; }
  const aliases = n.split('/').map(s => s.trim()).filter(Boolean);
  return { aliases, variantOf };
}

/** split aliases into codenames vs civilians; compute identity key */
function classify(aliases: string[]): { civilians: string[]; codenames: string[]; key: string } {
  const civilians: string[] = [];
  const codenames: string[] = [];
  for (const a of aliases) {
    const na = normAlias(a);
    if (CODENAMES_NORM.has(na)) codenames.push(a);
    else if (CODE_MAP_NORM[na]) {
      // alias maps to an identity directly (e.g. "Superman" -> id:clark kent|kal-el)
      const target = CODE_MAP_NORM[na];
      if (target.startsWith('id:')) civilians.push(target.slice(3).split('|')[0].replace(/\b\w/g, c => c.toUpperCase()));
    }
    else civilians.push(a);
  }
  let key: string;
  if (civilians.length > 0) {
    key = 'id:' + civilians.map(normAlias).sort().join('|');
    // special: merge kara variants, kal-el with clark
    const unifies: Record<string, string> = {
      'id:clark kent': 'id:clark kent|kal-el', 'id:kal-el': 'id:clark kent|kal-el',
      'id:kara in-ze': 'id:kara in-ze', 'id:kara in-zee': 'id:kara in-ze', 'id:kara zor-el': 'id:kara in-ze', 'id:kara kent': 'id:kara in-ze', 'id:kara': 'id:kara in-ze',
      'id:maxwell dillon': 'id:max dillon', 'id:maxwell dillon|max dillon': 'id:max dillon',
      'id:otto octavius': 'id:otto octavius', 'id:doc ock': 'id:otto octavius',
      'id:barry allen': 'id:barry allen', 'id:bartholomew allen': 'id:barry allen',
    };
    key = unifies[key] || key;
  } else {
    // pure codename(s) with no civilian
    const na = normAlias(aliases[0]);
    key = CODE_MAP_NORM[na] || ('code:' + na);
    for (const a of aliases.slice(1)) {
      const na2 = normAlias(a);
      if (CODE_MAP_NORM[na2]) { key = CODE_MAP_NORM[na2]; break; }
    }
  }
  return { civilians, codenames, key };
}

const merged = new Map<string, MergedChar>();
const tierOf = (sections: string[]) => sections.includes('main') ? 'main' : sections.includes('recurring') ? 'recurring' : 'guest';

function addTo(key: string, data: { name: string; aliases: string[]; civilians: string[]; codenames: string[]; app?: Appearance; franchise?: 'DC' | 'Marvel' }) {
  let ch = merged.get(key);
  if (!ch) {
    ch = {
      canonicalName: data.name, aliases: [...data.aliases], civilians: data.civilians, codenames: data.codenames,
      appearances: [], variants: [], franchise: data.franchise || 'DC', tier: 'guest',
    };
    merged.set(key, ch);
  }
  if (data.app) ch.appearances.push(data.app);
  for (const a of data.aliases) {
    if (ch.aliases.length < 8 && !ch.aliases.some(x => normAlias(x) === normAlias(a))) ch.aliases.push(a);
  }
  for (const c of data.civilians) if (!ch.civilians.some(x => normAlias(x) === normAlias(c))) ch.civilians.push(c);
  for (const c of data.codenames) if (!ch.codenames.some(x => normAlias(x) === normAlias(c))) ch.codenames.push(c);
  if (data.app) ch.tier = tierOf(ch.appearances.map(a => a.section));
  return ch;
}

const TIER_RANK: Record<string, number> = { main: 0, recurring: 1, guest: 2 };

function addAppearance(key: string, name: string, aliases: string[], civilians: string[], codenames: string[], app: Appearance, franchise: 'DC' | 'Marvel') {
  const ch = addTo(key, { name, aliases, civilians, codenames, franchise });
  // same-show appearance dedup: merge into existing appearance for that show
  const existingApp = ch.appearances.find(a => a.show === app.show);
  if (existingApp) {
    // keep the higher-tier section, union the VAs
    if (TIER_RANK[app.section] < TIER_RANK[existingApp.section]) existingApp.section = app.section;
    for (const va of app.vas) if (!existingApp.vas.includes(va)) existingApp.vas.push(va);
    existingApp.otherVaCount = Math.max(existingApp.otherVaCount, app.otherVaCount);
    if (!existingApp.btvaImage && app.btvaImage) existingApp.btvaImage = app.btvaImage;
  } else {
    ch.appearances.push(app);
  }
  ch.tier = tierOf(ch.appearances.map(a => a.section));
  return ch;
}

// --- 1) Show characters (two passes: normal + late-variant folding) ---
const pendingVariants: { showKey: string; c: any; baseName: string }[] = [];
for (const [showKey, show] of Object.entries<any>(RAW.shows)) {
  const showChars: { aliases: string[]; key: string; tier: string }[] = [];
  for (const c of show.characters) {
    const { aliases, variantOf } = parseName(c.name);
    const { civilians, codenames, key } = classify(aliases);
    const app: Appearance = {
      show: showKey, showName: show.name, section: c.section,
      vas: c.vas, otherVaCount: c.otherVaCount, slug: c.slug, btvaImage: c.image,
    };
    if (variantOf) {
      // fold into same-show character whose aliases include the base name
      const baseNorm = normAlias(variantOf);
      const cands = showChars.filter(s => s.aliases.some(a => normAlias(a) === baseNorm));
      if (cands.length >= 1) {
        const rec = cands.find(x => x.tier === 'recurring' || x.tier === 'main') || cands[0];
        const ch = merged.get(rec.key)!;
        if (!ch.variants.some(v => v.name === c.name && v.show === showKey)) {
          ch.variants.push({ name: c.name, show: showKey, vas: c.vas });
        }
        // same-identity variant (e.g. "Bruce Wayne (Old)" in Beyond): also merge as an appearance
        // so the character's tier in that show reflects the strongest billing — but keep variant VAs
        // out of the primary VA list (they remain recorded in variants[])
        const variantApp: Appearance = { ...app, vas: [] };
        addAppearance(rec.key, c.name, aliases, civilians, codenames, variantApp, show.franchise);
        continue; // folded
      } else {
        // base may appear later in this show's list; retry in pass 2
        pendingVariants.push({ showKey, c, baseName: variantOf });
        continue;
      }
    }
    const ch = addAppearance(key, c.name, aliases, civilians, codenames, app, show.franchise);
    showChars.push({ aliases: [...new Set([...aliases, ...ch.codenames, ...ch.civilians])], key, tier: c.section });
  }
}

// pass 2: variants whose base appeared later in the same show
for (const pv of pendingVariants) {
  const baseNorm = normAlias(pv.baseName);
  const cands = [...merged.values()].filter(ch =>
    ch.appearances.some(a => a.show === pv.showKey) &&
    ch.aliases.some(a => normAlias(a) === baseNorm));
  if (cands.length >= 1) {
    cands.sort((a, b) => b.appearances.filter(a => a.show === pv.showKey).length - a.appearances.filter(a => a.show === pv.showKey).length);
    const ch = cands[0];
    if (!ch.variants.some(v => v.name === pv.c.name && v.show === pv.showKey)) {
      ch.variants.push({ name: pv.c.name, show: pv.showKey, vas: pv.c.vas });
    }
    // merge as appearance too (strongest billing wins for the show; variant VAs stay in variants[])
    const { aliases, variantOf } = parseName(pv.c.name);
    const { civilians, codenames } = classify(aliases);
    const app: Appearance = {
      show: pv.showKey, showName: (RAW.shows as any)[pv.showKey].name, section: pv.c.section,
      vas: [], otherVaCount: 0, slug: pv.c.slug, btvaImage: pv.c.image,
    };
    const targetKey = [...merged.entries()].find(([, v]) => v === ch)?.[0] || '';
    addAppearance(targetKey, pv.c.name, aliases, civilians, codenames, app, (RAW.shows as any)[pv.showKey].franchise);
  } else {
    // genuinely standalone variant: keep as its own entry
    const { aliases, variantOf } = parseName(pv.c.name);
    const { civilians, codenames } = classify(aliases);
    const app: Appearance = {
      show: pv.showKey, showName: (RAW.shows as any)[pv.showKey].name, section: pv.c.section,
      vas: pv.c.vas, otherVaCount: pv.c.otherVaCount, slug: pv.c.slug, btvaImage: pv.c.image,
    };
    addAppearance('variant:' + normAlias(pv.c.name), pv.c.name, aliases, civilians, codenames, app, (RAW.shows as any)[pv.showKey].franchise);
  }
}

// --- 2) Franchise characters ---
let franchiseMergedCount = 0, franchiseAddedCount = 0, kidsExcludedCount = 0;
for (const [fkey, chars] of Object.entries<any>(RAW.franchise)) {
  for (const c of chars) {
    const { aliases } = parseName(c.name);
    const { civilians, codenames, key } = classify(aliases);
    let existing = merged.get(key);
    if (!existing) {
      // try codename-alias match against existing characters
      const na = normAlias(c.name);
      const matches = [...merged.values()].filter(ch => ch.aliases.some(a => normAlias(a) === na) && ch.appearances.length > 0);
      if (matches.length >= 1) {
        matches.sort((a, b) => b.appearances.length - a.appearances.length);
        existing = matches[0];
      }
    }
    if (existing) {
      existing.fromFranchise = [...(existing.fromFranchise || []), fkey];
      existing.incarnations = Math.max(existing.incarnations || 0, c.incarnations);
      franchiseMergedCount++;
    } else {
      if (isKidsTitle(c.imageTitle)) { kidsExcludedCount++; continue; }
      addTo(key, { name: c.name, aliases, civilians, codenames, franchise: 'DC' });
      const ch = merged.get(key)!;
      ch.fromFranchise = [fkey];
      ch.incarnations = c.incarnations;
      franchiseAddedCount++;
    }
  }
}

// --- 3) Canonical display name preference: use the multi-alias form with codename first ---
for (const ch of merged.values()) {
  if (ch.codenames.length > 0 && ch.civilians.length > 0) {
    ch.canonicalName = `${ch.codenames[0]} / ${ch.civilians[0]}`;
  } else if (ch.aliases.length > 0) {
    ch.canonicalName = ch.aliases.find(a => !/^(kid|young|teen)$/i.test(a)) || ch.aliases[0];
  }
}

const all = [...merged.values()].filter(c => c.appearances.length > 0 || (c.fromFranchise && c.fromFranchise.length > 0));
console.log(`\nMerged unique characters: ${all.length}`);
console.log(`  total show appearances: ${all.reduce((s, c) => s + c.appearances.length, 0)}`);
console.log(`  multi-show characters: ${all.filter(c => c.appearances.length > 1).length}`);
console.log(`  characters with variants folded: ${all.filter(c => c.variants.length > 0).length} (${all.reduce((s, c) => s + c.variants.length, 0)} variants)`);
console.log(`  franchise merged: ${franchiseMergedCount}, added: ${franchiseAddedCount}, kids excluded: ${kidsExcludedCount}`);
const tiers = { main: 0, recurring: 0, guest: 0 };
for (const c of all) tiers[c.tier]++;
console.log(`  tiers:`, tiers);
const byFranchise = { DC: 0, Marvel: 0 };
for (const c of all) byFranchise[c.franchise]++;
console.log(`  franchise:`, byFranchise);

await Bun.write(`${import.meta.dir}/data/characters-merged.json`, JSON.stringify(all, null, 1));
console.log('\nSaved to', `${import.meta.dir}/data/characters-merged.json`);

// sanity checks
function find(name: string): MergedChar | undefined {
  const target = normAlias(name);
  return all.find(c =>
    normAlias(c.canonicalName) === target ||
    c.aliases.some(a => normAlias(a) === target) ||
    // multi-alias "A / B / C" matching any pair of aliases
    target.split(' / ').every((part: string) => c.aliases.some(a => normAlias(a) === normAlias(part)))
  );
}
for (const s of ['Batman / Bruce Wayne', 'Joker', 'Superman / Clark Kent / Kal-El', 'Green Lantern / John Stewart', 'Green Lantern / Hal Jordan', 'Robin / Dick Grayson', 'Nightwing / Dick Grayson', 'Robin / Tim Drake', 'Batman / Terry McGinnis', 'Wonder Woman / Diana', 'Commissioner James Gordon', 'Supergirl', 'Spider-Man', 'Harley Quinn / Harleen Quinzel', 'Lex Luthor', 'Catwoman / Selina Kyle']) {
  const c = find(s);
  if (c) console.log(`✓ "${s}" -> "${c.canonicalName}" | shows: ${c.appearances.map(a => a.show).join(',')} | variants: ${c.variants.length} | VAs: ${[...new Set(c.appearances.flatMap(a => a.vas))].slice(0, 4).join(', ')}`);
  else console.log(`✗ "${s}" NOT FOUND`);
}
// report remaining same-show duplicates & multi-appearance anomalies
for (const c of all) {
  const shows = c.appearances.map(a => a.show);
  const dupShows = shows.filter((s, i) => shows.indexOf(s) !== i);
  if (dupShows.length > 0) console.log(`⚠ duplicate show appearances for "${c.canonicalName}": ${shows.join(',')}`);
}
