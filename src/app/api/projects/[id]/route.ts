import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

/**
 * Single Development Room project — update, delete. Same anonymous
 * x-room-key scoping as the collection route: the key names the owner,
 * the id names the project, and BOTH must match before any mutation.
 * (The room UI reads the whole list via /api/projects; no single-project
 * GET consumer ever existed, so that dead method was removed.)
 */

const NAME_MAX = 120;
const LINE_MAX = 600;
const NOTES_MAX = 8000;

function keyFrom(req: NextRequest): string | null {
  const k = req.headers.get('x-room-key') || '';
  return /^[a-z0-9-]{8,64}$/i.test(k) ? k : null;
}

function jsonField(raw: unknown, maxItems: number): string {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(v)) return '[]';
    return JSON.stringify(v.slice(0, maxItems));
  } catch {
    return '[]';
  }
}

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const ownerKey = keyFrom(req);
  const { id } = await params;
  if (!ownerKey) return NextResponse.json({ error: 'missing room key' }, { status: 400 });
  let body: any = {};
  try { body = await req.json(); } catch { /* empty body */ }
  const data: Record<string, string> = {};
  if (body?.name !== undefined) data.name = String(body.name).trim().slice(0, NAME_MAX) || 'Untitled story';
  if (body?.logline !== undefined) data.logline = String(body.logline).slice(0, LINE_MAX);
  if (body?.tone !== undefined) data.tone = String(body.tone).slice(0, LINE_MAX);
  if (body?.cast !== undefined) data.cast = jsonField(body.cast, 20);
  if (body?.beats !== undefined) data.beats = jsonField(body.beats, 40);
  if (body?.notes !== undefined) data.notes = String(body.notes).slice(0, NOTES_MAX);
  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: 'nothing to update' }, { status: 400 });
  }
  try {
    const row = await db.project.updateMany({ where: { id, ownerKey }, data });
    if (row.count === 0) return NextResponse.json({ error: 'not found' }, { status: 404 });
    const fresh = await db.project.findFirst({ where: { id, ownerKey } });
    return NextResponse.json({ project: fresh });
  } catch {
    return NextResponse.json({ error: 'could not save' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const ownerKey = keyFrom(req);
  const { id } = await params;
  if (!ownerKey) return NextResponse.json({ error: 'missing room key' }, { status: 400 });
  try {
    const row = await db.project.deleteMany({ where: { id, ownerKey } });
    if (row.count === 0) return NextResponse.json({ error: 'not found' }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'could not delete' }, { status: 500 });
  }
}
