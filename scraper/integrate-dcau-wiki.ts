/**
 * integrate-dcau-wiki.ts — integrate dcau.fandom.com crawls INTO THE MANIFEST
 * PIPELINE (same architecture as wiki-to-manifest.ts, generalized per source).
 *
 * sync.ts rebuilds the whole Character table from
 * scraper/data/characters-merged.json + artifact files on every run — direct
 * DB writes get wiped. So dcau wiki data enters as:
 *   1. matched manifest rows → scraper/data/wiki-data.json (slug → {sources,
 *      appearances}) — the dcau source page is APPENDED to existing sources
 *      (dedupe by url) so multi-show characters accumulate one entry per wiki.
 *      The vault show key ('tnba' | 'beyond' | 'stas' | movie keys) is appended
 *      to the matched entry's appearances when missing (multi-source merge,
 *      never a duplicate row).
 *   2. unmatched wiki pages → APPENDED to characters-merged.json (guest tier,
 *      <showKey> appearance entry) + backstories.json entries (lead text) +
 *      wiki-data.json entries.
 *
 * Idempotent by construction: source-page appends dedupe on url, show appends
 * dedupe on show key, created entries match by name on a re-run (so they are
 * treated as matched and only their url/show dedupe runs). Re-running --apply
 * for a source is safe.
 *
 * Matching: exact normalized name/alias parts → token-coverage for 2+-token
 * titles → show-aware preference (rows already carrying <showKey>) →
 * canonical-part > alias-part scoring → single winner required, otherwise the
 * title is reported ambiguous and SKIPPED (never guessed).
 *
 * Usage: bun scraper/integrate-dcau-wiki.ts <sourceKey>            (dry-run)
 *        bun scraper/integrate-dcau-wiki.ts <sourceKey> --apply    (write artifacts)
 *        bun scraper/integrate-dcau-wiki.ts status                 (per-source crawl state)
 */
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'fs';
import path from 'path';

const ROOT = '/home/z/my-project';
const DATA = path.join(ROOT, 'scraper', 'data');
const CRAWL_DIR = path.join(DATA, 'wiki-crawls');
const MERGED = path.join(DATA, 'characters-merged.json');
const BACKSTORIES = path.join(DATA, 'backstories.json');
const WIKI_DATA_OUT = path.join(DATA, 'wiki-data.json');

interface SourceDef { key: string; showKey: string; showName: string; }
const SOURCES: SourceDef[] = [
  { key: 'tnba',               showKey: 'tnba',            showName: 'The New Batman Adventures' },
  { key: 'batman-beyond',      showKey: 'beyond',          showName: 'Batman Beyond' },
  { key: 'superman-tas',       showKey: 'stas',            showName: 'Superman: The Animated Series' },
  { key: 'movie-phantasm',     showKey: 'movie-phantasm',  showName: 'Batman: Mask of the Phantasm' },
  { key: 'movie-subzero',      showKey: 'movie-subzero',   showName: 'Batman & Mr. Freeze: SubZero' },
  { key: 'movie-return-joker', showKey: 'movie-return-joker', showName: 'Batman Beyond: Return of the Joker' },
  { key: 'movie-batwoman',     showKey: 'movie-batwoman',  showName: 'Batman: Mystery of the Batwoman' },
];

const APPLY = process.argv.includes('--apply');
const ARG = (process.argv[2] ?? '').trim();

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
    .replace(/\bmr\b/g, 'mister')
    .replace(/\bthe\s+/g, '');

// sync.ts's exact slug algorithm (slugify + dedup in manifest order)
const slugCount = new Map<string, number>();
const slugify = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';
const slugOf = (canonicalName: string): string => {
  const base = slugify(canonicalName);
  const n = slugCount.get(base) || 0;
  slugCount.set(base, n + 1);
  return n === 0 ? base : `${base}-${n + 1}`;
};

interface CrawlRec { title: string; url: string; categories: string[]; text: string; primaryImage: string | null; images: string[]; sourceUrl: string; }

