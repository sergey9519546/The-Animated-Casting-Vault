/**
 * Constellation graph contracts — shared by the graph builder
 *  (src/lib/constellation.ts), the API routes and the canvas UI.
 */

/** Typed edges: canon opposition, shared episode, shared film, trope DNA. */
export type ConstellationEdgeType = 'opposition' | 'episode' | 'film' | 'trope';

/** Edge evidence — free text for opposition/film/trope edges, a titled
 *  record for episode edges. The UI formats per edge type. */
export type ConstellationEvidence =
  | string
  | Array<string | { title: string; show: string }>;

/** Identity projection of a character for graph responses. */
export interface ConstellationNode {
  slug: string;
  name: string;
  imagePath: string | null;
  btvaImage: string | null;
  hasImage: boolean;
  alignment: string;
  tier: string;
  roleClass: string;
  franchise: string;
  fanScore: number;
  /** strict (opposition + episode + film) degree in the full graph */
  degree: number;
}

/** One typed edge between a pair of nodes. */
export interface ConstellationEdge {
  a: string;
  b: string;
  type: ConstellationEdgeType;
  weight: number;
  evidence: ConstellationEvidence;
}

/** One hop on a connection path. */
export interface ConstellationHop {
  from: string;
  to: string;
  type: ConstellationEdgeType;
  evidence: ConstellationEvidence;
}

/** Response of the pathfinding endpoint. `loose` means the strict canon
 *  graph had no path and trope DNA was allowed to bridge the gap. */
export interface ConstellationPathResponse {
  found: boolean;
  path: string[];
  hops: ConstellationHop[];
  degrees: number;
  loose: boolean;
}
