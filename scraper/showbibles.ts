/**
 * Fetch show "bibles" (premise/overview) from the shows' fan wikis via page_reader,
 * distill to concise premise text, save scraper/data/show-bibles.json
 */
import ZAI from 'z-ai-web-dev-sdk';
import { readdir, readFile } from 'fs/promises';

const WIKI_PAGES: { key: string; show: string; url: string }[] = [
  { key: 'btas', show: 'Batman: The Animated Series', url: 'https://dcau.fandom.com/wiki/Batman:_The_Animated_Series' },
  { key: 'tnba', show: 'The New Batman Adventures', url: 'https://dcau.fandom.com/wiki/The_New_Batman_Adventures' },
  { key: 'beyond', show: 'Batman Beyond', url: 'https://dcau.fandom.com/wiki/Batman_Beyond' },
  { key: 'stas', show: 'Superman: The Animated Series', url: 'https://dcau.fandom.com/wiki/Superman:_The_Animated_Series' },
  { key: 'jl', show: 'Justice League', url: 'https://dcau.fandom.com/wiki/Justice_League_(series)' },
  { key: 'jlu', show: 'Justice League Unlimited', url: 'https://dcau.fandom.com/wiki/Justice_League_Unlimited' },
  { key: 'batman2004', show: 'The Batman (2004)', url: 'https://thebatman.fandom.com/wiki/The_Batman_(TV_series)' },
  { key: 'spiderman', show: 'Spider-Man (1994)', url: 'https://spiderman.fandom.com/wiki/Spider-Man_(1994_TV_series)' },
];

function distill(html: string): string {
  // strip scripts/styles, then tags, then whitespace; keep article-ish text
  let text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  // find premise/overview-ish region: text after "Premise" or first paragraphs
  const plain = text.replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, ' ').replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  // locate a premise-ish sentence to start from
  const anchors = ['Premise', 'Overview', 'Synopsis', 'Development'];
  let start = -1;
  for (const a of anchors) {
    const idx = plain.indexOf(a);
    if (idx >= 0) { start = idx; break; }
  }
  if (start < 0) start = 0;
  return plain.substring(start, start + 2600);
}

async function readWithRetry(zai: any, url: string, tries = 4): Promise<string> {
  let lastErr = '';
  for (let i = 0; i < tries; i++) {
    try {
      const r = await zai.functions.invoke('page_reader', { url });
      const html = r?.data?.html || '';
      if (html.length > 20000) return html;
      lastErr = 'short';
    } catch (e: any) { lastErr = e.message?.substring(0, 80) || 'err'; }
    await new Promise(res => setTimeout(res, 4000 * (i + 1)));
  }
  throw new Error(lastErr);
}

async function main() {
  const zai = await ZAI.create();
  const out: Record<string, { show: string; premise: string }> = {};
  for (const p of WIKI_PAGES) {
    try {
      const html = await readWithRetry(zai, p.url);
      out[p.key] = { show: p.show, premise: distill(html) };
      console.log(`✓ ${p.key}: ${out[p.key].premise.length} chars distilled`);
    } catch (e: any) {
      console.log(`✗ ${p.key}: ${e.message}`);
      out[p.key] = { show: p.show, premise: '' };
    }
  }
  await Bun.write(`${import.meta.dir}/data/show-bibles.json`, JSON.stringify(out, null, 1));
  console.log('Saved show-bibles.json');
}
main();
