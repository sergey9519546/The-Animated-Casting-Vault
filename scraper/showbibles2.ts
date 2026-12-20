/**
 * v2: better wiki premise extraction + retries for Cloudflare-challenged pages.
 */
import ZAI from 'z-ai-web-dev-sdk';

const WIKI_PAGES: { key: string; show: string; url: string }[] = [
  { key: 'jlu', show: 'Justice League Unlimited', url: 'https://dcau.fandom.com/wiki/Justice_League_Unlimited' },
  { key: 'batman2004', show: 'The Batman (2004)', url: 'https://thebatman.fandom.com/wiki/The_Batman_(TV_series)' },
  { key: 'btas', show: 'Batman: The Animated Series', url: 'https://dcau.fandom.com/wiki/Batman:_The_Animated_Series' },
  { key: 'tnba', show: 'The New Batman Adventures', url: 'https://dcau.fandom.com/wiki/The_New_Batman_Adventures' },
  { key: 'beyond', show: 'Batman Beyond', url: 'https://dcau.fandom.com/wiki/Batman_Beyond' },
  { key: 'stas', show: 'Superman: The Animated Series', url: 'https://dcau.fandom.com/wiki/Superman:_The_Animated_Series' },
  { key: 'jl', show: 'Justice League', url: 'https://dcau.fandom.com/wiki/Justice_League_(series)' },
  { key: 'spiderman', show: 'Spider-Man (1994)', url: 'https://spiderman.fandom.com/wiki/Spider-Man_(1994_TV_series)' },
];

function extractArticle(html: string): string {
  // 1) MediaWiki article body
  const bodyMatch = html.match(/<div[^>]*class="[^"]*mw-parser-output[^"]*"[^>]*>([\s\S]{0,60000})/i);
  let body = bodyMatch ? bodyMatch[1] : html;
  // cut at "Appearances"/"Episodes"/nav sections
  body = body.split(/<h[23][^>]*>\s*(Episodes|Appearances|Cast|Production|See also|Trivia|Background|Gallery)/i)[0];
  // paragraphs only
  const paras = [...body.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map(m =>
    m[1].replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/&[a-z]+;/gi, ' ').replace(/\[\d+\]/g, '').replace(/\s+/g, ' ').trim()
  ).filter(t => t.length > 60);
  let text = paras.slice(0, 6).join(' ');
  if (text.length < 300) {
    // 2) og:description fallback
    const og = html.match(/property="og:description"\s+content="([^"]{80,})"/) || html.match(/content="([^"]{80,})"\s+property="og:description"/);
    if (og) text = og[1].replace(/&#039;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  }
  return text.substring(0, 2400);
}

async function main() {
  const zai = await ZAI.create();
  const prev = JSON.parse(await Bun.file(`${import.meta.dir}/data/show-bibles.json`).text());
  const out: Record<string, { show: string; premise: string }> = {};
  for (const p of WIKI_PAGES) {
    const old = prev[p.key]?.premise || '';
    const oldGood = old.length > 800 && !old.includes('Just a moment') && !old.includes('What is Fandom?');
    if (oldGood) { out[p.key] = { show: p.show, premise: old }; console.log(`= ${p.key}: keep existing (${old.length})`); continue; }
    let ok = false;
    for (let i = 0; i < 4 && !ok; i++) {
      try {
        const r = await zai.functions.invoke('page_reader', { url: p.url });
        const html = r?.data?.html || '';
        if (html.length < 20000 || html.includes('Just a moment')) throw new Error('challenged/short');
        const text = extractArticle(html);
        if (text.length < 300) throw new Error('extract too short: ' + text.length);
        out[p.key] = { show: p.show, premise: text };
        console.log(`✓ ${p.key}: ${text.length} chars`);
        ok = true;
      } catch (e: any) {
        console.log(`  retry ${i + 1} ${p.key}: ${e.message?.substring(0, 60)}`);
        await new Promise(res => setTimeout(res, 5000 * (i + 1)));
      }
    }
    if (!ok) { out[p.key] = { show: p.show, premise: old.replace(/Just a moment[\s\S]*/, '') }; console.log(`✗ ${p.key}: using fallback/empty`); }
  }
  await Bun.write(`${import.meta.dir}/data/show-bibles.json`, JSON.stringify(out, null, 1));
  console.log('Saved.');
}
main();
