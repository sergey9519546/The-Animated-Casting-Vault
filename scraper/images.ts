/**
 * Image pipeline: search + download a real web image for every character.
 * - Resume-safe (skips already-done via manifest)
 * - Rate-limit aware (429 backoff)
 * - Scores candidates: portrait/square preferred, min size, source quality, no reuse across characters
 * Output: public/characters/{slug}.jpg + scraper/data/images.json manifest
 */
import { mkdir } from 'fs/promises';
import { existsSync } from 'fs';

// prevent Bun from exiting on stray async errors — log & continue
process.on('unhandledRejection', (reason: any) => {
  console.log('UNHANDLED-REJECTION (suppressed):', String(reason?.message || reason).substring(0, 120));
});
process.on('uncaughtException', (err: any) => {
  console.log('UNCAUGHT-EXCEPTION (suppressed):', String(err?.message || err).substring(0, 120));
});

const MERGED = JSON.parse(await Bun.file(`${import.meta.dir}/data/characters-merged.json`).text());
const IMG_DIR = `${import.meta.dir}/../public/characters`;
const MANIFEST = `${import.meta.dir}/data/images.json`;
const CONCURRENCY = 2;
const MIN_REQUEST_GAP_MS = 3000;  // global pacing between search calls
const COOLDOWN_429_MS = 30000;     // global pause on rate-limit

interface ManifestEntry { url: string; source: string; w: number; h: number; query: string; score: number }
let manifest: Record<string, ManifestEntry> = {};
if (existsSync(MANIFEST)) manifest = JSON.parse(await Bun.file(MANIFEST).text());

// belt & suspenders: rebuild manifest entries for images already on disk
const diskImages = await Array.fromAsync(new Bun.Glob('*.jpg').scan({ cwd: IMG_DIR })).catch(() => [] as string[]);
let rebuilt = 0;
for (const f of diskImages) {
  const slug = f.replace(/\.jpg$/, '');
  if (!manifest[slug]) { manifest[slug] = { url: 'recovered-from-disk', source: '', w: 0, h: 0, query: '', score: 0 }; rebuilt++; }
}
// entries recovered from disk count as done unless a real URL is known (url '' = retry)
// NOTE: 'recovered-from-disk' counts as done to avoid re-processing
let manifestDirty = false;
async function saveManifest(force = false) {
  if (force || manifestDirty) { await Bun.write(MANIFEST, JSON.stringify(manifest, null, 0)); manifestDirty = false; }
}

const SHOW_QUERY_NAMES: Record<string, string> = {
  btas: 'Batman The Animated Series',
  tnba: 'The New Batman Adventures',
  beyond: 'Batman Beyond',
  stas: 'Superman The Animated Series',
  spiderman: 'Spider-Man 1994 The Animated Series',
  jl: 'Justice League animated',
  batman2004: 'The Batman 2004 animated series',
  jlu: 'Justice League Unlimited',
};

function slugify(name: string): string {
  return name.toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/--+/g, '-')
    .substring(0, 60) || 'character';
}

// unique slug assignment
const slugCount = new Map<string, number>();
function uniqueSlug(name: string): string {
  const base = slugify(name);
  const n = slugCount.get(base) || 0;
  slugCount.set(base, n + 1);
  return n === 0 ? base : `${base}-${n + 1}`;
}

async function createZai() {
  const { default: ZAI } = await import('z-ai-web-dev-sdk');
  return ZAI.create();
}

function scoreImage(w: number, h: number, url: string, source: string): number {
  if (w < 240 || h < 240) return -1;
  const aspect = w / h;
  let score = 0;
  // portrait/square strongly preferred for character cards
  if (aspect >= 0.55 && aspect <= 1.3) score += 40;
  else if (aspect < 0.55) score += 15; // very tall
  else if (aspect <= 2.0) score += 10; // landscape ok
  else score -= 10; // very wide banner, likely article header
  // resolution bonus
  const area = w * h;
  if (area > 500_000) score += 20; else if (area > 150_000) score += 12; else if (area > 60_000) score += 5;
  // source quality hints
  const s = (source || '').toLowerCase() + url.toLowerCase();
  if (/fandom|wikia|dc|wikipedia/.test(s)) score += 12;
  if (/cbr|screenrant|collider|imdb|roger|variety/.test(s)) score += 6;
  if (/ebay|etsy|amazon|alibaba/.test(s)) score -= 25;  // merch
  if (/youtube/.test(s)) score -= 8;
  if (/pinterest/.test(s)) score -= 3;
  return score;
}

const usedUrls = new Set<string>(Object.values(manifest).map(m => m.url));

// global pacing + cooldown
let lastRequestAt = 0;
let cooldownUntil = 0;
async function pacedWait() {
  // wait out any active cooldown
  while (Date.now() < cooldownUntil) {
    await new Promise(r => setTimeout(r, Math.min(cooldownUntil - Date.now(), 5000) + 50));
  }
  const gap = lastRequestAt + MIN_REQUEST_GAP_MS - Date.now();
  if (gap > 0) await new Promise(r => setTimeout(r, gap));
  lastRequestAt = Date.now();
}

let zai: any;
let done = 0, ok = 0, failed = 0;
const queue: { slug: string; query: string }[] = [];

