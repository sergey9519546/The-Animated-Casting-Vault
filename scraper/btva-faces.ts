/**
 * BTVA face-image + name extractor — runs OFFLINE from scraper/raw/*.html
 * (the pages were fetched via page_reader on Nov 5; BTVA's image CDN is
 * IP-blocked by Cloudflare for direct download from this sandbox, so this
 * step records canonical name → face-thumb URL + character page URL for
 * every character, per show section. URLs are ready for download elsewhere
 * or for future re-fetch; names power the vault matching.)
 *
 * Output: scraper/data/btva-faces.json
 *   { slug: { name, show, section, thumbUrl, pageUrl, variants: [...] } }
 */
import { readFile, writeFile } from 'fs/promises';
import path from 'path';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'scraper', 'raw');
const MERGED_FILE = path.join(ROOT, 'scraper', 'data', 'characters-merged.json');
const OUT = path.join(ROOT, 'scraper', 'data', 'btva-faces.json');

const SHOW_FILES: { show: string; file: string }[] = [
  { show: 'btas', file: 'btas_chars.html' },
  { show: 'tnba', file: 'tnba_chars.html' },
  { show: 'beyond', file: 'beyond_chars.html' },
  { show: 'stas', file: 'stas_chars.html' },
  { show: 'spiderman', file: 'spiderman_chars.html' },
  { show: 'jl', file: 'jl_chars.html' },
  { show: 'batman2004', file: 'batman2004_chars.html' },
  { show: 'jlu', file: 'jlu_chars.html' },
  { show: '_franchise_batman', file: 'franchise_batman.html' },
  { show: '_franchise_dcu', file: 'franchise_dcu.html' },
];

function normName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

interface FaceEntry { name: string; show: string; section: string; thumbUrl: string; pageUrl: string }

function extractFaces(html: string, show: string): FaceEntry[] {
  const out: FaceEntry[] = [];
  // split on section headers (<h2>) to keep track of which cast section a
  // face belongs to (Main Cast / Recurring / one-off guests / incarnations)
  const sectionRe = /<h2[^>]*>([\s\S]*?)<\/h2>/gi;
  const positions: { title: string; start: number }[] = [];
  let sm: RegExpExecArray | null;
  while ((sm = sectionRe.exec(html))) {
    positions.push({ title: sm[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(), start: sm.index });
  }
  positions.push({ title: '(end)', start: html.length });

  const entryRe = /<a class="credit_pic_float" href="([^"]+)" title="([^"]+)">[\s\S]{0,900}?<img[^>]*(?:data-src|src)="([^"]*?\/_img\/chars\/thumbs\/[^"]+?)"[\s\S]{0,200}?>/g;
  for (let s = 0; s < positions.length - 1; s++) {
    const chunk = html.slice(positions[s].start, positions[s + 1].start);
    let m: RegExpExecArray | null;
    entryRe.lastIndex = 0;
    while ((m = entryRe.exec(chunk))) {
      const pageUrl = m[1];
      const name = m[2].replace(/&amp;/g, '&').trim();
      const thumbUrl = m[3];
      if (!name || !thumbUrl) continue;
      out.push({ name, show, section: positions[s].title || '(top)', thumbUrl, pageUrl });
    }
  }
  return out;
}

async function main() {
  const merged: any[] = JSON.parse(await readFile(MERGED_FILE, 'utf-8') as any);
  // stable slug assignment (identical to images/sync)
  const slugCount = new Map<string, number>();
  const slugify = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';
  for (const c of merged) {
    const base = slugify(c.canonicalName || '');
    const n = slugCount.get(base) || 0;
    slugCount.set(base, n + 1);
    c._slug = n === 0 ? base : `${base}-${n + 1}`;
  }
  // per-character normalized name set
  const normSets = merged.map((c) => {
    const parts = (c.canonicalName || '').split('/').map((s: string) => s.trim());
    const names = [...(c.aliases || []), ...parts, (c.canonicalName || '').split(' / ')[0]];
    return { c, norms: new Set(names.map(normName).filter(Boolean)) };
  });

  const totalFaces: FaceEntry[] = [];
  const perShow: Record<string, number> = {};
  for (const sf of SHOW_FILES) {
    const p = path.join(RAW_DIR, sf.file);
    let html: string;
    try { html = await readFile(p, 'utf-8'); } catch { console.log(`[btva-faces] missing ${sf.file}, skip`); continue; }
    const faces = extractFaces(html, sf.show);
    perShow[sf.show] = faces.length;
    totalFaces.push(...faces);
  }
  console.log('[btva-faces] faces per file:', JSON.stringify(perShow), 'total', totalFaces.length);

  // match faces to vault slugs
  const final: Record<string, any> = {};
  let matched = 0, dupes = 0, unmatched = 0;
  const unmatchedNames: string[] = [];
  // secondary normal form for variant labels: strip parentheticals and
  // era/age markers ("Lois (Young)" → lois, "Robin 50's" → robin)
  const stripVariant = (s: string) =>
    s.replace(/\([^)]*\)/g, ' ').replace(/\b\d+('?s)?\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  for (const f of totalFaces) {
    const norm = normName(f.name);
    const norm2 = stripVariant(f.name.toLowerCase());
    let hit: any = null;
    for (const attempt of [norm, norm2]) {
      if (!attempt) continue;
      for (const { c, norms } of normSets) {
        if (norms.has(attempt)) { hit = c; break; }
      }
      if (!hit) {
        // try partial containment both ways for "The Joker" style variations
        for (const { c, norms } of normSets) {
          for (const n of norms) {
            if (n.length > 5 && (attempt.includes(n) || n.includes(attempt))) { hit = c; break; }
          }
          if (hit) break;
        }
      }
      if (hit) break;
    }
    if (!hit) { unmatched++; if (unmatchedNames.length < 20) unmatchedNames.push(`${f.show}: ${f.name}`); continue; }
    const slug = hit._slug;
    if (final[slug]) {
      dupes++;
      // prefer the show-specific page over franchise pages; keep first otherwise
      if (!final[slug].faces.some((x: any) => x.show === f.show)) {
        final[slug].faces.push({ show: f.show, section: f.section, thumbUrl: f.thumbUrl, pageUrl: f.pageUrl });
      }
      continue;
    }
    matched++;
    final[slug] = {
      name: hit.canonicalName,
      faces: [{ show: f.show, section: f.section, thumbUrl: f.thumbUrl, pageUrl: f.pageUrl }],
    };
  }
  await writeFile(OUT, JSON.stringify(final, null, 1));
  console.log(`[btva-faces] vault chars matched: ${matched}, with extra variants: ${dupes}, unmatched faces: ${unmatched}`);
  if (unmatchedNames.length) console.log('[btva-faces] sample unmatched:', unmatchedNames.slice(0, 10).join(' | '));
  console.log('[btva-faces] wrote', OUT);
}

main().catch(e => { console.error('[btva-faces] FATAL', e?.message || e); process.exit(1); });
