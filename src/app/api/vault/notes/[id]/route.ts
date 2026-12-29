import { type NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { rewriteLinks } from '@/lib/vault/server';

export const dynamic = 'force-dynamic';

type RouteParams = { params: Promise<{ id: string }> };

/** GET /api/vault/notes/[id] */
export async function GET(_req: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const note = await db.note.findUnique({ where: { id } });
  if (!note) return NextResponse.json({ error: 'Note not found' }, { status: 404 });
  return NextResponse.json({ note });
}

/** PATCH /api/vault/notes/[id] — update fields; a title rename rewrites all
 *  [[old-title]] links across the vault so nothing disconnects. */
export async function PATCH(req: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const existing = await db.note.findUnique({ where: { id } });
  if (!existing) return NextResponse.json({ error: 'Note not found' }, { status: 404 });

  const body = (await req.json().catch(() => ({}))) as {
    title?: string;
    content?: string;
    folder?: string;
    pinned?: boolean;
  };

  const data: { title?: string; content?: string; folder?: string; pinned?: boolean } = {};
  let renamedTo: string | null = null;

  if (typeof body.title === 'string') {
    const t = body.title.trim();
    if (t && t !== existing.title) {
      const clash = await db.note.findFirst({ where: { title: t } });
      if (clash) {
        return NextResponse.json(
          { error: 'A page with this title already exists.' },
          { status: 409 },
        );
      }
      data.title = t;
      renamedTo = t;
    }
  }
  if (typeof body.content === 'string') data.content = body.content;
  if (typeof body.folder === 'string' && body.folder.trim()) data.folder = body.folder.trim();
  if (typeof body.pinned === 'boolean') data.pinned = body.pinned;

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ note: existing });
  }

  const note = await db.note.update({ where: { id }, data });

  if (renamedTo) {
    const others = await db.note.findMany({ where: { id: { not: id } } });
    for (const other of others) {
      const next = rewriteLinks(other.content, existing.title, renamedTo);
      if (next !== other.content) {
        await db.note.update({ where: { id: other.id }, data: { content: next } });
      }
    }
  }

  return NextResponse.json({ note });
}

/** DELETE /api/vault/notes/[id] */
export async function DELETE(_req: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const note = await db.note.findUnique({ where: { id } });
  if (!note) return NextResponse.json({ error: 'Note not found' }, { status: 404 });
  await db.note.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
