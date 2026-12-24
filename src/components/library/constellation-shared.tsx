/**
 * Constellation shared kit — the edge-type chrome table, evidence
 * formatting and the name shortener used by both the graph canvas and the
 * six-degrees pathfinder (and mirrored by the chemistry dialog's shortName).
 */
import type { ConstellationEdgeType, ConstellationEvidence } from '@/lib/constellation-types';

/** Per-edge-type chrome: full label, tiny pathfinder tag, text color class
 *  and the SVG stroke used by the graph canvas. Canon opposition flares
 *  rose, shared screen time stays zinc, film co-cast glows amber, and
 *  trope DNA (the loose bridge) burns violet. */
export const EDGE_TYPE_META: Record<ConstellationEdgeType, {
  label: string;
  short: string;
  text: string;
  stroke: string;
}> = {
  opposition: { label: 'Canon opposition', short: 'Canon', text: 'text-rose-400', stroke: '#fb7185' },
  episode: { label: 'Shared episodes', short: 'Episode', text: 'text-zinc-300', stroke: '#a1a1aa' },
  film: { label: 'Film co-cast', short: 'Film', text: 'text-amber-400', stroke: '#f59e0b' },
  trope: { label: 'Trope DNA', short: 'Trope', text: 'text-violet-400', stroke: '#8b5cf6' },
};

/** Flatten one hop's evidence into a readable tooltip line. Episode
 *  evidence carries {title, show} records; the rest are free-text strings. */
export function formatEvidence(type: ConstellationEdgeType, evidence: ConstellationEvidence): string {
  if (!evidence) return 'shared canon';
  if (typeof evidence === 'string') return evidence;
  const parts = evidence.slice(0, 3).map(e => {
    if (typeof e === 'string') return e;
    return `${e.title} (${e.show})`;
  });
  const suffix = evidence.length > 3 ? ` +${evidence.length - 3} more` : '';
  return parts.join(' · ') + suffix;
}

/** "Batman / Bruce Wayne" → "Batman" — the vault's display-name convention.
 *  An optional max width truncates with an ellipsis for tight chips. */
export function shortenName(n?: string | null, max?: number): string {
  const first = String(n || '').split(' / ')[0];
  if (!max || first.length <= max) return first;
  return `${first.slice(0, Math.max(1, max - 1))}…`;
}
