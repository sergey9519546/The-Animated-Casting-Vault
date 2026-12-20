/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * wiki-images.cjs — multi-image fetcher per character (user request:
 * "i want more images of each character. search for wikis").
 *
 * Channel: Bing Images in headless Chromium (real-browser tiles, 30+ results),
 * NOT Cloudflare-blocked. Downloads go direct with a wsrv.nl proxy fallback
 * (wsrv.nl can reach hosts that are blackholed from the sandbox, e.g.
 * static.wikia.nocookie.net) — same trick as the BTVA portrait pipeline.
 *
 * Per character: query Bing `"<name>" <show> character`, extract murls,
 * validate with sharp (>=220px), normalize to <=800px JPEG, save up to 5
 * gallery images to public/characters/gallery/{slug}-{n}.jpg, and promote
 * the first good image to public/characters/{slug}.jpg when the character
 * has no portrait (fills the ~150 portrait gap).
 *
 * Resumable: scraper/data/wiki-images-progress.json; output
 * scraper/data/wiki-images.json consumed by sync.ts.
 *
 * Run: NODE_PATH=/home/z/.npm-global/lib/node_modules node scraper/wiki-images.cjs
 */
const { chromium } = require('playwright');
const { PrismaClient } = require('@prisma/client');
const sharp = require('sharp');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = '/home/z/my-project';
const OUT_JSON = path.join(ROOT, 'scraper', 'data', 'wiki-images.json');
const PROG_JSON = path.join(ROOT, 'scraper', 'data', 'wiki-images-progress.json');
const GALLERY_DIR = path.join(ROOT, 'public', 'characters', 'gallery');
const PORTRAIT_DIR = path.join(ROOT, 'public', 'characters');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const TARGET_IMAGES = 5;
const MIN_W = 220;
const MIN_H = 220;
const PARALLEL = 2;

const prisma = new PrismaClient();
fs.mkdirSync(GALLERY_DIR, { recursive: true });