async function processChar(item: { slug: string; query: string }) {
  // search with 429-aware retries
  let results: any[] = [];
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await pacedWait();
      const r = await zai.images.search.create({ query: item.query, count: 6, gl: 'us', rank: false });
      if (r.success && r.results?.length) { results = r.results; break; }
      if (r.success && (!r.results || r.results.length === 0)) break; // no results, don't retry
      throw new Error(r.error || 'failed');
    } catch (e: any) {
      const msg = e.message || '';
      if (msg.includes('429') || msg.includes('Too many')) {
        cooldownUntil = Math.max(cooldownUntil, Date.now() + COOLDOWN_429_MS);
        await new Promise(res => setTimeout(res, COOLDOWN_429_MS * (attempt + 1) / 2));
      } else if (attempt < 3) {
        await new Promise(res => setTimeout(res, 2500 * (attempt + 1)));
      } else break;
    }
  }
  // download & score candidates
  const candidates: { buf: ArrayBuffer; m: ManifestEntry }[] = [];
  for (const res of results.slice(0, 5)) {
    try {
      const w = parseInt(String(res.original_width || '0').replace('px', '')) || 0;
      const h = parseInt(String(res.original_height || '0').replace('px', '')) || 0;
      if (usedUrls.has(res.original_url)) continue;
      const sc = scoreImage(w, h, res.original_url, res.source || '');
      if (sc < 0) continue;
      const resp = await fetch(res.original_url, { signal: AbortSignal.timeout(20000) });
      if (!resp.ok) continue;
      const buf = await resp.arrayBuffer();
      if (buf.byteLength < 5000) continue;
      // verify it's an image (magic bytes)
      const head = new Uint8Array(buf.slice(0, 12));
      const isJpg = head[0] === 0xff && head[1] === 0xd8;
      const isPng = head[0] === 0x89 && head[1] === 0x50;
      const isWebp = head[8] === 0x57 && head[9] === 0x45;
      if (!isJpg && !isPng && !isWebp) continue;
      candidates.push({ buf, m: { url: res.original_url, source: res.source || '', w, h, query: item.query, score: sc } });
      if (candidates.length >= 3) break;
    } catch { /* skip candidate */ }
  }
  if (candidates.length === 0) {
    failed++;
    manifest[item.slug] = { url: '', source: '', w: 0, h: 0, query: item.query, score: -1 };
    manifestDirty = true;
    return false;
  }
  candidates.sort((a, b) => b.m.score - a.m.score);
  const best = candidates[0];
  await Bun.write(`${IMG_DIR}/${item.slug}.jpg`, best.buf);
  manifest[item.slug] = best.m;
  usedUrls.add(best.m.url);
  manifestDirty = true;
  ok++;
  console.log(`ok=${ok} fail=${failed} done=${done} remain=${queue.length} :: ${item.slug} @ ${new Date().toISOString().substring(11, 19)}`);
  await saveManifest();
  return true;
}

async function worker() {
  while (queue.length > 0) {
    const item = queue.shift();
    if (!item) break;
    try {
      await processChar(item);
    } catch (e: any) {
      failed++;
      console.log(`ERR ${item.slug}: ${e.message?.substring(0, 80)}`);
    }
    done++;
    if (done % 25 === 0) {
      await saveManifest(true);
    }
  }
  await saveManifest(true);
}

async function main() {
  await mkdir(IMG_DIR, { recursive: true });
  zai = await createZai();

  // PASS 1: assign slugs in ORIGINAL merged order (stable across runs — resume depends on it)
  for (const c of MERGED) {
    const name = (c.canonicalName || '').split(' / ')[0].trim();
    if (!name) continue;
    c.imgSlug = uniqueSlug(c.canonicalName);
  }
  await Bun.write(`${import.meta.dir}/data/characters-with-slugs.json`, JSON.stringify(MERGED, null, 1));

  // PASS 2: build prioritized queue (main -> recurring -> multi-show -> multi-incarnation)
  const tierRank: Record<string, number> = { main: 0, recurring: 1, guest: 2 };
  const priority = (c: any): number[] => [
    tierRank[c.tier] ?? 3,
    -(c.appearances?.length || 0),
    -(c.incarnations || 0),
  ];
  const sorted = [...MERGED].filter((c: any) => c.imgSlug).sort((a, b) => {
    const pa = priority(a), pb = priority(b);
    for (let i = 0; i < pa.length; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
  });

  for (const c of sorted) {
    const name = (c.canonicalName || '').split(' / ')[0].trim();
    // primary show for context (highest tier, then first)
    const secRank: Record<string, number> = { main: 0, recurring: 1, guest: 2 };
    const apps = [...(c.appearances || [])].sort((a: any, b: any) => (secRank[a.section] ?? 3) - (secRank[b.section] ?? 3));
    let query: string;
    if (apps.length > 0 && SHOW_QUERY_NAMES[apps[0].show]) {
      query = `${name} ${SHOW_QUERY_NAMES[apps[0].show]} ${c.franchise === 'Marvel' ? 'Marvel' : 'DC'} animated character`;
    } else if (c.franchise === 'Marvel') {
      query = `${name} Marvel Spider-Man animated character`;
    } else {
      query = `${name} DC Comics character`;
    }
    if (manifest[c.imgSlug]?.url) continue; // already done (real url or recovered-from-disk)
    queue.push({ slug: c.imgSlug, query });
  }

  const total = queue.length;
  console.log(`Characters needing images: ${total} (skipped ${MERGED.length - total} already done; rebuilt ${rebuilt} from disk)`);
  // stagger worker starts to avoid burst 429
  await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) =>
    new Promise(res => setTimeout(res, i * 4000)).then(() => worker())
  ));
  await saveManifest(true);
  console.log(`\nDONE: ok=${ok} failed=${failed} of ${total}`);
}

main();
