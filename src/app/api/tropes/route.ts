import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ensureCache } from '@/lib/character-cache';
import { tropeNormKey } from '@/lib/trope-cache';

export const dynamic = 'force-dynamic';

/**
 * The Trope Codex dictionary endpoint.
 *
 *  List mode (codex browse, header palette suggest):
 *    ?q=&sort=usage|name&minUsage=N&page=1&pageSize=60&hasDesc=1&category=
 *    -> { tropes, total, withDesc, categories }
 *
 *  Detail mode (trope dialog):
 *    ?key=<camelCaseKey>
 *    -> { trope: { key, title, laconic, usage, hasDesc, category } | null,
 *         carriers: summary[] }
 *
 * The Trope table carries usage/hasDesc/category as maintained columns;
 * carrier previews (top vault faces by fan rating) join through the
 * character cache's per-character trope lists.
 */
export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const key = sp.get('key');

    // carrier index: trope title -> vault characters carrying it. Carrier
    // strings join through the norm ladder: characters carry wiki page
    // names ("ArtEvolution") while dictionary rows and the carrier lookup use
    // spaced titles ("Art Evolution") — indexing ONLY the raw string left
    // every camelCase carrier invisible on its own codex entry.
    const all = await ensureCache();
    const dictRows = await db.trope.findMany({ select: { key: true, title: true } });
    const dictByNorm = new Map<string, string>(); // normKey -> dictionary title
    for (const r of dictRows) {
      for (const nk of [tropeNormKey(r.title), tropeNormKey(r.key)]) {
        if (!dictByNorm.has(nk)) dictByNorm.set(nk, r.title);
      }
    }
    const byTrope = new Map<string, Array<{ slug: string; name: string; imagePath: string | null; btvaImage: string | null; alignment: string; franchise: string; tier: string; fanScore: number }>>();
    const pushCarrier = (k: string, c: (typeof all)[number]) => {
      const arr = byTrope.get(k) || [];
      arr.push({
        slug: c.slug, name: c.name, imagePath: c.imagePath, btvaImage: c.btvaImage,
        alignment: c.alignment, franchise: c.franchise, tier: c.tier, fanScore: c.fanScore || 0,
      });
      byTrope.set(k, arr);
    };
    for (const c of all) {
      // one slot per character per index key — a character carrying both the
      // camelCase and spaced variants of one trope must not appear twice
      const indexed = new Set<string>();
      for (const t of c.tropes || []) {
        if (!t) continue;
        for (const k of [t, dictByNorm.get(tropeNormKey(t)) || t]) {
          if (indexed.has(k)) continue;
          indexed.add(k);
          pushCarrier(k, c);
        }
      }
    }
    const topCarriers = (title: string, n: number) =>
      (byTrope.get(title) || []).sort((x, y) => y.fanScore - x.fanScore).slice(0, n);

    if (key) {
      const t = await db.trope.findUnique({ where: { key } });
      if (!t) return NextResponse.json({ trope: null, carriers: [] });
      return NextResponse.json({
        trope: {
          key: t.key, title: t.title, laconic: t.laconic ?? null,
          usage: t.usage, hasDesc: t.hasDesc, category: t.category ?? null,
        },
        carriers: topCarriers(t.title, 12),
      });
    }

    // ---- list mode ----
    const q = (sp.get('q') || '').trim().toLowerCase();
    const sort = sp.get('sort') === 'name' ? 'name' : 'usage';
    const minUsage = Math.max(0, Number(sp.get('minUsage')) || 0);
    const page = Math.max(1, Number(sp.get('page')) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(sp.get('pageSize')) || 60));
    const hasDesc = sp.get('hasDesc') === '1';
    const category = sp.get('category') || '';

    const where: Record<string, unknown> = {};
    if (q) where.title = { contains: q };
    if (minUsage > 0) where.usage = { gte: minUsage };
    if (hasDesc) where.hasDesc = true;
    if (category) where.category = category;

    const [rows, total, withDesc, catRows] = await Promise.all([
      db.trope.findMany({
        where,
        orderBy: sort === 'usage' ? [{ usage: 'desc' }, { title: 'asc' }] : [{ title: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.trope.count({ where }),
      // withDesc must carry the SAME filters as total — the codex intro
      // reads "X of Y entries have full write-ups", and an unscoped
      // vault-wide count against a filtered total (26,900 of 5,012 under
      // one category lens) claims the impossible
      db.trope.count({ where: { ...where, hasDesc: true } }),
      db.trope.findMany({ distinct: ['category'], select: { category: true }, orderBy: { category: 'asc' } }),
    ]);

    const tropes = rows.map(t => ({
      key: t.key,
      title: t.title,
      laconic: t.laconic ?? null,
      usage: t.usage,
      hasDesc: t.hasDesc,
      category: t.category ?? null,
      carriers: topCarriers(t.title, 3),
    }));

    return NextResponse.json({
      tropes,
      total,
      withDesc,
      categories: catRows.map(r => r.category).filter((c): c is string => !!c),
    });
  } catch (e) {
    console.error('tropes route failed', e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: 'The Trope Codex could not be reached right now. Try again in a moment.' },
      { status: 503 },
    );
  }
}
