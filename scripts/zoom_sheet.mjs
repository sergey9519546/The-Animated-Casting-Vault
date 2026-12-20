/**
 * Zoom sheets for flagged images: 3x3 grids at 400px for detailed visual audit.
 * Usage: bun scripts/zoom_sheet.mjs slug1 slug2 ...
 */
import sharp from 'sharp';
import { existsSync, mkdirSync } from 'fs';
import path from 'path';

const ROOT = '/home/z/my-project';
const IMG_DIR = path.join(ROOT, 'public/characters');
const OUT = path.join(ROOT, 'download/sheets');
mkdirSync(OUT, { recursive: true });

const slugs = process.argv.slice(2).filter(s => existsSync(path.join(IMG_DIR, `${s}.jpg`)));
const COLS = 3, ROWS = 3, TW = 400, TH = 400, LABEL = 30;

for (let s = 0; s * COLS * ROWS < slugs.length; s++) {
  const batch = slugs.slice(s * COLS * ROWS, (s + 1) * COLS * ROWS);
  const comps = [];
  for (let i = 0; i < batch.length; i++) {
    const col = i % COLS, row = Math.floor(i / COLS);
    const x = col * TW, y = row * (TH + LABEL);
    const img = await sharp(path.join(IMG_DIR, `${batch[i]}.jpg`))
      .resize(TW, TH, { fit: 'contain', background: '#222' }).jpeg().toBuffer();
    comps.push({ input: img, left: x, top: y });
    const label = Buffer.from(
      `<svg width="${TW}" height="${LABEL}"><rect width="100%" height="100%" fill="#111"/><text x="6" y="21" font-size="17" font-family="sans-serif" fill="#0f0">${batch[i]}</text></svg>`
    );
    comps.push({ input: label, left: x, top: y + TH });
  }
  const W = COLS * TW, H = Math.ceil(batch.length / COLS) * (TH + LABEL);
  await sharp({ create: { width: W, height: H, channels: 3, background: '#222' } })
    .composite(comps).png().toFile(path.join(OUT, `zoom-${s + 1}.png`));
  console.log(`zoom-${s + 1}.png: ${batch.length}`);
}
