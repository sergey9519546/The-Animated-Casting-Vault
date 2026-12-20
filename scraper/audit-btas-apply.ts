/**
 * audit-btas-apply.ts — Phase 1 verification (read-only, no network).
 *
 * Checks that the applied BTAS wiki integration is consistent across the
 * three layers it must live in for sync-survival:
 *   DB rows  ⇔  characters-merged.json (manifest)  ⇔  wiki-data.json artifact
 * plus spot-checks on match quality and created-row sanity.
 */
import { readFileSync } from 'fs';
import { PrismaClient } from '@prisma/client';

const db = new PrismaClient({ datasources: { db: { url: 'file:/home/z/my-project/db/custom.db' } } });

const slugCount = new Map<string, number>();
const slugify = (n: string) =>
  n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';
const slugOf = (name: string): string => {
  const b = slugify(name);
  const n = slugCount.get(b) || 0;
  slugCount.set(b, n + 1);
  return n === 0 ? b : `${b}-${n + 1}`;
};

async function main() {
  const merged = JSON.parse(readFileSync('scraper/data/characters-merged.json', 'utf-8'));
  const wdArt: Record<string, any> = JSON.parse(readFileSync('scraper/data/wiki-data.json', 'utf-8'));
  const bsArt: Record<string, any> = JSON.parse(readFileSync('scraper/data/backstories.json', 'utf-8'));
  const rep = JSON.parse(readFileSync('scraper/data/btas-wiki-integration.json', 'utf-8'));

  const manifestSlugs = merged.map((c: any) => slugOf(c.canonicalName || ''));
  const manifestSet = new Set(manifestSlugs);
  console.log(`manifest entries=${merged.length} unique slugs=${manifestSet.size}`);

  const rows = await db.character.findMany({
    select: { slug: true, name: true, aliases: true, shows: true, alignment: true, tier: true, voiceActors: true, wikiUrl: true, wikiData: true, backstory: true },
  });
  const dbSlugs = new Set(rows.map((r) => r.slug));
  const dbNotInManifest = rows.filter((r) => !manifestSet.has(r.slug)).map((r) => r.slug);
  const manifestNotInDb = manifestSlugs.filter((s) => !dbSlugs.has(s));
  console.log(`DB rows=${rows.length} | DB-not-in-manifest=${dbNotInManifest.length} [${dbNotInManifest.slice(0, 10).join(',')}] | manifest-not-in-DB=${manifestNotInDb.length} [${manifestNotInDb.slice(0, 10).join(',')}]`);

  // artifact coverage for DB wiki rows
  let wdMissing: string[] = [], urlMismatch: string[] = [], badJson: string[] = [];
  let hasBio = 0, hasImg = 0, hasCats = 0;
  for (const r of rows) {
    if (!r.wikiData) continue;
    const art = wdArt[r.slug];
    if (!art) { wdMissing.push(r.slug); continue; }
    let j: any;
    try { j = JSON.parse(r.wikiData); } catch { badJson.push(r.slug); continue; }
    const a0 = art?.sources?.[0]?.url;
    const j0 = j?.sources?.[0]?.url;
    if (a0 && j0 && a0 !== j0) urlMismatch.push(r.slug);
    const s0 = j?.sources?.[0] ?? art?.sources?.[0];
    if (s0?.bio && s0.bio.length > 100) hasBio++;
    if (s0?.primaryImage) hasImg++;
    if (Array.isArray(s0?.categories) && s0.categories.length) hasCats++;
  }
  console.log(`DB wiki rows checked=${rows.filter((r) => r.wikiData).length} | artifact-missing=${wdMissing.length} [${wdMissing.slice(0, 8).join(',')}] | urlMismatch=${urlMismatch.length} | badJson=${badJson.length}`);
  console.log(`wikiData quality: bio>100c=${hasBio} primaryImage=${hasImg} categories=${hasCats}`);

  // ── spot-check token-coverage matches (riskiest class) ──
  const tc = rep.matched.filter((m: any) => m.reason === 'token-coverage');
  console.log(`\ntoken-coverage matches: ${tc.length}. Spot-checking up to 10 against DB rows:`);
  for (const m of tc.slice(0, 10)) {
    const row = rows.find((r) => r.slug === m.slug);
    if (!row) { console.log(`  ✗ ${m.title} → ${m.slug}: SLUG NOT FOUND`); continue; }
    let aliases: string[] = [];
    try { aliases = JSON.parse(row.aliases || '[]'); } catch { /* */ }
    console.log(`  · wiki "${m.title}" → slug ${m.slug} | DB name="${row.name}" aliases=${JSON.stringify(aliases.slice(0, 4))}`);
  }

  // ── spot-check created rows ──
  console.log(`\ncreated rows sanity (10 samples):`);
  let createdOk = 0, createdNoBio = 0, createdNoArt = 0;
  const createdSlugs: string[] = rep.created.map((c: any) => c.slug);
  for (const s of createdSlugs) {
    const row = rows.find((r) => r.slug === s);
    if (!row) continue;
    const art = wdArt[s];
    const bio = art?.sources?.[0]?.bio || '';
    if (bio.length > 150) createdOk++; else createdNoBio++;
    if (!art) createdNoArt++;
  }
  console.log(`  created=${createdSlugs.length} foundInDb=${createdSlugs.filter((s) => dbSlugs.has(s)).length} bio>150c=${createdOk} thinBio=${createdNoBio} noArtifact=${createdNoArt}`);
  for (const s of createdSlugs.slice(0, 5)) {
    const row = rows.find((r) => r.slug === s);
    if (!row) { console.log(`  ✗ ${s} NOT IN DB`); continue; }
    const art = wdArt[s];
    const bio = (art?.sources?.[0]?.bio || '').slice(0, 90).replace(/\n/g, ' ');
    let shows: any[] = [];
    try { shows = JSON.parse(row.shows || '[]').map((x: any) => x.show); } catch { /* */ }
    let vas: any[] = [];
    try { vas = JSON.parse(row.voiceActors || '[]'); } catch { /* */ }
    console.log(`  · ${s} | align=${row.alignment} tier=${row.tier} shows=${JSON.stringify(shows)} vas=${vas.length} bs=${row.backstory ? 'yes' : 'no'}`);
    console.log(`      bio: ${bio}…`);
  }

  // ── ambiguous check: none of them should be matched or created ──
  const ambTitles: string[] = rep.ambiguous.map((a: any) => a.title);
  const ambLeak = [...rep.matched.map((m: any) => m.title), ...rep.created.map((c: any) => c.title)].filter((t) => ambTitles.includes(t));
  console.log(`\nambiguous=${ambTitles.length} leaked-into-matched/created=${ambLeak.length} sample=[${ambTitles.slice(0, 8).join(' | ')}]`);

  // ── VA discipline: created rows must have empty vas / voiceActors ──
  let createdWithVas = 0;
  for (const s of createdSlugs) {
    const row = rows.find((r) => r.slug === s);
    if (!row) continue;
    let showsArr: any[] = [];
    try { showsArr = JSON.parse(row.shows || '[]'); } catch { /* */ }
    if (showsArr.some((x: any) => Array.isArray(x.vas) && x.vas.length)) createdWithVas++;
    let v: any[] = [];
    try { v = JSON.parse(row.voiceActors || '[]'); } catch { /* */ }
    if (v.length) createdWithVas++;
  }
  console.log(`created rows carrying VA data: ${createdWithVas} (must be 0)`);

  await db.$disconnect();
}
main().catch((e) => { console.error('FATAL', e); process.exit(1); });
