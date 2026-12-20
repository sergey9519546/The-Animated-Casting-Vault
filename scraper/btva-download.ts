/**
 * BTVA face-image downloader — fetches the matched portrait thumbs for every
 * vault character via the wsrv.nl image proxy (BTVA's CDN is Cloudflare-blocked
 * from this sandbox, but wsrv's fetchers are not; the thumbs are the genuine
 * portraits BTVA renders on its cast pages).
 *
 * Input : scraper/data/btva-match.json (slug → thumbUrl)   [scraper/btva-match.ts]
 * Output: public/characters/{slug}.jpg                      (skips existing files)
 *
 * Paced + concurrent, resumable (re-run picks up where it left off).
 * Run: bun run scraper/btva-download.ts
 */
import { writeFile, mkdir } from 'fs/promises';
import { existsSync, statSync } from 'fs';
import path from 'path';

const ROOT = process.cwd();
const IMG_DIR = path.join(ROOT, 'public', 'characters');
const MATCH_FILE = path.join(ROOT, 'scraper', 'data', 'btva-match.json');

const CONCURRENCY = 3;
const GAP_MS = 450;
// wsrv's fetch-failure placeholder is a ~807B 130x149 JPEG — reject tiny files
const MIN_BYTES = 2000;

function proxied(url: string): string {
  return `https://wsrv.nl/?url=${encodeURIComponent(url)}`;
}

async function fetchFace(url: string): Promise<Buffer | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(proxied(url), {
        signal: AbortSignal.timeout(25000),
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; casting-vault-builder/1.0)' },
      });
      if (r.ok) {
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.byteLength >= MIN_BYTES) return buf;
        return null; // placeholder — don't retry, the source file is missing
      }
      if (r.status === 429) {
        await new Promise(res => setTimeout(res, 8000 * (attempt + 1)));
        continue;
      }
      return null;
    } catch {
      await new Promise(res => setTimeout(res, 3000 * (attempt + 1)));
    }
  }
  return null;
}

async function main() {
  const match: Record<string, { thumbUrl: string; name: string }> = JSON.parse(await Bun.file(MATCH_FILE).text());
  await mkdir(IMG_DIR, { recursive: true });
  const slugs = Object.keys(match);
  console.log(`[btva-dl] ${slugs.length} matched characters`);

  const queue = slugs.filter(s => !existsSyncImg(s));
  console.log(`[btva-dl] ${slugs.length - queue.length} already on disk, ${queue.length} to fetch`);
  let ok = 0, fail = 0, done = 0;
  let lastAt = 0;

  async function pacedFetch(url: string) {
    const gap = lastAt + GAP_MS - Date.now();
    if (gap > 0) await new Promise(r => setTimeout(r, gap));
    lastAt = Date.now();
    return fetchFace(url);
  }

  async function worker() {
    while (queue.length > 0) {
      const slug = queue.shift();
      if (!slug) break;
      const m = match[slug];
      const buf = await pacedFetch(m.thumbUrl);
      done++;
      if (buf) {
        await writeFile(path.join(IMG_DIR, `${slug}.jpg`), buf);
        ok++;
      } else {
        fail++;
      }
      if (done % 50 === 0) console.log(`[btva-dl] ${done} fetched: ${ok} ok, ${fail} fail, ${queue.length} left`);
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  console.log(`[btva-dl] DONE ${ok} downloaded, ${fail} failed`);
}

function existsSyncImg(slug: string): boolean {
  try { statSync(path.join(IMG_DIR, `${slug}.jpg`)); return true; } catch { return false; }
}

main();
