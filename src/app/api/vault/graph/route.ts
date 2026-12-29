import { type NextRequest, NextResponse } from 'next/server';
import { buildGraphEntities } from '@/lib/vault/server';

export const dynamic = 'force-dynamic';

/** POST /api/vault/graph — entity nodes + edges for the referenced titles. */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { titles?: string[] };
  const titles = Array.isArray(body.titles)
    ? body.titles.filter((t): t is string => typeof t === 'string')
    : [];
  const graph = await buildGraphEntities(titles);
  return NextResponse.json({ graph });
}
