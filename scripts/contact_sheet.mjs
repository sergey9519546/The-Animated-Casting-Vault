/**
 * Build labeled contact sheets from public/characters/*.jpg for visual audit.
 * Usage: bun scripts/contact_sheet.mjs [outdir]
 * Output: {outdir}/sheet-1.png ... (6 cols x 5 rows = 30 thumbs per sheet)
 */
import sharp from 'sharp';
import { readdirSync, mkdirSync } from 'fs';
import path from 'path';

const ROOT = '/home/z/my-project';
const IMG_DIR = path.join(ROOT, 'public/characters');
const OUT = path.join(ROOT, process.argv[2] || 'download/sheets');
mkdirSync(OUT, { recursive: true });

const COLS = 6, ROWS = 5, TW = 200, TH = 200, LABEL = 26;
const files = readdirSync(IMG_DIR).filter(f => f.endsWith('.jpg')).sort();
console.log(`${files.length} images -> ${Math.ceil(files.length / (COLS * ROWS))} sheets`);

for (let s = 0; s * COLS * ROWS < files.length; s++) {
  const batch = files.slice(s * COLS * ROWS, (s + 1) * COLS * ROWS);
  const comps = [];
  for (let i = 0; i < batch.length; i++) {
    const col = i % COLS, row = Math.floor(i / COLS);
    const x = col * TW, y = row * (TH + LABEL);
    const slug = batch[i].replace(/\.jpg$/, '');
    const img = await sharp(path.join(IMG_DIR, batch[i]))
      .resize(TW, TH, { fit: 'cover' }).jpeg().toBuffer();
    comps.push({ input: img, left: x, top: y });
    const label = Buffer.from(
      `<svg width="${TW}" height="${LABEL}"><rect width="100%" height="100%" fill="#111"/><text x="4" y="17" font-size="11" font-family="sans-serif" fill="#fff">${(s * 300) + i + 1}. ${slug.substring(0, 30)}</text></svg>`
    );
    comps.push({ input: label, left: x, top: y + TH });
  }
  const W = COLS * TW, H = Math.ceil(batch.length / COLS) * (TH + LABEL);
  await sharp({ create: { width: W, height: H, channels: 3, background: '#333' } })
    .composite(comps).png().toFile(path.join(OUT, `sheet-${s + 1}.png`));
  console.log(`sheet-${s + 1}.png: ${batch.length} images (#${s * 300 + 1}–#${s * 300 + batch.length})`);
}
