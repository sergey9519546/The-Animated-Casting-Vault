/**
 * The brain's shared wiring vocabulary — read by EVERY surface that renders
 * a node's wires: the in-app BrainPanel chips, the Obsidian note export
 * (brain-vault.ts), and the per-node note API. One table so the app and
 * the exported vault name the same bundle the same way.
 *
 * An edge reads differently from each end: a character's `voices` wires
 * are who plays them; a voice actor's are the roles they voiced. The
 * direction-aware titles below make every section heading describe what
 * it actually lists FROM the node you're reading.
 */
import type { BrainEdgeKind, BrainNodeType } from './brain';

/** Base label per edge kind — the character/episode-side reading. */
const KIND_LABEL: Record<BrainEdgeKind, string> = {
  carries: 'Trope DNA',
  pairs: 'Companion Tropes',
  appears: 'Appears In',
  plays: 'Plays In Shows',
  bond: 'Canon Bonds',
  duo: 'Screen Chemistry',
  voices: 'Voice Cast',
  featured: 'Featured Episodes',
  tagged: 'Tagged Tropes',
  hosts: 'Hosted By',
  guests: 'Guest Voices',
};

/** Direction-aware overrides — the end of the edge that READS wrong
 *  under the base label gets its own title. */
const KIND_TITLE_OVERRIDE: Record<string, string> = {
  // a trope's `carries` wires point at the characters carrying it
  'trope:carries': 'Carried By',
  // a trope's `tagged` wires point at the episodes playing it
  'trope:tagged': 'Played In Episodes',
  // a show's wires point at its cast, its tropes, its episodes
  'show:appears': 'Cast',
  'show:plays': 'Tropes Played',
  'show:hosts': 'Episodes',
  // a voice actor's wires point at the roles and guest spots they took
  'va:voices': 'Roles Voiced',
  'va:guests': 'Guest Appearances',
  // an episode's `featured` wires point at the cast that carried it
  'episode:featured': 'Featured Cast',
};

/** The section title for one (node type, edge kind) bundle — the single
 *  source of truth for the app panels, the note API and the vault zip. */
export function sectionTitle(type: BrainNodeType, kind: BrainEdgeKind): string {
  return KIND_TITLE_OVERRIDE[`${type}:${kind}`] ?? KIND_LABEL[kind];
}

/** Section order per node type — the most meaningful wires first. */
export const KIND_ORDER: Record<BrainNodeType, BrainEdgeKind[]> = {
  character: ['carries', 'bond', 'duo', 'appears', 'voices', 'featured'],
  trope: ['carries', 'pairs', 'plays', 'tagged'],
  show: ['appears', 'plays', 'hosts'],
  episode: ['hosts', 'featured', 'tagged', 'guests'],
  va: ['voices', 'guests'],
};
