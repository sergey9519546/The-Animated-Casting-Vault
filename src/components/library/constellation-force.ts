/**
 * Pure-TypeScript force layout for the Constellation — no external graph
 * library. Deterministic by construction: initial positions come from a
 * stable slug-hash ordering on a circle, no Math.random anywhere, so the
 * same seed always relaxes into the same constellation.
 *
 * Pipeline: circle placement → ~250 relaxation iterations (pairwise
 * repulsion + edge springs + mild centering, seed pinned at the origin) →
 * static positions. Node drags re-run a short local relaxation with the
 * dragged node pinned.
 */

/** Deterministic 32-bit string hash (same shape monogram.tsx uses). */
export function hashSlug(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export interface ForceNode {
  slug: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface ForceEdge {
  a: string;
  b: string;
  type: string;
}

export interface LayoutInput {
  /** every node slug, seed included */
  slugs: string[];
  /** the ego seed — pinned at the origin, spokes shorten toward it */
  seed: string;
  edges: ForceEdge[];
}

const REPULSION = 5200;   // pairwise Coulomb strength
const REPULSION_MIN_D = 46; // clamp: overlapping nodes can't blast apart
const SPOKE_REST = 190;   // seed → neighbor spring rest length
const CROSS_REST = 240;   // neighbor ↔ neighbor spring rest length
const CENTER_PULL = 0.012; // mild gravity toward the origin
const DAMPING = 0.82;
const ITERATIONS = 250;

/** Circle placement — deterministic order by slug hash; the seed sits at the
 * origin, everyone else on a ring (radius hashed a touch so identical-degree
 * neighbors don't form a perfect polygon). */
function placeOnCircle(input: LayoutInput, index: Map<string, ForceNode>): void {
  const others = input.slugs.filter(s => s !== input.seed).sort((a, b) => hashSlug(a) - hashSlug(b));
  const seedNode = index.get(input.seed);
  if (seedNode) { seedNode.x = 0; seedNode.y = 0; }
  const radius = 210 + others.length * 3.4;
  others.forEach((slug, i) => {
    const n = index.get(slug);
    if (!n) return;
    const angle = (i / Math.max(1, others.length)) * Math.PI * 2 + (hashSlug(slug) % 97) * 0.006;
    n.x = Math.cos(angle) * radius;
    n.y = Math.sin(angle) * radius * 0.82; // slight ellipse — wide screens
  });
}

/** One force-simulation step over the node set. `pinned` nodes are held in
 * place (the seed during layout; the dragged node during local re-relax). */
function step(
  nodes: ForceNode[],
  index: Map<string, ForceNode>,
  edges: ForceEdge[],
  seed: string,
  pinned: Set<string>,
): void {
  // pairwise repulsion
  for (let i = 0; i < nodes.length; i++) {
    const ni = nodes[i];
    for (let j = i + 1; j < nodes.length; j++) {
      const nj = nodes[j];
      let dx = ni.x - nj.x;
      let dy = ni.y - nj.y;
      let d2 = dx * dx + dy * dy;
      if (d2 < 1) { d2 = 1; dx = 0.5 + (hashSlug(ni.slug) % 10) * 0.1; dy = 0.5; }
      const d = Math.sqrt(d2);
      const eff = Math.max(d, REPULSION_MIN_D);
      const f = REPULSION / (eff * eff);
      const fx = (dx / d) * f;
      const fy = (dy / d) * f;
      ni.vx += fx; ni.vy += fy;
      nj.vx -= fx; nj.vy -= fy;
    }
  }
  // edge springs
  for (const e of edges) {
    const na = index.get(e.a);
    const nb = index.get(e.b);
    if (!na || !nb) continue;
    const isSpoke = e.a === seed || e.b === seed;
    const rest = isSpoke ? SPOKE_REST : CROSS_REST;
    const dx = nb.x - na.x;
    const dy = nb.y - na.y;
    const d = Math.max(1, Math.sqrt(dx * dx + dy * dy));
    const f = (d - rest) * 0.02;
    const fx = (dx / d) * f;
    const fy = (dy / d) * f;
    na.vx += fx; na.vy += fy;
    nb.vx -= fx; nb.vy -= fy;
  }
  // integrate: mild centering + damping; pinned nodes never move
  for (const n of nodes) {
    if (pinned.has(n.slug)) { n.vx = 0; n.vy = 0; continue; }
    n.vx -= n.x * CENTER_PULL;
    n.vy -= n.y * CENTER_PULL;
    n.vx *= DAMPING;
    n.vy *= DAMPING;
    // velocity clamp keeps a bad initial overlap from slingshotting nodes
    const sp = Math.sqrt(n.vx * n.vx + n.vy * n.vy);
    if (sp > 14) { n.vx = (n.vx / sp) * 14; n.vy = (n.vy / sp) * 14; }
    n.x += n.vx;
    n.y += n.vy;
  }
}

/** Full static layout for an ego graph. Returns slug → {x, y}. */
export function computeLayout(input: LayoutInput): Map<string, { x: number; y: number }> {
  const index = new Map<string, ForceNode>();
  const nodes: ForceNode[] = input.slugs.map(slug => ({ slug, x: 0, y: 0, vx: 0, vy: 0 }));
  for (const n of nodes) index.set(n.slug, n);
  placeOnCircle(input, index);
  const pinned = new Set<string>(input.seed);
  for (let i = 0; i < ITERATIONS; i++) {
    step(nodes, index, input.edges, input.seed, pinned);
  }
  const out = new Map<string, { x: number; y: number }>();
  for (const n of nodes) out.set(n.slug, { x: n.x, y: n.y });
  return out;
}

/** Short local re-relaxation after a node drag — the dragged node is pinned
 * at its new position; its neighbors settle around it. */
export function relaxAroundDragged(
  input: LayoutInput,
  positions: Map<string, { x: number; y: number }>,
  draggedSlug: string,
  iterations = 24,
): void {
  const index = new Map<string, ForceNode>();
  const nodes: ForceNode[] = [];
  for (const slug of input.slugs) {
    const p = positions.get(slug) || { x: 0, y: 0 };
    const n: ForceNode = { slug, x: p.x, y: p.y, vx: 0, vy: 0 };
    index.set(slug, n);
    nodes.push(n);
  }
  const pinned = new Set<string>([draggedSlug, input.seed]);
  for (let i = 0; i < iterations; i++) {
    step(nodes, index, input.edges, input.seed, pinned);
  }
  for (const n of nodes) positions.set(n.slug, { x: n.x, y: n.y });
}
