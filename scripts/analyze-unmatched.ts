/**
 * Audit: who has no portrait, and which BTVA portraits are unclaimed?
 * Read-only analysis to decide if a conservative v3 matcher can lift coverage.
 */
import { readFile } from 'fs/promises';
import { readdir } from 'fs/promises';
import path from 'path';

const DATA = path.join(process.cwd(), 'scraper', 'data');
const IMG = path.join(process.cwd(), 'public', 'characters');

async function main() {
  const merged: any[] = JSON.parse(await readFile(path.join(DATA, 'characters-merged.json'), 'utf-8'));
  const match: Record<string, any> = JSON.parse(await readFile(path.join(DATA, 'btva-match.json'), 'utf-8'));
  const portraits: Record<string, any[]> = JSON.parse(await readFile(path.join(DATA, 'btva-portraits.json'), 'utf-8'));
  const files = new Set((await readdir(IMG)).filter(f => f.endsWith('.jpg')).map(f => f.replace(/\.jpg$/, '')));

  // rebuild the same stable slug assignment as the workers (original merged order)
  const slugify = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';
  const slugCount = new Map<string, number>();
  const slugOf = (name: string) => {
    const base = slugify(name);
    const n = slugCount.get(base) || 0;
    slugCount.set(base, n + 1);
    return n === 0 ? base : `${base}-${n + 1}`;
  };
  const slugs = merged.map(c => slugOf(c.canonicalName));

  const noFile = slugs.filter(s => !files.has(s));
  const noMatch = slugs.filter(s => !match[s]);
  const noMatchNoFile = noMatch.filter(s => !files.has(s));
  console.log(`merged=${merged.length} match=${Object.keys(match).length} files=${files.size}`);
  console.log(`no local file: ${noFile.length} (matched-but-not-downloaded: ${noFile.filter(s => match[s]).length})`);
  console.log(`no btva match at all: ${noMatch.length}; of those also no file: ${noMatchNoFile.length}`);

  // claimed portrait names (by match entries)
  const claimed = new Set(Object.values(match).map(m => m.name));
  const unused: Record<string, string[]> = {};
  let totalUnused = 0;
  for (const [show, list] of Object.entries(portraits)) {
    unused[show] = list.filter(p => !claimed.has(p.name)).map(p => p.name);
    totalUnused += unused[show].length;
  }
  console.log(`\nunclaimed portraits: ${totalUnused}/${Object.values(portraits).flat().length}`);
  for (const [show, names] of Object.entries(unused)) console.log(`  ${show}: ${names.length} unused`);

  console.log(`\n=== unmatched characters (name | aliases | shows) — first 60 ===`);
  const bySlug = new Map(merged.map((c, i) => [slugs[i], c]));
  for (const s of noMatchNoFile.slice(0, 60)) {
    const c = bySlug.get(s);
    const shows = (c.appearances || []).map((a: any) => a.show).join(',');
    console.log(`${s} | "${c.canonicalName}" | [${(c.aliases || []).join(' / ')}] | ${shows}`);
  }
}
main();
