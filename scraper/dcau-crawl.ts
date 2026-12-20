/**
 * dcau-crawl.ts — Task 2-a: crawl dcau.fandom.com character pages into JSON.
 *
 * Usage:
 *   bun scraper/dcau-crawl.ts <sourceKey>   crawl ONE source (resumable)
 *   bun scraper/dcau-crawl.ts all           all sources, priority order
 *   bun scraper/dcau-crawl.ts status        print per-source progress (no network)
 *
 * Sources: tnba, batman-beyond, superman-tas, movie-phantasm, movie-subzero,
 *          movie-return-joker, movie-batwoman  (BTAS is NOT crawled here —
 *          a complete crawl already exists in upload/).
 *
 * Output:    scraper/data/wiki-crawls/<key>.json          (mission shape, exact)
 * Progress:  scraper/data/wiki-crawls/<key>-progress.json
 *            { donePages, doneCats, foundCats, pages }  — 'pages' is an extra
 *            resume field (full discovered page list) so a killed run never
 *            needs to re-expand categories already marked doneCats.
 * Log:       scraper/data/wiki-crawls/crawl.log
 *
 * All network traffic goes through scraper/lib/browserless.ts (serial queue,
 * curl transport, 429/401 backoff). ONE Browserless request in flight at a time.
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import path from 'path';
import { runFunction, wikiApiBatch, transportState, stats } from './lib/browserless';

const ORIGIN = 'https://dcau.fandom.com';
const OUT_DIR = '/home/z/my-project/scraper/data/wiki-crawls';
const LOG_PATH = path.join(OUT_DIR, 'crawl.log');

mkdirSync(OUT_DIR, { recursive: true });

const PAGE_BATCH = 8;
const PAGE_BATCH_MIN = 5;
const CAT_BATCH = 8;
const MAX_CAT_DEPTH = 3;
const OVERSIZE_HTML = 500_000;

interface SourceDef { key: string; showName: string; title: string; }

const SOURCES: SourceDef[] = [
  { key: 'tnba',               showName: 'The New Batman Adventures',          title: 'The New Batman Adventures' },
  { key: 'batman-beyond',      showName: 'Batman Beyond',                      title: 'Batman Beyond' },
  { key: 'superman-tas',       showName: 'Superman: The Animated Series',      title: 'Superman: The Animated Series' },
  { key: 'movie-phantasm',     showName: 'Batman: Mask of the Phantasm',       title: 'Batman: Mask of the Phantasm' },
  { key: 'movie-subzero',      showName: 'Batman & Mr. Freeze: SubZero',       title: 'Batman & Mr. Freeze: SubZero' },
  { key: 'movie-return-joker', showName: 'Batman Beyond: Return of the Joker', title: 'Batman Beyond: Return of the Joker' },
  { key: 'movie-batwoman',     showName: 'Batman: Mystery of the Batwoman',    title: 'Batman: Mystery of the Batwoman' },
];

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
let blCalls = 0; // Browserless requests made by THIS process (logged, summed across runs via crawl.log)

function log(msg: string) {
  const line = `[${new Date().toISOString()}] [2-a] ${msg}`;
  console.log(line);
  try { appendFileSync(LOG_PATH, line + '\n'); } catch { /* ignore */ }
}

function saveAtomic(file: string, data: any) {
  const tmp = `${file}.tmp${process.pid}`;
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, file);
}

function loadJson(file: string): any | null {
  try { return JSON.parse(readFileSync(file, 'utf-8')); } catch { return null; }
}

