/**
 * BTVA matcher v3 CANDIDATE pass — rescue matches the v2 passes can't see.
 * Rules (all conservative, reviewed by a human before persisting):
 *   R1: order-insensitive token-set equality  ("Barbara Gordon / Batgirl" ↔ "Batgirl / Barbara Gordon")
 *   R2: portrait tokens ⊂ DB tokens, extra DB tokens all in non-first (civilian)
 *       segments                              ("Green Goblin" ⊂ "Green Goblin / Norman Osborn")
 *   R3: DB tokens ⊂ portrait tokens, extra portrait tokens all in non-first
 *       segments of the portrait name         ("Creeper" ⊂ "Creeper / Jack Ryder")
 * Guards: reject age/era-qualified portraits ((Old)/(Young)/(Kid)/50s/80s…);
 *         loose key of the portrait must be globally unique among ALL portraits;
 *         if the DB character has shows, the portrait's show must be one of them.
 * DRY RUN: prints candidate pairs only. Run: bun run scripts/btva-match-v3-candidates.ts
 */
import { readFile } from 'fs/promises';
import path from 'path';

const DATA = path.join(process.cwd(), 'scraper', 'data');
const AGE_WORDS = new Set(['old', 'young', 'kid', 'child', 'baby', 'teen', 'future', 'elder', 'flashback', '50s', "50's", '80s', "80's"]);

const tokens = (n: string) => (n || '').toLowerCase().replace(/\(.*?\)/g, '').split(/[^a-z0-9]+/).filter(t => t && t !== 'the' && t !== 'and');
const hasAgeQualifier = (n: string) => {
  for (const m of (n || '').toLowerCase().matchAll(/\(([^)]*)\)/g)) if (AGE_WORDS.has(m[1].replace(/[^a-z0-9]+/g, ''))) return true;
  for (const t of (n || '').toLowerCase().split(/[^a-z0-9]+/)) if (AGE_WORDS.has(t)) return true;
  return false;
};
const segments = (n: string) => (n || '').split('/').map(s => s.trim()).filter(Boolean);

async function main() {
  const portraits: Record<string, any[]> = JSON.parse(await readFile(path.join(DATA, 'btva-portraits.json'), 'utf-8'));
  const merged: any[] = JSON.parse(await readFile(path.join(DATA, 'characters-merged.json'), 'utf-8'));
  const match: Record<string, any> = JSON.parse(await readFile(path.join(DATA, 'btva-match.json'), 'utf-8'));

  // stable slug assignment (same algorithm/order as the workers)
  const slugify = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';
  const slugCount = new Map<string, number>();
  const slugOf = (name: string) => {
    const base = slugify(name); const n = slugCount.get(base) || 0; slugCount.set(base, n + 1);
    return n === 0 ? base : `${base}-${n + 1}`;
  };
  const rows = merged.map((c, i) => ({ slug: slugOf(c.canonicalName), c }));

  // global loose-key uniqueness among ALL portraits
  const keyCount = new Map<string, number>();
  for (const list of Object.values(portraits)) for (const p of list) {
    for (const t of new Set(tokens(p.name))) keyCount.set(t, (keyCount.get(t) || 0) + 1);
  }
  const uniqueKey = (key: string) => (keyCount.get(key) || 0) === 1;

  const claimedBy = new Map<string, string>(); // portrait name -> db slug
  for (const [slug, m] of Object.entries(match)) claimedBy.set(m.name, slug);

  const unmatched = rows.filter(r => !match[r.slug]);
  console.log(`unmatched DB characters: ${unmatched.length}`);

  const cands: { slug: string; dbName: string; portrait: string; show: string; rule: string }[] = [];
  for (const { slug, c } of unmatched) {
    const dbShows: string[] = [...new Set((c.appearances || []).map((a: any) => a.show).filter(Boolean))];
    const variants = [c.canonicalName, ...(c.aliases || [])].filter(Boolean);
    for (const [show, list] of Object.entries(portraits)) {
      if (dbShows.length && !dbShows.includes(show)) continue;
      for (const p of list) {
        if (claimedBy.has(p.name) || hasAgeQualifier(p.name)) continue;
        const pt = tokens(p.name);
        const pkey = pt.join('|');
        if (!uniqueKey(pkey)) continue;
        for (const n of variants) {
          const dt = tokens(n);
          const dseg = segments(n);
          const pseg = segments(p.name);
          const sameSet = dt.length === pt.length && dt.every(t => pt.includes(t));
          const pSubDB = pt.length < dt.length && pt.every(t => dt.includes(t)) && dt.filter(t => !pt.includes(t)).every(t => dseg.slice(1).some(sg => tokens(sg).includes(t)));
          const dbSubP = dt.length < pt.length && dt.every(t => pt.includes(t)) && pt.filter(t => !dt.includes(t)).every(t => pseg.slice(1).some(sg => tokens(sg).includes(t)));
          if (sameSet || pSubDB || dbSubP) {
            cands.push({ slug, dbName: n, portrait: p.name, show, rule: sameSet ? 'R1:set-eq' : pSubDB ? 'R2:portrait⊂db' : 'R3:db⊂portrait' });
            break;
          }
        }
      }
    }
  }
  console.log(`\ncandidates: ${cands.length}\n`);
  for (const c of cands) console.log(`${c.rule.padEnd(16)} | db "${c.dbName}" (${c.slug}) ↔ portrait "${c.portrait}" (${c.show})`);
}
main();
