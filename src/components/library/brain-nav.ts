'use client';

import { useLibrary } from '@/store/library';
import type { BrainNodeType } from '@/lib/brain';

/**
 * The brain's one node router — every surface that turns a graph node into
 * in-app navigation goes through here: the Brain overlay's canvas clicks,
 * the BrainPanel's wiring chips, and the [[wiki links]] inside rendered
 * vault notes. One place decides what "opening" a node means, so no node
 * type is a dead end anywhere.
 *
 * Opening a node also closes the Brain overlay — following a wire means
 * leaving the graph to see the destination, never peeking at it through
 * a dialog stacked under the canvas.
 */
export interface BrainTarget {
  type: BrainNodeType;
  /** character slug (character nodes) */
  slug?: string;
  /** trope key (trope nodes) */
  key?: string;
  /** show key (show nodes; absent on episode nodes) */
  show?: string;
  /** full node id (episode nodes carry their epId inside it) */
  id?: string;
  /** display title — the trope dialog's not-found panel needs one */
  label?: string;
}

export function openBrainTarget(t: BrainTarget) {
  const s = useLibrary.getState();
  switch (t.type) {
    case 'character':
      if (t.slug) s.openCharacterPage(t.slug);
      break;
    case 'trope':
      if (t.key) s.openTrope(t.key, t.label ?? t.key);
      break;
    case 'show':
      s.setView('stories');
      if (t.show) s.openBible(t.show);
      break;
    case 'episode': {
      // episode ids are <show>-s<n>e<n>; the show key is everything
      // before the season marker (episode nodes don't carry `show`)
      const epId = (t.id ?? '').slice('episode:'.length);
      const show = t.show || epId.split(/-s\d+e\d+/)[0] || '';
      if (show && epId) s.openStoryEpisode(show, epId);
      break;
    }
    case 'va':
      // a va: node lands the Voice Department WITH that actor in focus —
      // "no node type is a dead end" holds for the 776 voice actors too
      s.setVoiceFocus(t.label ?? null);
      s.setView('voices');
      break;
  }
  // following a wire leaves the graph — the destination must be visible
  if (useLibrary.getState().brainOpen) s.closeBrain();
}
