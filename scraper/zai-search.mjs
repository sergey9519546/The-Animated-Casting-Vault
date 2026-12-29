// zai-search.mjs — thin CLI wrapper around z-ai-web-dev-sdk web_search
// Usage: bun scraper/zai-search.mjs "query" [num]
import { default as ZAI } from 'z-ai-web-dev-sdk';

const [query, numArg] = process.argv.slice(2);
if (!query) { console.error('usage: bun zai-search.mjs "query" [num]'); process.exit(2); }
const num = parseInt(numArg || '10', 10);

const zai = await ZAI.create();
const results = await zai.functions.invoke('web_search', { query, num });
for (const r of results || []) {
  console.log(`#${r.rank} [${r.host_name}] ${r.name}`);
  console.log(`   ${r.url}`);
  console.log(`   ${String(r.snippet || '').replace(/\s+/g, ' ').slice(0, 220)}`);
}
