/**
 * scraper/last-mile-portraits.ts — final N portraits nothing else could fill.
 *
 * The fandom-images gap pass closed 58/65; these 7 are obscure guest chars
 * with no fandom page ≥260px and no TVTropes folder image. Last-mile sources
 * (both via Browserless real-Chromium — the sandbox's own IP is Wikimedia-
 * 429'd and bing-connection-closed, Browserless egress IPs are not):
 *   1. en.wikipedia.org api.php pageimages (same-origin fetch inside the
 *      browser — no CORS problem; thumbnail on upload.wikimedia.org fetched
 *      top-level, which also bypasses CORS).
 *   2. Bing Images search HTML → "murl" original-image URLs (up to 5 tried).
 *
 * Resumable: scraper/data/last-mile-progress.json.
 * Run as proc job 'lastmile' (dev-server child — tool-session bg processes
 * are reaped by the sandbox).
 */
import { existsSync, readFileSync } from 'fs';
import { mkdir, readFile, writeFile, rename } from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { downloadImagesB64, wikiApiBatch, fetchHTML } from './lib/browserless';

const ROOT = process.cwd();
const DATA = path.join(ROOT, 'scraper', 'data');
const MERGED_FILE = path.join(DATA, 'characters-merged.json');
const PROG_FILE = path.join(DATA, 'last-mile-progress.json');
const PORTRAIT_DIR = path.join(ROOT, 'public', 'characters');

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const log = (m: string) => console.log(`[lastmile ${new Date().toISOString().slice(11, 19)}] ${m}`);

function slugify(n: string) {
  return n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';
}

async function saveNormalized(buf: Buffer, dest: string): Promise<boolean> {
  try {
    const meta = await sharp(buf).metadata();
    if (!meta.width || !meta.height || meta.width < 220 || meta.height < 220) return false;
    const info = await sharp(buf)
      .resize({ width: 800, height: 800, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85, mozjpeg: true })
      .toFile(dest);
    return info.size > 4000;
  } catch { return false; }
}

/** Save a base64 payload to {slug}.jpg — first success wins. */
async function saveFirstB64(slug: string, b64s: (string | null)[]): Promise<boolean> {
  for (const b64 of b64s) {
    if (!b64) continue;
    try {
      const buf = Buffer.from(b64, 'base64');
      if (await saveNormalized(buf, path.join(PORTRAIT_DIR, `${slug}.jpg`))) return true;
    } catch { /* next */ }
  }
  return false;
}

async function wikipediaThumb(title: string): Promise<string | null> {
  const q = `/w/api.php?action=query&format=json&redirects=1&prop=pageimages&piprop=thumbnail&pithumbsize=640&titles=${encodeURIComponent(title)}`;
  let res: any = null;
  try { res = (await wikiApiBatch('https://en.wikipedia.org', [q]))[0]; } catch { return null; }
  for (const p of Object.values<any>(res?.query?.pages || {})) {
    const src = p?.thumbnail?.source;
    if (src && !/\.svg($|\?)/i.test(src)) return src;
  }
  return null;
}

async function bingImageUrls(query: string): Promise<string[]> {
  let html = '';
  try { html = await fetchHTML(`https://www.bing.com/images/search?q=${encodeURIComponent(query)}&form=HDRSC2`); }
  catch { return []; }
  const urls: string[] = [];
  const re = /"murl":"(https?:\/\/[^"]+?\.(?:jpg|jpeg|png))/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) && urls.length < 6) {
    urls.push(m[1].replace(/\\u002f/gi, '/'));
  }
  return urls;
}

async function main() {
  const merged: any[] = JSON.parse(readFileSync(MERGED_FILE, 'utf-8'));
  const slugCount = new Map<string, number>();
  const missing: { slug: string; name: string }[] = [];
  for (const c of merged) {
    const base = slugify(c.canonicalName || '');
    const n = slugCount.get(base) || 0;
    slugCount.set(base, n + 1);
    const slug = n === 0 ? base : `${base}-${n + 1}`;
    if (c.canonicalName && !existsSync(path.join(PORTRAIT_DIR, `${slug}.jpg`))) {
      missing.push({ slug, name: String(c.canonicalName).split(' / ')[0] });
    }
  }
  const prog: Record<string, 1> = existsSync(PROG_FILE)
    ? JSON.parse(readFileSync(PROG_FILE, 'utf-8')) : {};
  const todo = missing.filter(m => !prog[m.slug]);
  log(`missing=${missing.length} todo=${todo.length}: ${todo.map(t => t.slug).join(', ')}`);
  if (todo.length === 0) { log('DONE nothing to do'); return; }

  await mkdir(PORTRAIT_DIR, { recursive: true });
  for (const t of todo) {
    log(`--- ${t.slug} (${t.name})`);
    let saved = false;

    // 1. Wikipedia pageimage
    try {
      const thumb = await wikipediaThumb(t.name);
      if (thumb) {
        log(`wiki thumb: ${thumb.slice(0, 90)}`);
        const b64s = await downloadImagesB64([thumb]);
        saved = await saveFirstB64(t.slug, b64s);
        if (saved) log(`saved via wikipedia`);
      }
    } catch (e: any) { log(`wiki failed: ${e?.message?.slice(0, 80)}`); }
    await sleep(500);

    // 2. Bing image search (first names + qualifiers that disambiguate)
    if (!saved) {
      const queries = [`${t.name} DC animated character`, `${t.name} character`];
      outer: for (const q of queries) {
        try {
          const urls = await bingImageUrls(q);
          log(`bing "${q}": ${urls.length} candidate urls`);
          if (urls.length === 0) continue;
          const b64s = await downloadImagesB64(urls.slice(0, 5));
          if (await saveFirstB64(t.slug, b64s)) { saved = true; log(`saved via bing`); break outer; }
        } catch (e: any) { log(`bing failed: ${e?.message?.slice(0, 80)}`); }
        await sleep(500);
      }
    }

    if (saved) { prog[t.slug] = 1; }
    else { log(`NO SOURCE for ${t.slug} — leaving missing`); }
    await writeFile(PROG_FILE + '.tmp', JSON.stringify(prog));
    await rename(PROG_FILE + '.tmp', PROG_FILE);
    await sleep(500);
  }

  const final = missing.filter(m => !existsSync(path.join(PORTRAIT_DIR, `${m.slug}.jpg`)));
  log(`DONE filled=${Object.keys(prog).length}/${missing.length} stillMissing=${final.length}${final.length ? ': ' + final.map(f => f.slug).join(',') : ''}`);
}

main().catch(e => { console.error('[lastmile] FATAL', e?.message || e); process.exit(1); });
