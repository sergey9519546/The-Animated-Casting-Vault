import { type NextRequest, NextResponse } from 'next/server';
import { resolveEntity } from '@/lib/vault/server';

export const dynamic = 'force-dynamic';

/** GET /api/vault/resolve?title=X — resolve a wiki target to its page payload. */
export async function GET(req: NextRequest) {
  const title = req.nextUrl.searchParams.get('title') ?? '';
  const page = await resolveEntity(title);
  return NextResponse.json({ page });
}
