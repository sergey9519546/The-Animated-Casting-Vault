/**
 * integrate-btas-wiki.ts — Task 1: integrate the uploaded BTAS wiki crawl.
 *
 * Source: upload/batman_animated_series_scrape (1).json — 668 character pages
 * (full article text, images, categories, sourceUrl) + 86 episode pages with
 * cast tables, from batmantheanimatedseries.fandom.com.
 *
 * Steps:
 *   1. Parse episode cast tables → per-wiki-title episode appearances.
 *   2. Match wiki titles → vault Character rows (name parts + aliases,
 *      show-aware disambiguation: prefer rows whose shows include 'btas').
 *   3. Enrich matched rows: wikiUrl + wikiData JSON (bio, primaryImage,
 *      images, categories, appearances). Curated backstories are NOT touched.
 *   4. Create new Character rows for wiki pages that match no vault row
 *      (tier guest, alignment from categories, shows=[btas], backstory from
 *      article lead, wikiData with full text).
 *   5. Write a report JSON for review.
 *
 * Run: bun scraper/integrate-btas-wiki.ts          (dry-run report)
 *      bun scraper/integrate-btas-wiki.ts --apply  (write to DB)
 */
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { PrismaClient } from '@prisma/client';

const ROOT = '/home/z/my-project';
const SRC = path.join(ROOT, 'upload', 'batman_animated_series_scrape (1).json');
const REPORT = path.join(ROOT, 'scraper', 'data', 'btas-wiki-integration.json');
const APPLY = process.argv.includes('--apply');

const prisma = new PrismaClient();

const BIO_CAP = 14000;
const BACKSTORY_CAP = 900;
const MAX_IMAGES = 12;
const MAX_APP_ENTRIES = 60;

const norm = (s: string): string =>
  (s || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')          // strip parenthetical show-tags for matching
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\bmr\b/g, 'mister')      // Mr. Freeze = Mister Freeze page
    .replace(/\bthe\s+/g, '');         // 'The Joker' = 'Joker'

interface Rec { kind: string; title: string; content: string; images: any[]; sourceUrl: string; meta: any; primaryImage: any; contentStatus: string; }

function loadSrc() {
  const d = JSON.parse(readFileSync(SRC, 'utf-8'));
  return { chars: (d.characters || []) as Rec[], episodes: (d.episodes || []) as Rec[] };
}

/** Parse "Cast\n\nActor\nRole\n\n<actor>\n<role>\n..." → [{actor, role}] */
function parseCast(content: string): { actor: string; role: string }[] {
  const idx = content.indexOf('Cast\n');
  if (idx < 0) return [];
  let end = content.indexOf('This article uses material', idx);
  const ext = content.indexOf('External Links', idx);
  if (ext > idx && (end < 0 || ext < end)) end = ext;
  if (end < 0) end = Math.min(idx + 4000, content.length);
  const seg = content.slice(idx, end);
  const lines = seg.split('\n').map((l) => l.trim()).filter(Boolean);
  // skip header tokens
  const body: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === 'Cast') continue;
    if (lines[i] === 'Actor' && lines[i + 1] === 'Role') { i++; continue; }
    body.push(lines[i]);
  }
  const out: { actor: string; role: string }[] = [];
  for (let i = 0; i + 1 < body.length; i += 2) {
    const actor = body[i], role = body[i + 1];
    if (!actor || !role) break;
    if (/^(additional voices|unidentified|uncredited)/i.test(role)) continue; // skip generic pair, keep alignment
    out.push({ actor, role });
  }
  return out;
}

