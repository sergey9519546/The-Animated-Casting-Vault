/**
 * wiki-char-images.ts — download primaryImages for wiki-sourced characters.
 *
 * Targets: DB rows with wikiData JSON but no local portrait file. The image
 * comes from wikiData.sources[0].primaryImage (fandom static.wikia CDN —
 * blackholed from the sandbox, so bytes are fetched INSIDE the Browserless
 * browser via downloadImagesB64).
 *
 * Resumable: progress in scraper/data/wiki-char-images-progress.json.
 * Run: bun scraper/wiki-char-images.ts
 * Done marker for proc-jobs: '[wiki-char-images] COMPLETE'
 */
import { existsSync, readFileSync, writeFileSync, renameSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { PrismaClient } from '@prisma/client';
import { downloadImagesB64 } from './lib/browserless';

const ROOT = '/home/z/my-project';
const PORTRAIT_DIR = path.join(ROOT, 'public', 'characters');
const PROG = path.join(ROOT, 'scraper', 'data', 'wiki-char-images-progress.json');
const MIN_W = 220;
const MIN_H = 220;
const BATCH = 8;

const prisma = new PrismaClient();
const log = (m: string) => console.log(`[wiki-char-images ${new Date().toISOString().slice(11, 19)}] ${m}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function loadProg(): Record<string, number> {
  try { return JSON.parse(readFileSync(PROG, 'utf-8')); } catch { return {}; }
}
function saveProg(p: Record<string, number>) {
  const tmp = PROG + '.tmp';
  writeFileSync(tmp, JSON.stringify(p));
  renameSync(tmp, PROG);
}

async function normalize(buf: Buffer): Promise<Buffer | null> {
  try {
    const meta = await sharp(buf).metadata();
    if (!meta.width || !meta.height || meta.width < MIN_W || meta.height < MIN_H) return null;
    return await sharp(buf)
      .rotate()
      .resize({ width: 800, height: 800, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch { return null; }
}

async function main() {
  mkdir(PORTRAIT_DIR, { recursive: true });
  const prog = loadProg();

  const rows = await prisma.character.findMany({
    where: { wikiData: { not: null } },
    select: { slug: true, wikiData: true },
  });
  const targets: { slug: string; url: string }[] = [];
  for (const r of rows) {
    if (existsSync(path.join(PORTRAIT_DIR, `${r.slug}.jpg`))) continue;
    if (prog[r.slug]) continue;
    try {
      const wd = JSON.parse(r.wikiData!);
      const src = Array.isArray(wd.sources) ? wd.sources[0] : null;
      const url = src?.primaryImage;
      if (url && /^https?:\/\//.test(url)) targets.push({ slug: r.slug, url });
    } catch { /* bad json — skip */ }
  }
  log(`targets: ${targets.length} (of ${rows.length} wiki rows)`);
  if (targets.length === 0) {
    log('[wiki-char-images] COMPLETE');
    await prisma.$disconnect();
    return;
  }

  let saved = 0, failed = 0, done = 0;
  for (let i = 0; i < targets.length; i += BATCH) {
    const chunk = targets.slice(i, i + BATCH);
    let b64s: (string | null)[] = [];
    try {
      b64s = await downloadImagesB64(chunk.map((t) => t.url), 2);
    } catch (e: any) {
      log(`batch download failed: ${String(e?.message).slice(0, 100)}`);
      await sleep(30000);
      continue;
    }
    for (let j = 0; j < chunk.length; j++) {
      const { slug } = chunk[j];
      const b64 = b64s[j];
      if (!b64) { prog[slug] = 0; continue; } // 0 = tried-and-failed, skip on resume
      const jpg = await normalize(Buffer.from(b64, 'base64'));
      if (!jpg) { prog[slug] = 0; continue; }
      await writeFile(path.join(PORTRAIT_DIR, `${slug}.jpg`), jpg);
      prog[slug] = 1;
      saved++;
    }
    done += chunk.length;
    if (done % 40 === 0 || i + BATCH >= targets.length) {
      saveProg(prog);
      log(`progress ${done}/${targets.length} saved=${saved} failed=${failed}`);
    }
  }
  saveProg(prog);
  log(`saved=${saved} failed=${targets.length - saved}`);
  log('[wiki-char-images] COMPLETE');
  await prisma.$disconnect();
}

main().catch((e) => { console.error('[wiki-char-images] FATAL', e?.message || e); process.exit(1); });
