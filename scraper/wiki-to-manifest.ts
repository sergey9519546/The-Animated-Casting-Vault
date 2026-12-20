/**
 * wiki-to-manifest.ts — integrate wiki crawls INTO THE MANIFEST PIPELINE.
 *
 * sync.ts (src/lib/pipeline/sync.ts) rebuilds the whole Character table from
 * scraper/data/characters-merged.json + artifact files on every run — direct
 * DB writes get wiped. So wiki data must enter as:
 *   1. matched vault rows  → scraper/data/wiki-data.json  (slug → {sources, appearances})
 *   2. unmatched wiki pages → APPENDED to characters-merged.json (guest tier,
 *      btas appearance entry) + backstories.json entries (lead-based) so the
 *      backstory worker has nothing pending, + wiki-data.json entries.
 *
 * Slug keys are computed with sync.ts's exact algorithm (slugify + dedup in
 * manifest order) so artifact lookups line up.
 *
 * Run: bun scraper/wiki-to-manifest.ts            (dry-run)
 *      bun scraper/wiki-to-manifest.ts --apply    (write artifacts)
 */
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'fs';
import path from 'path';

const ROOT = '/home/z/my-project';
const DATA = path.join(ROOT, 'scraper', 'data');
const MERGED = path.join(DATA, 'characters-merged.json');
const BACKSTORIES = path.join(DATA, 'backstories.json');
const WIKI_DATA_OUT = path.join(DATA, 'wiki-data.json');
const SRC = path.join(ROOT, 'upload', 'batman_animated_series_scrape (1).json');
const REPORT = path.join(DATA, 'btas-wiki-integration.json');
const APPLY = process.argv.includes('--apply');

const BIO_CAP = 14000;
const BACKSTORY_CAP = 900;
const MAX_IMAGES = 12;
const MAX_APP_ENTRIES = 60;

const norm = (s: string): string =>
  (s || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\bmr\b/g, 'mister')
    .replace(/\bthe\s+/g, '');

// sync.ts's exact slug algorithm
const slugCount = new Map<string, number>();
const slugify = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';
const slugOf = (canonicalName: string): string => {
  const base = slugify(canonicalName);
  const n = slugCount.get(base) || 0;
  slugCount.set(base, n + 1);
  return n === 0 ? base : `${base}-${n + 1}`;
};

interface Rec { kind: string; title: string; content: string; images: any[]; sourceUrl: string; meta: any; primaryImage: any; contentStatus: string; }

function parseCast(content: string): { actor: string; role: string }[] {
  const idx = content.indexOf('Cast\n');
  if (idx < 0) return [];
  let end = content.indexOf('This article uses material', idx);
  const ext = content.indexOf('External Links', idx);
  if (ext > idx && (end < 0 || ext < end)) end = ext;
  if (end < 0) end = Math.min(idx + 4000, content.length);
  const lines = content.slice(idx, end).split('\n').map((l) => l.trim()).filter(Boolean);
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
    if (/^(additional voices|unidentified|uncredited)/i.test(role)) continue;
    out.push({ actor, role });
  }
  return out;
}

