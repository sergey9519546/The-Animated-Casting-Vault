// fan-research.mjs — batch web-search runner for fan-favorite research.
// Runs a curated query list through z-ai-web-dev-sdk web_search with
// 429 backoff + pacing, saves raw results to scraper/data/fan-research/searches.json
import { default as ZAI } from 'z-ai-web-dev-sdk';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'fs';

const OUT_DIR = '/home/z/my-project/scraper/data/fan-research';
const OUT = `${OUT_DIR}/searches.json`;
mkdirSync(OUT_DIR, { recursive: true });

const QUERIES = [
  // overall + per-show character rankings
  ['overall-dcau', 'best DCAU characters ranked'],
  ['btas-chars', 'best Batman the Animated Series characters ranked'],
  ['btas-villains', 'best Batman TAS villains ranked'],
  ['btas-oneoff', 'best one-off BTAS villains single episode characters'],
  ['btas-oneoff2', 'BTAS best one shot guest characters Gray Ghost Baby Doll Clock King'],
  ['tnba-chars', 'best New Batman Adventures episodes characters'],
  ['beyond-chars', 'best Batman Beyond characters ranked'],
  ['beyond-villains', 'best Batman Beyond villains ranked'],
  ['stas-chars', 'best Superman the Animated Series characters ranked'],
  ['stas-villains', 'best Superman TAS villains ranked'],
  ['jl-chars', 'best Justice League animated series characters ranked'],
  ['jlu-chars', 'best Justice League Unlimited characters ranked'],
  ['spiderman-chars', 'best Spider-Man the Animated Series 1994 characters'],
  ['spiderman-villains', 'best Spider-Man 1994 animated series villains ranked'],
  ['batman2004-chars', 'best The Batman 2004 animated series villains ranked'],
  // fan sentiment / darkhorses / reddit
  ['reddit-btas-favs', 'reddit favorite BTAS characters most beloved'],
  ['reddit-dcau-favs', 'reddit most popular DCAU characters vote'],
  ['darkhorse-dcau', 'Ensemble Darkhorse DCAU Batman TAS minor characters fans love'],
  ['underrated-btas', 'most underrated Batman TAS characters'],
  ['voice-perf', 'most iconic DCAU voice performances Mark Hamill Kevin Conroy characters'],
  // episode anchors for one-off characters
  ['btas-eps', 'best Batman TAS episodes ranked'],
  ['beyond-eps', 'best Batman Beyond episodes ranked'],
  ['jlu-eps', 'best Justice League Unlimited episodes ranked'],
  ['jl-eps', 'best Justice League episodes ranked'],
  ['stas-eps', 'best Superman TAS episodes ranked'],
  ['spiderman-eps', 'best Spider-Man 1994 episodes ranked'],
  ['batman2004-eps', 'best The Batman 2004 episodes ranked'],
];

const zai = await ZAI.create();

async function searchWithRetry(query, num = 8, maxAttempts = 5) {
  for (let a = 1; a <= maxAttempts; a++) {
    try {
      return await zai.functions.invoke('web_search', { query, num });
    } catch (e) {
      const msg = String(e?.message || e);
      if (msg.includes('429') && a < maxAttempts) {
        const wait = 15000 * a;
        console.log(`  429 — waiting ${wait / 1000}s (attempt ${a})`);
        await new Promise(r => setTimeout(r, wait));
        continue;
      }
      throw e;
    }
  }
}

const all = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf-8')) : {};
let done = 0;
for (const [key, query] of QUERIES) {
  if (all[key]) { done++; continue; }  // resume-safe
  console.log(`[${++done}/${QUERIES.length}] ${key}: ${query}`);
  try {
    const results = await searchWithRetry(query);
    all[key] = { query, results: (results || []).map(r => ({
      url: r.url, name: r.name, snippet: r.snippet, host: r.host_name, rank: r.rank,
    })) };
    writeFileSync(OUT, JSON.stringify(all, null, 1));
  } catch (e) {
    console.log(`  FAILED: ${String(e?.message || e).slice(0, 120)}`);
    all[key] = { query, error: String(e?.message || e).slice(0, 200) };
    writeFileSync(OUT, JSON.stringify(all, null, 1));
  }
  await new Promise(r => setTimeout(r, 4000));  // pacing
}
console.log('DONE — results in', OUT);
