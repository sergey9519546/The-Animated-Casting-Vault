/**
 * scraper/fandom-images.ts — fandom wiki image pipeline (Browserless-powered).
 *
 * User ask: "install and integrate browserless and use it to grab all the
 * missing data and images" + "i want more images of each character. search
 * for wikis" + "~150 remaining portraits await".
 *
 * Reality of the sandbox: *.fandom.com (HTML and api.php alike) is
 * Cloudflare-blocked for direct fetches, and static.wikia.nocookie.net
 * blackholes direct fetches and 403s wsrv.nl. Browserless is the transport
 * for BOTH metadata (batched MediaWiki api.php queries executed inside a
 * real browser session) and image bytes (page.goto + response body inside
 * the same session).
 *
 * Phases (run order = priority):
 *   1. GAP: 148 characters without a portrait → fandom main image saved to
 *      public/characters/{slug}.jpg (+ leftover extras to their gallery).
 *   2. GALLERY: up to 3 extra images per character →
 *      public/characters/gallery/{slug}/w{n}.jpg (main/recurring tiers get 3,
 *      guests 1), recorded in wiki-images.json which sync.ts already merges
 *      into the Character.gallery column.
 *
 * Fallback source: scraper/data/tropes-images.json (TVTropes folder images
 * collected by tropes.ts) — static.tvtropes.org is directly fetchable.
 *
 * Resumable: fandom-progress.json (metaDone + saved counts), atomic writes.
 * Run: bun scraper/fandom-images.ts [--gap-only]
 */
import { existsSync, readFileSync } from 'fs';
import { mkdir, readFile, readdir, rename, writeFile } from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { wikiApiBatch, downloadImagesB64, functionWorks, challengeProbe, transportState } from './lib/browserless';

const GAP_ONLY = process.argv.includes('--gap-only');

const ROOT = process.cwd();
const DATA = path.join(ROOT, 'scraper', 'data');
const MERGED_FILE = path.join(DATA, 'characters-merged.json');
const WIKI_IMAGES_FILE = path.join(DATA, 'wiki-images.json');
const TROPES_IMAGES_FILE = path.join(DATA, 'tropes-images.json');
const META_FILE = path.join(DATA, 'fandom-meta.json');
const PROG_FILE = path.join(DATA, 'fandom-progress.json');
const PORTRAIT_DIR = path.join(ROOT, 'public', 'characters');
const GALLERY_DIR = path.join(PORTRAIT_DIR, 'gallery');

const WIKIS: Record<string, string> = {
  dcau: 'https://dcau.fandom.com',
  batman: 'https://batman.fandom.com',
  dc: 'https://dc.fandom.com',
  spiderman: 'https://spiderman.fandom.com',
  marvel: 'https://marvel.fandom.com',
  thebatman: 'https://the-batman.fandom.com',
};

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MIN_DIM = 220;
const JUNK = /logo|wordmark|icon|favicon|site-|banner|placeholder|disambig|question|policy|wikia|navigation|\.svg|\.gif|\.webp$/i;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const log = (m: string) => console.log(`[fandom ${new Date().toISOString().slice(11, 19)}] ${m}`);

function loadJson<T>(p: string, def: T): T {
  try { return JSON.parse(readFileSync(p, 'utf-8')); } catch { return def; }
}
async function saveJsonAtomic(p: string, obj: any) {
  await writeFile(p + '.tmp', JSON.stringify(obj));
  await rename(p + '.tmp', p);
}

// ---------- vault model (slug algorithm must match sync.ts) ----------
function slugify(n: string) {
  return n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';
}

interface CharEntry {
  slug: string; name: string; tier: string; franchise: string;
  candidates: string[]; wikis: string[];
}

function routeFor(c: any): string[] {
  const shows = new Set((c.appearances || []).map((a: any) => a.show));
  const out: string[] = [];
  if (shows.has('spiderman')) out.push('spiderman', 'marvel');
  if (shows.has('batman2004')) out.push('batman', 'thebatman');
  if (shows.has('btas') || shows.has('tnba') || shows.has('beyond') || shows.has('jl') || shows.has('jlu') || shows.has('stas')) out.push('dcau');
  if ((c.franchise || 'DC') === 'Marvel') {
    out.push('marvel', 'spiderman');
  } else {
    out.push('batman', 'dc');
  }
  return [...new Set(out)];
}

