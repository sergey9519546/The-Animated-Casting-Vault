/**
 * dcau-crawl2.ts — DCAU wiki re-crawl via ZAI page_reader (Browserless token
 * was lost in the 2026-11-07 sandbox recycle; the first crawl's outputs in
 * scraper/data/wiki-crawls/ were wiped by the same recycle BEFORE integration
 * ran, so TNBA / Batman Beyond / STAS / the 4 movies need a full re-crawl).
 *
 * Sites/targets (user mission):
 *   tnba               https://dcau.fandom.com/wiki/The_New_Batman_Adventures
 *   batman-beyond      https://dcau.fandom.com/wiki/Batman_Beyond
 *   superman-tas       https://dcau.fandom.com/wiki/Superman:_The_Animated_Series
 *   movie-phantasm     Batman: Mask of the Phantasm (1993)
 *   movie-subzero      Batman & Mr. Freeze: SubZero (1998)
 *   movie-return-joker Batman Beyond: Return of the Joker (2000)
 *   movie-batwoman     Batman: Mystery of the Batwoman (2003)
 * (BTAS lives on batmantheanimatedseries.fandom.com — covered separately by
 *  the uploaded 668-page crawl + btas-connections.ts.)
 *
 * Transport: scraper/lib/page-reader.ts (ZAI page_reader, Cloudflare bypass).
 * Pure-HTML strategy — no api.php dependency:
 *   discovery  1. show/movie page HTML → character links from the
 *                 "Characters"/"Cast" sections + infobox
 *              2. category pages under the show-named root category
 *                 (Category:The New Batman Adventures Characters etc.),
 *                 walked recursively through subcategories (this is what
 *                 captures "all the different types": villains, heroes,
 *                 supporting, minor, one-shot … subcats), following
 *                 "next page" pagination (200/page).
 *   extraction per character page: rendered article HTML →
 *               - name / display title
 *               - infobox fields (image, full name, aliases, affiliation,
 *                 relatives, first/only appearance, voiced by)
 *               - ALL prose sections (backstory/info), cleaned
 *               - images (infobox + gallery) with static.wikia URLs
 *               - categories
 *               - connections: links to other crawled character pages
 *                 (in-prose + infobox) — the "connections to each other" ask
 *
 * Output: scraper/data/wiki-crawls/{key}.json  — records shaped for
 * integrate-dcau-wiki.ts CrawlRec plus extra fields (infobox, connections):
 *   { title, url, sourceUrl, categories, text, primaryImage, images,
 *     infobox: {...}, connections: [{title, href, context}] }
 *
 * Resume: scraper/data/wiki-crawl2-progress.json  (title → {done, keys})
 *         + raw HTML cache scraper/raw/dcau2/ (pageid-less, keyed by url hash)
 *         → re-runs skip done titles and reuse cached HTML at zero cost.
 *
 * Usage: bun scraper/dcau-crawl2.ts [all|tnba|batman-beyond|superman-tas|
 *          movie-phantasm|movie-subzero|movie-return-joker|movie-batwoman|status]
 * Env:   DCAU2_SMOKE=1 → ≤12 pages per target (wiring check)
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import path from 'path';
import { prFetch, prStats } from './lib/page-reader';

const ORIGIN = 'https://dcau.fandom.com';
const ROOT = '/home/z/my-project';
const OUT_DIR = path.join(ROOT, 'scraper', 'data', 'wiki-crawls');
const PROG_PATH = path.join(ROOT, 'scraper', 'data', 'wiki-crawl2-progress.json');
const RAW_DIR = path.join(ROOT, 'scraper', 'raw', 'dcau2');
const LOG_PATH = path.join(ROOT, 'scraper', 'logs', 'dcau-crawl2.log');

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(RAW_DIR, { recursive: true });
mkdirSync(path.dirname(LOG_PATH), { recursive: true });

const SMOKE = process.env.DCAU2_SMOKE === '1';
const SMOKE_LIMIT = 12;

interface TargetDef {
  key: string;
  pageTitle: string;
  /** root category names to walk (Category: prefix stripped here) */
  rootCategories: string[];
  /** subcategory name prefixes that also count as roots (walked if present) */
  altCategoryPrefixes: string[];
}

