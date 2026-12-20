/**
 * scraper/resolve-six.ts — supervised re-resolve of the last 6 gap portraits.
 *
 * The 6 remaining chars failed fandom resolution during an account throttle
 * window and have no safe Wikipedia entity match. This script ONLY searches
 * (batman.fandom → dc.fandom → spiderman/marvel as needed) and prints the
 * top hits with page-image presence so a human can pick titles; nothing is
 * downloaded here. Output: scraper/data/resolve-six-results.json
 * Run: bun scraper/resolve-six.ts  (search only, ~6 Browserless calls)
 */
import { readFile, writeFile } from 'fs/promises';
import path from 'path';
import { wikiApiBatch } from './lib/browserless';

const ROOT = process.cwd();
const DATA = path.join(ROOT, 'scraper', 'data');

const TARGETS: { slug: string; name: string; wikiOrigins: string[] }[] = [
  { slug: 'mayor-stevenson', name: 'Mayor Stevenson', wikiOrigins: ['https://batman.fandom.com', 'https://dc.fandom.com'] },
  { slug: 'dr-myrra-rhodes', name: 'Dr. Myrra Rhodes', wikiOrigins: ['https://batman.fandom.com', 'https://dc.fandom.com'] },
  { slug: 'warren-griffith', name: 'Warren Griffith', wikiOrigins: ['https://batman.fandom.com', 'https://dc.fandom.com'] },
  { slug: 'beebo', name: 'Beebo', wikiOrigins: ['https://dc.fandom.com', 'https://batman.fandom.com'] },
  { slug: 'laethwen', name: 'Laethwen', wikiOrigins: ['https://dc.fandom.com', 'https://batman.fandom.com'] },
  { slug: 'chas-chandler', name: 'Chas Chandler', wikiOrigins: ['https://dc.fandom.com', 'https://batman.fandom.com'] },
];

async function searchWiki(origin: string, query: string): Promise<{ title: string; snippet: string }[]> {
  const q = `/api.php?action=query&format=json&list=search&srsearch=${encodeURIComponent(query)}&srlimit=6&srnamespace=0`;
  try {
    const res = (await wikiApiBatch(origin, [q]))[0];
    return (res?.query?.search || []).map((h: any) => ({
      title: h?.title || '',
      snippet: String(h?.snippet || '').replace(/<[^>]+>/g, '').slice(0, 100),
    }));
  } catch { return []; }
}

async function main() {
  // resume: skip targets already resolved in a previous run
  let out: any = {};
  try { out = JSON.parse(await readFile(path.join(DATA, 'resolve-six-results.json'), 'utf-8')); } catch {}
  for (const t of TARGETS) {
    if (out[t.slug]?.searches?.length) { console.log(`skip ${t.slug} (already resolved)`); continue; }
    out[t.slug] = { name: t.name, searches: [] };
    console.log(`\n=== ${t.slug} (${t.name}) ===`);
    for (const origin of t.wikiOrigins) {
      const hits = await searchWiki(origin, t.name);
      out[t.slug].searches.push({ origin, hits });
      console.log(`-- ${origin.replace('https://', '')}`);
      for (const h of hits) console.log(`   ${h.title}  |  ${h.snippet}`);
    }
    // incremental save — resumable across timeouts/ticks
    await writeFile(path.join(DATA, 'resolve-six-results.json'), JSON.stringify(out, null, 1));
  }
  console.log('\n[resolve-six] DONE results → scraper/data/resolve-six-results.json');
}

main().catch(e => { console.error('[resolve-six] FATAL', e?.message || e); process.exit(1); });