function candidatesFor(c: any): string[] {
  const parts = String(c.canonicalName || '').split('/').map(s => s.trim()).filter(Boolean);
  const aliases = (c.aliases || []).filter(Boolean).slice(0, 2);
  return [...new Set([...parts, ...aliases])].slice(0, 4);
}

// ---------- MediaWiki metadata (batched, in-browser) ----------
interface MetaImg { url: string; w: number; h: number }
interface Meta { wiki: string; title: string; main?: MetaImg; extras: MetaImg[] }

function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

/** Stage A+B: resolve candidate titles → real page titles (search fallback). */
async function resolveTitles(wikiOrigin: string, chars: CharEntry[]): Promise<Map<string, string>> {
  const resolved = new Map<string, string>(); // slug → page title
  const missing = new Set<string>();          // slugs with no hit anywhere

  // ---- Stage A: direct titles (redirects followed) ----
  const todo = chars.filter(c => !resolved.has(c.slug));
  const pairs: { slug: string; cand: string }[] = [];
  for (const c of todo) for (const cand of c.candidates) pairs.push({ slug: c.slug, cand });
  for (const group of chunk(pairs, 40)) {
    const q = `/api.php?action=query&format=json&redirects=1&titles=${group.map(g => encodeURIComponent(g.cand)).join('%7C')}`;
    let res: any = null;
    try { res = (await wikiApiBatch(wikiOrigin, [q]))[0]; } catch { /* keep going */ }
    const pages = res?.query?.pages || {};
    const okTitles = new Set<string>();
    for (const p of Object.values<any>(pages)) {
      if (p?.title && !('missing' in p)) okTitles.add(p.title);
    }
    // map candidate → final title through normalized+redirects chains
    const chain = new Map<string, string>();
    for (const n of res?.query?.normalized || []) chain.set(n.from, n.to);
    for (const r of res?.query?.redirects || []) chain.set(r.from, r.to);
    const fin = (t: string): string => { let cur = t, guard = 0; while (chain.has(cur) && guard++ < 5) cur = chain.get(cur)!; return cur; };
    for (const g of group) {
      if (resolved.has(g.slug)) continue;
      const final = fin(g.cand);
      if (okTitles.has(final)) resolved.set(g.slug, final);
    }
    await sleep(400);
  }

  // ---- Stage B: search fallback for the rest ----
  const unresolved = todo.filter(c => !resolved.has(c.slug) && !missing.has(c.slug));
  for (const group of chunk(unresolved, 8)) {
    const queries = group.map(c => `/api.php?action=query&format=json&list=search&srsearch=${encodeURIComponent(c.candidates[0] || c.name)}&srlimit=3&srnamespace=0`);
    let results: any[] = [];
    try { results = await wikiApiBatch(wikiOrigin, queries); } catch { /* keep going */ }
    group.forEach((c, i) => {
      if (resolved.has(c.slug)) return;
      const hits = results[i]?.query?.search || [];
      const good = hits.find((h: any) =>
        h?.title && !/^(Category|File|List of|Talk|Template):|disambiguation/i.test(h.title));
      if (good) resolved.set(c.slug, good.title);
    });
    await sleep(400);
  }
  return resolved;
}

