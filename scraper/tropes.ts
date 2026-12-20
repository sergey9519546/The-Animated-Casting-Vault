/**
 * TVTropes character-tropes scraper.
 * - Starts from Characters/BatmanCapedCrusaderAntagonists (user-specified)
 *   plus the Characters/DCAnimatedUniverse index (user-specified).
 * - Discovers related Characters/* pages (same-franchise nav + work index links)
 *   and fetches the canonical character pages for all 10 vault sources.
 * - Parses per-character trope lists, fuzzy-matches to vault names,
 *   writes scraper/data/tropes.json (slug → { name, source, tropes[] }).
 * - Also collects per-character TVTropes folder images → tropes-images.json
 *   (consumed by fandom-images.ts as a gap-portrait fallback source).
 * - Resumable: raw HTML cached in scraper/raw/tvtropes/, progress in tropes-raw.json.
 * - Fetch layer: Browserless /content (real Chromium passes Cloudflare;
 *   ZAI page_reader retired for this scraper — it shared the dead ZAI quota).
 */
import { fetchHTML } from './lib/browserless';
import { existsSync, readdirSync } from 'fs';
import { mkdir, readFile, writeFile } from 'fs/promises';
import path from 'path';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'scraper', 'raw', 'tvtropes');
const OUT_PROGRESS = path.join(ROOT, 'scraper', 'data', 'tropes-raw.json');
const OUT_FINAL = path.join(ROOT, 'scraper', 'data', 'tropes.json');
const OUT_IMAGES = path.join(ROOT, 'scraper', 'data', 'tropes-images.json');
const MERGED_FILE = path.join(ROOT, 'scraper', 'data', 'characters-merged.json');

const SEED = 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/BatmanCapedCrusaderAntagonists';

