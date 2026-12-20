/**
 * Dedup audit v5 — merge 5 cross-listed duplicate characters.
 *
 * The vault dedups by identity, but BTVA sometimes lists the same character
 * under a short-form name in another show's page (verified via the researched
 * backstories + voice actor continuity):
 *
 *   "Harley"      (tnba, Maggie Wheeler)          → Harley Quinn / Harleen Quinzel
 *   "Etrigan"     (jlu, Michael T Weiss)          → Etrigan / Jason Blood
 *   "Mad Hatter"  (stas, Roddy McDowall)          → Mad Hatter / Jervis Tetch
 *   "Clayface"    (tnba+jl, Ron Perlman)          → Clayface / Matt Hagen
 *   "Cheetah"     (jlu, Sheryl Lee Ralph)         → Cheetah / Barbara Ann Minerva
 *
 * Merges appearances/aliases/variants into the canonical entry, removes the
 * dupe, adopts nothing else. Run once, then re-run the sync job.
 */
import { readFile, writeFile, rm } from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';

const ROOT = process.cwd();
const MERGED_FILE = path.join(ROOT, 'scraper', 'data', 'characters-merged.json');
const IMAGES_MANIFEST = path.join(ROOT, 'scraper', 'data', 'images.json');

const MERGES: { dupe: string; canonical: string }[] = [
  { dupe: 'Harley', canonical: 'Harley Quinn / Harleen Quinzel' },
  { dupe: 'Etrigan', canonical: 'Etrigan / Jason Blood' },
  { dupe: 'Mad Hatter', canonical: 'Mad Hatter / Jervis Tetch' },
  { dupe: 'Clayface', canonical: 'Clayface / Matt Hagen' },
  { dupe: 'Cheetah', canonical: 'Cheetah / Barbara Ann Minerva' },
];

const slugify = (n: string) =>
  n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';

/** Replicate the stable slug assignment used by images/sync to map names → slugs. */
function assignSlugs(merged: any[]): Map<number, string> {
  const slugCount = new Map<string, number>();
  const out = new Map<number, string>();
  merged.forEach((c, i) => {
    const base = slugify(c.canonicalName || '');
    const n = slugCount.get(base) || 0;
    slugCount.set(base, n + 1);
    out.set(i, n === 0 ? base : `${base}-${n + 1}`);
  });
  return out;
}

async function main() {
  const merged: any[] = JSON.parse(await readFile(MERGED_FILE, 'utf-8'));
  const before = assignSlugs(merged);

  let mergedCount = 0;
  for (const { dupe, canonical } of MERGES) {
    const di = merged.findIndex(c => (c.canonicalName || '') === dupe);
    const ci = merged.findIndex(c => (c.canonicalName || '') === canonical);
    if (di < 0 || ci < 0) {
      console.log(`SKIP (not found): ${dupe} → ${canonical} (dupe:${di} canon:${ci})`);
      continue;
    }
    if (di < ci) throw new Error(`dupe "${dupe}" precedes canonical — slug stability would break; aborting`);
    const d = merged[di];
    const c = merged[ci];

    // appearances: union per show (merge VA lists), push new shows
    const byShow = new Map<string, any>((c.appearances || []).map((a: any) => [a.show, a]));
    for (const a of d.appearances || []) {
      const existing = byShow.get(a.show);
      if (existing) {
        const vas = new Set([...(existing.vas || []), ...(a.vas || [])]);
        existing.vas = [...vas];
        existing.otherVaCount = (existing.otherVaCount || 0) + (a.otherVaCount || 0);
      } else {
        (c.appearances = c.appearances || []).push(a);
        byShow.set(a.show, a);
      }
    }
    // aliases + variants: union
    const aliases = new Set([...(c.aliases || []), ...(d.aliases || [])]);
    c.aliases = [...aliases];
    c.variants = [...(c.variants || []), ...(d.variants || [])];
    // keep the higher tier (main < recurring < guest)
    const rank: Record<string, number> = { main: 0, recurring: 1, guest: 2 };
    if ((rank[d.tier] ?? 3) < (rank[c.tier] ?? 3)) c.tier = d.tier;
    c.incarnations = Math.max(c.incarnations || 0, d.incarnations || 0);

    merged.splice(di, 1);
    mergedCount++;
    console.log(`MERGED: ${dupe} → ${canonical} (shows now: ${(c.appearances || []).map((a: any) => a.show).join(',')})`);
  }

  // verify slug stability: the only removed slugs must be the 5 dupe slugs
  const after = assignSlugs(merged);
  const removedSlugs = [...before.values()].filter(s => ![...after.values()].includes(s));
  const expected = MERGES.map(m => slugify(m.dupe));
  console.log('removed slugs:', removedSlugs.join(', '));
  if (mergedCount !== MERGES.length || removedSlugs.length !== MERGES.length) {
    throw new Error(`unexpected merge outcome (merged ${mergedCount}/${MERGES.length}, removed slugs ${removedSlugs.length})`);
  }
  // no slug may have SHIFTED (same slug must map to the same canonicalName)
  const nameBySlugBefore = new Map<string, string>();
  merged.concat([null as any]).forEach(() => { /* noop — build from original below */ });
  const origMerged: any[] = JSON.parse(await readFile(MERGED_FILE, 'utf-8'));
  const origSlugs = assignSlugs(origMerged);
  origMerged.forEach((c, i) => nameBySlugBefore.set(origSlugs.get(i)!, c.canonicalName));
  const newSlugs = assignSlugs(merged);
  let shifts = 0;
  merged.forEach((c, i) => {
    const s = newSlugs.get(i)!;
    if (nameBySlugBefore.get(s) !== c.canonicalName) { shifts++; console.log('SHIFTED:', s, nameBySlugBefore.get(s), '→', c.canonicalName); }
  });
  if (shifts > 0) throw new Error(`${shifts} slugs shifted — aborting before write`);

  // backup + write
  await writeFile(MERGED_FILE + '.bak-dupes', JSON.stringify(origMerged));
  await writeFile(MERGED_FILE, JSON.stringify(merged));

  // clean orphaned artifacts for the removed dupe slugs
  for (const s of removedSlugs) {
    const img = path.join(ROOT, 'public', 'characters', `${s}.jpg`);
    if (existsSync(img)) { await rm(img); console.log('removed orphan image:', s + '.jpg'); }
  }
  if (existsSync(IMAGES_MANIFEST)) {
    const manifest = JSON.parse(await readFile(IMAGES_MANIFEST, 'utf-8'));
    let removed = 0;
    for (const s of removedSlugs) { if (manifest[s]) { delete manifest[s]; removed++; } }
    if (removed) { await writeFile(IMAGES_MANIFEST, JSON.stringify(manifest)); console.log('removed manifest entries:', removed); }
  }
  console.log(`DONE: ${merged.length} entries remain (${mergedCount} dupes merged)`);
}

main().catch(e => { console.error('FATAL', e?.message || e); process.exit(1); });
