/**
 * grid-png2jpg.ts — convert the captured grid sweep PNGs to the JPEGs the
 * judge consumes (scraper/audit/grid/jpg/g-XXX.jpg). Quality 82 keeps a
 * 1600x2000 sweep around ~400KB — small enough to base64 into a vision call.
 */
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import path from 'path';
import sharp from 'sharp';

const GDIR = path.join(process.cwd(), 'scraper', 'audit', 'grid');
const JDIR = path.join(GDIR, 'jpg');
mkdirSync(JDIR, { recursive: true });

const pngs = readdirSync(GDIR).filter(f => /^g-\d+\.png$/.test(f)).sort();
if (!pngs.length) { console.error('no g-*.png found in', GDIR); process.exit(1); }

(async () => {
  for (const f of pngs) {
    const out = path.join(JDIR, f.replace(/\.png$/, '.jpg'));
    const buf = await sharp(path.join(GDIR, f)).jpeg({ quality: 82 }).toBuffer();
    writeFileSync(out, buf);
  }
  console.log(`converted ${pngs.length} pngs -> jpg (${pngs[0]}..${pngs[pngs.length - 1]})`);
})();
