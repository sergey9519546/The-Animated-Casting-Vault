/**
 * bl-download-six.ts — download the last 6 gap portraits via Browserless.
 *
 * resolve-six.ts already searched the wikis (scraper/data/resolve-six-results.json).
 * This script:
 *   1. Queries each picked page's lead image via MediaWiki prop=pageimages
 *      (wikiApiBatch — runs inside Browserless Chromium, passes Cloudflare).
 *   2. Downloads the image bytes with downloadImagesB64 (in-page fetch —
 *      static.wikia.nocookie.net blackholes direct sandbox fetches).
 *   3. Validates + normalizes with sharp (>=220px, <=800px JPEG) and saves
 *      public/characters/{slug}.jpg.
 *
 * Pacing: all Browserless calls go through the lib's serial queue (~45s gap).
 * Resumable: skips slugs already saved. Run: bun scraper/bl-download-six.ts
 */
import { existsSync, readFileSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { wikiApiBatch, downloadImagesB64 } from './lib/browserless';

const ROOT = process.cwd();
const PORTRAIT_DIR = path.join(ROOT, 'public', 'characters');
const MIN_W = 220;
const MIN_H = 220;

type Pick = { slug: string; origin: string; titles: string[]; extraSearch?: string };

const PICKS: Pick[] = [
  {
    slug: 'dr-myrra-rhodes',
    origin: 'https://dc.fandom.com',
    titles: ['Myrra Rhodes (Creature Commandos Shorts)', 'Myrra Rhodes (New Earth)', 'Myrra Rhodes'],
  },
  {
    slug: 'warren-griffith',
    origin: 'https://dc.fandom.com',
    titles: ['Warren Griffith (Creature Commandos Shorts)', 'Warren Griffith (New Earth)', 'Warren Griffith'],
  },
  { slug: 'beebo', origin: 'https://dc.fandom.com', titles: ['Beebo'] },
  {
    slug: 'laethwen',
    origin: 'https://dc.fandom.com',
    titles: ['Laethwen (New Earth)', 'Laethwen'],
  },
  {
    slug: 'chas-chandler',
    origin: 'https://dc.fandom.com',
    titles: ['Chas Chandler', 'Charles Chandler (Prime Earth)', 'Frank Chandler (New Earth)'],
  },
  {
    slug: 'mayor-stevenson',
    origin: 'https://dc.fandom.com',
    titles: ['Mayor Stevenson'],
    extraSearch: 'Mayor Stevenson Gotham',
  },
];

const PI_Q = (title: string) =>
  `/api.php?action=query&format=json&prop=pageimages&piprop=original%7Cthumbnail&pithumbsize=640&redirects=1&titles=${encodeURIComponent(title)}`;

function decodeB64(b64: string): Buffer {
  return Buffer.from(b64, 'base64');
}

async function normalize(buf: Buffer): Promise<Buffer | null> {
  try {
    const meta = await sharp(buf).metadata();
    if (!meta.width || !meta.height || meta.width < MIN_W || meta.height < MIN_H) return null;
    return await sharp(buf)
      .rotate()
      .resize({ width: 800, height: 800, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch {
    return null;
  }
}

async function main() {
  mkdir(PORTRAIT_DIR, { recursive: true });

  // 1. resolve page-image URLs (batched per origin)
  const byOrigin = new Map<string, Pick[]>();
  for (const p of PICKS) {
    if (existsSync(path.join(PORTRAIT_DIR, p.slug + '.jpg'))) {
      console.log(`[bl-six] skip ${p.slug} (portrait exists)`);
      continue;
    }
    const arr = byOrigin.get(p.origin) || [];
    arr.push(p);
    byOrigin.set(p.origin, arr);
  }

  const downloads: { slug: string; url: string }[] = [];

  for (const [origin, picks] of byOrigin) {
    // optional targeted search for stubborn slugs
    const withSearch = picks.filter((p) => p.extraSearch);
    if (withSearch.length) {
      for (const p of withSearch) {
        try {
          const sr = await wikiApiBatch(origin, [
            `/api.php?action=query&format=json&list=search&srsearch=${encodeURIComponent(p.extraSearch!)}&srlimit=6&srnamespace=0`,
          ]);
          const hits = (sr[0]?.query?.search || []).map((h: any) => h.title) as string[];
          console.log(`[bl-six] extra search ${p.slug}:`, JSON.stringify(hits));
          for (const t of hits) if (!p.titles.includes(t)) p.titles.push(t);
        } catch (e: any) {
          console.log(`[bl-six] extra search failed ${p.slug}: ${String(e?.message).slice(0, 90)}`);
        }
      }
    }

    const queries = picks.flatMap((p) => p.titles.map(PI_Q));
    let res: any[];
    try {
      res = await wikiApiBatch(origin, queries);
    } catch (e: any) {
      console.log(`[bl-six] pageimages batch failed for ${origin}: ${String(e?.message).slice(0, 90)}`);
      continue;
    }

    // map query → title index so results can be assigned to slugs
    let qi = 0;
    for (const p of picks) {
      let found: string | null = null;
      for (const _t of p.titles) {
        const r = res[qi++];
        if (!r) continue;
        const pages = r?.query?.pages || {};
        for (const pid of Object.keys(pages)) {
          if (pid === '-1') continue;
          const pg = pages[pid];
          const url = pg?.original?.source || pg?.thumbnail?.source || null;
          if (url) { found = url; break; }
        }
        if (found) break;
      }
      if (found) downloads.push({ slug: p.slug, url: found });
      else console.log(`[bl-six] no page image for ${p.slug} (tried ${p.titles.length} titles)`);
    }
  }

  console.log(`[bl-six] downloading ${downloads.length} images:`, downloads.map((d) => d.slug).join(', '));

  // 2. batch download (single /function session)
  let b64s: (string | null)[] = [];
  if (downloads.length) {
    try {
      b64s = await downloadImagesB64(downloads.map((d) => d.url));
    } catch (e: any) {
      console.log(`[bl-six] download batch failed: ${String(e?.message).slice(0, 120)}`);
    }
  }

  // 3. normalize + save
  let saved = 0;
  for (let i = 0; i < downloads.length; i++) {
    const { slug } = downloads[i];
    const b64 = b64s[i];
    if (!b64) { console.log(`[bl-six] download null: ${slug}`); continue; }
    const jpg = await normalize(decodeB64(b64));
    if (!jpg) { console.log(`[bl-six] unusable image: ${slug}`); continue; }
    await writeFile(path.join(PORTRAIT_DIR, `${slug}.jpg`), jpg);
    saved++;
    console.log(`[bl-six] saved ${slug}.jpg (${Math.round(jpg.length / 1024)}KB)`);
  }

  console.log(`[bl-six] DONE saved=${saved}/${downloads.length}`);
}

main().catch((e) => {
  console.error('[bl-six] FATAL', e?.message || e);
  process.exit(1);
});
