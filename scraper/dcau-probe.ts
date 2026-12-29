/**
 * dcau-probe.ts — DCAU crawl Step A: probe the two fandom wikis and map
 * character categories for: TNBA, BTAS, Batman Beyond, Superman TAS,
 * + 4 movies (Phantasm 1993, SubZero 1998, Return of the Joker 2000,
 * Mystery of the Batwoman 2003).
 *
 * Output: scraper/data/dcau-crawl/probe.json (incremental, resumable).
 * All transport via scraper/lib/browserless.ts (curl-backed, verified).
 */
import { mkdirSync, writeFileSync, readFileSync } from 'fs';
import { wikiApiBatch, transportState } from './lib/browserless';

const OUT_DIR = 'scraper/data/dcau-crawl';
mkdirSync(OUT_DIR, { recursive: true });
const OUT = `${OUT_DIR}/probe.json`;

function loadPrev(): any {
  try { return JSON.parse(readFileSync(OUT, 'utf-8')); } catch { return {}; }
}

const DCAU = 'https://dcau.fandom.com';
const BTASW = 'https://batmantheanimatedseries.fandom.com';

const DCAU_QUERIES = [
  // subcategories of Category:Characters on the DCAU wiki
  '/api.php?action=query&list=categorymembers&cmtype=subcat&cmtitle=Category:Characters&cmlimit=500&format=json',
  // movie-related search: find the movie pages / their character listings
  '/api.php?action=query&list=search&srsearch=Mask%20of%20the%20Phantasm&srnamespace=0&srlimit=8&format=json',
  '/api.php?action=query&list=search&srsearch=SubZero&srnamespace=0&srlimit=8&format=json',
  '/api.php?action=query&list=search&srsearch=Return%20of%20the%20Joker&srnamespace=0&srlimit=8&format=json',
  '/api.php?action=query&list=search&srsearch=Mystery%20of%20the%20Batwoman&srnamespace=0&srlimit=8&format=json',
];

const BTAS_QUERIES = [
  '/api.php?action=query&list=categorymembers&cmtype=subcat&cmtitle=Category:Characters&cmlimit=500&format=json',
  '/api.php?action=query&list=categorymembers&cmtype=page&cmtitle=Category:Characters&cmlimit=500&format=json',
];

function extractMembers(r: any, type?: string): any[] {
  const q = r?.query?.categorymembers;
  if (!Array.isArray(q)) return [];
  return q.map((m: any) => ({ title: m.title, pageid: m.pageid }));
}
function extractSearch(r: any): any[] {
  const q = r?.query?.search;
  if (!Array.isArray(q)) return [];
  return q.map((m: any) => ({ title: m.title, snippet: String(m.snippet || '').slice(0, 120) }));
}

async function main() {
  const result = loadPrev();
  result.startedAt = result.startedAt || new Date().toISOString();
  result.dcau = result.dcau || {};
  result.btas = result.btas || {};

  // ---- dcau.fandom.com ----
  if (!result.dcau.subcats || !result.dcau.movieSearch) {
    console.log('[probe] dcau.fandom batch 1...');
    const rs = await wikiApiBatch(DCAU, DCAU_QUERIES);
    if (!transportState.wikiOk) {
      console.log('[probe] dcau transport blocked this window — will retry next run');
      writeFileSync(OUT, JSON.stringify(result, null, 1));
      process.exit(2);
    }
    const [subcats, s1, s2, s3, s4] = rs;
    if (subcats) result.dcau.subcats = extractMembers(subcats);
    if (s1) result.dcau.movieSearch = { phantasm: extractSearch(s1) };
    if (s2 && result.dcau.movieSearch) result.dcau.movieSearch.subzero = extractSearch(s2);
    if (s3 && result.dcau.movieSearch) result.dcau.movieSearch.rotj = extractSearch(s3);
    if (s4 && result.dcau.movieSearch) result.dcau.movieSearch.batwoman = extractSearch(s4);
    console.log('[probe] dcau subcats:', result.dcau.subcats?.length,
      'movieSearch:', Object.keys(result.dcau.movieSearch || {}));
    writeFileSync(OUT, JSON.stringify(result, null, 1));
  } else {
    console.log('[probe] dcau already probed — skip');
  }

  // ---- batmantheanimatedseries.fandom.com ----
  if (!result.btas.subcats || !result.btas.pages) {
    console.log('[probe] btas wiki batch...');
    const rs2 = await wikiApiBatch(BTASW, BTAS_QUERIES);
    if (!transportState.wikiOk) {
      console.log('[probe] btas transport blocked this window — will retry next run');
      writeFileSync(OUT, JSON.stringify(result, null, 1));
      process.exit(2);
    }
    const [sub, pages] = rs2;
    if (sub) result.btas.subcats = extractMembers(sub);
    if (pages) result.btas.pages = extractMembers(pages);
    console.log('[probe] btas subcats:', result.btas.subcats?.length, 'pages:', result.btas.pages?.length);
    writeFileSync(OUT, JSON.stringify(result, null, 1));
  } else {
    console.log('[probe] btas already probed — skip');
  }

  result.completedAt = new Date().toISOString();
  writeFileSync(OUT, JSON.stringify(result, null, 1));
  console.log('[probe] DONE ->', OUT);
}

main().catch(e => { console.error('[probe] fatal:', e?.message || e); process.exit(1); });
