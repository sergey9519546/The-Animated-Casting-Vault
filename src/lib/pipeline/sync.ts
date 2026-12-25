/**
 * Sync worker — characters-merged.json + images manifest + backstories
 * → Prisma SQLite + in-memory API cache refresh.
 *
 * Artifacts merged in:
 *  - images.json          → hasImage/imagePath (local files in public/characters)
 *  - backstories.json     → backstory/proDescription/powers/alignment/… (+curated override)
 *  - btva-match.json      → btvaImage (BTVA portrait hotlink fallback; scraper/btva-match.ts)
 *  - gallery.json         → gallery[] extra multi-show portraits (scraper/gallery-download.ts)
 *  - tropes.json          → tropes[] + tropeSource (TVTropes; scraper/tropes.ts)
 */
import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import path from 'path';
import { db } from '@/lib/db';
import { getJob, jobLog } from './state';
import { invalidateCharacterCache } from '@/lib/character-cache';
import { invalidateEpisodeCache } from '@/lib/matcher';
import { invalidateStoriesCache } from '@/lib/stories-cache';
import { invalidateTropeCache } from '@/lib/trope-cache';
import { invalidateConstellationGraph } from '@/lib/constellation';
import { invalidatePartnerIndex } from '@/lib/partners';
import { invalidateBrainCache } from '@/lib/brain';

const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, 'scraper', 'data');
const MERGED_FILE = path.join(DATA_DIR, 'characters-merged.json');
const IMAGES_FILE = path.join(DATA_DIR, 'images.json');
const BACKSTORIES_FILE = path.join(DATA_DIR, 'backstories.json');
const CURATED_FILE = path.join(DATA_DIR, 'curated-profiles.json');
const BTVA_MATCH_FILE = path.join(DATA_DIR, 'btva-match.json');
const GALLERY_FILE = path.join(DATA_DIR, 'gallery.json');
const TROPES_FILE = path.join(DATA_DIR, 'tropes.json');
const WIKI_IMAGES_FILE = path.join(DATA_DIR, 'wiki-images.json');
const WIKI_DATA_FILE = path.join(DATA_DIR, 'wiki-data.json');

export async function startSync(): Promise<{ started: boolean; message: string; error?: string }> {
  const job = getJob('sync');
  job.running = true;
  job.startedAt = new Date().toISOString();
  try {
    const result = await runSync(job);
    job.lastMessage = `synced ${result.characters} characters (${result.withImages} with images, ${result.withBackstories} with backstories, ${result.withTropes} with tropes, ${result.withBtvaImage} with BTVA portraits, ${result.withWikiData} with wiki data)`;
    jobLog(job, job.lastMessage, { total: result.characters, ok: result.characters });
    return { started: true, message: job.lastMessage };
  } catch (e: any) {
    jobLog(job, `SYNC FAILED: ${e?.message || e}`);
    return { started: false, message: `sync failed: ${e?.message || e}`, error: e?.message };
  } finally {
    job.running = false;
    job.finishedAt = new Date().toISOString();
  }
}