function wikiUrl(title: string): string {
  return `${ORIGIN}/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
}

// ---------------------------------------------------------------- filtering

function isNonCharTitle(title: string): boolean {
  const t = title.toLowerCase();
  if (t.startsWith('category:')) return true;
  if (/gallery/.test(t)) return true;
  if (/^list of| list of /.test(t)) return true;
  if (/society of/.test(t)) return true;
  if (/\s+(episodes?|episode list|transcripts?|crew|staff|cast|images|screenshots?|soundtracks?|quotes|references|merchandise|video games?|comics?|issues?|novels?|locations|objects?|vehicles|real world|voice actors?|voice cast|actors?|actresses|production|releases?)$/.test(t)) return true;
  return false;
}

// ---------------------------------------------------------------- text extraction

const ENTITIES: Record<string, string> = {
  quot: '"', lt: '<', gt: '>', nbsp: ' ', apos: "'",
  rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201d', ldquo: '\u201c',
  hellip: '\u2026', ndash: '\u2013', mdash: '\u2014', bull: '\u2022',
  eacute: '\u00e9', Eacute: '\u00c9', egrave: '\u00e8', agrave: '\u00e0',
  ccedil: '\u00e7', ocirc: '\u00f4', ouml: '\u00f6', uuml: '\u00fc',
  auml: '\u00e4', szlig: '\u00df', iexcl: '\u00a1', shy: '',
};

function decodeEntities(s: string): string {
  s = s.replace(/&#x([0-9a-f]+);/gi, (_m, h) => {
    const n = parseInt(h, 16);
    return Number.isFinite(n) && n < 0x110000 ? String.fromCodePoint(n) : ' ';
  });
  s = s.replace(/&#(\d+);/g, (_m, d) => {
    const n = parseInt(d, 10);
    return Number.isFinite(n) && n < 0x110000 ? String.fromCodePoint(n) : ' ';
  });
  s = s.replace(/&([a-zA-Z][a-zA-Z0-9]*);/g, (m, name) => (name in ENTITIES ? ENTITIES[name] : m));
  s = s.replace(/&amp;/g, '&');
  return s;
}

/** Cut References / External links / Footnotes sections (heading → next same-or-higher heading). */
function cutSections(h: string): string {
  const re = /<h([2-4])[^>]*>([\s\S]*?)<\/h\1>/gi;
  const marks: { start: number; level: number; label: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(h))) {
    const label = decodeEntities(m[2].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim().toLowerCase();
    marks.push({ start: m.index, level: +m[1], label });
  }
  const cuts: [number, number][] = [];
  for (let i = 0; i < marks.length; i++) {
    if (!/^(references|external links?|footnotes|notes and references)$/.test(marks[i].label)) continue;
    let end = h.length;
    for (let j = i + 1; j < marks.length; j++) {
      if (marks[j].level <= marks[i].level) { end = marks[j].start; break; }
    }
    cuts.push([marks[i].start, end]);
  }
  // merge overlaps (defensive), then apply from the end so earlier offsets stay valid
  for (let k = cuts.length - 2; k >= 0; k--) {
    if (cuts[k][1] >= cuts[k + 1][0]) {
      cuts[k][1] = Math.max(cuts[k][1], cuts[k + 1][1]);
      cuts.splice(k + 1, 1);
    }
  }
  for (let k = cuts.length - 1; k >= 0; k--) h = h.slice(0, cuts[k][0]) + ' ' + h.slice(cuts[k][1]);
  return h;
}

function extractText(html: string): string {
  let h = html;
  h = h.replace(/<!--[\s\S]*?-->/g, ' ');
  h = h.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ');
  h = h.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ');
  h = cutSections(h);
  const tail = h.search(/<div[^>]*(?:class="printfooter"|id="catlinks")/);
  if (tail > 0) h = h.slice(0, tail);
  // structural newlines before generic tag strip
  h = h.replace(/<h[1-6][^>]*>/gi, '\n\n');
  h = h.replace(/<\/h[1-6]>/gi, '\n');
  h = h.replace(/<br\s*\/?>/gi, '\n');
  h = h.replace(/<\/(p|div|li|tr|table|ul|ol|dl|dd|dt|blockquote|figcaption|h[1-6])>/gi, '\n');
  h = h.replace(/<\/(td|th)>/gi, ' ');
  h = h.replace(/<[^>]*>/g, ' ');
  h = decodeEntities(h);
  h = h.replace(/\[\s*edit(?:\s+(?:edit\s+source|history))?\s*\]/gi, ' ');
  h = h.replace(/[ \t\u00a0]+/g, ' ');
  h = h.replace(/ ?\n ?/g, '\n');
  h = h.replace(/\n{3,}/g, '\n\n');
  return h.trim();
}

// ---------------------------------------------------------------- image extraction

const ICON_RE = /favicon|site-|wordmark|namedcharacters|sprite|pencil|\/icon|icon[-_.]|\.svg(?=$|[?#])/i;

function extractImages(html: string): { primary: string | null; images: string[] } {
  const seen = new Set<string>();
  const images: string[] = [];
  const re = /<img\b[^>]*?\ssrc=["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    let src = m[1];
    if (src.startsWith('//')) src = 'https:' + src;
    if (!/^https:\/\/static\.wikia\.nocookie\.net\//.test(src)) continue; // skips data: URIs etc.
    src = src.replace(/&amp;/g, '&');
    const fm = src.match(/\/images\/[0-9a-f]\/[0-9a-f]{2}\/([^\/?#]+)/i);
    const key = (fm ? fm[1] : decodeURIComponent(src.split('/revision')[0].split('/').pop() || src)).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    images.push(src);
  }
  let primary: string | null = null;
  for (const u of images) {
    let test = u;
    try { test = decodeURIComponent(u); } catch { /* keep raw */ }
    if (!ICON_RE.test(test)) { primary = u; break; }
  }
  if (!primary && images.length) primary = images[0];
  return { primary, images };
}

// ---------------------------------------------------------------- category discovery

function normTitle(s: string): string {
  return s.toLowerCase().replace(/[:&.'\u2019!]/g, ' ').replace(/\s+/g, ' ').trim();
}

function wordSet(s: string): string[] {
  const stop = new Set(['the', 'of', 'a', 'an', 'and', 'to', 'in']);
  return [...new Set(normTitle(s).split(' ').filter(w => w && !stop.has(w)))];
}

function pickCharacterCats(cats: string[], title: string): string[] {
  const tn = normTitle(title);
  const tnChars = tn + ' characters';
  const scored = cats.map(c => {
    const cn = normTitle(c);
    let sc = 0;
    if (cn === tnChars) sc = 100;
    else if (cn.startsWith(tn) && /\s?characters?$/.test(cn)) sc = 90;
    else if (cn === tn) sc = 80;
    else if (cn.startsWith(tn)) sc = 70;
    else if (/character/.test(cn)) {
      const inter = wordSet(title).filter(w => cn.includes(w)).length;
      sc = inter >= 2 ? 50 : inter === 1 ? 30 : 0;
    }
    return { c, sc };
  }).filter(x => x.sc > 0).sort((a, b) => b.sc - a.sc);
  const charOnly = scored.filter(x => /character/i.test(normTitle(x.c)));
  const pool = charOnly.length ? charOnly : scored;
  if (!pool.length) return [];
  const top = pool[0].sc;
  return pool.filter(x => x.sc >= top - 10).map(x => x.c);
}

async function discoverSeedCats(s: SourceDef): Promise<string[]> {
  const t = s.title;
  const enc = encodeURIComponent(t);
  // (a) allcategories acprefix=<title>
  try {
    const res = await wikiApiBatch(ORIGIN, [`/api.php?action=query&format=json&formatversion=1&list=allcategories&acprefix=${enc}&aclimit=50&acprop=size`]);
    blCalls++;
    const cats: string[] = (res[0]?.query?.allcategories ?? []).map((c: any) => c['*']).filter(Boolean);
    const picked = pickCharacterCats(cats, t);
    if (picked.length) { log(`${s.key}: discovery(a) allcategories → ${JSON.stringify(picked)}`); return picked; }
    log(`${s.key}: discovery(a) no match in ${cats.length} categories: ${JSON.stringify(cats.slice(0, 25))}`);
  } catch (e: any) { log(`${s.key}: discovery(a) failed: ${e?.message ?? e}`); }
  // (b) full-text search "<title> characters", then read the hits' categories
  try {
    const res = await wikiApiBatch(ORIGIN, [`/api.php?action=query&format=json&formatversion=1&list=search&srsearch=${encodeURIComponent(t + ' characters')}&srlimit=10`]);
    blCalls++;
    const hits: string[] = (res[0]?.query?.search ?? []).map((h: any) => h.title).filter(Boolean);
    log(`${s.key}: discovery(b) search hits: ${JSON.stringify(hits.slice(0, 6))}`);
    if (hits.length) {
      const q = hits.slice(0, 3).map(t2 => `/api.php?action=parse&format=json&formatversion=1&page=${encodeURIComponent(t2)}&prop=categories&redirects=1`);
      const r2 = await wikiApiBatch(ORIGIN, q);
      blCalls++;
      const cands = new Set<string>();
      for (const r of r2) {
        for (const c of r?.parse?.categories ?? []) {
          const n: string = c['*'];
          if (n && /character/i.test(n) && wordSet(t).some(w => normTitle(n).includes(w))) cands.add(n);
        }
      }
      if (cands.size) { log(`${s.key}: discovery(b) candidate cats → ${JSON.stringify([...cands])}`); return [...cands]; }
    }
  } catch (e: any) { log(`${s.key}: discovery(b) failed: ${e?.message ?? e}`); }
  // (c) categories of the show/movie page itself
  try {
    const res = await wikiApiBatch(ORIGIN, [`/api.php?action=parse&format=json&formatversion=1&page=${enc}&prop=categories&redirects=1`]);
    blCalls++;
    const cats: string[] = (res[0]?.parse?.categories ?? []).map((c: any) => c['*']).filter(Boolean);
    log(`${s.key}: discovery(c) page "${t}" categories: ${JSON.stringify(cats)}`);
    const charCats = cats.filter(c => /character/i.test(c));
    if (charCats.length) return charCats;
    const picked = pickCharacterCats(cats, t);
    if (picked.length) return picked;
  } catch (e: any) { log(`${s.key}: discovery(c) failed: ${e?.message ?? e}`); }
  return [];
}

// ---------------------------------------------------------------- IO helpers

interface Progress { donePages: string[]; doneCats: string[]; foundCats: string[]; pages: string[] }

function blankOut(s: SourceDef, status: string, records: Map<string, any>) {
  return {
    sourceKey: s.key,
    site: ORIGIN,
    showName: s.showName,
    status,
    characters: [...records.values()],
    counts: { characters: records.size, categoriesTraversed: 0 },
  };
}

// ---------------------------------------------------------------- main crawl

async function probeOnce(key: string): Promise<void> {
  try {
    const t0 = Date.now();
    const v = await runFunction('export default async () => 41 + 1;', {}, 30000, 1);
    blCalls++;
    if (v === 42) log(`${key}: browserless probe ok (42, ${Date.now() - t0}ms)`);
    else log(`${key}: probe returned ${JSON.stringify(v)?.slice(0, 80)} — proceeding`);
  } catch (e: any) {
    log(`${key}: browserless probe FAILED (${e?.message ?? e}) — exiting; outer loop will retry`);
    process.exit(2);
  }
}

async function crawlKey(s: SourceDef): Promise<{ found: number; crawled: number; complete: boolean }> {
  const outPath = path.join(OUT_DIR, `${s.key}.json`);
  const progPath = path.join(OUT_DIR, `${s.key}-progress.json`);

  const prog: Progress = loadJson(progPath) ?? { donePages: [], doneCats: [], foundCats: [], pages: [] };
  prog.donePages = Array.isArray(prog.donePages) ? prog.donePages : [];
  prog.doneCats = Array.isArray(prog.doneCats) ? prog.doneCats : [];
  prog.foundCats = Array.isArray(prog.foundCats) ? prog.foundCats : [];
  prog.pages = Array.isArray(prog.pages) ? prog.pages : [];

  let out = loadJson(outPath);
  if (!out || out.sourceKey !== s.key || !Array.isArray(out.characters)) out = blankOut(s, 'partial', new Map());

  const records = new Map<string, any>();
  for (const c of out.characters) if (c && typeof c.title === 'string') records.set(c.title, c);
  const donePages = new Set<string>(prog.donePages);
  const doneCats = new Set<string>(prog.doneCats);
  const foundCats: string[] = [...new Set<string>(prog.foundCats)];
  const pageSet = new Set<string>(prog.pages);

  log(`=== ${s.key} (${s.showName}) resume: records=${records.size} donePages=${donePages.size} doneCats=${doneCats.size} foundCats=${foundCats.length} pagesFound=${pageSet.size}`);

  await probeOnce(s.key);

  const saveAll = (status: string) => {
    const o: any = blankOut(s, status, records);
    o.counts.categoriesTraversed = doneCats.size;
    saveAtomic(outPath, o);
    const p: any = {
      donePages: [...donePages],
      doneCats: [...doneCats],
      foundCats,
      pages: [...pageSet],
    };
    saveAtomic(progPath, p);
  };

  // 1) discovery ------------------------------------------------------------
  if (foundCats.length === 0) {
    const seeds = await discoverSeedCats(s);
    if (!seeds.length) {
      log(`${s.key}: DISCOVERY FAILED — no character category found; saving empty partial`);
      saveAll('partial');
      return { found: 0, crawled: 0, complete: false };
    }
    for (const c of seeds) foundCats.push(c);
    log(`${s.key}: seed categories = ${JSON.stringify(foundCats)}`);
    saveAll('partial');
  } else {
    log(`${s.key}: resuming with categories ${JSON.stringify(foundCats)}`);
  }

  // 2) expand category tree -------------------------------------------------
  interface QE { name: string; depth: number }
  const frontier: QE[] = foundCats.filter(c => !doneCats.has(c)).map(name => ({ name, depth: 0 }));
  const failedOnce = new Set<string>();

  while (frontier.length) {
    const chunk = frontier.splice(0, CAT_BATCH);
    const queries = chunk.map(e =>
      `/api.php?action=query&format=json&formatversion=1&list=categorymembers&cmtitle=${encodeURIComponent('Category:' + e.name)}&cmnamespace=14%7C0&cmtype=subcat%7Cpage&cmlimit=500`);
    let res: any[] = [];
    try { res = await wikiApiBatch(ORIGIN, queries); blCalls++; }
    catch (e: any) {
      log(`${s.key}: expansion batch FAILED (${e?.message ?? e}) — requeue ${chunk.length} cats, stop run`);
      frontier.unshift(...chunk);
      break;
    }
    if (!transportState.wikiOk) {
      log(`${s.key}: Cloudflare-blocked window (all ${chunk.length} queries null) — requeue, stop run`);
      frontier.unshift(...chunk);
      break;
    }

    let abort = false;
    const requeue: QE[] = [];
    for (let i = 0; i < chunk.length; i++) {
      const e = chunk[i];
      const r = res[i];
      if (!r) {
        if (failedOnce.has(e.name)) { log(`${s.key}: cat "${e.name}" failed twice this run — leaving for next run`); abort = true; }
        else { failedOnce.add(e.name); log(`${s.key}: cat "${e.name}" members null — requeued for retry later this run`); }
        requeue.push(e);
        continue;
      }
      if (r.error) {
        log(`${s.key}: cat "${e.name}" API error ${r.error.code ?? '?'} — treated as expanded (missing category)`);
        doneCats.add(e.name);
        continue;
      }
      let members: any[] = r?.query?.categorymembers ?? [];
      let cont = r?.continue?.cmcontinue;
      let guard = 0;
      while (cont && guard++ < 3 && members.length < 1500) {
        const r2 = (await wikiApiBatch(ORIGIN, [
          `/api.php?action=query&format=json&formatversion=1&list=categorymembers&cmtitle=${encodeURIComponent('Category:' + e.name)}&cmnamespace=14%7C0&cmtype=subcat%7Cpage&cmlimit=500&cmcontinue=${encodeURIComponent(cont)}`,
        ]))[0];
        blCalls++;
        if (!r2 || r2.error) break;
        members = members.concat(r2?.query?.categorymembers ?? []);
        cont = r2?.continue?.cmcontinue;
      }
      let subcats = 0, pagesAdded = 0;
      for (const mem of members) {
        const title: string = mem?.title ?? '';
        if (!title) continue;
        if (mem.ns === 14 || title.startsWith('Category:')) {
          const name = title.replace(/^Category:/, '');
          if (!foundCats.includes(name)) foundCats.push(name);
          if (!doneCats.has(name) && e.depth < MAX_CAT_DEPTH && !frontier.some(f => f.name === name) && !requeue.some(f => f.name === name)) {
            frontier.push({ name, depth: e.depth + 1 });
            subcats++;
          }
        } else {
          if (title === s.title) continue; // the show/movie page itself is not a character
          if (isNonCharTitle(title)) { continue; }
          if (!pageSet.has(title)) { pageSet.add(title); pagesAdded++; }
        }
      }
      doneCats.add(e.name);
      log(`${s.key}: expanded "${e.name}" (depth ${e.depth}, ${members.length} members) → +${subcats} subcats, +${pagesAdded} pages | pagesFound=${pageSet.size} blCalls=${blCalls}`);
    }
    frontier.push(...requeue);
    saveAll('partial');
    if (abort) break;
  }

  // 3) fetch per-page content ----------------------------------------------
  let batchSize = PAGE_BATCH;
  const pending = [...pageSet].filter(p => !donePages.has(p));
  log(`${s.key}: ${pending.length} pages to fetch (found=${pageSet.size}, recorded=${records.size})`);

  while (pending.length) {
    const chunk = pending.splice(0, batchSize);
    const queries = chunk.map(t =>
      `/api.php?action=parse&format=json&formatversion=1&page=${encodeURIComponent(t)}&prop=text%7Ccategories&redirects=1`);
    let res: any[] = [];
    try { res = await wikiApiBatch(ORIGIN, queries); blCalls++; }
    catch (e: any) {
      log(`${s.key}: page batch FAILED (${e?.message ?? e}) — ${chunk.length} pages stay pending for next run`);
      break;
    }
    if (!transportState.wikiOk) {
      log(`${s.key}: Cloudflare-blocked window on page batch — ${chunk.length} pages stay pending, stop run`);
      break;
    }
    let oversize = false, ok = 0, missing = 0, dupe = 0;
    for (let i = 0; i < chunk.length; i++) {
      const member = chunk[i];
      const r = res[i];
      const pt = r?.parse;
      const html: string | undefined = pt?.text?.['*'];
      if (!pt) {
        if (r && r.error) {
          missing++; donePages.add(member);
          log(`${s.key}: page "${member}" unrecoverable (${r.error.code ?? '?'}) — marked done, no record`);
        }
        continue; // null → transport hiccup; retried on a later run
      }
      if (!html || html.length < 200) {
        missing++; donePages.add(member);
        log(`${s.key}: page "${member}" empty parse (${html?.length ?? 0}b) — marked done, no record`);
        continue;
      }
      const title: string = pt.title ?? member;
      if (html.length > OVERSIZE_HTML) oversize = true;
      if (records.has(title)) { dupe++; }
      else {
        try {
          const { primary, images } = extractImages(html);
          const cats = (pt.categories ?? []).map((c: any) => c?.['*']).filter(Boolean).map((n: string) => 'Category:' + n);
          records.set(title, {
            title,
            url: wikiUrl(title),
            categories: cats,
            text: extractText(html),
            primaryImage: primary,
            images,
            sourceUrl: wikiUrl(title),
          });
          ok++;
        } catch (e: any) {
          log(`${s.key}: record build failed for "${title}": ${e?.message ?? e}`);
        }
      }
      donePages.add(member);
      if (title !== member) donePages.add(title);
    }
    if (oversize && batchSize > PAGE_BATCH_MIN) { batchSize = PAGE_BATCH_MIN; log(`${s.key}: oversized parse HTML (>500KB) — batch size dropped to ${batchSize}`); }
    log(`${s.key}: page batch +${ok} new, ${dupe} dupe/redirect, ${missing} missing | recorded=${records.size}/${pageSet.size} pending=${pending.length} blCalls=${blCalls}`);
    saveAll('partial');
  }

  // 4) completeness ---------------------------------------------------------
  const frontierEmpty = foundCats.every(c => doneCats.has(c));
  const allPagesDone = [...pageSet].every(p => donePages.has(p));
  const complete = frontierEmpty && allPagesDone && records.size > 0;
  saveAll(complete ? 'complete' : 'partial');
  log(`${s.key}: ${complete ? 'COMPLETE' : 'PARTIAL'} — pagesFound=${pageSet.size} records=${records.size} missing=${donePages.size - records.size} catsExpanded=${doneCats.size}/${foundCats.length} blCallsThisRun=${blCalls} stats=${JSON.stringify(stats)}`);
  return { found: pageSet.size, crawled: records.size, complete };
}

// ---------------------------------------------------------------- main

async function main() {
  const arg = (process.argv[2] ?? '').trim();
  if (arg === 'status') {
    for (const s of SOURCES) {
      const out = loadJson(path.join(OUT_DIR, `${s.key}.json`));
      const prog = loadJson(path.join(OUT_DIR, `${s.key}-progress.json`)) ?? {};
      const chars = out?.characters?.length ?? 0;
      console.log(
        `${s.key.padEnd(18)} status=${String(out?.status ?? '-').padEnd(8)} records=${String(chars).padEnd(4)} ` +
        `pagesFound=${String(prog.pages?.length ?? 0).padEnd(4)} donePages=${String(prog.donePages?.length ?? 0).padEnd(4)} ` +
        `catsExpanded=${prog.doneCats?.length ?? 0}/${prog.foundCats?.length ?? 0}`
      );
    }
    return;
  }
  const defs = arg === 'all' ? SOURCES : SOURCES.filter(x => x.key === arg);
  if (!defs.length) {
    console.error('usage: bun scraper/dcau-crawl.ts <key>|all|status\nkeys: ' + SOURCES.map(s => s.key).join(', '));
    process.exit(1);
  }
  for (const s of defs) {
    try { await crawlKey(s); }
    catch (e: any) { log(`${s.key}: FATAL ${e?.message ?? e}`); }
  }
  // proc-job done marker: only when every source is complete
  const anyIncomplete = defs.some((s) => {
    const out = loadJson(path.join(OUT_DIR, `${s.key}.json`));
    return out?.status !== 'complete';
  });
  if (anyIncomplete) log('run finished (some sources still partial — re-run to resume)');
  else log('[dcau-crawl] ALL SOURCES COMPLETE');
  log('run finished');
}

if (import.meta.main) {
  main().catch(e => { log(`main crash: ${e?.message ?? e}`); process.exit(1); });
}
