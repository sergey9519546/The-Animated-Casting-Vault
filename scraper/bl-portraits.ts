/**
 * Browserless-era portrait filler — closes the last N missing portraits.
 *
 * Sources, cheapest first:
 *  1. Cached TVTropes character pages (scraper/raw/tvtropes/*.html, 97 pages
 *     already on disk from scraper/tropes.ts) — per-character folder segments
 *     carry a static.tvtropes.org portrait; zero network to enumerate.
 *  2. Fandom wiki api.php via Browserless /content (Cloudflare challenges
 *     plain fetch; Browserless renders through real Chrome, paced hard to
 *     respect the account's rate limit).
 *
 * Downloads always go through wsrv.nl (tvtropes static + fandom CDNs block
 * hot-fetching from this sandbox; wsrv's fetchers are allowed — the proven
 * BTVA pattern). Files land at public/characters/{slug}.jpg; sync.ts marks
 * hasImage purely from the file's existence, so no manifest edit is needed.
 *
 * Resumable: progress in scraper/data/bl-portraits-progress.json.
 * Run: bun run scraper/bl-portraits.ts [--minutes 20]
 */
import { existsSync, readdirSync } from 'fs';
import { mkdir, readFile, writeFile } from 'fs/promises';
import path from 'path';
import { blContent } from './browserless';

const ROOT = process.cwd();
const IMG_DIR = path.join(ROOT, 'public', 'characters');
const TVTROPES_RAW = path.join(ROOT, 'scraper', 'raw', 'tvtropes');
const PROGRESS = path.join(ROOT, 'scraper', 'data', 'bl-portraits-progress.json');
const MIN_BYTES = 2000;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const minutesIdx = process.argv.indexOf('--minutes');
const RUN_BUDGET_MS = minutesIdx >= 0 ? parseInt(process.argv[minutesIdx + 1] || '20', 10) * 60000 : 20 * 60000;
let startedAt = Date.now(); // reset after cache indexing — index build is not billable
const timeLeft = () => RUN_BUDGET_MS - (Date.now() - startedAt);

interface Progress { done: Record<string, string>; failed: Record<string, string> }
const progress: Progress = existsSync(PROGRESS)
  ? JSON.parse(await readFile(PROGRESS, 'utf-8'))
  : { done: {}, failed: {} };

async function saveProgress() {
  await writeFile(PROGRESS, JSON.stringify(progress));
}

function normName(s: string): string {
  return s.toLowerCase().replace(/&nbsp;|\bnbsp\b/gi, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
}

async function downloadViaWsrv(url: string): Promise<Buffer | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(`https://wsrv.nl/?url=${encodeURIComponent(url)}`, {
        signal: AbortSignal.timeout(25000),
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; casting-vault-builder/1.0)' },
      });
      if (r.ok) {
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.byteLength >= MIN_BYTES) return buf;
        return null;
      }
      if (r.status === 429) await sleep(8000 * (attempt + 1));
    } catch { await sleep(3000); }
  }
  return null;
}

/** First static.tvtropes.org image URL inside a folder segment. */
function firstImageInSegment(body: string): string | null {
  const imgRe = /<img[^>]+src="(https:\/\/static\.tvtropes\.org\/pmwiki\/pub\/images\/[^"]+\.(?:jpg|jpeg|png|gif))"/i;
  const m = body.match(imgRe);
  return m ? m[1] : null;
}

/** Split a TVTropes page into folder segments (attribute-order agnostic). */
function segments(html: string): { label: string; body: string }[] {
  const clean = html.replace(/<script[\s\S]*?<\/script>/g, ' ');
  const segs: { label: string; body: string }[] = [];
  const folderRe = /<div[^>]*class="folderlabel"[^>]*>([\s\S]*?)<\/div>\s*(?:<p><\/p>\s*)*<div[^>]*class="folder[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*class="folderlabel"|<div[^>]*class="pagecontent end">|$)/gi;
  let fm: RegExpExecArray | null;
  while ((fm = folderRe.exec(clean))) {
    segs.push({ label: fm[1].replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/<[^>]+>/g, ' ').trim(), body: fm[2] });
  }
  if (segs.length === 0) segs.push({ label: '', body: clean });
  return segs;
}

