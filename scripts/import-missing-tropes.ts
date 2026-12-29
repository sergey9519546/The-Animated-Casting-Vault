/**
 * Trope dictionary gap-fill — imports character-carried trope titles that the
 * dictionary has no entry for. Every imported row gets:
 *   - key  = normalized title (lowercase alphanumerics — codex key convention)
 *   - title = camelCase/wikiWord split into readable Title Case
 *   - usage = blended carrier + episode count (the dictionary's usage column
 *             is the blended total the codex sorts by)
 *   - url  = the TVTropes source page (attribution only, never navigation)
 *   - hasDesc = false (a pipeline write-up can upgrade it later)
 *
 * After the import, every trope chip on every character opens a real codex
 * entry with carriers + companions instead of dead-ending to a link-out.
 */
import { PrismaClient } from '@prisma/client';
const db = new PrismaClient();

const normKey = (s: string) =>
  s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** wikiWord/camelCase -> readable display title.
 *  "TenMinuteRetirement" -> "Ten Minute Retirement"
 *  "JekyllAndHyde"        -> "Jekyll and Hyde"   (And/Of/The lowercased) */
function humanize(raw: string): string {
  const spaced = raw
    .replace(/[-_]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim();
  const titled = spaced.replace(/\b\w/g, c => c.toUpperCase());
  return titled
    .replace(/\bAnd\b/g, 'and')
    .replace(/\bOf\b/g, 'of')
    .replace(/\bThe\b/g, 'the')
    .replace(/^(\w)/, c => c.toUpperCase());
}

async function main() {
  const dict = await db.trope.findMany({ select: { key: true, title: true } });
  const dictKeys = new Set(dict.map(d => d.key));
  const dictNormTitles = new Set(dict.map(d => normKey(d.title)));

  const chars = await db.character.findMany({ select: { tropes: true } });
  const charCount = new Map<string, { raw: string; n: number }>();
  for (const c of chars) {
    let arr: string[] = [];
    try { arr = JSON.parse(c.tropes || '[]'); } catch {}
    const seen = new Set<string>();
    for (const t of arr) {
      if (!t || seen.has(t)) continue;
      seen.add(t);
      const rec = charCount.get(t) || { raw: t, n: 0 };
      rec.n += 1;
      charCount.set(t, rec);
    }
  }

  const eps = await db.episode.findMany({ select: { tropes: true } });
  const epCount = new Map<string, number>();
  for (const e of eps) {
    let arr: string[] = [];
    try { arr = JSON.parse(e.tropes || '[]'); } catch {}
    const seen = new Set<string>();
    for (const t of arr) {
      if (!t || seen.has(t)) continue;
      seen.add(t);
      epCount.set(t, (epCount.get(t) || 0) + 1);
    }
  }

  const allTitles = new Set<string>([...charCount.keys(), ...epCount.keys()]);
  // aggregate raw variants by normalized key first — "TheBigGuy" and
  // "The Big Guy" both normalize to "thebigguy" and are ONE trope
  const byKey = new Map<string, { raw: string; cN: number; eN: number }>();
  for (const [raw, rec] of charCount) {
    const k = normKey(raw);
    if (!k) continue;
    const agg = byKey.get(k) || { raw, cN: 0, eN: 0 };
    agg.cN += rec.n;
    if (raw.includes(' ') || agg.raw === raw) { /* keep spaced variant as display source */ }
    else if (!agg.raw.includes(' ') && raw.includes(' ')) agg.raw = raw;
    byKey.set(k, agg);
  }
  for (const [raw, n] of epCount) {
    const k = normKey(raw);
    if (!k) continue;
    const agg = byKey.get(k) || { raw, cN: 0, eN: 0 };
    agg.eN += n;
    if (!agg.raw.includes(' ') && raw.includes(' ')) agg.raw = raw;
    byKey.set(k, agg);
  }

  let imported = 0;
  for (const [nk, agg] of byKey) {
    if (dictKeys.has(nk) || dictNormTitles.has(nk)) continue;
    await db.trope.create({
      data: {
        key: nk,
        title: humanize(agg.raw),
        laconic: null,
        description: null,
        url: `https://tvtropes.org/pmwiki/pmwiki.php/Main/${agg.raw}`,
        usage: agg.cN + agg.eN,
        hasDesc: false,
        category: null,
        atlasData: null,
      },
    });
    imported++;
    if (imported <= 12) console.log('imported:', humanize(agg.raw), `(key ${nk}, usage ${agg.cN + agg.eN})`);
  }
  console.log(`total imported: ${imported}`);

  // recompute the blended usage for every dictionary trope so the codex's
  // "most used" sort reflects actual vault presence — the byKey aggregation
  // already merged every raw variant, so one map lookup per row does it
  const updated = await db.trope.findMany({ select: { key: true, usage: true } });
  let fixed = 0;
  for (const t of updated) {
    const agg = byKey.get(t.key);
    const blended = agg ? agg.cN + agg.eN : 0;
    if (agg && t.usage !== blended) {
      await db.trope.update({ where: { key: t.key }, data: { usage: blended } });
      fixed++;
    }
  }
  console.log(`usage recomputed for ${fixed} rows`);

  // final coverage check
  const dict2 = await db.trope.findMany({ select: { key: true, title: true } });
  const keys2 = new Set(dict2.map(d => d.key));
  const titles2 = new Set(dict2.map(d => normKey(d.title)));
  let missing = 0;
  for (const title of allTitles) {
    const nk = normKey(title);
    if (!keys2.has(nk) && !titles2.has(nk)) missing++;
  }
  console.log(`remaining uncovered titles: ${missing} (of ${allTitles.size})`);
}

main().then(() => db.$disconnect()).catch(e => { console.error(e); db.$disconnect(); process.exit(1); });