function main() {
  const merged: any[] = JSON.parse(readFileSync(MERGED, 'utf-8'));
  const backstories: Record<string, any> = JSON.parse(readFileSync(BACKSTORIES, 'utf-8'));
  const src = JSON.parse(readFileSync(SRC, 'utf-8'));
  const chars: Rec[] = src.characters || [];
  const episodes: Rec[] = src.episodes || [];
  console.log(`[w2m] merged=${merged.length} sourceChars=${chars.length} episodes=${episodes.length}`);

  // ── slugs for the CURRENT manifest (must match sync exactly) ──
  // sync.ts skips entries whose canonicalName first part is empty BEFORE
  // counting the dedup counter — replicate that or numbering diverges.
  const entrySlug: string[] = merged.map((c) => {
    const name = ((c.canonicalName || '') as string).split(' / ')[0].trim();
    if (!name) return '';
    return slugOf(c.canonicalName || '');
  });
  const slugSet = new Set(entrySlug.filter(Boolean));
  if (entrySlug.includes('batman-bruce-wayne') && entrySlug.includes('joker')) {
    console.log('[w2m] slug algorithm verified against manifest (batman-bruce-wayne, joker present)');
  } else {
    console.log('[w2m] WARNING: expected slugs missing — algorithm mismatch! aborting');
    process.exit(1);
  }

  // ── appearances per wiki title (BTAS page preferred over (TNBA)) ──
  const titleIndex = new Map<string, string>();
  for (const c of chars) {
    const k = norm(c.title);
    if (!k) continue;
    const prev = titleIndex.get(k);
    if (!prev || (!/\(TNBA\)/i.test(c.title) && /\(TNBA\)/i.test(prev))) titleIndex.set(k, c.title);
  }
  const appearances = new Map<string, { ep: string; roles: string[] }[]>();
  for (const ep of episodes) {
    const cast = parseCast(ep.content || '');
    const seen = new Map<string, string[]>();
    for (const { role } of cast) {
      for (const p of role.split('/').map(norm).filter(Boolean)) {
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
  console.log(`[w2m] ${appearances.size} wiki titles have episode appearances`);

  // ── match index over manifest entries ──
  const exact = new Map<string, number[]>(); // norm name part → merged indices
  merged.forEach((c, i) => {
    const names = [c.canonicalName || '', ...(Array.isArray(c.aliases) ? c.aliases : [])];
    for (const n of names) {
      for (const part of n.split('/').map(norm).filter(Boolean)) {
        const arr = exact.get(part) || [];
        if (!arr.includes(i)) arr.push(i);
        exact.set(part, arr);
      }
    }
  });
  const hasBtas = (i: number) => (merged[i].appearances || []).some((a: any) => a.show === 'btas');

  function match(title: string): { idx: number | null; reason: string } {
    const key = norm(title);
    if (!key) return { idx: null, reason: 'empty' };
    let cands = exact.get(key) || [];
    let how = 'exact';
    if (cands.length === 0 && key.split(' ').length >= 2) {
      const kt = key.split(' ');
      const scored: number[] = [];
      for (const [k, idxs] of exact) {
        const ct = k.split(' ');
        if (ct.length < kt.length) continue;
        if (kt.every((t) => ct.includes(t))) scored.push(...idxs);
      }
      cands = [...new Set(scored)];
      how = 'token-coverage';
    }
    if (cands.length === 0) return { idx: null, reason: 'no-match' };
    const btas = cands.filter(hasBtas);
    if (cands.length === 1) return { idx: cands[0], reason: how };
    if (btas.length === 1) return { idx: btas[0], reason: `btas-show(${how})` };
    if (btas.length === 0) return { idx: null, reason: 'no-match' };
    return { idx: null, reason: `ambiguous: ${cands.map((i) => entrySlug[i]).join(',')}` };
  }

  // ── build artifacts ──
  const wikiDataOut: Record<string, any> = {};
  const newBackstories: Record<string, any> = {};
  const newManifest: any[] = [];
  const report: any = { matched: [], created: [], ambiguous: [], dryRun: !APPLY };

  for (const c of chars) {
    const cats = (c.meta?.categories || []).map((x: string) => String(x).replace(/^Category:/, ''));
    const sourcePage = {
      source: 'btas-wiki',
      site: 'batmantheanimatedseries.fandom.com',
      title: c.title,
      url: c.sourceUrl,
      bio: (c.content || '').slice(0, BIO_CAP),
      primaryImage: c.primaryImage?.url || null,
      images: (c.images || []).map((i: any) => i.url).filter(Boolean).slice(0, MAX_IMAGES),
      categories: cats,
      contentStatus: c.contentStatus || null,
    };
    const apps = appearances.get(c.title) || [];

    const m = match(c.title);
    if (m.idx != null) {
      const slug = entrySlug[m.idx];
      const existing = wikiDataOut[slug];
      if (existing) {
        if (!existing.sources.some((s: any) => s.url === c.sourceUrl)) existing.sources.push(sourcePage);
      } else {
        wikiDataOut[slug] = { sources: [sourcePage], appearances: apps };
      }
      report.matched.push({ title: c.title, slug, reason: m.reason, apps: apps.length });
      continue;
    }
    if (m.reason.startsWith('ambiguous')) {
      report.ambiguous.push({ title: c.title, reason: m.reason });
      continue;
    }
    // ── new manifest entry ──
    const alignment = cats.some((x) => /villain/i.test(x)) ? 'villain'
      : cats.some((x) => /good/i.test(x)) ? 'hero'
      : cats.some((x) => /neutral/i.test(x)) ? 'neutral' : 'unknown';
    const roleType = cats.some((x) => /hench/i.test(x)) ? 'Henchman'
      : cats.some((x) => /villain/i.test(x)) ? 'Villain'
      : cats.some((x) => /good/i.test(x)) ? 'Hero' : null;
    const lead = (c.content || '').split('\n\n').slice(1).join('\n\n').slice(0, BACKSTORY_CAP).trim();

    // Slug assignment that mirrors sync over the FINAL list [...merged, ...new]:
    // base = slugify(full canonicalName); n = how many prior entries share the
    // base; slug = n===0 ? base : `${base}-${n+1}`. Cross-base collisions
    // (existing 'Mo (2)' holds slug 'mo-2' while a new 'Mo' would also get
    // 'mo-2') are resolved by suffixing the new entry's canonicalName.
    let canonicalName = c.title;
    let base = slugify(canonicalName);
    let n = slugCount.get(base) || 0;
    let slug = n === 0 ? base : `${base}-${n + 1}`;
    let guard = 0;
    while (slugSet.has(slug) && guard++ < 12) {
      canonicalName = guard === 1 ? `${c.title} (BTAS Wiki)` : `${c.title} (BTAS Wiki ${guard + 1})`;
      base = slugify(canonicalName);
      n = slugCount.get(base) || 0;
      slug = n === 0 ? base : `${base}-${n + 1}`;
    }
    slugCount.set(base, n + 1); // this entry consumes its number for its base

    const entry = {
      canonicalName,
      aliases: [c.title],
      civilians: [],
      codenames: [],
      appearances: [{ show: 'btas', showName: 'Batman: The Animated Series', section: 'wiki', vas: [], otherVaCount: 0 }],
      variants: [],
      franchise: 'DC',
      tier: 'guest',
      fromFranchise: ['wiki'],
      incarnations: 1,
      fromWiki: true,
    };
    newManifest.push(entry);
    newBackstories[slug] = {
      backstory: lead || null,
      alignment,
      roleType,
      personality: null,
      powers: [],
      proDescription: null,
      storyHooks: [],
      curated: false,
    };
    wikiDataOut[slug] = { sources: [sourcePage], appearances: apps };
    report.created.push({ title: c.title, slug, alignment, apps: apps.length });
  }

  console.log(`[w2m] matched=${report.matched.length} created=${report.created.length} ambiguous=${report.ambiguous.length}`);
  // duplicate-slug guard before any write
  const allSlugs = [...entrySlug.filter(Boolean), ...report.created.map((c: any) => c.slug)];
  const dups = allSlugs.filter((s, i) => allSlugs.indexOf(s) !== i);
  if (dups.length) {
    console.log(`[w2m] FATAL: duplicate slugs would be written: ${[...new Set(dups)].slice(0, 10).join(', ')}`);
    process.exit(1);
  }
  if (!APPLY) {
    writeFileSync(REPORT, JSON.stringify(report, null, 1));
    console.log(`[w2m] DRY-RUN report → ${REPORT}`);
    return;
  }

  // ── apply: backup + write artifacts ──
  copyFileSync(MERGED, MERGED + '.bak-pre-wiki');
  writeFileSync(MERGED, JSON.stringify([...merged, ...newManifest], null, 1));
  copyFileSync(BACKSTORIES, BACKSTORIES + '.bak-pre-wiki');
  writeFileSync(BACKSTORIES, JSON.stringify({ ...backstories, ...newBackstories }, null, 1));
  const prevWiki = existsSync(WIKI_DATA_OUT) ? JSON.parse(readFileSync(WIKI_DATA_OUT, 'utf-8')) : {};
  // merge with any previous wiki-data entries (other sources later) — btas wins on key clash
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(prevWiki)) if (!wikiDataOut[k]) out[k] = v;
  Object.assign(out, wikiDataOut);
  writeFileSync(WIKI_DATA_OUT, JSON.stringify(out, null, 1));
  writeFileSync(REPORT, JSON.stringify(report, null, 1));
  console.log(`[w2m] APPLIED: merged.json ${merged.length} → ${merged.length + newManifest.length}`);
  console.log(`[w2m] backstories.json +${Object.keys(newBackstories).length}; wiki-data.json ${Object.keys(out).length} slugs`);
}

main();
