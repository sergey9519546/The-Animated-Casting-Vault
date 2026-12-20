/**
 * Shared Constellation constants + helpers — edge-type presentation meta,
 * alignment ring colors, evidence formatting. Imported by the canvas view
 * and the pathfinder so the two always speak the same color language.
 */
import type { ConstellationEdgeType, ConstellationEvidence } from '@/lib/constellation-types';

/** Presentation meta per edge type. Colors mirror the app's existing
 * accents: opposition = the villain rose, film = the primary amber,
 * episode/trope = muted zinc (trope dashed). */
export const EDGE_TYPE_META: Record<
  ConstellationEdgeType,
  { label: string; short: string; color: string; text: string; dash?: string; width: number }
> = {
  opposition: { label: 'Opposition', short: 'opposition', color: '#fb7185', text: 'text-rose-400', width: 2 },
  episode: { label: 'Shared episodes', short: 'episodes', color: '#71717a', text: 'text-zinc-500', width: 1.4 },
  film: { label: 'Film co-cast', short: 'film', color: '#fbbf24', text: 'text-amber-400', width: 1.6 },
  trope: { label: 'Trope DNA', short: 'DNA', color: '#8a8a97', text: 'text-zinc-400', dash: '5 6', width: 1.2 },
};

export const EDGE_TYPE_ORDER: ConstellationEdgeType[] = ['opposition', 'episode', 'film', 'trope'];

/** SVG ring stroke per alignment — same palette as ALIGNMENT_META dots. */
export const ALIGNMENT_RING: Record<string, string> = {
  hero: '#34d399',
  villain: '#fb7185',
  antihero: '#fbbf24',
  neutral: '#7dd3fc',
  unknown: '#71717a',
};

export function alignmentRing(alignment: string): string {
  return ALIGNMENT_RING[alignment] || ALIGNMENT_RING.unknown;
}

/** Evidence → one tooltip/hover line. Episode evidence is structured
 * {title, show}; every other type is plain strings. */
export function formatEvidence(type: ConstellationEdgeType, evidence: ConstellationEvidence): string {
  if (!Array.isArray(evidence) || evidence.length === 0) return EDGE_TYPE_META[type].label;
  const parts = evidence.map(e =>
    typeof e === 'string' ? e : `${e.title} (${e.show})`
  );
  return parts.join(' · ');
}

/** Node radius from strict degree — clamped 14–30 per spec. */
export function nodeRadius(degree: number): number {
  return Math.max(14, Math.min(30, 12 + Math.sqrt(Math.max(0, degree)) * 0.9));
}

/** Truncate a display name to ~14 chars for the canvas label. */
export function shortenName(name: string, max = 14): string {
  const primary = name.split(' / ')[0].trim();
  return primary.length > max ? `${primary.slice(0, max - 1)}…` : primary;
}

/** Monogram initials — same rule monogram.tsx uses (first letters of the
 * first two words of the codename). */
export function initialsOf(name: string): string {
  return name
    .split(' / ')[0]
    .split(/\s+/)
    .map(w => w[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
}
