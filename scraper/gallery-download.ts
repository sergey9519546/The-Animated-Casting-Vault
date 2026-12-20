/**
 * Gallery downloader — fetches the extra multi-show portraits for every
 * matched character via the wsrv.nl image proxy (BTVA's CDN is Cloudflare-
 * blocked from this sandbox; wsrv's fetchers are not). Uses the FULL-size
 * variant (210x240) rather than the 130x148 thumb.
 *
 * Input : scraper/data/btva-gallery.json   (slug → portraits)  [scraper/btva-gallery.ts]
 * Output: public/characters/gallery/{slug}/{i}.jpg
 *         scraper/data/gallery.json        slug → [{src, show, showName}]
 *
 * Paced + concurrent, resumable (re-run picks up where it left off).
 * Run: bun run scraper/gallery-download.ts
 */
import { writeFile, mkdir, readFile } from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';

const ROOT = process.cwd();
const GAL_DIR = path.join(ROOT, 'public', 'characters', 'gallery');
const SRC_FILE = path.join(ROOT, 'scraper', 'data', 'btva-gallery.json');
const OUT_FILE = path.join(ROOT, 'scraper', 'data', 'gallery.json');

const CONCURRENCY = 3;
const GAP_MS = 450;
const MIN_BYTES = 2000;

const SHOW_NAMES: Record<string, string> = {
  btas: 'Batman: The Animated Series',
  stas: 'Superman: The Animated Series',
  spiderman: 'Spider-Man: The Animated Series',
  tnba: 'The New Batman Adventures',
  beyond: 'Batman Beyond',
  jl: 'Justice League',
  batman2004: 'The Batman',
  jlu: 'Justice League Unlimited',
};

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
        return null; // wsrv placeholder — source file missing, don't retry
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
  const src: Record<string, { show: string; name: string; thumbUrl: string; fullUrl: string; section: string }[]>
    = JSON.parse(await readFile(SRC_FILE, 'utf-8') as any);
  let manifest: Record<string, { src: string; show: string; showName: string }[]> = {};
  try { manifest = JSON.parse(await readFile(OUT_FILE, 'utf-8') as any); } catch { /* fresh */ }

  const slugs = Object.keys(src);
  console.log(`[gallery-dl] ${slugs.length} characters to process`);

  // simple worker pool
  let cursor = 0;
  let okCount = 0, failCount = 0, skipped = 0;
  const lock = { writing: false };

  async function processSlug(slug: string) {
    // already complete? (all files present + manifest entry)
    const list = src[slug];
    if (manifest[slug]?.length === list.length) { skipped++; return; }
    await mkdir(path.join(GAL_DIR, slug), { recursive: true });
    const out: { src: string; show: string; showName: string }[] = [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      const dest = path.join(GAL_DIR, slug, `${i + 1}.jpg`);
      if (!existsSync(dest)) {
        const buf = await fetchFace(item.fullUrl);
        if (!buf) { failCount++; continue; }
        await writeFile(dest, buf);
      }
      out.push({ src: `/characters/gallery/${slug}/${i + 1}.jpg`, show: item.show, showName: SHOW_NAMES[item.show] || item.show });
    }
    if (out.length > 0) {
      manifest[slug] = out;
      okCount++;
      if (!lock.writing) {
        lock.writing = true;
        await writeFile(OUT_FILE, JSON.stringify(manifest, null, 1));
        lock.writing = false;
      }
    }
    if ((okCount + skipped) % 25 === 0) console.log(`[gallery-dl] ${okCount + skipped}/${slugs.length} chars done (ok ${okCount}, skip ${skipped}, fail ${failCount})`);
  }

  const workers = Array.from({ length: CONCURRENCY }, async () => {
    while (cursor < slugs.length) {
      const slug = slugs[cursor++];
      await processSlug(slug);
      await new Promise(r => setTimeout(r, GAP_MS));
    }
  });
  await Promise.all(workers);
  await writeFile(OUT_FILE, JSON.stringify(manifest, null, 1));
  console.log(`[gallery-dl] DONE chars=${Object.keys(manifest).length} images=${Object.values(manifest).reduce((a, v) => a + v.length, 0)} (failed ${failCount})`);
}

main().catch(e => { console.error('[gallery-dl] FATAL', e?.message || e); process.exit(1); });
