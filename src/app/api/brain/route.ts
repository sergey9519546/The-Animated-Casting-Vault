import { NextRequest, NextResponse } from 'next/server';
import {
  brainInsights, brainMeasure, brainNeighborhood, brainNode, brainOverview,
  brainPath, brainScores, brainStats, brainSuggest,
  type BrainEdge, type BrainEdgeKind, type BrainInsights, type BrainMeasureReport,
  type BrainNode, type BrainNodeType, type BrainSubgraph,
} from '@/lib/brain';
import { buildVault, nodeNote, vaultStats, zipStore } from '@/lib/brain-vault';

export const dynamic = 'force-dynamic';

/** Re-exported so a client can `import type` the contract from the route
 *  that serves it (the pattern /api/chemistry and /api/shared-stories use). */
export type {
  BrainNode, BrainEdge, BrainEdgeKind, BrainNodeType, BrainSubgraph,
  BrainInsights, BrainMeasureReport, BrainNodeDossier, BrainConnection, BrainScore,
} from '@/lib/brain';

export interface BrainGraphResponse {
  nodes: BrainNode[];
  edges: BrainEdge[];
  center: string | null;
  census?: { characters: number; tropes: number; shows: number; vas: number; episodes: number; edges: number };
  topHubs?: BrainNode[];
}

export interface BrainPathResponse {
  found: boolean;
  hops: Array<{ id: string; label: string; type: BrainNodeType; via?: BrainEdgeKind; label2?: string }>;
  nodes: BrainNode[];
  edges: BrainEdge[];
  /** the strongest-evidence route — null when the shortest one already is */
  salient?: {
    hops: BrainPathResponse['hops'];
    nodes: BrainNode[];
    edges: BrainEdge[];
  } | null;
}

const TYPES: BrainNodeType[] = ['character', 'trope', 'show', 'va', 'episode'];

function parseTypes(raw: string | null): BrainNodeType[] | undefined {
  if (!raw) return undefined;
  const parts = raw.split(',').map(t => t.trim().toLowerCase()).filter(t => (TYPES as string[]).includes(t));
  return parts.length === 0 || parts.length === 5 ? undefined : (parts as BrainNodeType[]);
}

/**
 * GET /api/brain — the Obsidian-style knowledge graph service.
 *
 *   ?mode=stats                     the census (nodes/edges by type) + hubs
 *   ?mode=overview                  the curated hub graph (no center yet)
 *   ?mode=graph&id=character:batman[&depth=1|2][&types=character,trope,show,va,episode]
 *                                   the local graph around one node
 *   ?mode=path&from=<id>&to=<id>    shortest + strongest hop chains
 *   ?mode=suggest&q=<substring>     node picker results
 *   ?mode=insights&id=<id>          the brain's derived judgments about a node
 *   ?mode=measure                   the brain's self-audit: coverage,
 *                                   join integrity, structure, salience
 *   ?mode=scores&type=<t>[&limit=]  BrainScore leaderboards per node type
 *   ?mode=node&id=<id>              the full dossier: node + score sheet +
 *                                   every connection grouped by kind
 *   ?mode=note&id=<id>              ONE Obsidian note (the exact .md the
 *                                   vault zip holds) + resolved [[links]]
 *   ?mode=vault                     the whole brain as a downloadable
 *                                   Obsidian vault (markdown + wiki links)
 */
export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const mode = sp.get('mode') || 'overview';

    if (mode === 'stats') {
      const [stats, vault] = await Promise.all([brainStats(), vaultStats()]);
      return NextResponse.json({ ...stats, vault });
    }

    // ?mode=note&id=<nodeId> — ONE Obsidian note (the exact .md the vault
    // zip holds) plus its resolved [[links]]: the backend surface the
    // in-app Brain panels render behind characters, tropes, shows and
    // episodes. This is how the brain is "accessible through" every other
    // method — the note IS the node's wired page.
    if (mode === 'note') {
      const id = sp.get('id') || '';
      if (!id) return NextResponse.json({ error: 'provide a node id' }, { status: 400 });
      const note = await nodeNote(id);
      if (!note) return NextResponse.json({ error: 'node not found in the brain' }, { status: 404 });
      return NextResponse.json(note);
    }

    if (mode === 'insights') {
      const id = sp.get('id') || '';
      if (!id) return NextResponse.json({ error: 'provide a node id' }, { status: 400 });
      const insights = await brainInsights(id);
      if (!insights) return NextResponse.json({ error: 'node not found in the brain' }, { status: 404 });
      return NextResponse.json(insights);
    }

    if (mode === 'suggest') {
      const q = sp.get('q') || '';
      const limit = Math.min(20, Math.max(1, Number(sp.get('limit')) || 8));
      const items = q ? await brainSuggest(q, limit) : [];
      return NextResponse.json({ items });
    }

    if (mode === 'measure') {
      const report = await brainMeasure();
      return NextResponse.json(report);
    }

    if (mode === 'scores') {
      const rawType = sp.get('type') || 'character';
      const type = (TYPES as string[]).includes(rawType) ? rawType as BrainNodeType : 'character';
      const limit = Math.min(100, Math.max(1, Number(sp.get('limit')) || 20));
      const offset = Math.max(0, Number(sp.get('offset')) || 0);
      const board = await brainScores(type, limit, offset);
      return NextResponse.json(board);
    }

    if (mode === 'node') {
      const id = sp.get('id') || '';
      if (!id) return NextResponse.json({ error: 'provide a node id' }, { status: 400 });
      const dossier = await brainNode(id);
      if (!dossier) return NextResponse.json({ error: 'node not found in the brain' }, { status: 404 });
      return NextResponse.json(dossier);
    }

    if (mode === 'vault') {
      const vault = await buildVault();
      const zip = zipStore(vault.files);
      return new NextResponse(zip as unknown as BodyInit, {
        headers: {
          'content-type': 'application/zip',
          'content-disposition': 'attachment; filename="animated-casting-vault-brain.zip"',
          'content-length': String(zip.byteLength),
          'cache-control': 'no-store',
        },
      });
    }

    if (mode === 'path') {
      const from = sp.get('from') || '';
      const to = sp.get('to') || '';
      if (!from || !to) {
        return NextResponse.json({ error: 'provide both from and to node ids' }, { status: 400 });
      }
      const p = await brainPath(from, to);
      const toHops = (h: typeof p.hops) => h.map(x => ({
        id: x.node.id, label: x.node.label, type: x.node.type,
        via: x.via, label2: x.label,
      }));
      const body: BrainPathResponse = {
        found: p.found,
        hops: toHops(p.hops),
        nodes: p.nodes,
        edges: p.edges,
        salient: p.salient
          ? { hops: toHops(p.salient.hops), nodes: p.salient.nodes, edges: p.salient.edges }
          : null,
      };
      return NextResponse.json(body);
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
        shows: stats.shows, vas: stats.vas, episodes: stats.episodes,
        edges: stats.edges,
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