/** Stage C+D: page images + imageinfo → per-char main/extras. */
async function fetchPageImages(wikiOrigin: string, items: { slug: string; title: string }[]): Promise<Map<string, Meta>> {
  const out = new Map<string, Meta>();
  // ---- Stage C: prop=images|pageimages ----
  const titleToSlugs = new Map<string, string[]>();
  for (const it of items) {
    if (!titleToSlugs.has(it.title)) titleToSlugs.set(it.title, []);
    titleToSlugs.get(it.title)!.push(it.slug);
  }
  const pageImageBySlug = new Map<string, MetaImg>();
  const fileTitles = new Set<string>();
  for (const group of chunk([...titleToSlugs.keys()], 20)) {
    const q = `/api.php?action=query&format=json&redirects=1&prop=images%7Cpageimages&pithumbsize=640&imlimit=12&titles=${group.map(encodeURIComponent).join('%7C')}`;
    let res: any = null;
    try { res = (await wikiApiBatch(wikiOrigin, [q]))[0]; } catch { /* keep going */ }
    for (const p of Object.values<any>(res?.query?.pages || {})) {
      const slugs = titleToSlugs.get(p.title) || titleToSlugs.get(String(p.title).replace(/_/g, ' ')) || [];
      if (slugs.length === 0) continue;
      if (p?.thumbnail?.source) {
        for (const s of slugs) pageImageBySlug.set(s, { url: p.thumbnail.source, w: p.thumbnail.width || 640, h: p.thumbnail.height || 640 });
      }
      for (const im of p?.images || []) {
        const t: string = im?.title || '';
        if (t.startsWith('File:') && !JUNK.test(t)) fileTitles.add(t);
      }
    }
    await sleep(400);
  }

  // ---- Stage D: imageinfo for File: titles ----
  const fileInfos = new Map<string, MetaImg>();
  for (const group of chunk([...fileTitles], 40)) {
    const q = `/api.php?action=query&format=json&titles=${group.map(encodeURIComponent).join('%7C')}&prop=imageinfo&iiprop=url%7Csize%7Cmime&iiurlwidth=640`;
    let res: any = null;
    try { res = (await wikiApiBatch(wikiOrigin, [q]))[0]; } catch { /* keep going */ }
    for (const p of Object.values<any>(res?.query?.pages || {})) {
      const ii = p?.imageinfo?.[0];
      if (!ii) continue;
      const url = ii.thumburl || ii.url;
      if (!url || (ii.mime && !/image\/(jpeg|png)/.test(ii.mime))) continue;
      if ((ii.width || 0) < 260 || (ii.height || 0) < 260) continue;
      fileInfos.set(p.title, { url, w: ii.width, h: ii.height });
    }
    await sleep(400);
  }

  // assemble per slug: main first, then extras sorted by area desc
  for (const it of items) {
    const main = pageImageBySlug.get(it.slug);
    const extras = [...fileInfos.values()]
      .sort((a, b) => (b.w * b.h) - (a.w * a.h))
      .slice(0, 6);
    const urls = new Set<string>(main ? [main.url] : []);
    const picked: MetaImg[] = main ? [main] : [];
    for (const e of extras) {
      if (picked.length >= 7) break;
      if (urls.has(e.url)) continue;
      urls.add(e.url); picked.push(e);
    }
    if (picked.length > 0) out.set(it.slug, { wiki: wikiOrigin, title: it.title, main, extras: picked.slice(1, 7) });
  }
  return out;
}

// ---------- downloads ----------
async function saveNormalized(buf: Buffer, dest: string): Promise<boolean> {
  try {
    const meta = await sharp(buf).metadata();
    if (!meta.width || !meta.height || meta.width < MIN_DIM || meta.height < MIN_DIM) return false;
    const info = await sharp(buf)
      .resize({ width: 800, height: 800, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85, mozjpeg: true })
      .toFile(dest);
    return info.size > 4000;
  } catch { return false; }
}

/** static.tvtropes.org is directly fetchable — fallback source. */
async function fetchBinaryDirect(url: string): Promise<Buffer | null> {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
    if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); if (b.length > 1200) return b; }
  } catch { /* fallthrough */ }
  try {
    const r = await fetch(`https://wsrv.nl/?url=${encodeURIComponent(url)}&w=800&output=jpg&q=85`, { signal: AbortSignal.timeout(15000) });
    if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); if (b.length > 1200) return b; }
  } catch { /* fallthrough */ }
  return null;
}

