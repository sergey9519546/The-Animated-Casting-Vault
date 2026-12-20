import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

/**
 * Development Room projects — the writer's persisted episode package.
 *
 * Ownership is anonymous-by-design: the client holds a random room key in
 * localStorage and sends it as x-room-key. That keeps work durable server-
 * side (survives localStorage loss, the 30-project client cap, and device
 * changes via a copyable key) without standing up accounts — the dormant
 * auth User model remains the upgrade path. The key is NEVER trusted for
 * secrecy, only scoping; every route filters strictly by ownerKey and the
 * list endpoint is capped to keep responses lean.
 */

const NAME_MAX = 120;
const LINE_MAX = 600;
const NOTES_MAX = 8000;

function keyFrom(req: NextRequest): string | null {
  const k = req.headers.get('x-room-key') || '';
  return /^[a-z0-9-]{8,64}$/i.test(k) ? k : null;
}

/** Parse-and-cap the JSON array fields — a malformed or oversized payload
 *  must degrade to an empty list, never 500 the room. */
function jsonField(raw: unknown, maxItems: number): string {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(v)) return '[]';
    return JSON.stringify(v.slice(0, maxItems));
  } catch {
    return '[]';
  }
}

export async function GET(req: NextRequest) {
  const ownerKey = keyFrom(req);
  if (!ownerKey) return NextResponse.json({ projects: [] });
  try {
    const rows = await db.project.findMany({
      where: { ownerKey },
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });
    return NextResponse.json({ projects: rows });
  } catch {
    // a schema drift or DB hiccup must not brick the room — empty list
    return NextResponse.json({ projects: [] });
  }
}

export async function POST(req: NextRequest) {
  const ownerKey = keyFrom(req);
  if (!ownerKey) {
    return NextResponse.json({ error: 'missing room key' }, { status: 400 });
  }
  let body: any = {};
  try { body = await req.json(); } catch { /* empty body */ }
  const name = String(body?.name ?? '').trim().slice(0, NAME_MAX) || 'Untitled story';
  try {
    const row = await db.project.create({
      data: {
        // Project.id has no default — the API is the id authority or the
        // create silently 500s (this exact bug kept the room's story shelf
        // empty: every first save failed)
        id: crypto.randomUUID(),
        ownerKey,
        name,
        logline: String(body?.logline ?? '').slice(0, LINE_MAX),
        tone: String(body?.tone ?? '').slice(0, LINE_MAX),
        cast: jsonField(body?.cast, 20),
        beats: jsonField(body?.beats, 40),
        notes: String(body?.notes ?? '').slice(0, NOTES_MAX),
      },
    });
    return NextResponse.json({ project: row }, { status: 201 });
  } catch {
    return NextResponse.json({ error: 'could not save' }, { status: 500 });
  }
}
