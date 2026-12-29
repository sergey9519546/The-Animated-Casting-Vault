/**
 * btas-connections.ts — BTAS wiki connections re-crawl.
 *
 * The uploaded BTAS crawl (upload/batman_animated_series_scrape (1).json,
 * 668 characters from batmantheanimatedseries.fandom.com) flattened wiki
 * links to plain text, so character-to-character connections were lost.
 * This script re-fetches each character page as HTML through ZAI page_reader
 * and extracts:
 *   - connections: in-prose links to other character articles (+context)
 *   - infobox: label/value map (relatives, affiliation, aliases, …)
 *   - images: infobox + gallery image URLs (refresh only)
 *
 * Output: scraper/data/wiki-crawls/btas-connections.json
 *   { crawledAt, pages: { [title]: { url, connections[], infobox{}, images[] } } }
 * Resume: scraper/data/btas-conn-progress.json (title → done), raw HTML cache
 * in scraper/raw/btas2/.
 *
 * Usage: bun scraper/btas-connections.ts [status]   (env BTAS_CONN_SMOKE=1 → 10 pages)
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import path from 'path';
import { prFetch, prStats } from './lib/page-reader';
import { parseCharacterPage } from './dcau-crawl2';

const SRC = path.join('/home/z/my-project', 'upload', 'batman_animated_series_scrape (1).json');
const OUT_PATH = path.join('/home/z/my-project', 'scraper', 'data', 'wiki-crawls', 'btas-connections.json');
const PROG_PATH = path.join('/home/z/my-project', 'scraper', 'data', 'btas-conn-progress.json');
const RAW_DIR = path.join('/home/z/my-project', 'scraper', 'raw', 'btas2');
const LOG_PATH = path.join('/home/z/my-project', 'scraper', 'logs', 'btas-connections.log');

mkdirSync(RAW_DIR, { recursive: true });
mkdirSync(path.dirname(OUT_PATH), { recursive: true });
mkdirSync(path.dirname(LOG_PATH), { recursive: true });

const SMOKE = process.env.BTAS_CONN_SMOKE === '1';
const SMOKE_LIMIT = 10;

function log(msg: string) {
  const line = `[btas-conn ${new Date().toISOString().slice(11, 19)}] ${msg}`;
  console.log(line);
  try { appendFileSync(LOG_PATH, line + '\n'); } catch { /* ignore */ }
}
const hb = (m: string) => log(m);

function saveJsonAtomic(file: string, data: any) {
  const tmp = `${file}.tmp${process.pid}`;
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, file);
}
function loadJson(file: string): any | null {
  try { return JSON.parse(readFileSync(file, 'utf-8')); } catch { return null; }
}
function hash36(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
function cachePut(url: string, html: string) {
  try { writeFileSync(path.join(RAW_DIR, `${url.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-90)}-${hash36(url)}.html`), html); } catch { /* ignore */ }
}
function cacheGet(url: string): string | null {
  try { return readFileSync(path.join(RAW_DIR, `${url.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-90)}-${hash36(url)}.html`), 'utf-8'); } catch { return null; }
}

async function main() {
  if ((process.argv[2] || '') === 'status') {
    const out = loadJson(OUT_PATH);
    const pages = out?.pages || {};
    const withConn = Object.values(pages).filter((p: any) => (p.connections || []).length).length;
    log(`pages=${Object.keys(pages).length} withConnections=${withConn}`);
    return;
  }

  const src = loadJson(SRC);
  const chars: any[] = Array.isArray(src) ? src : src?.characters || [];
  if (!chars.length) { log('source crawl file missing/empty'); process.exit(1); }
  log(`source titles: ${chars.length}`);

  const progress: Record<string, boolean> = loadJson(PROG_PATH) || {};
  const out = loadJson(OUT_PATH) || { crawledAt: new Date().toISOString(), pages: {} };
  if (!out.pages) out.pages = {};

  let done = 0;
  for (const c of chars) {
    const title: string = c.title || c?.meta?.title;
    const url: string = c.sourceUrl || `https://batmantheanimatedseries.fandom.com/wiki/${title.replace(/ /g, '_')}`;
    if (!title || progress[title]) continue;
    if (SMOKE && done >= SMOKE_LIMIT) break;

    let html = cacheGet(url);
    if (!html || html.length < 500) {
      html = await prFetch(url, { heartbeat: hb });
      if (html && html.length > 500) cachePut(url, html);
    }
    if (!html) { log(`FAILED: ${title}`); continue; }

    const rec = parseCharacterPage(title, url, html);
    out.pages[title] = {
      url,
      connections: rec.connections,
      infobox: rec.infobox,
      images: rec.images.slice(0, 10),
    };
    progress[title] = true;
    done++;
    if (done % 5 === 0) {
      out.crawledAt = new Date().toISOString();
      saveJsonAtomic(OUT_PATH, out);
      saveJsonAtomic(PROG_PATH, progress);
      log(`${done} pages (running total ${Object.keys(out.pages).length})`);
    }
  }
  out.crawledAt = new Date().toISOString();
  saveJsonAtomic(OUT_PATH, out);
  saveJsonAtomic(PROG_PATH, progress);
  const withConn = Object.values(out.pages).filter((p: any) => (p.connections || []).length).length;
  log(`COMPLETE: ${Object.keys(out.pages).length} pages, ${withConn} with connections — prStats ${JSON.stringify(prStats)}`);
  try { appendFileSync(LOG_PATH, '[btas-conn] COMPLETE\n'); } catch { /* ignore */ }
}

if (import.meta.main) {
  main().catch((e) => { log(`FATAL ${e?.message || e}`); process.exit(1); });
}