// ---------- main ----------
async function main() {
  log(`start (gap-only: ${GAP_ONLY})`);
  // probe is advisory only — a transient 429 can false-negative it; the real
  // calls retry hard, so don't hard-exit
  const probe = await functionWorks();
  log(`/function probe: ${probe ? 'OK' : 'not confirmed (continuing — real calls retry)'}`);

  await mkdir(GALLERY_DIR, { recursive: true });
  const merged: any[] = JSON.parse(await readFile(MERGED_FILE, 'utf-8') as any);
  const slugCount = new Map<string, number>();
  const chars: CharEntry[] = [];
  for (const c of merged) {
    const base = slugify(c.canonicalName || '');
    const n = slugCount.get(base) || 0;
    slugCount.set(base, n + 1);
    const slug = n === 0 ? base : `${base}-${n + 1}`;
    if (!c.canonicalName) continue;
    chars.push({
      slug, name: c.canonicalName, tier: c.tier || 'guest', franchise: c.franchise || 'DC',
      candidates: candidatesFor(c), wikis: routeFor(c),
    });
  }

  const wikiImages: Record<string, { images: any[] }> = loadJson(WIKI_IMAGES_FILE, {});
  const tvtImages: Record<string, string[]> = existsSync(TROPES_IMAGES_FILE)
    ? JSON.parse(await readFile(TROPES_IMAGES_FILE, 'utf-8') as any) : {};
  const meta: Record<string, Meta> = loadJson(META_FILE, {});
  const prog: { metaDone: Record<string, 1>; saved: Record<string, { portrait?: 1; gallery?: number }> } = loadJson(PROG_FILE, { metaDone: {}, saved: {} });

  // ---------- classify ----------
  const hasPortrait = (slug: string) => existsSync(path.join(PORTRAIT_DIR, `${slug}.jpg`));
  const galleryCount = async (slug: string) => {
    try { return (await readdir(path.join(GALLERY_DIR, slug))).filter(f => f.endsWith('.jpg')).length; }
    catch { return 0; }
  };

  const gapChars: CharEntry[] = [];
  const galleryChars: CharEntry[] = [];
  for (const c of chars) {
    const p = prog.saved[c.slug] || {};
    if (!hasPortrait(c.slug) && !p.portrait) { gapChars.push(c); continue; }
    if (GAP_ONLY) continue;
    const target = ['main', 'recurring'].includes(c.tier) ? 3 : 1;
    const existing = (wikiImages[c.slug]?.images || []).length + (await galleryCount(c.slug));
    if (existing < target && (p.gallery || 0) < target) galleryChars.push(c);
  }
  log(`queue: ${gapChars.length} gap portraits, ${galleryChars.length} gallery chars`);

  // ---------- metadata phase (wiki passes, gap chars first) ----------
  // Cloudflare probe: the interstitial blocks ALL api.php fetches when the
  // egress IP is flagged. Waiting it out inside the probe (self-solves in
  // real Chrome when reputation allows). If stuck, exit non-zero — the job
  // is resumable and a later launch catches a clear window.
  let cf: 'clear' | 'challenged' = await challengeProbe(WIKIS.batman);
  log(`cloudflare probe (batman.fandom): ${cf}`);
  // challenge windows rotate with egress-IP reputation (observed: clear for
  // 90+ min, then stuck). One launch self-waits up to ~6h for a clear window
  // instead of needing to be re-POSTed manually all night.
  let probes = 0;
  while (cf !== 'clear' && probes < 36) {
    await sleep(600000);
    cf = await challengeProbe(WIKIS.batman);
    probes++;
    log(`cloudflare re-probe #${probes}: ${cf}`);
  }
  if (cf !== 'clear') {
    // downloads are NOT challenge-gated (static.wikia CDN) — skip only metadata
    log('fandom window closed — metadata phase SKIPPED, downloads still run');
  }
  if (cf === 'clear') {
  const needMeta = [...gapChars, ...galleryChars].filter(c => !prog.metaDone[c.slug]);
  if (needMeta.length > 0) {
    log(`metadata for ${needMeta.length} chars`);
    const pending = new Set(needMeta.map(c => c.slug));
    const passes = Math.max(...needMeta.map(c => c.wikis.length), 0);
    for (let pass = 0; pass < passes && pending.size > 0; pass++) {
      const byWiki = new Map<string, CharEntry[]>();
      for (const c of needMeta) {
        if (!pending.has(c.slug)) continue;
        const w = c.wikis[pass];
        if (!w || !WIKIS[w]) continue;
        if (!byWiki.has(w)) byWiki.set(w, []);
        byWiki.get(w)!.push(c);
      }
      for (const [w, group] of byWiki) {
        const origin = WIKIS[w];
        log(`pass ${pass} ${w}: ${group.length} chars`);
        transportState.wikiOk = true;
        let resolved: Map<string, string> | undefined;
        try {
          resolved = await resolveTitles(origin, group);
        } catch (e: any) {
          log(`${w} resolve failed: ${e.message?.slice(0, 80)}`);
        }
        // transport-level block (Cloudflare window): do NOT mark these as
        // searched — a later run must retry them on this wiki
        if (!transportState.wikiOk) {
          log(`${w}: transport blocked mid-run — metaDone NOT marked (will retry)`);
          continue;
        }
        const items = [...(resolved || new Map()).entries()].map(([slug, title]) => ({ slug, title }));
        if (items.length > 0) {
          try {
            const imgs = await fetchPageImages(origin, items);
            for (const [slug, m] of imgs) { meta[slug] = m; pending.delete(slug); }
            log(`${w}: images for ${imgs.size}/${items.length} resolved pages`);
          } catch (e: any) {
            log(`${w} page-images failed: ${e.message?.slice(0, 80)}`);
          }
        }
        for (const c of group) prog.metaDone[c.slug] = 1; // searched here; later pass may still find
        await saveJsonAtomic(META_FILE, meta);
        await saveJsonAtomic(PROG_FILE, prog);
      }
    }
    log(`metadata done: ${Object.keys(meta).length} chars with meta, ${pending.size} unresolved`);
  }
  }

  // ---------- download phase ----------
  const targets = [...gapChars, ...galleryChars];
  let portraits = 0, galleryImgs = 0, tvtFills = 0, misses = 0;
  for (const c of targets) {
    const m = meta[c.slug];
    const isGap = !hasPortrait(c.slug) && !(prog.saved[c.slug] || {}).portrait;
    const target = isGap ? 3 : (['main', 'recurring'].includes(c.tier) ? 3 : 1);
    let have = (await galleryCount(c.slug)) + ((wikiImages[c.slug]?.images || []).length ? 0 : 0);
    have = await galleryCount(c.slug);

    // fandom urls: main + extras
    let urls: { url: string; srcUrl: string }[] = [];
    if (m && isGap && m.main) urls.push({ url: m.main.url, srcUrl: m.main.url });
    for (const e of (m?.extras || [])) {
      if (urls.length >= target) break;
      if (!urls.some(u => u.url === e.url)) urls.push({ url: e.url, srcUrl: e.url });
    }
    if (isGap && urls.length === 0) {
      // TVTropes folder image fallback (directly fetchable host)
      for (const u of (tvtImages[c.slug] || []).slice(0, 1)) urls.push({ url: u, srcUrl: u });
    }

    if (urls.length === 0) { misses++; continue; }

    const b64s = await downloadImagesB64(urls.slice(0, 4).map(u => u.url));
    let savedPortrait = false, added = 0;
    const entry = wikiImages[c.slug] || (wikiImages[c.slug] = { images: [] });
    let n = await galleryCount(c.slug);
    for (let i = 0; i < b64s.length; i++) {
      const b64 = b64s[i];
      if (!b64) continue;
      const buf = Buffer.from(b64, 'base64');
      if (isGap && !savedPortrait) {
        if (await saveNormalized(buf, path.join(PORTRAIT_DIR, `${c.slug}.jpg`))) {
          savedPortrait = true; portraits++;
        } else { continue; }
      } else {
        n++;
        const dest = path.join(GALLERY_DIR, c.slug, `w${n}.jpg`);
        await mkdir(path.dirname(dest), { recursive: true });
        if (await saveNormalized(buf, dest)) {
          added++;
          entry.images.push({ src: `/characters/gallery/${c.slug}/w${n}.jpg`, srcUrl: urls[i].srcUrl, source: 'fandom' });
        }
      }
    }
    // TVTropes fallback for portraits fandom couldn't fill
    if (isGap && !savedPortrait && !m?.main && (tvtImages[c.slug] || []).length > 0) {
      for (const u of tvtImages[c.slug].slice(0, 2)) {
        const buf = await fetchBinaryDirect(u);
        if (buf && await saveNormalized(buf, path.join(PORTRAIT_DIR, `${c.slug}.jpg`))) {
          savedPortrait = true; portraits++; tvtFills++;
          break;
        }
      }
    }
    const p = prog.saved[c.slug] || (prog.saved[c.slug] = {});
    if (savedPortrait) p.portrait = 1;
    if (added > 0) p.gallery = (p.gallery || 0) + added;
    galleryImgs += added;
    if ((portraits + galleryImgs + tvtFills) % 10 < 5) {
      await saveJsonAtomic(WIKI_IMAGES_FILE, wikiImages);
      await saveJsonAtomic(PROG_FILE, prog);
    }
    await sleep(500);
  }

  await saveJsonAtomic(WIKI_IMAGES_FILE, wikiImages);
  await saveJsonAtomic(PROG_FILE, prog);
  log(`DONE portraits=${portraits} (+${tvtFills} via tvtropes) galleryImages=${galleryImgs} noSource=${misses}`);
}

main().catch(e => { console.error('[fandom] FATAL', e?.message || e); process.exit(1); });
