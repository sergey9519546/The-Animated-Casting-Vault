/**
 * Task 2-a/2-b: Fetch all BTVA pages via Z.ai page_reader (bypasses Cloudflare)
 * with retries + concurrency, saving raw HTML to scraper/raw/
 */
import ZAI from 'z-ai-web-dev-sdk';
import { mkdir } from 'fs/promises';

const PAGES: { key: string; url: string }[] = [
  // Character list views
  { key: 'btas_chars', url: 'https://www.behindthevoiceactors.com/tv-shows/Batman-The-Animated-Series/characters/' },
  { key: 'tnba_chars', url: 'https://www.behindthevoiceactors.com/tv-shows/The-New-Batman-Adventures/characters/' },
  { key: 'beyond_chars', url: 'https://www.behindthevoiceactors.com/tv-shows/Batman-Beyond/characters/' },
  { key: 'stas_chars', url: 'https://www.behindthevoiceactors.com/tv-shows/Superman-The-Animated-Series/characters/' },
  { key: 'spiderman_chars', url: 'https://www.behindthevoiceactors.com/tv-shows/Spider-Man-1994/characters/' },
  { key: 'jl_chars', url: 'https://www.behindthevoiceactors.com/tv-shows/Justice-League/characters/' },
  { key: 'batman2004_chars', url: 'https://www.behindthevoiceactors.com/tv-shows/The-Batman/characters/' },
  { key: 'jlu_chars', url: 'https://www.behindthevoiceactors.com/tv-shows/Justice-League-Unlimited/characters/' },
  // VA side-by-side views (character -> voice actor)
  { key: 'btas_va', url: 'https://www.behindthevoiceactors.com/tv-shows/Batman-The-Animated-Series/' },
  { key: 'tnba_va', url: 'https://www.behindthevoiceactors.com/tv-shows/The-New-Batman-Adventures/' },
  { key: 'beyond_va', url: 'https://www.behindthevoiceactors.com/tv-shows/Batman-Beyond/' },
  { key: 'stas_va', url: 'https://www.behindthevoiceactors.com/tv-shows/Superman-The-Animated-Series/' },
  { key: 'spiderman_va', url: 'https://www.behindthevoiceactors.com/tv-shows/Spider-Man-1994/' },
  { key: 'jl_va', url: 'https://www.behindthevoiceactors.com/tv-shows/Justice-League/' },
  { key: 'batman2004_va', url: 'https://www.behindthevoiceactors.com/tv-shows/The-Batman/' },
  { key: 'jlu_va', url: 'https://www.behindthevoiceactors.com/tv-shows/Justice-League-Unlimited/' },
  // Franchise character pages (multi-incarnation characters)
  { key: 'franchise_batman', url: 'https://www.behindthevoiceactors.com/characters/Batman/' },
  { key: 'franchise_dcu', url: 'https://www.behindthevoiceactors.com/characters/DC-Universe/' },
];

const RAW_DIR = `${import.meta.dir}/raw`;

async function readWithRetry(zai: any, url: string, tries = 5): Promise<string> {
  let lastErr = '';
  for (let i = 0; i < tries; i++) {
    try {
      const r = await zai.functions.invoke('page_reader', { url });
      const html = r?.data?.html || '';
      if (html.length > 20000) return html;
      lastErr = 'too short: ' + html.length;
    } catch (e: any) {
      lastErr = e.message?.substring(0, 120) || 'unknown';
    }
    await new Promise(res => setTimeout(res, 5000 * (i + 1)));
  }
  throw new Error(`FAILED after ${tries} tries: ${lastErr}`);
}

async function main() {
  await mkdir(RAW_DIR, { recursive: true });
  const zai = await ZAI.create();
  const queue = [...PAGES];
  const CONCURRENCY = 3;
  const results: { key: string; ok: boolean; size: number; err?: string }[] = [];
  let done = 0;

  async function worker(id: number) {
    while (queue.length > 0) {
      const page = queue.shift();
      if (!page) break;
      try {
        const html = await readWithRetry(zai, page.url);
        await Bun.write(`${RAW_DIR}/${page.key}.html`, html);
        results.push({ key: page.key, ok: true, size: html.length });
        done++;
        console.log(`[${done}/${PAGES.length}] ✓ ${page.key} (${Math.round(html.length / 1024)}KB)`);
      } catch (e: any) {
        results.push({ key: page.key, ok: false, size: 0, err: e.message });
        done++;
        console.log(`[${done}/${PAGES.length}] ✗ ${page.key}: ${e.message}`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => worker(i)));
  const failed = results.filter(r => !r.ok);
  console.log(`\nDONE: ${results.length - failed.length}/${PAGES.length} succeeded`);
  if (failed.length) {
    console.log('FAILED:', failed.map(f => f.key).join(', '));
    process.exit(1);
  }
}

main();