function loadJson(file: string): any | null {
  try { return JSON.parse(readFileSync(file, 'utf-8')); } catch { return null; }
}

/** First substantial prose paragraph(s) of a wiki article text. */
function leadFromText(text: string): string {
  const blocks = (text || '').split('\n\n').map((b) => b.trim()).filter(Boolean);
  const junk = /^(personal information|historical|background|appearance|abilities|equipment|category:|real name|aliases|base of operations|affiliation|alignment|status|identity|first appearance|voiced by|voice actor)/i;
  const prose: string[] = [];
  for (const b of blocks) {
    if (b.length < 140) continue;
    if (junk.test(b) && !/[a-z]\.\s[A-Z]/.test(b.slice(0, 200))) continue;
    if (!/[.!?]/.test(b.slice(0, 400))) continue;
    prose.push(b);
    if (prose.join('\n\n').length >= BACKSTORY_CAP) break;
  }
  const lead = prose.join('\n\n').slice(0, BACKSTORY_CAP).trim();
  if (lead) return lead;
  // fallback: first 900 chars of body text minus leading infobox-ish short lines
  const fb = blocks.filter((b) => b.length >= 60).join('\n\n').slice(0, BACKSTORY_CAP).trim();
  return fb || null;
}

async function main() {
  if (ARG === 'status') {
    for (const s of SOURCES) {
      const out = loadJson(path.join(CRAWL_DIR, `${s.key}.json`));
      const chars = Array.isArray(out?.characters) ? out.characters.length : 0;
      console.log(`${s.key.padEnd(18)} crawlStatus=${String(out?.status ?? '-').padEnd(9)} pages=${String(chars).padEnd(4)} applied=${existsSync(path.join(DATA, `dcau-wiki-integration-${s.key}.json`)) ? '?check-report' : 'no'}`);
    }
    return;
  }
  const src = SOURCES.find((s) => s.key === ARG);
  if (!src) {
    console.error('usage: bun scraper/integrate-dcau-wiki.ts <key>|status [--apply]\nkeys: ' + SOURCES.map((s) => s.key).join(', '));
    process.exit(1);
  }

  const crawl = loadJson(path.join(CRAWL_DIR, `${src.key}.json`)) as { sourceKey?: string; characters?: CrawlRec[]; status?: string } | null;
  const recs = (crawl?.characters ?? []).filter((c) => c && typeof c.title === 'string' && c.title);
  console.log(`[dcau-wiki ${src.key}] crawl file: ${crawl ? `status=${crawl.status} pages=${recs.length}` : 'MISSING'}`);
  if (!recs.length) {
    console.log(`[dcau-wiki ${src.key}] nothing to integrate (crawl missing/empty) — run scraper/dcau-crawl.ts ${src.key} first`);
    process.exit(2);
  }

  const merged: any[] = JSON.parse(readFileSync(MERGED, 'utf-8'));
  const backstories: Record<string, any> = JSON.parse(readFileSync(BACKSTORIES, 'utf-8'));
  const wikiData: Record<string, any> = existsSync(WIKI_DATA_OUT) ? JSON.parse(readFileSync(WIKI_DATA_OUT, 'utf-8')) : {};

  // ── slugs for the CURRENT manifest (must match sync exactly) ──
  const entrySlug: string[] = merged.map((c) => {
    const name = ((c.canonicalName || '') as string).split(' / ')[0].trim();
    if (!name) return '';
    return slugOf(c.canonicalName || '');
  });
  if (!entrySlug.includes('batman-bruce-wayne')) {
    console.log('[dcau-wiki] WARNING: expected slug missing — slug algorithm mismatch! aborting');
    process.exit(1);
  }
  const slugSet = new Set(entrySlug.filter(Boolean));
  const slugToIdx = new Map<string, number>();
  entrySlug.forEach((s, i) => { if (s && !slugToIdx.has(s)) slugToIdx.set(s, i); });

  // ── match index over manifest entries ──
  interface Cand { idx: number; canonical: boolean; show: boolean; }
  const exact = new Map<string, Cand[]>(); // norm name part → candidates
  merged.forEach((c, i) => {
    const names = [c.canonicalName || '', ...(Array.isArray(c.aliases) ? c.aliases : [])];
    names.forEach((n, ni) => {
      for (const part of String(n).split('/').map(norm).filter(Boolean)) {
        const arr = exact.get(part) || [];
        if (!arr.some((x) => x.idx === i)) arr.push({ idx: i, canonical: ni === 0, show: false });
        exact.set(part, arr);
      }
    });
  });
  const hasShow = (i: number) => (merged[i].appearances || []).some((a: any) => a.show === src.showKey);

  function match(title: string): { slug: string | null; reason: string } {
    const key = norm(title);
    if (!key) return { slug: null, reason: 'empty' };
    let cands = exact.get(key) || [];
    let how = 'exact';
    if (cands.length === 0 && key.split(' ').length >= 2) {
      const kt = key.split(' ');
      const scored: Cand[] = [];
      for (const [k, cs] of exact) {
        const ct = k.split(' ');
        if (ct.length < kt.length) continue;
        if (kt.every((t) => ct.includes(t))) scored.push(...cs);
      }
      cands = [...new Map(scored.map((c) => [c.idx, c])).values()];
      how = 'token-coverage';
    }
    if (cands.length === 0) return { slug: null, reason: 'no-match' };
    for (const c of cands) c.show = hasShow(c.idx);
    if (cands.length === 1) return { slug: entrySlug[cands[0].idx], reason: how };
    // strongest identity signal first: exactly one candidate carries the wiki
    // title as a CANONICAL name part (a unified-wiki page titled like a row's
    // canonical name IS that character)
    const canonicals = cands.filter((c) => c.canonical);
    if (canonicals.length === 1) return { slug: entrySlug[canonicals[0].idx], reason: `canonical(${how})` };
    // then show-aware preference: rows already carrying this show key
    const showHolders = cands.filter((c) => c.show);
    if (showHolders.length === 1) return { slug: entrySlug[showHolders[0].idx], reason: `show-pref(${how})` };
    if (showHolders.length === 0 && canonicals.length === 0) {
      // candidates hold this name only via ALIASES from OTHER shows — the wiki
      // page is a one-off this vault lacks → create a new row
      return { slug: null, reason: 'no-match' };
    }
    return { slug: null, reason: `ambiguous: ${[...new Set(cands.map((c) => entrySlug[c.idx]))].join(',')}` };
  }

  // ── build artifacts (in-memory; written only on --apply) ──
  const wikiDataNew: Record<string, any> = {};
  const newBackstories: Record<string, any> = {};
  const newManifest: any[] = [];
  const mergedShows: { slug: string; showKey: string }[] = [];
  const report: any = { source: src.key, showKey: src.showKey, showName: src.showName, matched: [], created: [], ambiguous: [], noMatch: [], dryRun: !APPLY };
  let matchedCount = 0, createdCount = 0, ambiguousCount = 0, noMatchCount = 0;

  const sourcePageOf = (c: CrawlRec) => ({
    source: `dcau-wiki:${src.key}`,
    site: 'dcau.fandom.com',
    title: c.title,
    url: c.url || c.sourceUrl,
    bio: (c.text || '').slice(0, BIO_CAP),
    primaryImage: c.primaryImage || null,
    images: (c.images || []).filter(Boolean).slice(0, MAX_IMAGES),
    categories: (c.categories || []).map((x) => String(x).replace(/^Category:/, '')),
    fetchedAt: new Date().toISOString(),
  });

  for (const c of recs) {
    const sp = sourcePageOf(c);
    const m = match(c.title);
    if (m.slug) {
      matchedCount++;
      // wiki-data: append source page (dedupe by url) + record appearance merge
      const wd = wikiData[m.slug] ?? wikiDataNew[m.slug] ?? { sources: [], appearances: [] };
      const slot = wikiDataNew[m.slug] ?? wd;
      if (!slot.sources.some((s: any) => s.url === sp.url)) slot.sources.push(sp);
      if (!wikiDataNew[m.slug]) wikiDataNew[m.slug] = slot;
      const idx = slugToIdx.get(m.slug)!;
      const entry = merged[idx];
      const already = (entry.appearances || []).some((a: any) => a.show === src.showKey);
      if (!already) mergedShows.push({ slug: m.slug, showKey: src.showKey });
      report.matched.push({ title: c.title, slug: m.slug, reason: m.reason, showAppended: !already });
      continue;
    }
    if (m.reason.startsWith('ambiguous')) {
      ambiguousCount++;
      report.ambiguous.push({ title: c.title, reason: m.reason });
      continue;
    }
    if (m.reason !== 'no-match' && m.reason !== 'canonical') {
      noMatchCount++;
      report.noMatch.push({ title: c.title, reason: m.reason });
      continue;
    }
    // ── new manifest entry ──
    const cats = (c.categories || []).map((x) => String(x).replace(/^Category:/, ''));
    const alignment = cats.some((x) => /villain/i.test(x)) ? 'villain'
      : cats.some((x) => /good|hero/i.test(x)) ? 'hero'
      : cats.some((x) => /neutral/i.test(x)) ? 'neutral' : 'unknown';
    const roleType = cats.some((x) => /hench/i.test(x)) ? 'Henchman'
      : /villain/i.test(alignment) ? 'Villain'
      : /hero/i.test(alignment) ? 'Hero' : null;
    const lead = leadFromText(c.text || '');

    let canonicalName = c.title;
    let base = slugify(canonicalName);
    let n = slugCount.get(base) || 0;
    let slug = n === 0 ? base : `${base}-${n + 1}`;
    let guard = 0;
    while (slugSet.has(slug) && guard++ < 12) {
      canonicalName = guard === 1 ? `${c.title} (${src.showName})` : `${c.title} (${src.showName} ${guard + 1})`;
      base = slugify(canonicalName);
      n = slugCount.get(base) || 0;
      slug = n === 0 ? base : `${base}-${n + 1}`;
    }
    slugCount.set(base, n + 1);

    const entry = {
      canonicalName,
      aliases: [c.title],
      civilians: [],
      codenames: [],
      appearances: [{ show: src.showKey, showName: src.showName, section: 'wiki', vas: [], otherVaCount: 0 }],
      variants: [],
      franchise: 'DC',
      tier: 'guest',
      fromFranchise: ['wiki'],
      incarnations: 1,
      fromWiki: true,
    };
    newManifest.push(entry);
    slugSet.add(slug);
    newBackstories[slug] = {
      backstory: lead,
      alignment,
      roleType,
      personality: null,
      powers: [],
      proDescription: null,
      storyHooks: [],
      curated: false,
    };
    wikiDataNew[slug] = { sources: [sp], appearances: [] };
    createdCount++;
    report.created.push({ title: c.title, slug, alignment, hasBackstory: !!lead, prose: (c.text || '').length > 200 });
  }

  // ── wiki-data merge for MATCHED existing slugs (btas entries win nothing; dcau appends) ──
  const wikiDataOut: Record<string, any> = {};
  for (const [k, v] of Object.entries(wikiData)) wikiDataOut[k] = v;
  for (const [k, v] of Object.entries(wikiDataNew)) {
    const prev = wikiDataOut[k];
    if (!prev) { wikiDataOut[k] = v; continue; }
    // merge: append dcau sources (dedupe by url), keep existing appearances
    const prevSources: any[] = Array.isArray(prev.sources) ? prev.sources : [];
    for (const s of v.sources) if (!prevSources.some((x) => x.url === s.url)) prevSources.push(s);
    wikiDataOut[k] = { sources: prevSources, appearances: Array.isArray(prev.appearances) ? prev.appearances : (v.appearances || []) };
  }

  // ── audit guards before any write ──
  const allSlugs = [...entrySlug.filter(Boolean), ...newManifest.map((e) => slugify(e.canonicalName))];
  const seenSlugs = new Set<string>();
  const dups: string[] = [];
  for (const s of allSlugs) { if (seenSlugs.has(s)) dups.push(s); seenSlugs.add(s); }
  // recompute real final slugs (renames may differ from raw slugify) — use the same walk as creates
  const finalSlugs = new Set(entrySlug.filter(Boolean));
  let renameCollisions = 0;
  for (const e of newManifest) if (finalSlugs.has(slugify(e.canonicalName))) renameCollisions++;
  console.log(`[dcau-wiki ${src.key}] matched=${matchedCount} created=${createdCount} ambiguous=${ambiguousCount} noMatch=${noMatchCount} showMerges=${mergedShows.length} slugCollisionsAfterRename=${renameCollisions}`);

  report.summary = {
    sourcePages: recs.length,
    matched: matchedCount,
    created: createdCount,
    ambiguous: ambiguousCount,
    noMatch: noMatchCount,
    showAppends: mergedShows.length,
    apply: APPLY,
  };

  if (dups.length || renameCollisions) {
    console.log(`[dcau-wiki ${src.key}] FATAL: duplicate slugs would result: ${[...new Set([...dups])].slice(0, 10).join(', ')} — aborting, nothing written`);
    process.exit(1);
  }

  if (!APPLY) {
    const out = path.join(DATA, `dcau-wiki-integration-${src.key}.json`);
    writeFileSync(out, JSON.stringify(report, null, 1));
    console.log(`[dcau-wiki ${src.key}] DRY-RUN report → ${out}`);
    return;
  }

  // ── apply: backup + write artifacts ──
  copyFileSync(MERGED, MERGED + '.bak-pre-' + src.key);
  const showKeyIdx = new Map<string, number>();
  entrySlug.forEach((s, i) => { if (!showKeyIdx.has(s)) showKeyIdx.set(s, i); });
  for (const { slug, showKey } of mergedShows) {
    const idx = showKeyIdx.get(slug);
    if (idx == null) continue;
    const entry = merged[idx];
    entry.appearances = [...(entry.appearances || []), { show: showKey, showName: src.showName, section: 'wiki', vas: [], otherVaCount: 0 }];
    // keep vault show ordering stable for the UI (btas < stas < tnba < beyond < movies last)
    const ORDER: Record<string, number> = { btas: 1, stas: 2, spiderman: 3, tnba: 4, beyond: 5, jl: 6, batman2004: 7, jlu: 8 };
    entry.appearances.sort((a: any, b: any) => (ORDER[a.show] ?? 99) - (ORDER[b.show] ?? 99));
  }
  writeFileSync(MERGED, JSON.stringify([...merged, ...newManifest], null, 1));
  copyFileSync(BACKSTORIES, BACKSTORIES + '.bak-pre-' + src.key);
  writeFileSync(BACKSTORIES, JSON.stringify({ ...backstories, ...newBackstories }, null, 1));
  copyFileSync(WIKI_DATA_OUT, WIKI_DATA_OUT + '.bak-pre-' + src.key);
  writeFileSync(WIKI_DATA_OUT, JSON.stringify(wikiDataOut, null, 1));
  const out = path.join(DATA, `dcau-wiki-integration-${src.key}.json`);
  writeFileSync(out, JSON.stringify(report, null, 1));
  console.log(`[dcau-wiki ${src.key}] APPLIED: merged.json ${merged.length} → ${merged.length + newManifest.length}; showAppends=${mergedShows.length}; wiki-data ${Object.keys(wikiDataOut).length} slugs`);
  console.log(`[dcau-wiki ${src.key}] NEXT: POST /api/admin/pipeline {"job":"sync"} then start wiki-char-images.ts`);
}

main();
