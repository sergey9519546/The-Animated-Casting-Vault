/**
 * Post-merge data fixes — audit round 1 (2026-11-05).
 * Operates IN PLACE on characters-merged.json to keep slug numbering stable
 * (a full re-merge would renumber colliding slugs and orphan 380+ generated backstories).
 *
 * Fixes:
 *  1. Luminus: 'Luminus / Edward Lytener' (STAS) + 'Luminus' (JL) were split — same character.
 *  2. Red Hood: 'Red Hood' (B:tB&tB franchise entry) folded into 'Red Hood / Jason Todd' as a variant.
 *  3. Spider-Man '(Old)' standalone variant dup folded back into the main Spider-Man entry.
 *  4. Ten: BTVA franchise 'Ten' (Melanie Walker, 4 incarnations) was attached to the JL Ten
 *     (a different Royal Flush Gang member) — moved to the Batman Beyond Ten.
 *  5. VLM-audited wrong portraits removed from disk; manifest entries either re-queued
 *     (with better queries via QUERY_OVERRIDES in the image worker) or permanently skipped.
 */
import { existsSync, rmSync } from 'fs';
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';

const DIR = path.join(import.meta.dir, 'data');
const MERGED = path.join(DIR, 'characters-merged.json');
const BACKSTORIES = path.join(DIR, 'backstories.json');
const IMAGES = path.join(DIR, 'images.json');
const IMG_DIR = path.join(import.meta.dir, '..', 'public', 'characters');

const merged: any[] = JSON.parse(readFileSync(MERGED, 'utf-8'));
const log: string[] = [];
const remove = new Set<any>();

function entryIdx(pred: (c: any) => boolean): number {
  return merged.findIndex(pred);
}

// --- 1. Luminus merge (STAS 'Luminus / Edward Lytener' + JL 'Luminus') ---
{
  const i = entryIdx(c => (c.aliases || []).some((a: string) => a === 'Edward Lytener'));
  const j = entryIdx(c => c.canonicalName === 'Luminus' && (c.aliases || []).length === 1 && (c.appearances || []).some((a: any) => a.show === 'jl'));
  if (i >= 0 && j >= 0 && i !== j) {
    const keep = merged[i], drop = merged[j];
    keep.appearances.push(...drop.appearances);
    for (const a of drop.aliases) if (!keep.aliases.includes(a)) keep.aliases.push(a);
    const rank: any = { main: 0, recurring: 1, guest: 2 };
    keep.tier = keep.appearances.map((a: any) => a.section).sort((x: string, y: string) => rank[x] - rank[y])[0];
    remove.add(drop);
    log.push(`merged JL 'Luminus' into 'Luminus / Edward Lytener' (now ${keep.appearances.map((a: any) => a.show).join('+')})`);
  } else log.push(`Luminus merge skipped (i=${i} j=${j})`);
}

// --- 2. Red Hood merge (franchise-only duplicates) ---
{
  const i = entryIdx(c => (c.aliases || []).includes('Jason Todd') && (c.appearances || []).length === 0);
  const j = entryIdx(c => c.canonicalName === 'Red Hood' && (c.aliases || []).join('|') === 'Red Hood');
  if (i >= 0 && j >= 0 && i !== j) {
    const keep = merged[i], drop = merged[j];
    keep.variants = keep.variants || [];
    keep.variants.push({ name: 'Red Hood (Batman: The Brave and the Bold)', show: 'franchise', vas: [] });
    keep.incarnations = Math.max(keep.incarnations || 0, drop.incarnations || 0);
    keep.fromFranchise = [...new Set([...(keep.fromFranchise || []), ...(drop.fromFranchise || [])])];
    remove.add(drop);
    log.push(`folded franchise 'Red Hood' (B:tB&tB, inc=${drop.incarnations}) into Jason Todd entry (inc=${keep.incarnations})`);
  } else log.push(`Red Hood merge skipped (i=${i} j=${j})`);
}

