import { NextRequest, NextResponse } from 'next/server';
import {
  brainNeighborhood, brainOverview, brainPath, brainStats, brainSuggest, brainExpand,
  type BrainEdge, type BrainEdgeKind, type BrainNode, type BrainNodeType,
  type BrainSubgraph,
} from '@/lib/brain';

export const dynamic = 'force-dynamic';

/** Re-exported so a client can `import type` the contract from the route
 *  that serves it (the pattern /api/chemistry and /api/shared-stories use). */
export type { BrainNode, BrainEdge, BrainEdgeKind, BrainNodeType, BrainSubgraph } from '@/lib/brain';

export interface BrainGraphResponse {
  nodes: BrainNode[];
  edges: BrainEdge[];
  center: string | null;
  census?: { characters: number; tropes: number; shows: number; edges: number };
  topHubs?: BrainNode[];
}

export interface BrainPathResponse {
  found: boolean;
  hops: Array<{ id: string; label: string; type: BrainNodeType; via?: BrainEdgeKind; label2?: string }>;
  nodes: BrainNode[];
  edges: BrainEdge[];
}

const TYPES: BrainNodeType[] = ['character', 'trope', 'show'];

function parseTypes(raw: string | null): BrainNodeType[] | undefined {
  if (!raw) return undefined;
  const parts = raw.split(',').map(t => t.trim().toLowerCase()).filter(t => (TYPES as string[]).includes(t));
  return parts.length === 0 || parts.length === 3 ? undefined : (parts as BrainNodeType[]);
}

/**
 * GET /api/brain — the Obsidian-style knowledge graph service.
 *
 *   ?mode=stats                     the census (nodes/edges by type) + hubs
 *   ?mode=overview                  the curated hub graph (no center yet)
 *   ?mode=graph&id=character:batman[&depth=1|2][&types=character,trope,show]
 *                                   the local graph around one node
 *   ?mode=expand&id=<id>[&limit=12] a node's strongest neighbors + the edges
 *                                   among them (grow-in-place on the canvas)
 *   ?mode=path&from=<id>&to=<id>    strongest shortest hop chain across the brain
 *   ?mode=suggest&q=<substring>     node picker results (labels + franchises)
 */
export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const mode = sp.get('mode') || 'overview';

    if (mode === 'stats') {
      const stats = await brainStats();
      return NextResponse.json(stats);
    }

    if (mode === 'suggest') {
      const q = sp.get('q') || '';
      const limit = Math.min(20, Math.max(1, Number(sp.get('limit')) || 8));
      const items = q ? await brainSuggest(q, limit) : [];
      return NextResponse.json({ items });
    }

    if (mode === 'path') {
      const from = sp.get('from') || '';
      const to = sp.get('to') || '';
      if (!from || !to) {
        return NextResponse.json({ error: 'provide both from and to node ids' }, { status: 400 });
      }
      const p = await brainPath(from, to);
      const body: BrainPathResponse = {
        found: p.found,
        hops: p.hops.map(h => ({
          id: h.node.id, label: h.node.label, type: h.node.type,
          via: h.via, label2: h.label,
        })),
        nodes: p.nodes,
        edges: p.edges,
      };
      return NextResponse.json(body);
    }

    if (mode === 'expand') {
      const id = sp.get('id') || '';
      if (!id) return NextResponse.json({ error: 'provide a node id' }, { status: 400 });
      const limit = Math.min(24, Math.max(4, Number(sp.get('limit')) || 12));
      const sub = await brainExpand(id, limit);
      if (!sub) return NextResponse.json({ error: 'node not found in the brain' }, { status: 404 });
      return NextResponse.json({ nodes: sub.nodes, edges: sub.edges, center: sub.center });
    }

    // overview or graph — both return a canvas-ready subgraph + census
    let sub: BrainSubgraph | null;
    if (mode === 'graph') {
      const id = sp.get('id') || '';
      if (!id) return NextResponse.json({ error: 'provide a node id' }, { status: 400 });
      const depth = sp.get('depth') === '2' ? 2 : 1;
      const types = parseTypes(sp.get('types'));
      sub = await brainNeighborhood(id, { depth, types });
      if (!sub) return NextResponse.json({ error: 'node not found in the brain' }, { status: 404 });
    } else {
      sub = await brainOverview();
    }

    const stats = await brainStats();
    const body: BrainGraphResponse = {
      nodes: sub.nodes,
      edges: sub.edges,
      center: sub.center,
      census: {
        characters: stats.characters, tropes: stats.tropes,
        shows: stats.shows, edges: stats.edges,
      },
      topHubs: stats.topHubs,
    };
    return NextResponse.json(body);
  } catch (e) {
    console.error('brain route failed', e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: 'The Brain could not be reached right now. Try again in a moment.' },
      { status: 503 },
    );
  }
}