const TARGETS: TargetDef[] = [
  {
    key: 'tnba', pageTitle: 'The New Batman Adventures',
    rootCategories: ['The New Batman Adventures Characters'],
    altCategoryPrefixes: ['New Batman Adventures', 'TNBA'],
  },
  {
    key: 'batman-beyond', pageTitle: 'Batman Beyond',
    rootCategories: ['Batman Beyond Characters'],
    altCategoryPrefixes: ['Batman Beyond'],
  },
  {
    key: 'superman-tas', pageTitle: 'Superman: The Animated Series',
    rootCategories: ['Superman: The Animated Series Characters'],
    altCategoryPrefixes: ['Superman TAS', 'Superman: The Animated Series'],
  },
  {
    key: 'movie-phantasm', pageTitle: 'Batman: Mask of the Phantasm',
    rootCategories: ['Batman: Mask of the Phantasm Characters', 'Mask of the Phantasm'],
    altCategoryPrefixes: ['Phantasm'],
  },
  {
    key: 'movie-subzero', pageTitle: 'Batman & Mr. Freeze: SubZero',
    rootCategories: ['SubZero Characters', 'Batman & Mr. Freeze: SubZero'],
    altCategoryPrefixes: ['SubZero'],
  },
  {
    key: 'movie-return-joker', pageTitle: 'Batman Beyond: Return of the Joker',
    rootCategories: ['Return of the Joker Characters', 'Batman Beyond: Return of the Joker'],
    altCategoryPrefixes: ['Return of the Joker'],
  },
  {
    key: 'movie-batwoman', pageTitle: 'Batman: Mystery of the Batwoman',
    rootCategories: ['Mystery of the Batwoman Characters', 'Batman: Mystery of the Batwoman'],
    altCategoryPrefixes: ['Batwoman'],
  },
];

// ------------------------------------------------------------------ utils

function appendLog(msg: string) { try { appendFileSync(LOG_PATH, msg + '\n'); } catch { /* ignore */ } }
function log(msg: string) { console.log(`[dcau2 ${new Date().toISOString().slice(11, 19)}] ${msg}`); appendLog(`[dcau2 ${new Date().toISOString().slice(11, 19)}] ${msg}`); }
function hb(msg: string) { log(msg); }

