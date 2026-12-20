import { NextRequest, NextResponse } from 'next/server';
import { egoGraph, shortestPath } from '@/lib/constellation';

export const dynamic = 'force-dynamic';

/**
 * Constellation endpoints.
 *
 *  GET /api/constellation?star=<slug>   -> the ego graph around a seed
 *      { nodes, edges, perTypeCounts }
 *
 *  GET /api/constellation?a=<slug>&b=<slug> -> six-degrees pathfinding
 *      { found, path, hops, degrees, loose } - the API speaks in slugs;
 *      the pathfinder hydrates portraits via /api/characters?slugs=...
 */
export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const a = sp.get('a');
    const b = sp.get('b');
    const star = sp.get('star');

    if (a && b) {
      if (a === b) {
        return NextResponse.json({ found: true, path: [a], hops: [], degrees: 0, loose: false });
      }
      const r = await shortestPath(a, b);
      return NextResponse.json({
        found: r.found,
        path: r.path,
        hops: r.hops,
        degrees: r.found ? r.hops.length : 0,
        loose: r.loose,
      });
    }

    if (star) {
      const g = await egoGraph(star);
      if (!g) {
        return NextResponse.json({ error: 'no such character' }, { status: 404 });
      }
      return NextResponse.json(g);
    }

    return NextResponse.json(
      { error: 'pass ?star=slug for the ego graph, or ?a=slug&b=slug for a path' },
      { status: 400 },
    );
  } catch (e) {
    console.error('constellation failed', e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: 'The constellation could not be charted right now. Try again in a moment.' },
      { status: 503 },
    );
  }
}
