/**
 * VLM audit of downloaded character portraits.
 * Verifies each image in public/characters/ actually depicts its character.
 * Usage: bun scripts/vlm_audit_images.ts [--apply]
 *   default: audit only, writes scraper/data/image-audit.json
 *   --apply: also delete files + manifest entries for rejected images
 */
import ZAI from 'z-ai-web-dev-sdk';
import { readFileSync, writeFileSync, existsSync, rmSync } from 'fs';
import path from 'path';

const ROOT = '/home/z/my-project';
const IMG_DIR = path.join(ROOT, 'public/characters');
const MANIFEST = path.join(ROOT, 'scraper/data/images.json');
const AUDIT_OUT = path.join(ROOT, 'scraper/data/image-audit.json');
const MERGED = path.join(ROOT, 'scraper/data/characters-merged.json');

const SHOW_NAMES: Record<string, string> = {
  btas: 'Batman: The Animated Series (1992)',
  tnba: 'The New Batman Adventures',
  beyond: 'Batman Beyond',
  stas: 'Superman: The Animated Series',
  spiderman: 'Spider-Man: The Animated Series (1994)',
  jl: 'Justice League (2001)',
  batman2004: 'The Batman (2004)',
  jlu: 'Justice League Unlimited',
};

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';
}

const merged: any[] = JSON.parse(readFileSync(MERGED, 'utf-8'));
const meta = new Map<string, { name: string; show: string }>();
const slugCount = new Map<string, number>();
for (const c of merged) {
  const full = c.canonicalName || '';
  const name = full.split(' / ')[0].trim();
  if (!name) continue;
  const base = slugify(full);
  const n = slugCount.get(base) || 0;
  slugCount.set(base, n + 1);
  const slug = n === 0 ? base : `${base}-${n + 1}`;
  const firstShow = (c.appearances?.[0]?.show) || '';
  meta.set(slug, { name, show: SHOW_NAMES[firstShow] || 'DC/Marvel animation' });
}

async function audit() {
  const zai = await ZAI.create();
  const disk = existsSync(IMG_DIR)
    ? (await import('fs')).readdirSync(IMG_DIR).filter((f: string) => f.endsWith('.jpg')).sort()
    : [];
  // resume: keep previous verdicts, re-run only errors/missing
  const results: Record<string, { verdict: string; reason: string }> =
    existsSync(AUDIT_OUT) ? JSON.parse(readFileSync(AUDIT_OUT, 'utf-8')) : {};
  const todo = disk.filter(f => {
    const v = results[f.replace(/\.jpg$/, '')];
    return !v || v.verdict === 'error';
  });
  console.log(`resuming: ${disk.length - todo.length} already judged, ${todo.length} to audit`);
  let i = 0;
  for (const f of todo) {
    const slug = f.replace(/\.jpg$/, '');
    const m = meta.get(slug);
    const name = m?.name || slug;
    const show = m?.show || 'DC/Marvel animation';
    i++;
    try {
      const b64 = readFileSync(path.join(IMG_DIR, f)).toString('base64');
      let resp: any = null;
      for (let attempt = 0; attempt < 4 && !resp; attempt++) {
        try {
          resp = await zai.chat.completions.createVision({
        messages: [{
          role: 'user',
          content: [
            {
              type: 'text',
              text: `This image must depict "${name}", a character from "${show}" — a 2D animated TV series. ONLY genuine stills/screencaps from that 2D animated series are acceptable. Judge strictly.\n` +
                `REJECT if ANY of these is true:\n` +
                `- STYLE: 3D/CGI render, video-game model, toy/action figure, packaged merchandise, promo product graphic\n` +
                `- STYLE: graphic design — logo, emblem, poster, title card, DVD/Blu-ray art, banner with text overlay, stylized promo art on plain/white/black background\n` +
                `- STYLE: comic book art/panel/cover, hand drawing, illustration, fan art, model/production sheet, painting\n` +
                `- STYLE: live-action photo of a real person\n` +
                `- COMPOSITION: collage/mosaic of multiple images, or a group shot where "${name}" is not the clear main subject\n` +
                `- IDENTITY: the main subject is a DIFFERENT character than "${name}"\n` +
                `(If "${name}" is an object, robot, creature or place, the image should show that exact thing as drawn in the 2D series.)\n` +
                `ACCEPT only if it is a genuine 2D animation frame where "${name}" is clearly the main subject.\n` +
                `Reply ONLY with JSON: {"verdict":"accept"|"reject","reason":"<max 12 words>"}`,
            },
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } },
          ],
        }],
          thinking: { type: 'disabled' },
          });
        } catch (e: any) {
          const msg = String(e?.message || e);
          if (msg.includes('429') || msg.includes('Too many')) {
            console.log(`  429 on ${slug} — cooling down 45s (attempt ${attempt + 1})`);
            await new Promise(r => setTimeout(r, 45000));
          } else {
            console.log(`  error on ${slug}: ${msg.substring(0, 60)}`);
            await new Promise(r => setTimeout(r, 3000));
          }
        }
      }
      if (!resp) throw new Error('429 exhausted after 4 attempts');
      const text = resp?.choices?.[0]?.message?.content || '';
      const s = text.indexOf('{');
      const e = text.lastIndexOf('}');
      let verdict = 'error', reason = text.substring(0, 80);
      if (s >= 0 && e > s) {
        try {
          const j = JSON.parse(text.substring(s, e + 1));
          verdict = j.verdict === 'accept' ? 'accept' : j.verdict === 'reject' ? 'reject' : 'error';
          reason = String(j.reason || '').substring(0, 120);
        } catch { /* keep raw */ }
      }
      results[slug] = { verdict, reason };
      console.log(`${i}/${todo.length} ${slug}: ${verdict} — ${reason}`);
    } catch (err: any) {
      results[slug] = { verdict: 'error', reason: String(err?.message || err).substring(0, 120) };
      console.log(`${i}/${todo.length} ${slug}: ERROR ${results[slug].reason}`);
    }
    writeFileSync(AUDIT_OUT, JSON.stringify(results, null, 2)); // save incrementally
    await new Promise(r => setTimeout(r, 2000));
  }
  writeFileSync(AUDIT_OUT, JSON.stringify(results, null, 2));
  const rejects = Object.entries(results).filter(([, v]) => v.verdict === 'reject');
  const errors = Object.entries(results).filter(([, v]) => v.verdict === 'error');
  console.log(`\nDONE. accept=${Object.values(results).filter(v => v.verdict === 'accept').length} reject=${rejects.length} error=${errors.length}`);
  if (errors.length) console.log('errors:', errors.map(([s]) => s).join(', '));

  if (process.argv.includes('--apply')) {
    const manifest = JSON.parse(readFileSync(MANIFEST, 'utf-8'));
    let removed = 0;
    for (const [slug] of rejects) {
      const p = path.join(IMG_DIR, `${slug}.jpg`);
      if (existsSync(p)) { rmSync(p); removed++; }
      if (manifest[slug]) delete manifest[slug];
    }
    writeFileSync(MANIFEST, JSON.stringify(manifest));
    console.log(`APPLIED: removed ${removed} files, pruned manifest (now ${Object.keys(manifest).length} entries)`);
  }
}

audit().catch(e => { console.error('FATAL', e); process.exit(1); });
