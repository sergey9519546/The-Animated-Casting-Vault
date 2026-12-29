import { type NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ensureSeed, ensureTemplateNote, uniqueTitle } from '@/lib/vault/server';

export const dynamic = 'force-dynamic';

/** GET /api/vault/notes — the whole vault (seeds on first boot). */
export async function GET() {
  await ensureSeed();
  await ensureTemplateNote();
  const notes = await db.note.findMany({ orderBy: [{ pinned: 'desc' }, { updatedAt: 'desc' }] });
  return NextResponse.json({ notes });
}

/** POST /api/vault/notes — create a note (title made unique). */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as {
    title?: string;
    content?: string;
    folder?: string;
  };
  const title =
    typeof body.title === 'string' && body.title.trim() ? body.title.trim() : 'Untitled';
  const folder =
    typeof body.folder === 'string' && body.folder.trim() ? body.folder.trim() : 'Inbox';
  const content = typeof body.content === 'string' ? body.content : '';
  const finalTitle = await uniqueTitle(title);
  const note = await db.note.create({ data: { title: finalTitle, content, folder } });
  return NextResponse.json({ note }, { status: 201 });
}
