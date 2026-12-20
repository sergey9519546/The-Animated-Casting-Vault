/**
 * Rebuild scraper/data/images.json so it matches reality on disk.
 *
 * Why: the manifest decayed (128 keys vs 1,363 jpgs). The image worker
 * self-heals on its next run, but until then every consumer of the manifest
 * (and the pipeline counters) sees stale state. This script:
 *   1. adds a `recovered-from-disk` entry for every jpg with no manifest key
 *      (the worker treats those as done — no wasted re-search);
 *   2. resets entries whose url is a real source but the jpg is missing
 *      (VLM-purged portraits) back to url:'' so the worker re-fetches them;
 *   3. leaves genuine retries (url:'') and skipped-bad-pick alone.
 *
 * Idempotent. Run: bun run scripts/rebuild-images-manifest.ts
 */
import { readdir, readFile, writeFile } from 'fs/promises';
import path from 'path';

const DATA = path.join(process.cwd(), 'scraper', 'data');
const IMG = path.join(process.cwd(), 'public', 'characters');
const MANIFEST = path.join(DATA, 'images.json');

interface ManifestEntry { url: string; source: string; w: number; h: number; query: string; score: number; vlm?: string }

async function main() {
  const manifest: Record<string, ManifestEntry> = JSON.parse(await readFile(MANIFEST, 'utf-8'));
  const files = (await readdir(IMG)).filter(f => f.endsWith('.jpg')).map(f => f.replace(/\.jpg$/, ''));
  const disk = new Set(files);

  let added = 0, reset = 0;
  // 1. jpgs missing from the manifest → recovered-from-disk
  for (const slug of files) {
    if (!manifest[slug]?.url) {
      manifest[slug] = { url: 'recovered-from-disk', source: '', w: 0, h: 0, query: '', score: 0 };
      added++;
    }
  }
  // 2. manifest says "have image" but the jpg is gone → back to the retry queue
  for (const [slug, m] of Object.entries(manifest)) {
    const claimed = m.url && m.url !== 'recovered-from-disk' && m.url !== 'skipped-bad-pick';
    if (claimed && !disk.has(slug)) {
      manifest[slug] = { url: '', source: '', w: 0, h: 0, query: m.query || '', score: -1 };
      reset++;
    }
  }
  await writeFile(MANIFEST, JSON.stringify(manifest));
  const done = Object.values(manifest).filter(m => m.url && m.url !== 'recovered-from-disk' && m.url !== 'skipped-bad-pick').length;
  const pending = Object.values(manifest).filter(m => !m.url).length;
  console.log(`[manifest] jpgs on disk: ${disk.size}; manifest keys: ${Object.keys(manifest).length}`);
  console.log(`[manifest] added recovered-from-disk: ${added}; reset missing-jpg entries to retry: ${reset}`);
  console.log(`[manifest] state: ${done} with real url, ${pending} pending retry, ${Object.keys(manifest).length - done - pending} recovered/skipped`);
}
main();