// --- 3. Spider-Man '(Old)' standalone variant fold ---
{
  const j = entryIdx(c => (c.appearances || []).some((a: any) => a.slug === 'Spider-Man-Peter-Parker-Old'));
  const i = entryIdx(c => c.canonicalName === 'Spider-Man / Peter Parker' && (c.appearances || []).some((a: any) => a.show === 'spiderman' && a.section === 'main'));
  if (i >= 0 && j >= 0 && i !== j) {
    const keep = merged[i], drop = merged[j];
    keep.variants = keep.variants || [];
    const app = drop.appearances[0];
    keep.variants.push({ name: 'Spider-Man / Peter Parker (Old)', show: 'spiderman', vas: app?.vas || [] });
    remove.add(drop);
    log.push(`folded standalone 'Spider-Man / Peter Parker (Old)' into main Spider-Man as variant`);
  } else log.push(`Spider-Man fold skipped (i=${i} j=${j})`);
}

// --- 4. Ten incarnation fix (Melanie Walker data belongs to the Beyond Ten) ---
{
  const ib = entryIdx(c => c.canonicalName === 'Ten' && (c.appearances || []).some((a: any) => a.show === 'beyond'));
  const ij = entryIdx(c => c.canonicalName === 'Ten' && (c.appearances || []).some((a: any) => a.show === 'jl'));
  if (ib >= 0 && ij >= 0) {
    const beyond = merged[ib], jl = merged[ij];
    beyond.incarnations = Math.max(beyond.incarnations || 0, 4);
    if (!beyond.aliases.includes('Melanie Walker')) beyond.aliases.push('Melanie Walker');
    jl.incarnations = 0;
    log.push(`moved BTVA franchise incarnations to Beyond 'Ten' (Melanie Walker); JL 'Ten' reset`);
  } else log.push(`Ten fix skipped (ib=${ib} ij=${ij})`);
}

const fixed = merged.filter(c => !remove.has(c));
writeFileSync(MERGED, JSON.stringify(fixed, null, 1));
log.push(`merged file: ${merged.length} -> ${fixed.length} characters`);

// --- 5. slug remap for generated artifacts (survivor keeps the primary slug) ---
const REMAP: Record<string, string> = {
  'luminus-2': 'luminus',
  'red-hood-2': 'red-hood',
  'spider-man-peter-parker-2': 'spider-man-peter-parker',
};
for (const [file, label] of [[BACKSTORIES, 'backstories'], [IMAGES, 'images']] as const) {
  if (!existsSync(file)) continue;
  const data = JSON.parse(readFileSync(file, 'utf-8'));
  let moved = 0;
  for (const [oldS, newS] of Object.entries(REMAP)) {
    if (data[oldS] && !data[newS]) { data[newS] = data[oldS]; moved++; }
    delete data[oldS];
  }
  writeFileSync(file, JSON.stringify(data));
  log.push(`${label}: remapped ${moved} orphaned slug(s)`);
}

// --- 6. VLM-audited wrong portraits ---
const REQUEUE = ['ace', 'king', 'queen', 'jack', 'computer', 'weasel', 'mugsy', 'kairi-tanaga', 'virtual-anchor'];
const SKIP = ['newscaster'];
if (existsSync(IMAGES)) {
  const manifest = JSON.parse(readFileSync(IMAGES, 'utf-8'));
  for (const s of SKIP) manifest[s] = { url: 'skipped-bad-pick', source: '', w: 0, h: 0, query: '', score: -1 };
  for (const s of REQUEUE) delete manifest[s];
  writeFileSync(IMAGES, JSON.stringify(manifest));
}
for (const s of [...REQUEUE, ...SKIP]) {
  const p = path.join(IMG_DIR, `${s}.jpg`);
  if (existsSync(p)) { rmSync(p); log.push(`deleted wrong portrait: ${s}.jpg`); }
}

console.log(log.join('\n'));
