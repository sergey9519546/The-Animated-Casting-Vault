/**
 * BTVA matcher v2 — match DB characters (ground truth: slug/name/aliases/shows)
 * against parsed BTVA portraits (scraper/data/btva-portraits.json).
 *
 * Fixes v1 bugs:
 *  - matched on `canonicalName.split(' / ')[0]` ("Batman") instead of the full
 *    name → "Batman (Kid)" hijacked via paren-stripped collision
 *  - qualifier collisions: strict key keeps parentheticals ("batmankid" ≠ "batman");
 *    relaxed key allowed only when the BTVA name adds NO qualifier the DB lacks
 *
 * Writes scraper/data/btva-match.json keyed by DB slug.
 * Run: bun run scraper/btva-match.ts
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

async function main() {
  const all: Record<string, Portrait[]> = JSON.parse(await readFile(path.join(DATA_DIR, 'btva-portraits.json'), 'utf-8') as any);
  const db = new Database('db/custom.db', { readonly: true });
  const rows = db.query('SELECT slug, name, aliases, shows FROM Character').all() as any[];

  // strict + relaxed indexes over BTVA names
  const idxStrict = new Map<string, { show: string; p: Portrait }[]>();
  const idxRelaxed = new Map<string, { show: string; p: Portrait }[]>();
  for (const [show, list] of Object.entries(all)) {
    for (const p of list) {
      const s = strictKey(p.name);
      if (s) {
        const arr = idxStrict.get(s) || [];
        arr.push({ show, p });
        idxStrict.set(s, arr);
      }
      const r = relaxedKey(p.name);
      if (r) {
        const arr = idxRelaxed.get(r) || [];
        arr.push({ show, p });
        idxRelaxed.set(r, arr);
      }
    }
  }

  const pickBest = (arr: { show: string; p: Portrait }[], dbShows: string[]): { show: string; p: Portrait } | undefined => {
    // prefer portrait from the character's own shows (in show order)
    for (const s of dbShows) {
      const hit = arr.find(a => a.show === s);
      if (hit) return hit;
    }
    // else earliest show in our universe order, then non-guest sections
    const rank = (a: { show: string; p: Portrait }) =>
      (SHOW_ORDER[a.show] ?? 99) * 10 + (/Guest/i.test(a.p.section) ? 5 : 0);
    return [...arr].sort((a, b) => rank(a) - rank(b))[0];
  };
  // entries whose parenthetical qualifiers are all present in the DB names
  const qualifierOk = (p: Portrait, need: Set<string>) => {
    for (const v of qualifiers(p.name)) if (!need.has(v)) return false;
    return true;
  };

  const match: Record<string, { show: string; name: string; thumbUrl: string; fullUrl: string; charUrl: string; section: string; via: string }> = {};
  let strictHits = 0, relaxedHits = 0;
  for (const row of rows) {
    const name: string = row.name;
    const aliases: string[] = JSON.parse(row.aliases || '[]');
    let dbShows: string[] = [];
    try {
      dbShows = (JSON.parse(row.shows || '[]') as any[]).map(s => s.show).filter(Boolean);
    } catch { /* ignore */ }
    dbShows = [...new Set(dbShows)].sort((a, b) => (SHOW_ORDER[a] ?? 99) - (SHOW_ORDER[b] ?? 99));
    const needQualifiers = qualifiers([name, ...aliases].join(' '));
    const nameVariants = [name, ...aliases];

    // pass 1: strict full-name/alias equality
    let hit: { show: string; p: Portrait } | undefined;
    let via = '';
    for (const n of nameVariants) {
      const arr = idxStrict.get(strictKey(n));
      if (arr?.length) { hit = pickBest(arr, dbShows); via = `strict:${n}`; break; }
    }
    if (hit) strictHits++;
    // pass 2: relaxed (paren-stripped) equality — reject entries that add
    // qualifiers the DB never mentions (no fallback to wrong variants)
    if (!hit) {
      for (const n of nameVariants) {
        const arr = (idxRelaxed.get(relaxedKey(n)) || []).filter(a => qualifierOk(a.p, needQualifiers));
        if (arr.length) { hit = pickBest(arr, dbShows); via = `relaxed:${n}`; relaxedHits++; break; }
      }
    }
    // pass 3: token-superset — DB tokens all appear in the BTVA name; extra
    // tokens must be name segments or age qualifiers (Kal-El card, "(Old)")
    if (!hit) {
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
            if (extra.some(e => !AGE_WORDS.has(e)) && !strictKey(p.name).startsWith(strictKey(n))) {
              // extra tokens must be age words, OR a strict extension of the
              // DB name ("Superman / Clark Kent" ⊂ "Superman / Clark Kent / Kal-El")
              continue;
            }
            cands.push({ show, p });
          }
        }
        if (cands.length) { hit = pickBest(cands, dbShows); via = `tokens:${n}`; relaxedHits++; break outer; }
      }
    }
    if (hit) {
      match[row.slug] = {
        show: hit.show, name: hit.p.name, thumbUrl: hit.p.thumbUrl,
        fullUrl: hit.p.fullUrl, charUrl: hit.p.charUrl, section: hit.p.section, via,
      };
    }
  }

  await writeFile(path.join(DATA_DIR, 'btva-match.json'), JSON.stringify(match, null, 1));
  console.log(`matched ${Object.keys(match).length}/${rows.length} (strict ${strictHits}, relaxed/token ${relaxedHits})`);
  for (const k of ['batman-bruce-wayne', 'joker', 'superman-clark-kent', 'spider-man-peter-parker', 'harley-quinn-harleen-quinzel', 'batman-terry-mcginnis']) {
    const m: any = (match as any)[k];
    console.log(k, '→', m ? `${m.name} (${m.show}, via ${m.via})` : 'NOT MATCHED');
  }
}

main();