async function main() {
  const { chars, episodes } = loadSrc();
  console.log(`[btas-wiki] source: ${chars.length} chars, ${episodes.length} episodes`);

  // ── 1. appearances per wiki title ──
  // match key (paren-stripped) → preferred exact title (BTAS page over TNBA page)
  const titleIndex = new Map<string, string>();
  for (const c of chars) {
    const k = norm(c.title);
    if (!k) continue;
    const prev = titleIndex.get(k);
    const newIsTnba = /\(TNBA\)/i.test(c.title);
    if (!prev || (!newIsTnba && /\(TNBA\)/i.test(prev))) titleIndex.set(k, c.title);
  }
  const appearances = new Map<string, { ep: string; roles: string[] }[]>(); // exact title → app entries
  for (const ep of episodes) {
    const cast = parseCast(ep.content || '');
    const seen = new Map<string, string[]>(); // title → roles in this ep
    for (const { role } of cast) {
      const parts = role.split('/').map((p) => norm(p)).filter(Boolean);
      for (const p of parts) {
        const t = titleIndex.get(p);
        if (!t) continue;
        const arr = seen.get(t) || [];
        if (!arr.includes(role)) arr.push(role);
        seen.set(t, arr);
      }
    }
    for (const [t, roles] of seen) {
      const arr = appearances.get(t) || [];
      if (arr.length < MAX_APP_ENTRIES) arr.push({ ep: ep.title, roles });
      appearances.set(t, arr);
    }
  }
  console.log(`[btas-wiki] cast parsed: ${appearances.size} wiki titles have episode appearances`);

  // ── 2. load vault rows + build match index ──
  const rows = await prisma.character.findMany({
    select: { id: true, slug: true, name: true, aliases: true, shows: true, tier: true },
  });
  const bySlug = new Map<string, typeof rows[number]>();
  const exact = new Map<string, string[]>(); // norm name/alias part → slugs
  for (const r of rows) {
    bySlug.set(r.slug, r);
    const names = [r.name, ...safeArr(r.aliases)];
    for (const n of names) {
      for (const part of n.split('/').map(norm).filter(Boolean)) {
        const arr = exact.get(part) || [];
        if (!arr.includes(r.slug)) arr.push(r.slug);
        exact.set(part, arr);
      }
    }
  }

  const showOf = (r: typeof rows[number]) => {
    try { const s = JSON.parse(r.shows || '[]'); return s.map((x: any) => x.show); } catch { return []; }
  };

  function match(title: string): { slug: string | null; reason: string } {
    const key = norm(title);
    if (!key) return { slug: null, reason: 'empty' };
    let cands = exact.get(key) || [];
    let how = 'exact';
    if (cands.length === 0) {
      // token-coverage: every token of the wiki title must appear in the
      // candidate name's token set (substring containment is too loose:
      // 'animatronic clown' would match 'matron')
      const kt = key.split(' ');
      if (kt.length >= 2) {
        const scored: string[] = [];
        for (const [k, slugs] of exact) {
          const ct = k.split(' ');
          if (ct.length < kt.length) continue;
          if (kt.every((t) => ct.includes(t))) scored.push(...slugs);
        }
        cands = [...new Set(scored)];
        how = 'token-coverage';
      }
    }
    if (cands.length === 0) return { slug: null, reason: 'no-match' };
    const btas = cands.filter((s) => showOf(bySlug.get(s)!).includes('btas'));
    if (cands.length === 1) return { slug: cands[0], reason: how };
    if (btas.length === 1) return { slug: btas[0], reason: `btas-show(${how})` };
    if (btas.length === 0) {
      // all candidates are same-name rows from OTHER shows — the wiki page
      // is a BTAS one-off the vault lacks → create a new BTAS row
      return { slug: null, reason: 'no-match' };
    }
    return { slug: null, reason: `ambiguous: ${cands.join(',')}` };
  }

  // ── 3+4. enrich matched, create new ──
  const report: any = { matched: [], created: [], skipped: [], ambiguous: [], dryRun: !APPLY };
  let updates = 0, creates = 0;

  const existingSlugs = new Set(rows.map((r) => r.slug));
  const usedNewSlugs = new Set<string>();

  for (const c of chars) {
    const cats = (c.meta?.categories || []).map((x: string) => String(x).replace(/^Category:/, ''));
    const primary = c.primaryImage?.url || null;
    const imgs = (c.images || []).map((i: any) => i.url).filter(Boolean).slice(0, MAX_IMAGES);
    const bio = (c.content || '').slice(0, BIO_CAP);
    const apps = appearances.get(c.title) || [];
    const sourcePage = {
      source: 'btas-wiki',
      site: 'batmantheanimatedseries.fandom.com',
      title: c.title,
      bio,
      primaryImage: primary,
      images: imgs,
      categories: cats,
      contentStatus: c.contentStatus || null,
      fetchedAt: new Date().toISOString(),
    };

    const m = match(c.title);
    if (m.slug) {
      report.matched.push({ title: c.title, slug: m.slug, reason: m.reason, appearances: apps.length });
      if (APPLY) {
        // merge: wikiData = { sources: [...], appearances: [merged] } — a row
        // can be covered by both the BTAS page and its (TNBA) counterpart
        const row = await prisma.character.findUnique({ where: { slug: m.slug }, select: { wikiData: true } });
        let merged: any = { sources: [], appearances: [] };
        if (row?.wikiData) {
          try {
            const prev = JSON.parse(row.wikiData);
            merged.sources = Array.isArray(prev.sources) ? prev.sources : (prev.source ? [prev] : []);
            merged.appearances = Array.isArray(prev.appearances) ? prev.appearances : [];
          } catch {}
        }
        if (!merged.sources.some((s: any) => s.url === c.sourceUrl)) merged.sources.push({ ...sourcePage, url: c.sourceUrl });
        const seenEps = new Set(merged.appearances.map((a: any) => a.ep));
        for (const a of apps) if (!seenEps.has(a.ep)) merged.appearances.push(a);
        await prisma.character.update({
          where: { slug: m.slug },
          data: { wikiUrl: c.sourceUrl, wikiData: JSON.stringify(merged) },
        });
      }
      updates++;
      continue;
    }
    if (m.reason.startsWith('ambiguous')) {
      report.ambiguous.push({ title: c.title, reason: m.reason });
      continue;
    }
    // new character
    let base = c.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'wiki-char';
    let slug = base;
    let n = 2;
    while (existingSlugs.has(slug) || usedNewSlugs.has(slug)) slug = `${base}-${n++}`;
    usedNewSlugs.add(slug);

    const align = cats.some((x) => /villain/i.test(x)) ? 'villain'
      : cats.some((x) => /good/i.test(x)) ? 'hero'
      : cats.some((x) => /neutral/i.test(x)) ? 'neutral' : 'unknown';

    // backstory = article lead (skip infobox table area): first ~900 chars after the first blank-line paragraph split
    const leadText = (c.content || '').split('\n\n').slice(1).join('\n\n').slice(0, BACKSTORY_CAP).trim();

    const showJson = JSON.stringify([{ show: 'btas', showName: 'Batman: The Animated Series', section: 'wiki', vas: [], otherVaCount: 0 }]);
    report.created.push({ title: c.title, slug, alignment: align, hasCast: apps.length > 0, prose: (c.content || '').length > 200 });
    if (APPLY) {
      await prisma.character.create({
        data: {
          slug,
          name: c.title,
          aliases: '[]',
          franchise: 'DC',
          tier: 'guest',
          alignment: align,
          backstory: leadText || null,
          shows: showJson,
          showCount: 1,
          searchText: `${c.title} batman the animated series`.toLowerCase(),
          wikiUrl: c.sourceUrl,
          wikiData: JSON.stringify({ sources: [{ ...sourcePage, url: c.sourceUrl }], appearances: apps }),
        },
      });
    }
    creates++;
  }

  report.summary = {
    sourceChars: chars.length,
    matched: updates,
    created: creates,
    ambiguous: report.ambiguous.length,
    apply: APPLY,
  };
  writeFileSync(REPORT, JSON.stringify(report, null, 1));
  console.log(`[btas-wiki] ${APPLY ? 'APPLIED' : 'DRY-RUN'}: matched=${updates} created=${creates} ambiguous=${report.ambiguous.length}`);
  console.log(`[btas-wiki] report → ${REPORT}`);
  const amb = report.ambiguous.slice(0, 12);
  if (amb.length) console.log('[btas-wiki] ambiguous sample:', JSON.stringify(amb));
}

function safeArr(v: string | null | undefined): string[] {
  try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []; } catch { return []; }
}

main().catch((e) => { console.error('[btas-wiki] FATAL', e?.message || e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
