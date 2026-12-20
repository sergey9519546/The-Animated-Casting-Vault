/**
 * bl-download-exact.ts — re-download gap portraits with VERIFIED exact URLs.
 *
 * The earlier bl-download-six.ts run misaligned the batch (mayor-stevenson
 * got a werewolf panel, warren-griffith got Medusa_003). This script uses
 * hard-coded URL→slug pairs verified individually via prop=pageimages, and
 * keeps strict index mapping. Mayor Stevenson has NO dc.fandom page — his
 * wrong file is deleted here (left portrait-less rather than fake).
 */
import { unlinkSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { downloadImagesB64 } from './lib/browserless';

const ROOT = process.cwd();
const PORTRAIT_DIR = path.join(ROOT, 'public', 'characters');
const MIN_W = 220;
const MIN_H = 220;

// verified via /tmp/bl-verify.ts (pageimages, one title at a time)
const PAIRS: { slug: string; url: string }[] = [
  {
    slug: 'dr-myrra-rhodes',
    url: 'https://static.wikia.nocookie.net/marvel_dc/images/3/31/Myrra_Rhodes_%28Creature_Commandos_Shorts%29.JPG/revision/latest?cb=20141119012553',
  },
  {
    slug: 'warren-griffith',
    url: 'https://static.wikia.nocookie.net/marvel_dc/images/8/84/Warren_Griffith_%28Creature_Commandos_Shorts%29.JPG/revision/latest?cb=20141118233201',
  },
  {
    slug: 'laethwen',
    url: 'https://static.wikia.nocookie.net/marvel_dc/images/f/fa/Laethwen_001.jpg/revision/latest?cb=20120824110249',
  },
  {
    slug: 'chas-chandler',
    url: 'https://static.wikia.nocookie.net/marvel_dc/images/5/53/Charles_Chandler_Prime_Earth_0001.JPG/revision/latest?cb=20170826191524',
  },
];

// wrong image saved by the auto-pick run — Mayor Stevenson has no wiki page
try { unlinkSync(path.join(PORTRAIT_DIR, 'mayor-stevenson.jpg')); console.log('removed wrong mayor-stevenson.jpg'); } catch {}

async function normalize(buf: Buffer): Promise<Buffer | null> {
  try {
    const meta = await sharp(buf).metadata();
    if (!meta.width || !meta.height || meta.width < MIN_W || meta.height < MIN_H) return null;
    return await sharp(buf)
      .rotate()
      .resize({ width: 800, height: 800, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch {
    return null;
  }
}

async function main() {
  mkdir(PORTRAIT_DIR, { recursive: true });
  const b64s = await downloadImagesB64(PAIRS.map((p) => p.url));
  let saved = 0;
  for (let i = 0; i < PAIRS.length; i++) {
    const { slug } = PAIRS[i];
    const b64 = b64s[i];
    if (!b64) { console.log(`[bl-exact] download null: ${slug}`); continue; }
    const jpg = await normalize(Buffer.from(b64, 'base64'));
    if (!jpg) { console.log(`[bl-exact] unusable: ${slug}`); continue; }
    await writeFile(path.join(PORTRAIT_DIR, `${slug}.jpg`), jpg);
    saved++;
    console.log(`[bl-exact] saved ${slug}.jpg (${Math.round(jpg.length / 1024)}KB)`);
  }
  console.log(`[bl-exact] DONE saved=${saved}/${PAIRS.length}`);
}

main().catch((e) => {
  console.error('[bl-exact] FATAL', e?.message || e);
  process.exit(1);
});
