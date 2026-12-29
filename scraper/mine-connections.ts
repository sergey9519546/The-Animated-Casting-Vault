/**
 * mine-connections.ts — OFFLINE connection reconstruction.
 *
 * Why: the 2026-11-09 diagnosis showed btasconn at 0/668 (progress file +
 * output wiped by the recycle), z-ai page_reader hard-down (status 20000 on
 * every URL incl. example.com), fandom edge Cloudflare-403 for this sandbox
 * IP, web.archive.org egress-blocked, and every public proxy (allorigins,
 * codetabs, corsproxy, r.jina.ai, archive.ph) either blocked or itself
 * fandom-blocked. The network path to the wiki is dead — but the wiki TEXT
 * is already on disk (the uploaded 668-page BTAS crawl carries full article
 * content incl. flattened infobox blocks), and every character has a
 * generated backstory. Wiki links were flattened, but a prose mention of
 * another character's page title is exactly what a wiki link represented.
 *
 * What this does (pure offline, zero network):
 *   1. BTAS pages: for each upload record with content, find mentions of
 *      every OTHER page title (word-boundary, case-aware; parenthetical
 *      variants attribute to the base page unless the source page shares the
 *      variant family) → connections [{title, href, context}], infobox
 *      (parsed from the flattened label/value head block), images (from the
 *      record). Output: wiki-crawls/btas-connections.json in the exact
 *      shape btas-connections.ts would have produced (pages keyed by title).
 *   2. All characters (BTAS + DCAU + Beyond + STAS + movies): mine the
 *      backstory/proDescription text for other characters' names/aliases →
 *      slug-level connections. Output: wiki-crawls/mined-connections.json
 *      { pages: { slug: [{title, slug, href, context}] } } — consumed by the
 *      extended merge-connections.ts for characters that have no wiki-data
 *      source pages (the whole DCAU side).
 *
 * Slug algorithm + merged-record order are byte-identical to sync.ts so
 * slugs line up. Idempotent: re-runs rebuild the same outputs.
 *
 * Usage: bun scraper/mine-connections.ts
 */
import { appendFileSync, copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'fs';
import path from 'path';

const ROOT = '/home/z/my-project';
const UPLOAD = path.join(ROOT, 'upload', 'batman_animated_series_scrape (1).json');
const WIKI_DATA = path.join(ROOT, 'scraper', 'data', 'wiki-data.json');
const MERGED = path.join(ROOT, 'scraper', 'data', 'characters-merged.json');
const BACKSTORIES = path.join(ROOT, 'scraper', 'data', 'backstories.json');
const CURATED = path.join(ROOT, 'scraper', 'data', 'curated-profiles.json');
const OUT_BTAS = path.join(ROOT, 'scraper', 'data', 'wiki-crawls', 'btas-connections.json');
const OUT_MINED = path.join(ROOT, 'scraper', 'data', 'wiki-crawls', 'mined-connections.json');
const LOG_PATH = path.join(ROOT, 'scraper', 'logs', 'mine-connections.log');

function log(msg: string) {
  const line = `[mine-conn ${new Date().toISOString().slice(11, 19)}] ${msg}`;
  console.log(line);
  try { appendFileSync(LOG_PATH, line + '\n'); } catch { /* ignore */ }
}
function loadJson(file: string): any | null {
  try { return JSON.parse(readFileSync(file, 'utf-8')); } catch { return null; }
}
function saveJsonAtomic(file: string, data: any) {
  const tmp = `${file}.tmp${process.pid}`;
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, file);
}

const slugify = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const baseTitle = (t: string) => t.replace(/\s*\([^)]*\)\s*$/, '').trim();
const variantTag = (t: string) => (t.match(/\(([^)]*)\)\s*$/) || [])[1] || '';

function contextAround(text: string, idx: number, len: number): string {
  const s = Math.max(0, idx - 130);
  const e = Math.min(text.length, idx + len + 130);
  return text.slice(s, e).replace(/\s+/g, ' ').trim().slice(0, 180);
}

// ------------------------------------------------------------- load inputs
const uploadRaw = loadJson(UPLOAD);
const upload: any[] = Array.isArray(uploadRaw) ? uploadRaw : uploadRaw?.characters || [];
if (!upload.length) { log('FATAL: upload crawl missing'); process.exit(1); }

const wikiData: Record<string, any> = loadJson(WIKI_DATA) || {};
const merged: any[] = loadJson(MERGED) || [];
let backstories: Record<string, any> = loadJson(BACKSTORIES) || {};
const curated: Record<string, any> = loadJson(CURATED) || {};
for (const [slug, p] of Object.entries(curated)) {
  if (p && p.backstory) backstories[slug] = { ...p, curated: true };
}

log(`inputs: upload=${upload.length} wikiData=${Object.keys(wikiData).length} merged=${merged.length} backstories=${Object.keys(backstories).length}`);

// ------------------------------------------- slug map (sync.ts algorithm)
const slugCount = new Map<string, number>();
const slugOf: string[] = merged.map((c) => {
  const base = slugify(c.canonicalName || '');
  const n = slugCount.get(base) || 0;
  slugCount.set(base, n + 1);
  return n === 0 ? base : `${base}-${n + 1}`;
});

