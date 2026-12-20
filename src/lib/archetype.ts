/**
 * Casting-archetype buckets — the library's coarse role facets.
 *
 * The character corpus carries ~1,000 free-text roleType strings ("Master
 * Thief", "Reluctant Hero", "Alien Conqueror"...). The facet rail, the
 * chemistry cards, the random picker and the match API all group those into
 * a handful of casting archetypes via `archetypeOf`, and `ARCHETYPE_GROUPS`
 * provides the human label for each bucket key.
 *
 * The mapping is keyword based, evaluated in bucket priority order: the
 * first bucket whose signature words appear in the roleType wins. Unknown
 * or empty roleTypes fall back to 'neutral' ("Supporting / Background") —
 * the facet rail's catch-all chip.
 */

/** Ordered bucket table — order is the display order in the filter rail. */
const GROUPS: Array<{ key: string; label: string; words: string[] }> = [
  { key: 'hero', label: 'Heroes', words: ['hero', 'heroine', 'superhero', 'guardian', 'protector', 'defender', 'champion', 'knight', 'vindicator', 'avenger'] },
  { key: 'villain', label: 'Villains', words: ['villain', 'conqueror', 'tyrant', 'warlord', 'crime lord', 'terrorist', 'dictator', 'mastermind', 'nemesis', 'destroyer'] },
  { key: 'antihero', label: 'Anti-Heroes', words: ['anti-hero', 'antihero', 'vigilante', 'rogue', 'outlaw', 'thief', 'burglar', 'assassin', 'mercenary', 'bounty hunter', 'gunslinger'] },
  { key: 'sidekick', label: 'Sidekicks & Partners', words: ['sidekick', 'partner', 'protégé', 'protege', 'apprentice', 'ally', 'companion', 'teammate'] },
  { key: 'mentor', label: 'Mentors & Elders', words: ['mentor', 'elder', 'sage', 'wise', 'patriarch', 'matriarch', 'butler', 'attendant', 'keeper'] },
  { key: 'law', label: 'Law & Government', words: ['cop', 'police', 'detective', 'lawman', 'officer', 'commissioner', 'agent', 'district attorney', 'prosecutor', 'jurist', 'soldier', 'military', 'government', 'president', 'official'] },
  { key: 'science', label: 'Scientists & Tech', words: ['scientist', 'inventor', 'engineer', 'geneticist', 'researcher', 'tech', 'cybernetic', 'android', 'robot', 'sentinel', 'surveillance', 'system operator', 'hacker'] },
  { key: 'crime', label: 'Criminals & Henchmen', words: ['henchman', 'thug', 'enforcer', 'gangster', 'mob', 'criminal', 'smuggler', 'informant', 'hitman', 'hired gun', 'muscle', 'crook', 'gang', 'racket', 'underworld', 'fence'] },
  { key: 'civilian', label: 'Civilians', words: ['civilian', 'bystander', 'citizen', 'reporter', 'journalist', 'doctor', 'physician', 'psychiatrist', 'psychologist', 'worker', 'socialite', 'businessman', 'executive', 'parent', 'child', 'teen', 'youth', 'student', 'friend', 'neighbor', 'witness', 'victim'] },
  { key: 'mystic', label: 'Mystics & Cosmic', words: ['sorcerer', 'sorceress', 'mystic', 'mystical', 'mage', 'magician', 'demon', 'vampire', 'occult', 'cosmic', 'entity', 'interdimensional', 'god of', 'ancient', 'spectral', 'ghost', 'undead'] },
  { key: 'neutral', label: 'Supporting / Background', words: [] },
];

/** Bucket key -> human label, for every UI facet chip. */
export const ARCHETYPE_GROUPS: Record<string, string> = Object.fromEntries(
  GROUPS.map(g => [g.key, g.label]),
);

/** Every bucket key in display order. */
export const ARCHETYPE_KEYS: string[] = GROUPS.map(g => g.key);

/**
 * Collapse a free-text roleType into its casting-archetype bucket key.
 * 'neutral' is the honest catch-all for anything the keyword net misses.
 */
export function archetypeOf(roleType?: string | null): string {
  const t = String(roleType || '').toLowerCase();
  if (!t.trim()) return 'neutral';
  for (const g of GROUPS) {
    if (!g.words.length) continue;
    for (const w of g.words) {
      if (t.includes(w)) return g.key;
    }
  }
  return 'neutral';
}
