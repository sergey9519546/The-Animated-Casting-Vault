/**
 * Premise lexicon — semantic expansion + intent reading for the casting
 * matcher. Pure string logic, no I/O.
 */

/** A recognized story intent (genre/tone) with its casting tilts. */
export interface Intent {
  /** stable intent key, e.g. 'crossover' */
  key: string;
  /** human label surfaced in the match API's toneRead */
  label: string;
  /** extra concept tokens this intent contributes to matching */
  tokens: string[];
  /** casting tilts — per-archetype and per-alignment point bonuses */
  tilt: { archetypes?: Record<string, number>; alignments?: Record<string, number> };
}

/** Concept families: every token maps to its sibling expansions (itself
 *  included). A token tests every sibling, so "heist" also hits thief /
 *  burglar roleTypes — the semantic bridge scoreCharacter discounts. */
const FAMILIES: string[][] = [
  ['heist', 'thief', 'thieves', 'burglar', 'robbery', 'steal', 'stolen', 'cat burglar'],
  ['detective', 'investigator', 'investigation', 'mystery', 'noir', 'clue', 'case'],
  ['magic', 'magical', 'mystic', 'mystical', 'sorcerer', 'sorcery', 'spell', 'wizard', 'demon', 'occult'],
  ['space', 'cosmic', 'alien', 'planet', 'galaxy', 'galactic', 'star', 'interstellar', 'krypton', 'mars', 'martian'],
  ['fight', 'fighting', 'brawl', 'combat', 'battle', 'warrior', 'martial arts', 'punch', 'duel'],
  ['crime', 'criminal', 'mafia', 'mob', 'gangster', 'corruption', 'racket', 'smuggle', 'underworld'],
  ['love', 'romance', 'romantic', 'kiss', 'dating', 'heartbreak', 'wedding'],
  ['family', 'father', 'mother', 'son', 'daughter', 'brother', 'sister', 'parent', 'legacy', 'heir'],
  ['time', 'time-travel', 'timetravel', 'future', 'past', 'temporal', 'clock'],
  ['ai', 'robot', 'android', 'machine', 'cyber', 'automaton', 'sentinel'],
  ['gadget', 'gadgets', 'invention', 'inventor', 'tech', 'technology', 'engineer'],
  ['clown', 'joker', 'prank', 'trickster', 'chaos', 'carnival', 'circus'],
  ['ice', 'frozen', 'freeze', 'cold', 'winter', 'cryo'],
  ['fire', 'flame', 'burning', 'pyro', 'arson'],
  ['toxin', 'toxic', 'poison', 'venom', 'gas', 'fear', 'fear toxin', 'chemical'],
  ['political', 'politics', 'election', 'mayor', 'president', 'government', 'conspiracy'],
  ['teen', 'teenager', 'youth', 'school', 'student', 'coming of age', 'rebellious'],
];

const FAMILY_INDEX = new Map<string, string[]>();
for (const fam of FAMILIES) {
  for (const tok of fam) FAMILY_INDEX.set(tok, fam);
}

/** All sibling expansions for a token — itself when the lexicon has no
 *  family for it. */
export function expansionsFor(tok: string): string[] {
  return FAMILY_INDEX.get(tok.toLowerCase()) || [tok];
}

/** Intent table: trigger words -> casting tilts. */
const INTENTS: Array<{ keys: string[]; intent: Omit<Intent, 'tokens'> }> = [
  {
    keys: ['crossover', 'crossovers', 'team-up', 'team up', 'versus', 'vs', 'multiverse', 'dimensions', 'earths'],
    intent: { key: 'crossover', label: 'Crossover team-up', tilt: { archetypes: { hero: 12, villain: 8 } } },
  },
  {
    keys: ['noir', 'detective', 'mystery', 'murder', 'investigation', 'crime scene', 'hard-boiled'],
    intent: { key: 'noir', label: 'Noir mystery', tilt: { archetypes: { law: 10, crime: 10, antihero: 6 }, alignments: { neutral: 6 } } },
  },
  {
    keys: ['heist', 'robbery', 'thief', 'cat burglar', 'stolen', 'museum'],
    intent: { key: 'heist', label: 'Heist', tilt: { archetypes: { antihero: 12, crime: 10 } } },
  },
  {
    keys: ['magic', 'mystic', 'sorcerer', 'demon', 'occult', 'supernatural'],
    intent: { key: 'magic', label: 'Supernatural', tilt: { archetypes: { mystic: 14 }, alignments: { villain: 4 } } },
  },
  {
    keys: ['space', 'cosmic', 'alien', 'galaxy', 'invasion', 'interstellar', 'planetary'],
    intent: { key: 'cosmic', label: 'Cosmic', tilt: { archetypes: { hero: 8, villain: 10, science: 6 } } },
  },
  {
    keys: ['funny', 'comedy', 'prank', 'chaos', 'circus', 'carnival'],
    intent: { key: 'chaos', label: 'Comic chaos', tilt: { archetypes: { villain: 8, antihero: 6 }, alignments: { neutral: 6, villain: 4 } } },
  },
  {
    keys: ['dark', 'grim', 'brutal', 'violent', 'revenge', 'vengeance', 'tragedy'],
    intent: { key: 'dark', label: 'Dark revenge', tilt: { archetypes: { antihero: 10, villain: 8 }, alignments: { antihero: 8, villain: 6 } } },
  },
  {
    keys: ['politics', 'political', 'election', 'mayor', 'corruption', 'conspiracy', 'scandal'],
    intent: { key: 'political', label: 'Political thriller', tilt: { archetypes: { law: 8, crime: 8 } } },
  },
];

/** Read a premise: which intents fire, which concept tokens they add, and
 *  the human tone labels. Silently empty on a premise with no triggers. */
export function readIntents(premise: string): { intents: Intent[]; tokens: string[]; labels: string[] } {
  const text = premise.toLowerCase();
  const fired: Intent[] = [];
  const tokens: string[] = [];
  const labels: string[] = [];
  for (const { keys, intent } of INTENTS) {
    if (keys.some(k => text.includes(k))) {
      fired.push({ ...intent, tokens: keys.slice(0, 2) });
      for (const t of keys.slice(0, 2)) if (!tokens.includes(t)) tokens.push(t);
      labels.push(intent.label);
    }
  }
  return { intents: fired, tokens, labels };
}
