/**
 * merge-connections.ts — merge crawled connections into wiki-data.json.
 *
 * Sources:
 *   - scraper/data/wiki-crawls/btas-connections.json  (BTAS pages, keyed by
 *     wiki title) — connections are appended to the matching btas-wiki source
 *     page entry per slug (matched via source-page `title`).
 *   - scraper/data/wiki-crawls/{tnba,batman-beyond,...}.json (dcau-crawl2
 *     records already carry `connections` inside their source pages when the
 *     integrator ran AFTER this field existed; this script also back-fills
 *     them by title for any target key given).
 *
 * Behavior (idempotent):
 *   1. load wiki-data.json (slug → { sources, appearances })
 *   2. for every crawled page, resolve the slug:
 *        a. via a source page whose title matches (btas path), else
 *        b. via the DB name index (norm-name → slug) for dcau titles
 *   3. write slug-level `connections`: [{ title, slug?, href, context }]
 *      (dedup by title, cap 40), and stamp `connections` onto the matching
 *      source page entry.
 *   4. write wiki-data.json atomically (backup first).
 *
 * The pipeline sync then flows connections into Character.wikiData
 * (sync.ts includes them). No DB writes here — sync owns that.
 *
 * Usage: bun scraper/merge-connections.ts [--dry]
 */
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'fs';
import path from 'path';

const ROOT = '/home/z/my-project';
const WIKI_DATA = path.join(ROOT, 'scraper', 'data', 'wiki-data.json');
const BTAS_CONN = path.join(ROOT, 'scraper', 'data', 'wiki-crawls', 'btas-connections.json');
const CRAWL_DIR = path.join(ROOT, 'scraper', 'data', 'wiki-crawls');

const DRY = process.argv.includes('--dry');
const norm = (s: string): string =>
  (s || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\bmr\b/g, 'mister')
    .replace(/\bthe\s+/g, '');

function saveJsonAtomic(file: string, data: any) {
  const tmp = `${file}.tmp${process.pid}`;
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, file);
}