function saveJsonAtomic(file: string, data: any) {
  const tmp = `${file}.tmp${process.pid}`;
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, file);
}
function loadJson(file: string): any | null {
  try { return JSON.parse(readFileSync(file, 'utf-8')); } catch { return null; }
}
function wikiUrl(title: string): string {
  return `${ORIGIN}/wiki/${title.replace(/ /g, '_')}`;
}
function hash36(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
function cacheFile(url: string): string {
  return path.join(RAW_DIR, `${url.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-90)}-${hash36(url)}.html`);
}
function cacheGet(url: string): string | null {
  try { return readFileSync(cacheFile(url), 'utf-8'); } catch { return null; }
}
function cachePut(url: string, html: string) {
  try { writeFileSync(cacheFile(url), html); } catch { /* ignore */ }
}

// ------------------------------------------------------- HTML parsing

const decodeEntities = (s: string): string => s
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#039;|&#39;|&apos;/g, "'")
  .replace(/&nbsp;/g, ' ').replace(/&#160;/g, ' ')
  .replace(/&hellip;/g, '…').replace(/&mdash;/g, '—').replace(/&ndash;/g, '–');

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** All wiki links on a page: [{title, href}] (hrefs are absolute). */
function extractLinks(html: string): { title: string; href: string }[] {
  const out: { title: string; href: string }[] = [];
  const re = /<a[^>]+href="([^"]*\/wiki\/([^"#?]+))"[^>]*>([\s\S]*?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const href = decodeEntities(m[1]);
    const rawTitle = decodeURIComponent(m[2]).replace(/_/g, ' ');
    if (/^(Category:|File:|Help:|Special:|Template:|Talk:|User:|DCAU_Wiki:)/i.test(rawTitle)) continue;
    out.push({ title: rawTitle, href });
  }
  return out;
}

/** Character-ish article titles linked on a page (filtered later by page type). */
function characterLinksFromSection(html: string): string[] {
  const seen = new Set<string>();
  for (const l of extractLinks(html)) {
    const t = l.title.trim();
    if (!t || t.length < 2 || t.length > 80) continue;
    // skip episode-guide-ish and non-character namespaces
    if (/\((episode|soundtrack|film|movie)\)|^List of|^Category:|^Portal/i.test(t)) continue;
    seen.add(t);
  }
  return [...seen];
}

/**
 * Category page → { memberTitles, subcategories, nextUrl }.
 * MediaWiki category pages: members in .mw-category-group links, subcats in
 * the "Subcategories" block, pagination via "next page" link.
 */
export function parseCategoryPage(html: string, catUrl: string): { memberTitles: string[]; subcategories: string[]; nextUrl: string | null } {
  const subcategories: string[] = [];
  const memberTitles: string[] = [];

  // subcategory block comes first in DOM; its links point to /wiki/Category:X
  // NOTE: extractLinks() intentionally drops Category: links (character-page
  // use), so this block parses its own anchors.
  const subMatch = html.match(/<div[^>]*id="mw-subcategories"[\s\S]*?(?=<div[^>]*id="mw-pages"|$)/i);
  if (subMatch) {
    const catRe2 = /<a[^>]+href="[^"]*\/wiki\/Category:([^"#?]+)"[^>]*>/g;
    let sm: RegExpExecArray | null;
    while ((sm = catRe2.exec(subMatch[0]))) {
      const c = decodeURIComponent(sm[1]).replace(/_/g, ' ');
      if (!subcategories.includes(c)) subcategories.push(c);
    }
  }

  const pagesMatch = html.match(/<div[^>]*id="mw-pages"[\s\S]*?(?=<div[^>]*id="catlinks"|$)/i);
  const scope = pagesMatch ? pagesMatch[0] : html;
  for (const l of extractLinks(scope)) {
    if (/^Category:/i.test(l.title)) continue;
    if (/^(Batman Wiki|DCAU Wiki|Fandom|Help|Policies)/i.test(l.title)) continue;
    memberTitles.push(l.title);
  }

  // pagination: "next page" link href contains ?from= or page offset
  let nextUrl: string | null = null;
  const nextMatch = scope.match(/<a[^>]+href="([^"]+)"[^>]*>(?:[^<]*next page[^<]*|→)/i)
    || html.match(/<a[^>]+href="([^"]+)"[^>]*>\s*next page\s*<\/a>/i);
  if (nextMatch) {
    nextUrl = decodeEntities(nextMatch[1]);
    if (nextUrl.startsWith('/')) nextUrl = ORIGIN + nextUrl;
    if (nextUrl === catUrl) nextUrl = null;
  }
  return { memberTitles: [...new Set(memberTitles)], subcategories: [...new Set(subcategories)], nextUrl };
}

/**
 * Character article HTML → CrawlRec-compatible record with infobox +
 * connections. No throw — always returns a record (possibly sparse).
 */
export interface Infobox { [k: string]: string }

export function parseCharacterPage(title: string, url: string, html: string) {
  const categories: string[] = [];
  const catRe = /<a[^>]+href="[^"]*\/wiki\/Category:([^"#?]+)"[^>]*>/g;
  let cm: RegExpExecArray | null;
  while ((cm = catRe.exec(html))) {
    const c = decodeURIComponent(cm[1]).replace(/_/g, ' ');
    if (!categories.includes(c)) categories.push(c);
  }

  // ---- infobox (fandom portable infobox or classic table) ----
  const infobox: Infobox = {};
  const ibMatch =
    html.match(/<aside[^>]*class="[^"]*portable-infobox[\s\S]*?<\/aside>/i) ||
    html.match(/<table[^>]*class="[^"]*infobox[\s\S]*?<\/table>/i) ||
    html.match(/<div[^>]*class="[^"]*infobox[\s\S]*?<\/div>\s*<\/div>/i);
  if (ibMatch) {
    const ib = ibMatch[0];
    // portable infobox: <h2>/<div data-source="X"> label + value pairs
    const piRe = /<div[^>]*data-source="([^"]+)"[^>]*>\s*<h3[^>]*>([\s\S]*?)<\/h3>\s*<div[^>]*>([\s\S]*?)<\/div>\s*<\/div>/g;
    let pm: RegExpExecArray | null;
    while ((pm = piRe.exec(ib))) {
      const key = stripTags(pm[2]).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() || pm[1];
      const val = stripTags(pm[3]);
      if (val && !infobox[key]) infobox[key] = val.slice(0, 300);
    }
    if (!Object.keys(infobox).length) {
      // classic infobox table: <th>Label</th><td>value</td>
      const trRe = /<(?:th|td)[^>]*>\s*<(?:b|strong|span)[^>]*>([\s\S]*?)<\/(?:b|strong|span)>\s*<\/(?:th|td)>\s*<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>/g;
      let tm: RegExpExecArray | null;
      while ((tm = trRe.exec(ib))) {
        const key = stripTags(tm[1]).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        const val = stripTags(tm[2]);
        if (key && val && !infobox[key]) infobox[key] = val.slice(0, 300);
      }
    }
  }

  // ---- images (infobox first, then gallery) ----
  // capture the FULL src (including /revision/... path — wikia 404s without
  // it), then normalise any width scaling to 640px
  const images: string[] = [];
  const imgRe = /<img[^>]+src="(https:\/\/static\.wikia\.nocookie\.net\/[^"']+\.(?:png|jpg|jpeg|gif)[^"]*)"/gi;
  let im: RegExpExecArray | null;
  while ((im = imgRe.exec(html))) {
    let u = decodeEntities(im[1]);
    u = u.replace(/\/scale-to-width-down\/\d+/, '/scale-to-width-down/640');
    if (!images.includes(u)) images.push(u);
  }
  // fandom image srcs sometimes come as /dcau/images/... path with revision —
  // normalise to the "latest" URL so wsrv can fetch them
  const primaryImage = images[0] || null;

  // ---- prose (all sections; strip infobox/script/styles/nav/catlinks) ----
  let body = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<aside[\s\S]*?<\/aside>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<table[^>]*class="[^"]*(?:infobox|navbox|toc|mw-cite)[^"]*"[\s\S]*?<\/table>/gi, ' ')
    .replace(/<div[^>]*id="catlinks"[\s\S]*?<\/div>/gi, ' ')
    .replace(/<div[^>]*class="[^"]*(?:navbox|toc|catlinks|page-header|fandom-community-header|mcf-)[^"]*"[\s\S]*?<\/div>/gi, ' ');
  // keep paragraph structure
  body = body.replace(/<\/(?:p|h2|h3|li|tr|dd|dt)>/gi, '\n\n').replace(/<br\s*\/?>/gi, '\n');
  const text = stripTagsPerLine(body);

  // ---- connections: links to other character articles ----
  // in-prose wiki links (body only) + infobox values are already text —
  // links are the reliable source. Context = surrounding sentence fragment.
  const connections: { title: string; href: string; context: string }[] = [];
  const seenConn = new Set<string>();
  const connRe = /<a[^>]+href="([^"]*\/wiki\/([^"#?]+))"[^>]*>([\s\S]*?)<\/a>/g;
  const bodyForConn = body;
  let cn: RegExpExecArray | null;
  while ((cn = connRe.exec(bodyForConn))) {
    const t = decodeURIComponent(cn[2]).replace(/_/g, ' ').trim();
    if (/^(Category:|File:|Help:|Special:|Template:|DCAU_Wiki:|User:|Talk:)/i.test(t)) continue;
    if (!t || t === title || seenConn.has(t)) continue;
    seenConn.add(t);
    // context: 90 chars of stripped text around the match
    const around = stripTags(bodyForConn.slice(Math.max(0, cn.index - 120), cn.index + cn[0].length + 120));
    connections.push({ title: t, href: decodeEntities(cn[1]), context: around.slice(0, 180) });
  }

  return { title, url, sourceUrl: url, categories, text, primaryImage, images: images.slice(0, 14), infobox, connections: connections.slice(0, 60) };
}

function stripTagsPerLine(html: string): string {
  return html
    .split('\n')
    .map((line) => decodeEntities(line.replace(/<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .slice(0, 40_000)
    .trim();
}

// ------------------------------------------------------- crawl engine

interface Prog { [title: string]: { done: boolean; at: number; keys?: string[] } }

class Crawl {
  progress: Prog = loadJson(PROG_PATH) || {};

  loadOrCreateProgress() { this.progress = loadJson(PROG_PATH) || {}; }
  saveProgress() { saveJsonAtomic(PROG_PATH, this.progress); }

  async fetchHtml(url: string): Promise<string | null> {
    const cached = cacheGet(url);
    if (cached && cached.length > 500) return cached;
    const html = await prFetch(url, { heartbeat: hb });
    if (html && html.length > 500) cachePut(url, html);
    return html;
  }

  /**
   * Walk a category (recursive, paginated). Returns article titles.
   * `prefixes` scopes subcategory recursion — only subcats whose name carries
   * a show/movie prefix are followed (prevents walking into wiki-global
   * categories like plain "Villains" that would pull in every show).
   */
  async walkCategory(cat: string, prefixes: string[], depth = 0, visited = new Set<string>()): Promise<string[]> {
    if (depth > 4 || visited.has(cat)) return [];
    visited.add(cat);
    const titles: string[] = [];
    let url: string | null = `${ORIGIN}/wiki/Category:${cat.replace(/ /g, '_')}`;
    let page = 0;
    while (url && page < 30) {
      const html = await this.fetchHtml(url);
      if (!html) { log(`category page FAILED: ${url}`); break; }
      const { memberTitles, subcategories, nextUrl } = parseCategoryPage(html, url);
      titles.push(...memberTitles);
      for (const sc of subcategories) {
        const scoped = prefixes.some((p) => sc.toLowerCase().includes(p.toLowerCase().replace(/^the /i, '')));
        if (!scoped) continue; // out-of-show subtree — skip
        const kid = await this.walkCategory(sc, prefixes, depth + 1, visited);
        titles.push(...kid);
      }
      url = nextUrl;
      page++;
      if (page % 3 === 0) log(`walkCategory(${cat}): page ${page}, titles so far ${titles.length}`);
    }
    if (depth === 0) log(`walkCategory(${cat}): ${titles.length} titles (${visited.size} cats visited)`);
    return [...new Set(titles)];
  }

  /** Categories an article belongs to (from its catlinks footer). */
  articleCategories(html: string): string[] {
    const cl = html.match(/<div[^>]*id="catlinks"[\s\S]*?<\/div>/i);
    if (!cl) return [];
    const out: string[] = [];
    for (const l of extractLinks(cl[0])) {
      if (/^Category:/i.test(l.title)) out.push(l.title.replace(/^Category:/i, ''));
    }
    return out;
  }
}

async function crawlTarget(t: TargetDef, crawl: Crawl): Promise<void> {
  const PREFIXES = [t.pageTitle, ...t.altCategoryPrefixes];

  // 1) root categories (declared + any the show page itself belongs to +
  //    show-prefixed subcats of Category:Characters)
  const rootNames = new Set<string>(t.rootCategories);
  const showHtmlEarly = await crawl.fetchHtml(wikiUrl(t.pageTitle));
  if (showHtmlEarly) {
    for (const c of crawl.articleCategories(showHtmlEarly)) {
      if (PREFIXES.some((p) => c.toLowerCase().includes(p.toLowerCase().replace(/^the /i, '')))) rootNames.add(c);
    }
  }
  const catIndexHtml = await crawl.fetchHtml(`${ORIGIN}/wiki/Category:Characters`);
  if (catIndexHtml) {
    const { subcategories } = parseCategoryPage(catIndexHtml, '');
    for (const sc of subcategories) {
      if (PREFIXES.some((p) => sc.toLowerCase().includes(p.toLowerCase().replace(/^the /i, '')))) rootNames.add(sc);
    }
  }
  log(`[${t.key}] root categories: ${[...rootNames].join(' | ')}`);

  let titles: string[] = [];
  for (const rc of rootNames) {
    titles.push(...(await crawl.walkCategory(rc, PREFIXES)));
  }
  titles = [...new Set(titles)];

  // 2) show/movie page → Characters/Cast section links
  if (showHtmlEarly) {
    const sec = showHtmlEarly.match(/<span[^>]*class="mw-headline"[^>]*id="(?:Characters|Cast|Main_Characters)"[\s\S]*?(?=<h2|$)/i);
    if (sec) titles.push(...characterLinksFromSection(sec[0]));
    titles = [...new Set(titles)];
  }

  log(`[${t.key}] candidate titles: ${titles.length}`);

  // 3) per-page crawl (circuit breaker: 5 consecutive fetch failures = the
  //    ZAI quota window is closed — abort the run; un-fetched pages stay
  //    un-marked and are picked up by the next run)
  const records: any[] = [];
  let done = 0;
  let skipped = 0;
  let consecutiveFail = 0;
  let aborted = false;
  for (const title of titles) {
    if (consecutiveFail >= 5) { aborted = true; break; }
    const prog = crawl.progress[title];
    if (prog?.done && prog.keys?.includes(t.key)) { skipped++; continue; }
    if (SMOKE && done >= SMOKE_LIMIT) break;

    const url = wikiUrl(title);
    const html = await crawl.fetchHtml(url);
    if (!html) {
      consecutiveFail++;
      log(`[${t.key}] page FAILED (${consecutiveFail}/5): ${title}`);
      continue; // leave un-marked → retried next run
    }
    consecutiveFail = 0;
    // skip disambiguation pages (fandom marks them in catlinks/body)
    if (/disambiguation/i.test(html.slice(0, 4000)) && !/portable-infobox/i.test(html)) {
      log(`[${t.key}] skip disambiguation: ${title}`);
      continue;
    }
    const isCharacter =
      /Category:[A-Za-z0-9 ]*Characters/i.test(html) ||
      /portable-infobox|class="[^"]*infobox/i.test(html) ||
      /First appearance|First Appearance|Voiced by|Voiced By/i.test(html);
    if (!isCharacter) {
      log(`[${t.key}] skip non-character page: ${title}`);
      crawl.progress[title] = { done: true, at: Date.now(), keys: [...new Set([...(prog?.keys || []), t.key])], note: 'not-character' };
      continue;
    }
    const rec = parseCharacterPage(title, url, html);
    records.push(rec);
    done++;
    crawl.progress[title] = { done: true, at: Date.now(), keys: [...new Set([...(prog?.keys || []), t.key])] };
    if (done % 5 === 0) {
      crawl.saveProgress();
      log(`[${t.key}] ${done}/${titles.length - skipped} pages (imgOk=${records.filter(r => r.primaryImage).length})`);
    }
  }
  crawl.saveProgress();

  // merge with any previous partial output for this target
  const outPath = path.join(OUT_DIR, `${t.key}.json`);
  const prev = loadJson(outPath);
  const prevByTitle = new Map<string, any>((prev?.characters || []).map((r: any) => [r.title, r]));
  for (const r of records) prevByTitle.set(r.title, r);
  const out = {
    sourceKey: t.key,
    site: 'dcau.fandom.com',
    crawledAt: new Date().toISOString(),
    status: aborted ? 'aborted-quota' : 'complete',
    characters: [...prevByTitle.values()],
  };
  saveJsonAtomic(outPath, out);
  if (aborted) {
    log(`[${t.key}] ABORTED (quota window closed after 5 consecutive failures) — ${prevByTitle.size} pages so far; rerun to resume`);
    throw new Error(`quota-abort:${t.key}`);
  }
  log(`[${t.key}] DONE: ${prevByTitle.size} character pages (this run +${done}, cached-skip ${skipped}, candidates ${titles.length}) → ${outPath}`);
  appendLog(`[dcau-crawl2] ${t.key} COMPLETE pages=${prevByTitle.size}`);
}

async function main() {
  const arg = (process.argv[2] || 'all').trim();
  if (arg === 'status') {
    const crawl = new Crawl();
    for (const t of TARGETS) {
      const out = loadJson(path.join(OUT_DIR, `${t.key}.json`));
      const n = out?.characters?.length ?? 0;
      const withImg = (out?.characters || []).filter((c: any) => c.primaryImage).length;
      const withConn = (out?.characters || []).filter((c: any) => (c.connections || []).length).length;
      log(`${t.key.padEnd(18)} pages=${String(n).padEnd(4)} images=${String(withImg).padEnd(4)} connections=${String(withConn).padEnd(4)} status=${out?.status ?? '-'}`);
    }
    log(`prStats: ${JSON.stringify(prStats)}`);
    return;
  }
  const targets = arg === 'all' ? TARGETS : TARGETS.filter((t) => t.key === arg);
  if (!targets.length) { console.error('unknown target:', arg); process.exit(1); }
  const crawl = new Crawl();
  log(`=== dcau-crawl2 start: ${targets.map((t) => t.key).join(', ')} (smoke=${SMOKE}) ===`);
  let anyAborted = false;
  for (const t of targets) {
    try { await crawlTarget(t, crawl); }
    catch (e: any) {
      if (String(e?.message || '').startsWith('quota-abort')) { anyAborted = true; continue; }
      log(`[${t.key}] FATAL: ${e?.message || e}`);
    }
  }
  if (anyAborted) {
    log(`=== dcau-crawl2 STOPPED EARLY (ZAI quota window closed) — rerun to resume ===`);
    process.exit(3);
  }
  log(`=== dcau-crawl2 end — prStats ${JSON.stringify(prStats)} ===`);
  appendLog(`[dcau-crawl2] ALL TARGETS COMPLETE`);
}

// entry guard: only run as a script (import.meta.main), not on import —
// btas-connections.ts imports the parsers from this module
if (import.meta.main) {
  main().catch((e) => { log(`FATAL ${e?.message || e}`); process.exit(1); });
}