// ------------------------------------------- index 1: BTAS title → slug
const titleToSlug = new Map<string, string>();
for (const [slug, wd] of Object.entries(wikiData)) {
  for (const sp of wd?.sources || []) {
    if (sp?.title && !titleToSlug.has(sp.title)) titleToSlug.set(sp.title, slug);
  }
}

// ------------------------------------------- index 2: name → slug (best)
// score: canonical full > canonical codename part > civilian part > alias
const TIER_RANK: Record<string, number> = { main: 0, recurring: 1, guest: 2 };
// common-English single words that are ALSO character names — mining them
// from prose makes false connections ("his father", "the doctor examined")
const GENERIC_WORDS = new Set(['mother', 'father', 'doctor', 'judge', 'teacher',
  'guard', 'captain', 'sheriff', 'mayor', 'nurse', 'waiter', 'driver', 'lawyer',
  'priest', 'anchor', 'cop', 'boy', 'girl', 'kid', 'child', 'woman', 'man',
  'manager', 'matron', 'auctioneer', 'reporter', 'pilot', 'farmer', 'doctor']);
interface NameBest { slug: string; score: number; tie: number; name: string }
const nameBest = new Map<string, NameBest>();
const canonName = new Map<string, string>(); // slug → canonicalName
function offerName(nameRaw: string, slug: string, score: number, tie: number) {
  const name = String(nameRaw || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
  if (!name) return;
  const words = name.split(/\s+/);
  if (words.length === 1 && (name.length < 5 || GENERIC_WORDS.has(name.toLowerCase()))) return;
  if (name.length < 4) return;
  const prev = nameBest.get(name.toLowerCase());
  if (!prev || score > prev.score || (score === prev.score && tie < prev.tie)) {
    nameBest.set(name.toLowerCase(), { slug, score, tie, name });
  }
}
merged.forEach((c, i) => {
  const slug = slugOf[i];
  canonName.set(slug, c.canonicalName || '');
  const full = String(c.canonicalName || '').trim();
  if (full) offerName(full, slug, 6, i);
  const parts = full.split(' / ').map((p: string) => p.trim()).filter(Boolean);
  parts.forEach((p: string, pi: number) => offerName(p, slug, pi === 0 ? 3 : 2.5, i + (pi === 0 ? 0 : 0.1)));
  for (const a of [...(c.aliases || []), ...(c.codenames || []), ...(c.civilians || [])]) offerName(a, slug, 2, i + 0.2);
});
log(`name index: ${nameBest.size} names`);

// ------------------------------------------- BTAS page mining
const byTitle = new Map<string, any>();
for (const r of upload) if (r?.title) byTitle.set(r.title, r);

function imageUrls(rec: any): string[] {
  const out: string[] = [];
  for (const im of rec?.images || []) {
    const u = typeof im === 'string' ? im : im?.src || im?.url || '';
    if (u && !out.includes(u)) out.push(u);
  }
  return out;
}

function parseInfobox(content: string): Record<string, string> {
  // flattened infobox: tab-indented label lines followed by value lines,
  // until the first prose paragraph (non-tab line after content begins)
  const ib: Record<string, string> = {};
  const lines = content.split('\n');
  let lastLabel: string | null = null;
  let seenProse = false;
  for (const raw of lines.slice(0, 60)) {
    const line = raw.replace(/\r$/, '');
    if (!line.trim()) continue;
    if (/^\t{2,}/.test(line)) {
      lastLabel = line.replace(/^\t+/, '').trim();
      continue;
    }
    if (/^\t/.test(line)) { lastLabel = null; continue; } // section header
    if (/^[A-Z][^\t]{0,40}$/.test(line.trim()) && !lastLabel) { seenProse = true; continue; }
    if (lastLabel && !seenProse) {
      const key = lastLabel.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const val = line.trim();
      if (key && val && !ib[key] && val.length <= 300 && !/^\t/.test(val)) ib[key] = val;
      lastLabel = null;
      continue;
    }
    seenProse = true;
  }
  return ib;
}

const csCache = new Map<string, RegExp>();
function matcher(name: string, ci: boolean): RegExp | null {
  // NOTE: non-global on purpose — String.match() on a /g regex returns a
  // plain array with no .index, which silently discards every match.
  const key = (ci ? 'i:' : 'c:') + name;
  let re = csCache.get(key);
  if (re === undefined) {
    try { re = new RegExp(`\\b${escRe(name)}\\b`, ci ? 'i' : ''); } catch { re = null; }
    csCache.set(key, re!);
  }
  return re;
}

function attributeTitle(t2: string, selfTitle: string): string | null {
  // parenthetical variants attribute to the base page unless the source page
  // shares the same variant family (same episode/show suffix) — a generic
  // "Doctor (Two-Face)" title must NOT absorb "Doctor" mentions from other
  // episodes, so cross-family parentheticals are skipped (null).
  if (!variantTag(t2)) return t2;
  const b = baseTitle(t2);
  if (byTitle.has(b)) {
    const fam = variantTag(selfTitle);
    return fam && variantTag(t2) === fam ? t2 : b;
  }
  const famSelf = variantTag(selfTitle);
  return famSelf && variantTag(t2) === famSelf ? t2 : null;
}

log('mining BTAS pages (mention reconstruction)…');
const prevBtas = loadJson(OUT_BTAS) || {};
const outBtas: any = { crawledAt: new Date().toISOString(), pages: prevBtas.pages || {} };
let btasPages = 0, btasConns = 0, btasResolved = 0, noSlugTitles: string[] = [];
for (const rec of upload) {
  const title: string = rec?.title;
  const content: string = rec?.content || '';
  if (!title || content.length < 200) continue;
  const text = `${title}\n\n${content}`;
  const textLower = text.toLowerCase();
  const conns: { title: string; href: string; context: string }[] = [];
  const seen = new Set<string>();
  for (const other of upload) {
    const t2: string = other?.title;
    if (!t2 || t2 === title) continue;
    const b2 = baseTitle(t2);
    if (!b2 || b2.length < 3) continue;
    if (!textLower.includes(b2.toLowerCase())) continue; // fast prefilter
    const attr = attributeTitle(t2, title);
    if (attr === null || seen.has(attr)) continue;
    // case-SENSITIVE only: wiki prose capitalises character names; a
    // case-insensitive pass matches generic words ("doctor", "cab driver")
    const m = text.match(matcher(b2, false)!);
    if (!m || m.index === undefined) continue;
    seen.add(attr);
    conns.push({
      title: attr,
      href: `https://batmantheanimatedseries.fandom.com/wiki/${encodeURIComponent(attr.replace(/ /g, '_'))}`,
      context: contextAround(text, m.index, b2.length),
    });
  }
  outBtas.pages[title] = {
    url: rec.sourceUrl || `https://batmantheanimatedseries.fandom.com/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
    connections: conns.slice(0, 60),
    infobox: parseInfobox(content),
    images: imageUrls(rec).slice(0, 10),
  };
  if (!titleToSlug.has(title)) noSlugTitles.push(title);
  btasPages++;
  btasConns += conns.length;
}
outBtas.crawledAt = new Date().toISOString();
saveJsonAtomic(OUT_BTAS, outBtas);
log(`BTAS: ${btasPages} pages, ${btasConns} connections (${(btasConns / Math.max(1, btasPages)).toFixed(1)}/page), ${noSlugTitles.length} titles without wiki-data slug mapping`);

// ------------------------------------------- backstory mining (all chars)
log('mining backstories (name mentions)…');
const nameEntries = [...nameBest.entries()]
  .map(([k, v]) => ({ lower: k, ...v, re: matcher(v.name, false)! }))
  .filter((n) => n.re);

const prevMined = loadJson(OUT_MINED) || {};
const outMined: any = { generatedAt: new Date().toISOString(), method: 'offline mention-mining (backstory corpus)', pages: {} };
let minedPages = 0, minedConns = 0, minedResolved = 0;
merged.forEach((c, i) => {
  const slug = slugOf[i];
  const bs = backstories[slug];
  const text = [bs?.backstory, bs?.proDescription].filter(Boolean).join('\n');
  if (text.length < 80) return;
  const textLower = text.toLowerCase();
  const conns: { title: string; slug?: string; href?: string; context: string }[] = [];
  const seen = new Set<string>();
  for (const n of nameEntries) {
    if (n.slug === slug) continue;
    if (!textLower.includes(n.lower)) continue;
    const m = text.match(n.re); // case-sensitive only (see BTAS note)
    if (!m || m.index === undefined) continue;
    const targetSlug = n.slug;
    const targetCanon = canonName.get(targetSlug) || n.name;
    const key = targetSlug;
    if (seen.has(key)) continue;
    seen.add(key);
    const wd = wikiData[targetSlug];
    const href = wd?.sources?.[0]?.url ||
      `https://dcau.fandom.com/wiki/${encodeURIComponent(targetCanon.split(' / ')[0].replace(/ /g, '_'))}`;
    conns.push({ title: targetCanon, slug: targetSlug, href, context: contextAround(text, m.index, n.name.length) });
  }
  if (conns.length) {
    outMined.pages[slug] = conns.slice(0, 40);
    minedPages++;
    minedConns += conns.length;
    minedResolved += conns.length;
  }
});
outMined.generatedAt = new Date().toISOString();
if (existsSync(OUT_MINED)) copyFileSync(OUT_MINED, OUT_MINED + '.bak');
saveJsonAtomic(OUT_MINED, outMined);
log(`backstory mining: ${minedPages} characters, ${minedConns} connections (${(minedConns / Math.max(1, minedPages)).toFixed(1)}/char), all slug-resolved`);

log(`DONE — outputs: ${OUT_BTAS} (${btasPages} pages) + ${OUT_MINED} (${minedPages} slugs)`);
log('[mine-conn] COMPLETE');