function main() {
  if (!existsSync(WIKI_DATA)) { console.error('wiki-data.json missing'); process.exit(1); }
  const wikiData: Record<string, any> = JSON.parse(readFileSync(WIKI_DATA, 'utf-8'));

  // ---- index 1: source-page title → slug (existing wiki-data) ----
  const titleToSlug = new Map<string, string>();
  for (const [slug, wd] of Object.entries(wikiData)) {
    for (const sp of wd.sources || []) {
      if (sp.title && !titleToSlug.has(sp.title)) titleToSlug.set(sp.title, slug);
    }
  }

  // ---- index 2: slug → set (for resolving connection targets to slugs) ----
  const slugSet = new Set(Object.keys(wikiData));

  // DB manifest name index for dcau titles not yet in wiki-data (characters
  // created by the integrator DO end up in wiki-data, but their connection
  // targets may be vault rows without wiki pages)
  const mergedPath = path.join(ROOT, 'scraper', 'data', 'characters-merged.json');
  const nameToSlug = new Map<string, string>();
  if (existsSync(mergedPath)) {
    const merged: any[] = JSON.parse(readFileSync(mergedPath, 'utf-8'));
    const slugCount = new Map<string, number>();
    const slugify = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';
    for (const c of merged) {
      const name = (c.canonicalName || '').split(' / ')[0].trim();
      if (!name) continue;
      const base = slugify(c.canonicalName);
      const n = slugCount.get(base) || 0;
      slugCount.set(base, n + 1);
      const slug = n === 0 ? base : `${base}-${n + 1}`;
      for (const nm of [c.canonicalName, ...(c.aliases || [])]) {
        for (const part of String(nm).split('/').map(norm).filter(Boolean)) {
          if (!nameToSlug.has(part)) nameToSlug.set(part, slug);
        }
      }
    }
  }

  const resolveSlug = (title: string): string | null =>
    titleToSlug.get(title) ?? nameToSlug.get(norm(title)) ?? null;

  let pagesMerged = 0;
  let connTotal = 0;
  let resolvedTargets = 0;

  const mergePage = (title: string, connections: { title: string; href: string; context: string }[], origin: string) => {
    const slug = titleToSlug.get(title);
    if (!slug) return;
    const wd = wikiData[slug];
    if (!wd) return;
    const sp = (wd.sources || []).find((s: any) => s.title === title);
    if (!sp) return;

    const built = (connections || [])
      .map((c) => {
        const target = resolveSlug(c.title);
        if (target) resolvedTargets++;
        return { title: c.title, slug: target || undefined, href: c.href, context: (c.context || '').slice(0, 160) };
      })
      .filter((c) => c.slug !== slug); // no self-loops
    const seen = new Set<string>();
    const deduped = built.filter((c) => (seen.has(c.title) ? false : (seen.add(c.title), true))).slice(0, 40);

    if (deduped.length) {
      sp.connections = deduped;
      connTotal += deduped.length;
      // slug-level union (sync.ts reads wd.connections for Character.wikiData)
      const prev = new Map<string, any>((wd.connections || []).map((c: any) => [c.title, c]));
      for (const c of deduped) if (!prev.has(c.title)) prev.set(c.title, c);
      wd.connections = [...prev.values()].slice(0, 40);
    }
    pagesMerged++;
    void origin;
  };

  // ---- BTAS ----
  if (existsSync(BTAS_CONN)) {
    const btas = JSON.parse(readFileSync(BTAS_CONN, 'utf-8'));
    for (const [title, page] of Object.entries(btas.pages || {})) {
      mergePage(title, (page as any).connections || [], 'btas');
    }
  }

  // ---- dcau targets (crawl2 outputs — connections live on the crawl records;
  //      match them to source pages by title) ----
  const DCAU_KEYS = ['tnba', 'batman-beyond', 'superman-tas', 'movie-phantasm', 'movie-subzero', 'movie-return-joker', 'movie-batwoman'];
  for (const key of DCAU_KEYS) {
    const p = path.join(CRAWL_DIR, `${key}.json`);
    if (!existsSync(p)) continue;
    const crawl = JSON.parse(readFileSync(p, 'utf-8'));
    for (const rec of crawl.characters || []) {
      mergePage(rec.title, rec.connections || [], key);
    }
  }

  // ---- mined connections (offline mention-mining; scraper/mine-connections.ts).
  //      Slug-level, covers characters without wiki-data source pages (the
  //      whole DCAU side). Creates wiki-data entries so sync flows them into
  //      Character.wikiData even when no source pages exist. Idempotent union.
  const MINED = path.join(CRAWL_DIR, 'mined-connections.json');
  if (existsSync(MINED)) {
    const mined = JSON.parse(readFileSync(MINED, 'utf-8'));
    let minedPages = 0;
    for (const [slug, conns] of Object.entries<any>(mined.pages || {})) {
      if (!Array.isArray(conns) || !conns.length) continue;
      if (!wikiData[slug]) wikiData[slug] = { sources: [], appearances: [] };
      const wd = wikiData[slug];
      const prev = new Map<string, any>((wd.connections || []).map((c: any) => [c.title, c]));
      for (const c of conns) {
        if (c.title && !prev.has(c.title)) { prev.set(c.title, c); connTotal++; if (c.slug) resolvedTargets++; }
      }
      wd.connections = [...prev.values()].slice(0, 40);
      minedPages++;
    }
    console.log(`merge-connections: mined slugs=${minedPages} (offline reconstruction)`);
  }

  console.log(`merge-connections: pages=${pagesMerged} connections=${connTotal} resolvedTargets=${resolvedTargets} slugsInWikiData=${slugSet.size}${DRY ? ' (DRY)' : ''}`);
  if (DRY) return;
  copyFileSync(WIKI_DATA, WIKI_DATA + '.bak-pre-conn');
  saveJsonAtomic(WIKI_DATA, wikiData);
  console.log('wiki-data.json updated (backup: .bak-pre-conn). NEXT: POST /api/admin/pipeline {"job":"sync"}');
}

main();