// Canonical TVTropes Characters pages for the vault's shows (checked against
// TVTropes naming; if a page is an index of subpages the discovery step below
// will pick up the actual subpages from its links).
const KNOWN_PAGES: { key: string; url: string }[] = [
  // user-specified index page (Characters/DCAnimatedUniverse): links the
  // per-show character subpages for the whole DCAU block — expanded fully
  { key: 'dcau-index', url: 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/DCAnimatedUniverse' },
  { key: 'btas', url: 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/BatmanTheAnimatedSeries' },
  { key: 'tnba', url: 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/TheNewBatmanAdventures' },
  { key: 'beyond', url: 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/BatmanBeyond' },
  { key: 'stas', url: 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/SupermanTheAnimatedSeries' },
  { key: 'spiderman', url: 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/SpiderManTheAnimatedSeries' },
  { key: 'jl', url: 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/JusticeLeague' },
  { key: 'batman2004', url: 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/TheBatman' },
  { key: 'jlu', url: 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/JusticeLeagueUnlimited' },
];

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

interface RawPage { url: string; html: string; fetchedAt: string }

function cachePath(url: string): string {
  const name = url.split('/pmwiki/pmwiki.php/')[1] || url.split('tvtropes.org/')[1] || 'page';
  return path.join(RAW_DIR, name.replace(/[^A-Za-z0-9]/g, '_') + '.html');
}

async function fetchPage(url: string): Promise<RawPage> {
  const cp = cachePath(url);
  if (existsSync(cp)) {
    const html = await readFile(cp, 'utf-8');
    return { url, html, fetchedAt: 'cached' };
  }
  // Browserless /content — serial pacing, 429 backoff and retries in the lib
  const html = await fetchHTML(url);
  await writeFile(cp, html);
  return { url, html, fetchedAt: new Date().toISOString() };
}

/** Extract wiki-links to other Characters pages from a TVTropes page. */
function discoverCharacterLinks(html: string, exclude: Set<string>): string[] {
  const found = new Set<string>();
  const re = /href="\/pmwiki\/pmwiki\.php\/Characters\/([A-Za-z0-9]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const url = `https://tvtropes.org/pmwiki/pmwiki.php/Characters/${m[1]}`;
    if (!exclude.has(url)) found.add(url);
  }
  return [...found];
}

// keep discovery on-franchise: animated-DC / Spidey pages only. Without this
// the crawler drifts into unrelated franchises linked from the pages
// (Barbie, Joker2019, BlueBeetle2023, TheBatman2022 live-action …)
const FRANCHISE_RE = /^(Batman|TheBatman|BatmanBeyond|Superman|SpiderMan|JusticeLeague|DCAU|StaticShock|ZetaProject|Batwoman|LegionOfSuperHeroes|JusticeSociety|ScoobyDooAndWatch|BatmanMysteryOfTheBatwoman|BatmanMaskOfThePhantasm)/;
function isRelevantPage(page: string): boolean {
  if (!FRANCHISE_RE.test(page)) return false;
  if (/(19|20)\d\d$/.test(page)) return false; // year-suffixed = live-action films
  if (/^(TheBatman2022|BatmanAndRobin1997|Batman1989|BatmanReturns|BatmanForever|BatmanBegins|TheDarkKnight|BatmanVSuperman|Joker)/.test(page)) return false;
  return true;
}

interface TropeChar { name: string; tropes: string[]; page: string; imgUrl?: string }

/**
 * Parse a TVTropes Characters page into per-character trope lists.
 * Page structure: character folders — each character name appears in a
 * folderlabel/heading, trope links use class="twikilink" pointing at /Main/,
 * /Laconic/ etc. We split the HTML on folder boundaries and collect Main/
 * twikilinks between boundaries.
 */
function parseCharacterPage(html: string, pageUrl: string): TropeChar[] {
  const clean = html.replace(/<script[\s\S]*?<\/script>/g, ' ');
  // folder splits: TVTropes folders = <div class="folderlabel">Title</div><div class="folder">...
  // Attribute order varies across page versions (<div id="folder0" class="folder"> vs
  // <div class="folder">) and <p></p> spacers can sit between label and folder —
  // match on the class attribute wherever it sits inside the tag.
  const segments: { label: string; body: string }[] = [];
  const folderRe = /<div[^>]*class="folderlabel"[^>]*>([\s\S]*?)<\/div>\s*(?:<p><\/p>\s*)*<div[^>]*class="folder[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*class="folderlabel"|<div[^>]*class="pagecontent end">|$)/gi;
  let fm: RegExpExecArray | null;
  while ((fm = folderRe.exec(clean))) {
    segments.push({ label: fm[1].replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/<[^>]+>/g, ' ').trim(), body: fm[2] });
  }
  if (segments.length === 0) {
    // unsplit page: whole body as one segment with empty label
    segments.push({ label: '', body: clean });
  }

  const tropeRe = /href="\/pmwiki\/pmwiki\.php\/(?:Main|Characters|UsefulNotes|Trivia)\/([A-Za-z0-9]+)"/g;
  const out: TropeChar[] = [];
  for (const seg of segments) {
    // character display name: prefer explicit folder label, else the first
    // strong/bold text or the first Characters/ twikilink text in the segment
    let name = seg.label;
    if (!name) {
      const nm = seg.body.match(/<(?:strong|b)>([\s\S]{2,80}?)<\/(?:strong|b)>/);
      if (nm) name = nm[1].replace(/<[^>]+>/g, '').trim();
    }
    const tropes = new Set<string>();
    let tm: RegExpExecArray | null;
    tropeRe.lastIndex = 0;
    while ((tm = tropeRe.exec(seg.body))) {
      const raw = tm[1];
      // skip navigation/ utility namespaces and indexing stubs
      if (/^(Laconic|Quotes|PlayingWith|WMG|YMMV|Trivia|NightmareFuel|TearJerker|Awesome|Funny|Heartwarming|Recap|ShoutOut|WhatCouldHaveBeen|ImageLinks|ReferencedBy|Characters)$/i.test(raw)) continue;
      tropes.add(raw.replace(/([a-z])([A-Z])/g, '$1 $2'));
    }
    // character folder image (TVTropes hosts portraits on static.tvtropes.org)
    const im = seg.body.match(/src="((?:https?:)?\/\/static\.tvtropes\.org\/pmwiki\/pub\/images\/[^"\s]+?\.(?:jpg|jpeg|png))"/i);
    const imgUrl = im ? (im[1].startsWith('//') ? 'https:' + im[1] : im[1]) : undefined;
    if (tropes.size >= 3) {
      out.push({ name: name || '(unnamed)', tropes: [...tropes], page: pageUrl, imgUrl });
    }
  }
  return out;
}

function normName(s: string): string {
  return s.toLowerCase().replace(/&nbsp;|\bnbsp\b/gi, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
}

async function main() {
  await mkdir(RAW_DIR, { recursive: true });
  const merged: any[] = JSON.parse(await readFile(MERGED_FILE, 'utf-8') as any);
  const vaultNames: { slug: string; primary: string; aliases: string[]; norms: Set<string> }[] = merged.map((c, i) => {
    const primary = (c.canonicalName || '').split(' / ')[0].trim();
    const allParts = (c.canonicalName || '').split('/').map((s: string) => s.trim());
    const aliases = [...(c.aliases || []), ...allParts, primary];
    return { slug: `idx${i}`, primary, aliases, norms: new Set(aliases.map(normName).filter(Boolean)) };
  });
  // stable slug assignment identical to images/sync
  const slugCount = new Map<string, number>();
  const slugify = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';
  for (const c of merged) {
    const base = slugify(c.canonicalName || '');
    const n = slugCount.get(base) || 0;
    slugCount.set(base, n + 1);
    c._slug = n === 0 ? base : `${base}-${n + 1}`;
  }
  const mergedWithSlugs = merged;

  const state: { pages: Record<string, { url: string; fetchedAt: string; chars: number }>; chars: TropeChar[] } =
    existsSync(OUT_PROGRESS) ? JSON.parse(await readFile(OUT_PROGRESS, 'utf-8') as any) : { pages: {}, chars: [] };
  const doneUrls = new Set(Object.values(state.pages).filter(p => p.fetchedAt !== 'failed').map(p => p.url));
  const parsedCharsByUrl = new Map<string, TropeChar[]>();
  for (const c of state.chars) {
    if (!parsedCharsByUrl.has(c.page)) parsedCharsByUrl.set(c.page, []);
    parsedCharsByUrl.get(c.page)!.push(c);
  }

  const queue: { url: string; key: string }[] = [];
  const enq = (url: string, key: string) => { if (!doneUrls.has(url) && !queue.some(q => q.url === url)) queue.push({ url, key }); };
  // resume-from-cache: re-parse every cached page first (zero network) so a
  // parser fix or state wipe rebuilds the full corpus without refetching
  const cachedFiles = existsSync(RAW_DIR) ? readdirSync(RAW_DIR).filter(f => f.endsWith('.html')) : [];
  for (const f of cachedFiles) {
    const name = f.replace(/\.html$/, '');
    const page = name.startsWith('Characters_') ? name.slice('Characters_'.length) : name;
    enq(`https://tvtropes.org/pmwiki/pmwiki.php/Characters/${page}`, 'cache');
  }
  enq(SEED, 'seed');
  for (const k of KNOWN_PAGES) enq(k.url, k.key);

  const seen = new Set(doneUrls);
  const MAX_PAGES = 220; // Browserless transport is quota-free — allow full discovery
  const failCount = new Map<string, number>();
  while (queue.length > 0 && seen.size < MAX_PAGES + doneUrls.size) {
    const { url, key } = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);
    try {
      const page = await fetchPage(url);
      const chars = parseCharacterPage(page.html, url);
      parsedCharsByUrl.set(url, chars);
      state.pages[url] = { url, fetchedAt: page.fetchedAt, chars: chars.length };
      console.log(`[tropes] ${key} ${url.split('Characters/')[1]}: ${chars.length} characters, ${chars.reduce((a, c) => a + c.tropes.length, 0)} trope links`);
      // discovery: index pages (no parsed character folders) expand fully —
      // the DCAnimatedUniverse index links every DCAU character subpage;
      // content pages expand a focused 12 — all gated to vault franchises
      const links = discoverCharacterLinks(page.html, seen)
        .map(u => u.split('Characters/')[1])
        .filter(isRelevantPage)
        .slice(0, chars.length === 0 ? 60 : 12)
        .map(p => `https://tvtropes.org/pmwiki/pmwiki.php/Characters/${p}`);
      for (const l of links) enq(l, key + '+');
    } catch (e: any) {
      const fails = (failCount.get(url) || 0) + 1;
      failCount.set(url, fails);
      console.log(`[tropes] RETRY-LATER ${url}: ${e.message?.substring(0, 100)}`);
      if (fails < 3) {
        // quota may recover — requeue at the back instead of dropping
        seen.delete(url);
        enq(url, key);
      } else {
        state.pages[url] = { url, fetchedAt: 'failed', chars: 0 };
      }
    }
    // persist progress after each page
    state.chars = [...parsedCharsByUrl.values()].flat();
    await writeFile(OUT_PROGRESS, JSON.stringify(state));
    await sleep(2500); // extra politeness on top of the lib's own pacing
  }

  // ---- match to vault slugs ----
  const final: Record<string, { name: string; source: string; tropes: string[] }> = {};
  const tvtImages: Record<string, string[]> = {};
  let matched = 0, unmatchedChars = 0;
  for (const tc of state.chars) {
    const norm = normName(tc.name);
    const parts = norm.split(' / ');
    let hit: any = null;
    for (const c of mergedWithSlugs) {
      const norms = new Set([...(c.aliases || []), ...(c.canonicalName || '').split('/').map((s: string) => s.trim()), (c.canonicalName || '').split(' / ')[0]]
        .map(normName).filter(Boolean));
      if (norms.has(norm) || parts.some(p => norms.has(p)) || [...norms].some(n => n && norm.includes(n) && n.length > 5)) {
        hit = c; break;
      }
    }
    if (hit) {
      const slug = hit._slug;
      if (!final[slug]) final[slug] = { name: hit.canonicalName, source: tc.page, tropes: [] };
      const existing = new Set(final[slug].tropes);
      for (const t of tc.tropes) existing.add(t);
      final[slug].tropes = [...existing];
      matched++;
      // collect folder images for the gap-portrait fallback source
      if (tc.imgUrl) {
        if (!tvtImages[slug]) tvtImages[slug] = [];
        if (!tvtImages[slug].includes(tc.imgUrl)) tvtImages[slug].push(tc.imgUrl);
      }
    } else {
      unmatchedChars++;
      if (unmatchedChars <= 15) console.log(`[tropes] unmatched: "${tc.name}"`);
    }
  }
  await writeFile(OUT_FINAL, JSON.stringify(final, null, 1));
  await writeFile(OUT_IMAGES, JSON.stringify(tvtImages, null, 1));
  console.log(`[tropes] DONE pages=${Object.keys(state.pages).length} chars=${state.chars.length} matchedVaultChars=${Object.keys(final).length} unmatched=${unmatchedChars} folderImages=${Object.keys(tvtImages).length}`);
}

main().catch(e => { console.error('[tropes] FATAL', e?.message || e); process.exit(1); });