async function main() {
  await mkdir(IMG_DIR, { recursive: true });
  // tropes-images.json (slug → [static.tvtropes.org URLs]) from tropes.ts
  const TVT_IMAGES_FILE = path.join(ROOT, 'scraper', 'data', 'tropes-images.json');
  const tvtImages: Record<string, string[]> = existsSync(TVT_IMAGES_FILE)
    ? JSON.parse(await readFile(TVT_IMAGES_FILE, 'utf-8'))
    : {};

  // ---- who is missing (deterministic slugs, same algorithm as sync.ts) ----
  const MERGED_FILE = path.join(ROOT, 'scraper', 'data', 'characters-merged.json');
  const merged: any[] = JSON.parse(await readFile(MERGED_FILE, 'utf-8'));
  const slugCount = new Map<string, number>();
  const slugify = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';
  const missing: { slug: string; name: string }[] = [];
  const charShow = new Map<string, string>();
  for (const c of merged) {
    const name = (c.canonicalName || '').split(' / ')[0].trim();
    if (!name) continue;
    const base = slugify(c.canonicalName || '');
    const n = slugCount.get(base) || 0;
    slugCount.set(base, n + 1);
    const slug = n === 0 ? base : `${base}-${n + 1}`;
    const hasFile = existsSync(path.join(IMG_DIR, `${slug}.jpg`));
    if (!hasFile) missing.push({ slug, name });
    const firstShow = (c.appearances || [])[0]?.show;
    if (firstShow) charShow.set(slug, firstShow);
  }
  const todo = missing.filter(c => !progress.done[c.slug]);
  console.log(`[bl-portraits] missing=${missing.length} todo=${todo.length} budget=${RUN_BUDGET_MS / 60000}min`);

  // ---- source 1: mine cached TVTropes pages ----
  // Precompute a (normName → image URL) index across the whole cache ONCE —
  // per-name rescans of 187 files were the bottleneck.
  const cachedPages = existsSync(TVTROPES_RAW) ? readdirSync(TVTROPES_RAW).filter(f => f.endsWith('.html')) : [];
  const labelIndex = new Map<string, string>();
  for (const f of cachedPages) {
    const html = await readFile(path.join(TVTROPES_RAW, f), 'utf-8');
    for (const seg of segments(html)) {
      const segNorm = normName(seg.label);
      if (!segNorm) continue;
      const img = firstImageInSegment(seg.body);
      if (img && !labelIndex.has(segNorm)) labelIndex.set(segNorm, img);
    }
    // unsplit pages: look for a bolded name right before an image
    const strongRe = /<(?:strong|b)>([^<]{2,60}?)<\/(?:strong|b)>([\s\S]{0,600}?<img[^>]+src="(https:\/\/static\.tvtropes\.org\/[^"]+)")/gi;
    let m: RegExpExecArray | null;
    while ((m = strongRe.exec(html))) {
      const nn = normName(m[1]);
      if (nn && !labelIndex.has(nn)) labelIndex.set(nn, m[3]);
    }
  }
  console.log(`[bl-portraits] cache index: ${labelIndex.size} labels`);
  startedAt = Date.now(); // start the run budget after indexing

  const findInCache = (name: string): string | null => {
    const norm = normName(name);
    if (!norm) return null;
    if (labelIndex.has(norm)) return labelIndex.get(norm)!;
    // token containment fallback: all name tokens present in a known label
    const tokens = norm.split(' ').filter(t => t.length > 2);
    if (tokens.length) {
      for (const [k, v] of labelIndex) {
        if (tokens.every(t => k.includes(t))) return v;
      }
    }
    return null;
  };

  // ---- fandom via Browserless (source 2) ----
  const WIKIS: Record<string, string> = {
    btas: 'https://dcau.fandom.com', stas: 'https://dcau.fandom.com',
    tnba: 'https://dcau.fandom.com', beyond: 'https://dcau.fandom.com',
    jl: 'https://dcau.fandom.com', jlu: 'https://dcau.fandom.com',
    batman2004: 'https://thebatman.fandom.com',
    spiderman: 'https://spiderman-animated.fandom.com',
  };
  // show mapping comes from merged appearances (above)

  const fandomPortrait = async (slug: string, name: string): Promise<string | null> => {
    const base = WIKIS[charShow.get(slug)] || 'https://dcau.fandom.com';
    const searchApi = `${base}/api.php?action=query&list=search&srsearch=${encodeURIComponent(name)}&srlimit=3&format=json`;
    let html: string;
    try {
      html = await blContent(searchApi, { tries: 4, waitForTimeout: 1200 });
    } catch (e: any) {
      return null;
    }
    // Chrome renders JSON inside <pre>…</pre>
    const pre = html.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
    if (!pre) return null;
    let titles: string[] = [];
    try {
      const json = JSON.parse(pre[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
      titles = (json?.query?.search || []).map((s: any) => s.title);
    } catch { return null; }
    for (const title of titles.slice(0, 2)) {
      const imgApi = `${base}/api.php?action=query&titles=${encodeURIComponent(title)}&prop=pageimages&piprop=original|thumbnail&pithumbsize=500&format=json`;
      try {
        const imgHtml = await blContent(imgApi, { tries: 3, waitForTimeout: 1200 });
        const pre2 = imgHtml.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
        if (!pre2) continue;
        const json = JSON.parse(pre2[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
        const pages = json?.query?.pages || {};
        const first: any = Object.values(pages)[0];
        const url = first?.original?.source || first?.thumbnail?.source;
        if (url) return url;
      } catch { continue; }
    }
    return null;
  };

  // ---- run ----
  let ok = 0, fail = 0, skippedBudget = 0;
  for (const c of todo) {
    if (timeLeft() <= 0) { skippedBudget = todo.length - (ok + fail) - skippedBudget; break; }
    // skip names that are obviously not portrait-able
    if (/^(unnamed|misc|various|crowd)/i.test(c.name)) {
      progress.failed[c.slug] = 'non-portrait name';
      continue;
    }
    let url = findInCache(c.name);
    let src = 'tvtropes-cache';
    // tropes-images.json: folder images collected by tropes.ts matching
    // (slug → static.tvtropes.org URLs) — zero-network source for 5+ slugs
    if (!url && tvtImages[c.slug]?.length) {
      url = tvtImages[c.slug][0];
      src = 'tropes-images';
    }
    if (!url && process.env.BL_PORTRAITS_NO_FANDOM !== '1') {
      url = await fandomPortrait(c.slug, c.name);
      src = 'fandom';
      await sleep(12000); // hard pacing: Browserless rate limit is tight
    }
    if (!url) { progress.failed[c.slug] = 'no image found'; await saveProgress(); continue; }
    const buf = await downloadViaWsrv(url);
    if (!buf) { progress.failed[c.slug] = `download failed: ${url}`; await saveProgress(); continue; }
    await writeFile(path.join(IMG_DIR, `${c.slug}.jpg`), buf);
    progress.done[c.slug] = `${src}: ${url}`;
    ok++;
    console.log(`[bl-portraits] ok ${c.slug} ← ${src}`);
    await saveProgress();
    await sleep(400);
  }
  console.log(`[bl-portraits] DONE ok=${ok} fail=${fail} budgetLeft=${Math.round(timeLeft() / 1000)}s`);
}

main().catch(e => { console.error('[bl-portraits] FATAL', e?.message || e); process.exit(1); });
