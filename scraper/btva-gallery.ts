/**
 * BTVA gallery matcher — collect ALL matching portraits per character
 * (across the 8 cached shows + same-show variants), not just the best one.
 *
 * Input : scraper/data/btva-portraits.json  (cached show-page portraits)
 *         db/custom.db                      (slug/name/aliases/shows truth)
 *         scraper/data/btva-match.json      (primary portrait per slug — excluded)
 * Output: scraper/data/btva-gallery.json    slug → [{show, name, thumbUrl, fullUrl, section}]
 *
 * Same 3-pass matching as btva-match.ts (strict → relaxed+qualifier →
 * token-superset), but every hit is kept, deduped by thumbUrl, capped at 6.
 * Run: bun run scraper/btva-gallery.ts
 */
import { writeFile, readFile } from 'fs/promises';
import path from 'path';
import { Database } from 'bun:sqlite';

const DATA_DIR = path.join(import.meta.dir, 'data');

interface Portrait { name: string; section: string; charUrl: string; thumbUrl: string; fullUrl: string }

const SHOW_ORDER: Record<string, number> = {
  btas: 1, stas: 2, spiderman: 3, tnba: 4, beyond: 5, jl: 6, batman2004: 7, jlu: 8,
};

function strictKey(name: string): string {
  return (name || '').toLowerCase().replace(/[^a-z0-9]+/g, '').trim();
}
function relaxedKey(name: string): string {
  return (name || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]+/g, '').trim();
}
const AGE_WORDS = new Set(['old', 'young', 'kid', 'child', 'baby', 'teen', 'future', 'elder', 'flashback']);
function qualifiers(name: string): Set<string> {
  const q = new Set<string>();
  for (const m of (name || '').toLowerCase().matchAll(/\(([^)]*)\)/g)) {
    const v = m[1].replace(/[^a-z0-9]+/g, '');
    if (v) q.add(v);
  }
  return q;
}
function tokens(name: string): string[] {
  return (name || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

const CAP = 6;

async function main() {
  const all: Record<string, Portrait[]> = JSON.parse(await readFile(path.join(DATA_DIR, 'btva-portraits.json'), 'utf-8') as any);
  const primary: Record<string, { thumbUrl: string }> = JSON.parse(await readFile(path.join(DATA_DIR, 'btva-match.json'), 'utf-8') as any);
  const db = new Database('db/custom.db', { readonly: true });
  const rows = db.query('SELECT slug, name, aliases, shows FROM Character').all() as any[];

  // index every portrait by strict + relaxed key
  const idxStrict = new Map<string, { show: string; p: Portrait }[]>();
  const idxRelaxed = new Map<string, { show: string; p: Portrait }[]>();
  for (const [show, list] of Object.entries(all)) {
    for (const p of list) {
      const s = strictKey(p.name);
      if (s) (idxStrict.get(s) || idxStrict.set(s, []).get(s)!).push({ show, p });
      const r = relaxedKey(p.name);
      if (r) (idxRelaxed.get(r) || idxRelaxed.set(r, []).get(r)!).push({ show, p });
    }
  }

  const gallery: Record<string, { show: string; name: string; thumbUrl: string; fullUrl: string; section: string }[]> = {};
  let multi = 0, totalImgs = 0;

  for (const row of rows) {
    const name: string = row.name;
    const aliases: string[] = JSON.parse(row.aliases || '[]');
    let dbShows: string[] = [];
    try {
      dbShows = (JSON.parse(row.shows || '[]') as any[]).map(s => s.show).filter(Boolean);
    } catch { /* ignore */ }
    dbShows = [...new Set(dbShows)];
    const needQualifiers = qualifiers([name, ...aliases].join(' '));
    const nameVariants = [name, ...aliases];
    const primThumb = primary[row.slug]?.thumbUrl;

    const hits = new Map<string, { show: string; p: Portrait }>(); // thumbUrl → hit
    const addAll = (arr: { show: string; p: Portrait }[]) => {
      for (const a of arr) if (a.p.thumbUrl && a.p.thumbUrl !== primThumb) hits.set(a.p.thumbUrl, a);
    };

    // pass 1: strict full-name/alias equality (all shows)
    for (const n of nameVariants) {
      const arr = idxStrict.get(strictKey(n));
      if (arr?.length) { addAll(arr); break; }
    }
    // pass 2: relaxed (paren-stripped) equality, qualifier-safe
    if (hits.size === 0) {
      for (const n of nameVariants) {
        const arr = (idxRelaxed.get(relaxedKey(n)) || []).filter(a => {
          for (const v of qualifiers(a.p.name)) if (!needQualifiers.has(v)) return false;
          return true;
        });
        if (arr.length) { addAll(arr); break; }
      }
    }
    // pass 3: token-superset (variants like "Superman / Clark Kent / Kal-El")
    if (hits.size === 0) {
      outer: for (const n of nameVariants) {
        const t = tokens(n);
        if (t.length < 1) continue;
        const cands: { show: string; p: Portrait }[] = [];
        for (const [show, list] of Object.entries(all)) {
          for (const p of list) {
            const pt = tokens(p.name);
            if (pt.length <= t.length) continue;
            if (!t.every(tok => pt.includes(tok))) continue;
            const extra = pt.filter(tok => !t.includes(tok));
            if (extra.some(e => !AGE_WORDS.has(e)) && !strictKey(p.name).startsWith(strictKey(n))) continue;
            cands.push({ show, p });
          }
        }
        if (cands.length) { addAll(cands); break outer; }
      }
    }
    if (hits.size === 0) continue;

    // rank: own shows first (in SHOW_ORDER), then other shows; non-guest sections first
    const ownSet = new Set(dbShows);
    const rank = (h: { show: string; p: Portrait }) =>
      (ownSet.has(h.show) ? 0 : 100) + (SHOW_ORDER[h.show] ?? 50) + (/Guest/i.test(h.p.section) ? 10 : 0);
    const sorted = [...hits.values()].sort((a, b) => rank(a) - rank(b)).slice(0, CAP);
    gallery[row.slug] = sorted.map(h => ({
      show: h.show, name: h.p.name, thumbUrl: h.p.thumbUrl, fullUrl: h.p.fullUrl, section: h.p.section,
    }));
    if (sorted.length >= 1 && dbShows.some(s => sorted.some(g => g.show === s))) multi++;
    totalImgs += sorted.length;
  }

  await writeFile(path.join(DATA_DIR, 'btva-gallery.json'), JSON.stringify(gallery, null, 1));
  const n = Object.keys(gallery).length;
  console.log(`[gallery-match] ${n} characters with extra portraits, ${totalImgs} images total, avg ${(totalImgs / Math.max(n, 1)).toFixed(2)}/char`);
  const dist: Record<number, number> = {};
  for (const v of Object.values(gallery)) dist[v.length] = (dist[v.length] || 0) + 1;
  console.log('[gallery-match] distribution:', JSON.stringify(dist));
  for (const k of ['batman-bruce-wayne', 'joker', 'harley-quinn-harleen-quinzel', 'superman-clark-kent', 'spider-man-peter-parker']) {
    const g = (gallery as any)[k];
    console.log(k, '→', g ? g.map((x: any) => x.show).join(',') : 'NONE');
  }
}

main();
