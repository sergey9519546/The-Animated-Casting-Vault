import { type NextRequest, NextResponse } from 'next/server';
import { suggest } from '@/lib/vault/server';

export const dynamic = 'force-dynamic';

/** GET /api/vault/suggest?q=X — notes, characters, tropes and episodes. */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get('q') ?? '';
  const suggestions = await suggest(q.slice(0, 80));
  return NextResponse.json({ suggestions });
}