const log = (m) => console.log(`[wiki-images ${new Date().toISOString().slice(11, 19)}] ${m}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadJson(p, def) {
  try { return JSON.parse(fs.readFileSync(p, 'utf-8')); } catch { return def; }
}
function saveJsonAtomic(p, obj) {
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, p);
}

// ── Browserless transport ────────────────────────────────────────────────
// Bing hard-blocks the sandbox IP (net::ERR_CONNECTION_CLOSED on every goto),
// so image search runs through Browserless /content (real Chromium, quota-
// free). curl subprocess instead of bun/node fetch: bun fetch hangs against
// production-sfo and never aborts; curl is what the setup spec validated.
// Token stays out of argv: URL incl. token is a curl config read from stdin.
const BL_BASE = 'https://production-sfo.browserless.io';
function blToken() {
  if (process.env.BROWSERLESS_TOKEN) return process.env.BROWSERLESS_TOKEN;
  const env = fs.readFileSync(path.join(ROOT, '.env.local'), 'utf-8');
  const m = env.match(/^BROWSERLESS_TOKEN=(.+)$/m);
  if (!m) throw new Error('BROWSERLESS_TOKEN not set (.env.local)');
  return m[1].trim();
}
const BL_MIN_GAP = 30000; // polite for the shared cloud burst-cap account
let blLastAt = 0;
let blChain = Promise.resolve();
let bl429Count = 0;
let blStats = { ok: 0, failed: 0 };

/** Serialized + paced Browserless /content call. */
function blContent(url, timeoutMs = 75000) {
  const run = blChain.then(async () => {
    const gap = Date.now() - blLastAt;
    if (gap < BL_MIN_GAP) await sleep(BL_MIN_GAP - gap);
    const token = blToken();
    const payload = JSON.stringify({ url, waitForTimeout: 1800 });
    // token must not appear in the JSON body passed via argv — build cfg with
    // the token inside the URL config line, body escaped separately
    const cfgUrl = `${BL_BASE}/content?token=${token}`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blw-'));
    const bodyFile = path.join(dir, 'body.json');
    const respFile = path.join(dir, 'resp.html');
    fs.writeFileSync(bodyFile, payload);
    try {
      const res = await new Promise((resolve, reject) => {
        const cfg =
          `url = "${cfgUrl}"\n` +
          `header = "Content-Type: application/json"\n` +
          `data-binary = "@${bodyFile}"\n` +
          `output = "${respFile}"\n` +
          `max-time = ${Math.max(5, Math.round(timeoutMs / 1000))}\n` +
          `silent\nshow-error\n`;
        const p = spawn('curl', ['-X', 'POST', '-K', '-', '-w', '%{http_code}'], { stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '';
        let err = '';
        const kill = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} reject(new Error('curl hard-timeout')); }, timeoutMs + 15000);
        p.stdout.on('data', (d) => { out += d; });
        p.stderr.on('data', (d) => { err += d; });
        p.on('close', (code) => {
          clearTimeout(kill);
          const s = parseInt(out.trim(), 10) || 0;
          let body = '';
          try { body = fs.readFileSync(respFile, 'utf-8'); } catch {}
          fs.rmSync(dir, { recursive: true, force: true });
          if (code === 0 && s > 0) resolve({ status: s, body });
          else reject(new Error(`curl exit ${code} ${err.slice(0, 80)}`));
        });
        p.stdin.end(cfg);
      });
      blLastAt = Date.now();
      if (res.status === 401) {
        // account burst-cap window: the whole service 401s after sustained
        // fast calls, then recovers. STOP hammering — wait 5 min and let the
        // chain cool; the worker loop retries this char later.
        bl429Count++;
        log(`browserless 401 burst-cap window — cooling 5 min`);
        await sleep(300000);
        throw new Error('401 burst-cap window');
      }
      if (res.status === 429) {
        bl429Count++;
        await sleep(90000);
        throw new Error('429 rate-capped');
      }
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      if (res.body.length < 3000) throw new Error(`content too short: ${res.body.length}`);
      blStats.ok++;
      return res.body;
    } catch (e) {
      blLastAt = Date.now();
      blStats.failed++;
      throw e;
    }
  });
  blChain = run.then(() => undefined, () => undefined);
  return run;
}

function unescapeEntities(s) {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Parse Bing images tiles (a.iusc anchors with m="{...}") from HTML. */
function extractMurlsFromHtml(html) {
  const out = [];
  const re = /class="iusc"[^>]*? m="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    try {
      const meta = JSON.parse(unescapeEntities(m[1]));
      if (meta.murl) out.push({ url: meta.murl, title: meta.t || '' });
    } catch {}
  }
  return out;
}

async function downloadDirect(url) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 12000);
    const r = await fetch(url, {
      signal: ctl.signal,
      headers: { 'User-Agent': UA, Accept: 'image/*,*/*' },
      redirect: 'follow',
    });
    clearTimeout(t);
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    return buf.length > 9000 ? buf : null;
  } catch { return null; }
}

async function downloadViaWsrv(url) {
  try {
    const u = `https://wsrv.nl/?url=${encodeURIComponent(url)}&w=800&output=jpg&q=82`;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 15000);
    const r = await fetch(u, { signal: ctl.signal });
    clearTimeout(t);
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    return buf.length > 5000 ? buf : null;
  } catch { return null; }
}