async function runSync(job: ReturnType<typeof getJob>) {
  const merged: any[] = JSON.parse(await readFile(MERGED_FILE, 'utf-8'));
  let images: Record<string, any> = {};
  if (existsSync(IMAGES_FILE)) images = JSON.parse(await readFile(IMAGES_FILE, 'utf-8'));
  let backstories: Record<string, any> = {};
  if (existsSync(BACKSTORIES_FILE)) backstories = JSON.parse(await readFile(BACKSTORIES_FILE, 'utf-8'));
  let curated: Record<string, any> = {};
  if (existsSync(CURATED_FILE)) curated = JSON.parse(await readFile(CURATED_FILE, 'utf-8'));
  let btvaMatch: Record<string, any> = {};
  if (existsSync(BTVA_MATCH_FILE)) btvaMatch = JSON.parse(await readFile(BTVA_MATCH_FILE, 'utf-8'));
  let galleryData: Record<string, any[]> = {};
  if (existsSync(GALLERY_FILE)) galleryData = JSON.parse(await readFile(GALLERY_FILE, 'utf-8'));
  let tropes: Record<string, any> = {};
  if (existsSync(TROPES_FILE)) tropes = JSON.parse(await readFile(TROPES_FILE, 'utf-8'));
  // wiki-images.json (scraper/wiki-images.cjs): slug → { images: [{src, srcUrl, source}] }
  let wikiImages: Record<string, any> = {};
  if (existsSync(WIKI_IMAGES_FILE)) wikiImages = JSON.parse(await readFile(WIKI_IMAGES_FILE, 'utf-8'));
  // wiki-data.json (scraper/wiki-to-manifest.ts): slug → { sources: [{source, site, title, url, bio, primaryImage, images, categories}], appearances: [{ep, roles}] }
  let wikiData: Record<string, any> = {};
  if (existsSync(WIKI_DATA_FILE)) wikiData = JSON.parse(await readFile(WIKI_DATA_FILE, 'utf-8'));

  // legacy slug fallbacks: entries merged by scraper/fix-merged.ts keep the primary slug;
  // a running worker may still write artifacts under the removed secondary slug.
  const SLUG_FALLBACKS: Record<string, string> = {
    'luminus-2': 'luminus',
    'red-hood-2': 'red-hood',
    'spider-man-peter-parker-2': 'spider-man-peter-parker',
  };
  const lookupArtifact = (map: Record<string, any>, slug: string) => map[slug] ?? map[SLUG_FALLBACKS[slug] ?? ''];

  // curated profiles override LLM output at sync time (audit v3 → D8:
  // legacy-slug curated entries must map through SLUG_FALLBACKS too, or they
  // silently never attach — the 50th profile was shipping as 49 for this reason)
  let curatedApplied = 0;
  for (const [rawSlug, p] of Object.entries(curated)) {
    if (p && p.backstory) {
      backstories[SLUG_FALLBACKS[rawSlug] ?? rawSlug] = { ...p, curated: true };
      curatedApplied++;
    }
  }

  // tropes: slug → { name, source, tropes[] } (scraper/tropes.ts)
  const tropeLookup = (slug: string): { tropes: string[]; source: string | null } => {
    const t = tropes[SLUG_FALLBACKS[slug] ?? slug];
    return {
      tropes: Array.isArray(t?.tropes) ? t.tropes.slice(0, 24) : [],
      source: typeof t?.source === 'string' ? t.source : null,
    };
  };

  // stable slugs (same algorithm as images worker)
  const slugCount = new Map<string, number>();
  const slugify = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';

  const rows: any[] = [];
  for (const c of merged) {
    const name = (c.canonicalName || '').split(' / ')[0].trim();
    if (!name) continue;
    const base = slugify(c.canonicalName);
    const n = slugCount.get(base) || 0;
    slugCount.set(base, n + 1);
    const slug = n === 0 ? base : `${base}-${n + 1}`;

    const SHOW_ORDER: Record<string, number> = {
      btas: 1, stas: 2, spiderman: 3, tnba: 4, beyond: 5, jl: 6, batman2004: 7, jlu: 8,
    };
    const shows = (c.appearances || [])
      .map((a: any) => ({
        show: a.show, showName: a.showName, section: a.section,
        vas: (a.vas || []).slice(0, 6), otherVaCount: a.otherVaCount || 0,
      }))
      .sort((a: any, b: any) => (SHOW_ORDER[a.show] ?? 99) - (SHOW_ORDER[b.show] ?? 99));
    const voiceActors = [...new Set((c.appearances || []).flatMap((a: any) => a.vas || []))];
    const img = lookupArtifact(images, slug);
    const hasImage = !!(img?.url && img.url !== '' && !img.url.startsWith('recovered') && !img.url.startsWith('skip')) || existsSync(path.join(ROOT, 'public', 'characters', `${slug}.jpg`));
    const imagePath = hasImage ? `/characters/${slug}.jpg` : null;
    const bs = lookupArtifact(backstories, slug);
    const btva = btvaMatch[slug];
    const btvaGal = (galleryData[SLUG_FALLBACKS[slug] ?? slug] || []).slice(0, 6).map((g: any) => ({
      src: g.src, show: g.show, showName: g.showName,
    }));
    // wiki-sourced extra art (Bing Images; server-fetched, quota-free) —
    // dedupe against BTVA entries and local files that may already exist
    const wiki = lookupArtifact(wikiImages, slug);
    const seenSrc = new Set(btvaGal.map((g: any) => g.src));
    const wikiGal = ((wiki?.images || []) as any[])
      .filter((w) => w?.src && !seenSrc.has(w.src))
      .slice(0, 5)
      .map((w: any) => ({ src: w.src, show: 'wiki', showName: 'Wiki art', source: 'wiki' }));
    const gal = [...btvaGal, ...wikiGal].slice(0, 9);
    const tr = tropeLookup(slug);
    // fandom wiki enrichment (scraper/wiki-to-manifest.ts): sources + per-episode
    // appearances from wiki cast tables. wikiUrl = primary source page.
    const wd = wikiData[SLUG_FALLBACKS[slug] ?? slug] ?? wikiData[slug];
    const wdSources = Array.isArray(wd?.sources) ? wd.sources : [];
    const wikiUrl = wdSources[0]?.url || null;
    const wikiDataJson = wdSources.length ? JSON.stringify({ sources: wdSources, appearances: Array.isArray(wd?.appearances) ? wd.appearances : [] }) : null;

    const searchText = [
      c.canonicalName, ...(c.aliases || []),
      ...shows.map((s: any) => s.showName),
      ...voiceActors,
      bs?.roleType || '', bs?.personality || '',
      ...(bs?.powers || []),
      ...tr.tropes,
    ].join(' ').toLowerCase();

    rows.push({
      slug,
      name: c.canonicalName || name,
      aliases: JSON.stringify(c.aliases || []),
      franchise: c.franchise === 'Marvel' ? 'Marvel' : 'DC',
      tier: ['main', 'recurring', 'guest'].includes(c.tier) ? c.tier : 'guest',
      alignment: bs?.alignment || 'unknown',
      roleType: bs?.roleType || null,
      personality: bs?.personality || null,
      powers: JSON.stringify(bs?.powers || []),
      backstory: bs?.backstory || null,
      proDescription: bs?.proDescription || null,
      storyHooks: JSON.stringify(bs?.storyHooks || []),
      btvaImage: btva?.thumbUrl || null,
      gallery: JSON.stringify(gal),
      tropes: JSON.stringify(tr.tropes),
      tropeSource: tr.source,
      wikiUrl,
      wikiData: wikiDataJson,
      shows: JSON.stringify(shows),
      variants: JSON.stringify(c.variants || []),
      voiceActors: JSON.stringify(voiceActors),
      incarnations: c.incarnations || 0,
      imagePath,
      hasImage,
      showCount: shows.length,
      searchText,
      curated: bs?.curated === true,
    });
  }

  // rollback-audit fix: the delete+create swap must carry the DB-only columns
  // across, or any sync — including the 60s autosync watcher — wipes them.
  // narrative = story-engine framework library; roleClass/voiceCast/
  // relationships/fanScore/fanData are written by research jobs (fandom,
  // BTVA credits, constellation) that never touch the source JSON artifacts,
  // so the swap must re-attach them from the live table. Preserve them all.
  const existingRows = await db.character.findMany({
    select: { slug: true, narrative: true, roleClass: true, voiceCast: true, relationships: true, fanScore: true, fanData: true },
  });
  const carryBySlug = new Map<string, {
    narrative: string | null; roleClass: string; voiceCast: string | null;
    relationships: string | null; fanScore: number; fanData: string | null;
  }>();
  for (const r of existingRows) {
    if (r.narrative?.trim() || (r.voiceCast && r.voiceCast !== '[]') || (r.relationships && r.relationships !== '[]') || r.fanScore > 0 || (r.fanData && r.fanData !== '{}') || (r.roleClass && r.roleClass !== 'named')) {
      carryBySlug.set(r.slug, {
        narrative: r.narrative, roleClass: r.roleClass, voiceCast: r.voiceCast,
        relationships: r.relationships, fanScore: r.fanScore, fanData: r.fanData,
      });
    }
  }
  for (const row of rows) {
    const old = carryBySlug.get(row.slug);
    row.narrative = old?.narrative ?? null;
    row.roleClass = old?.roleClass ?? 'named';
    row.voiceCast = old?.voiceCast ?? null;
    row.relationships = old?.relationships ?? null;
    row.fanScore = old?.fanScore ?? 0;
    row.fanData = old?.fanData ?? null;
  }

  // transactional swap (audit v3 → D1): readers see either the old table or
  // the new one — never a half-empty DB if the process dies mid-write.
  await db.$transaction(
    async (tx) => {
      await tx.character.deleteMany();
      const CHUNK = 200;
      for (let i = 0; i < rows.length; i += CHUNK) {
        await tx.character.createMany({ data: rows.slice(i, i + CHUNK) });
      }
    },
    { timeout: 60_000 }
  );
  jobLog(job, `synced ${rows.length} rows in a single transaction`, { processed: rows.length, total: rows.length });

  // swap committed — every server-side cache is a projection of the DB, so
  // every one of them must drop its pre-sync rows now (not at TTL expiry):
  // character grid, episode/film corpus, stories generation, trope
  // dictionary, constellation graph and the scene-partner index
  invalidateCharacterCache();
  invalidateEpisodeCache();
  invalidateStoriesCache();
  invalidateTropeCache();
  invalidateConstellationGraph();
  invalidatePartnerIndex();
  invalidateBrainCache();
  return {
    characters: rows.length,
    withImages: rows.filter(r => r.hasImage).length,
    withBackstories: rows.filter(r => r.backstory).length,
    withTropes: rows.filter(r => r.tropes !== '[]').length,
    withBtvaImage: rows.filter(r => r.btvaImage).length,
    withWikiData: rows.filter(r => r.wikiData).length,
    withGalleries: rows.filter(r => r.gallery !== '[]').length,
    looks: rows.reduce((a, r) => a + JSON.parse(r.gallery || '[]').length, 0),
    curatedApplied,
  };
}