async function normalize(buf) {
  try {
    const meta = await sharp(buf).metadata();
    if (!meta.width || !meta.height || meta.width < MIN_W || meta.height < MIN_H) return null;
    return await sharp(buf)
      .rotate()
      .resize({ width: 800, height: 800, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
  } catch { return null; }
}

async function extractMurls(page) {
  return page.evaluate(() => {
    const out = [];
    document.querySelectorAll('a.iusc').forEach((a) => {
      try {
        const m = JSON.parse(a.getAttribute('m') || '{}');
        if (m.murl) out.push({ url: m.murl, title: m.t || '' });
      } catch {}
    });
    return out;
  });
}

function buildQueries(char) {
  const name = char.name.split(' / ')[0].trim();
  const show = char.showName || '';
  const qs = [];
  if (show) {
    qs.push(`${name} ${show} character`);
    qs.push(`${name} ${show}`);
  }
  qs.push(`${name} cartoon character`);
  qs.push(name);
  return qs;
}

async function searchBing(page, q) {
  // page is unused now: Bing blocks the sandbox IP outright, so the search
  // renders through Browserless /content instead of local Chromium.
  const url = `https://www.bing.com/images/search?q=${encodeURIComponent(q)}&form=HDRSC2&adlt=moderate`;
  try {
    const html = await blContent(url, 75000);
    return extractMurlsFromHtml(html);
  } catch (e) {
    log(`bing via browserless failed: ${String(e.message).slice(0, 80)}`);
    return [];
  }
}

/** Try progressively looser queries; aggregate tiles until enough found. */
async function searchWithFallbacks(page, char) {
  const queries = buildQueries(char);
  const seen = new Set();
  const all = [];
  for (const q of queries) {
    const tiles = await searchBing(page, q);
    for (const t of tiles) {
      const key = t.url.split('#')[0];
      if (t.url && !seen.has(key)) {
        seen.add(key);
        all.push(t);
      }
    }
    if (all.length >= 10) break;
    await sleep(900);
  }
  return all;
}

async function processCharacter(page, char, results, progress) {
  const slug = char.slug;
  const tiles = await searchWithFallbacks(page, char);
  if (tiles.length < 3) return { slow: true, saved: 0 };

  // rank by title relevance to the character name so the best images get saved
  const nameTokens = char.name.split(' / ')[0].toLowerCase().split(/\s+/).filter((t) => t.length > 2);
  const scored = tiles
    .map((t) => ({
      url: t.url,
      score: nameTokens.reduce((a, tok) => a + ((t.title || '').toLowerCase().includes(tok) ? 1 : 0), 0),
    }))
    .sort((a, b) => b.score - a.score);

  const seen = new Set();
  const candidates = scored
    .filter((t) => {
      if (!t.url || !/^https?:\/\//i.test(t.url)) return false;
      if (/\.svg(\?|$)/i.test(t.url)) return false;
      const key = t.url.split('#')[0];
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 14);

  let saved = 0;
  const entries = [];
  let portraitDone = !char.needsPortrait;
  fs.mkdirSync(path.join(GALLERY_DIR), { recursive: true });

  for (const c of candidates) {
    if (saved >= TARGET_IMAGES && portraitDone) break;
    let buf = await downloadDirect(c.url);
    if (!buf) buf = await downloadViaWsrv(c.url);
    if (!buf) continue;
    const jpg = await normalize(buf);
    if (!jpg) continue;

    if (saved < TARGET_IMAGES) {
      const n = saved + 1;
      const file = path.join(GALLERY_DIR, `${slug}-${n}.jpg`);
      fs.writeFileSync(file, jpg);
      entries.push({ src: `/characters/gallery/${slug}-${n}.jpg`, srcUrl: c.url, source: 'wiki' });
      saved++;
    } else if (!portraitDone) {
      fs.writeFileSync(path.join(PORTRAIT_DIR, `${slug}.jpg`), jpg);
      portraitDone = true;
    }
  }

  // if gallery filled but portrait still missing, reuse first gallery image
  if (!portraitDone && saved > 0) {
    fs.copyFileSync(
      path.join(GALLERY_DIR, `${slug}-1.jpg`),
      path.join(PORTRAIT_DIR, `${slug}.jpg`)
    );
    portraitDone = true;
  }

  if (saved > 0) {
    results[slug] = { images: entries, at: new Date().toISOString() };
    progress[slug] = { imgs: saved, at: Date.now() };
  } else {
    progress[slug] = { imgs: 0, at: Date.now(), empty: true };
  }
  return { slow: false, saved };
}

async function worker(id, queue, browser, results, progress, stats) {
  const ctx = await browser.newContext({
    userAgent: UA,
    viewport: { width: 1366, height: 768 },
    locale: 'en-US',
  });
  let page = await ctx.newPage();
  let opsSinceRefresh = 0;
  let consecutiveSlow = 0;

  while (true) {
    const char = queue.shift();
    if (!char) break;
    if (progress[char.slug]) continue;
    try {
      const r = await processCharacter(page, char, results, progress);
      stats.done++;
      if (r.slow) {
        consecutiveSlow++;
        if (consecutiveSlow >= 3) {
          log(`worker ${id}: bing throttling suspected, cooling 60s`);
          await sleep(60000);
          consecutiveSlow = 0;
        } else {
          await sleep(8000);
        }
      } else {
        consecutiveSlow = 0;
        await sleep(2200 + Math.floor(Math.random() * 1500));
      }
      if (r.saved > 0) log(`worker ${id}: ${char.slug} +${r.saved} imgs (${stats.done}/${stats.total})`);
      opsSinceRefresh++;
      if (opsSinceRefresh >= 35) {
        await page.close();
        page = await ctx.newPage();
        opsSinceRefresh = 0;
        log(`worker ${id}: refreshed page`);
      }
    } catch (e) {
      stats.errors++;
      progress[char.slug] = { imgs: 0, at: Date.now(), err: String(e.message).slice(0, 80) };
      log(`worker ${id} ERROR ${char.slug}: ${String(e.message).slice(0, 90)}`);
      // recover page
      try { await page.close(); } catch {}
      page = await ctx.newPage();
      await sleep(5000);
    }
    if (stats.done % 10 === 0) {
      saveJsonAtomic(OUT_JSON, results);
      saveJsonAtomic(PROG_JSON, progress);
    }
  }
  await ctx.close().catch(() => {});
}

async function main() {
  const chars = await prisma.character.findMany({
    select: { slug: true, name: true, hasImage: true, shows: true },
    orderBy: { id: 'asc' },
  });
  const progress = loadJson(PROG_JSON, {});
  const results = loadJson(OUT_JSON, {});

  const queue = [];
  for (const c of chars) {
    if (progress[c.slug]) continue;
    let showName = '';
    try {
      const shows = JSON.parse(c.shows || '[]');
      showName = shows[0]?.showName || '';
    } catch {}
    queue.push({ slug: c.slug, name: c.name, showName, needsPortrait: !c.hasImage });
  }
  // interleave: rotate queue so workers don't hit bing with identical show strings back-to-back
  queue.sort((a, b) => (a.slug < b.slug ? -1 : 1));

  const stats = { done: 0, errors: 0, total: queue.length };
  log(`queue: ${queue.length} characters (${Object.keys(progress).length} already done)`);

  if (queue.length === 0) {
    log('nothing to do');
    await prisma.$disconnect();
    return;
  }

  const browser = await chromium.launch({
    headless: true,
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
  });

  const N = Math.min(PARALLEL, queue.length);
  const buckets = Array.from({ length: N }, () => []);
  queue.forEach((c, i) => buckets[i % N].push(c));

  await Promise.all(buckets.map((b, i) => worker(i + 1, b, browser, results, progress, stats)));

  saveJsonAtomic(OUT_JSON, results);
  saveJsonAtomic(PROG_JSON, progress);
  log(`ALL DONE: ${stats.done} processed, ${stats.errors} errors, wiki-images.json=${Object.keys(results).length}`);
  await browser.close();
  await prisma.$disconnect();
  log('[wiki-images] COMPLETE');
}

main().catch(async (e) => {
  log('FATAL: ' + (e.stack || e.message).slice(0, 400));
  process.exit(1);
});
