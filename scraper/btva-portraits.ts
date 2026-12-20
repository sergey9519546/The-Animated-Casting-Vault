/**
 * BTVA portraits — parse the 8 cached `*_chars.html` pages (scraper/raw/)
 * and extract every character card: name, section, character-page URL and
 * portrait image URL (thumb + inferred full-size).
 *
 * Direct download of BTVA images is blocked by Cloudflare from this sandbox
 * (403 even for headless browsers), so the URLs are shipped as data:
 *  - scraper/data/btva-portraits.json  → { show: [entries] }
 *  - scraper/data/btva-match.json      → merged-slug → portrait entry
 * The app hot-links the thumb as a fallback image source (end-user browsers
 * are not affected by the sandbox WAF block), and a later network can bulk
 * download via btva-download.ts.
 *
 * Run: bun run scraper/btva-portraits.ts
 */
import { writeFile, readFile } from 'fs/promises';
import path from 'path';

const RAW_DIR = path.join(import.meta.dir, 'raw');
const DATA_DIR = path.join(import.meta.dir, 'data');

const SHOWS: { key: string; show: string; file: string }[] = [
  { key: 'btas', show: 'Batman: The Animated Series', file: 'btas_chars.html' },
  { key: 'tnba', show: 'The New Batman Adventures', file: 'tnba_chars.html' },
  { key: 'beyond', show: 'Batman Beyond', file: 'beyond_chars.html' },
  { key: 'stas', show: 'Superman: The Animated Series', file: 'stas_chars.html' },
  { key: 'spiderman', show: 'Spider-Man: The Animated Series', file: 'spiderman_chars.html' },
  { key: 'jl', show: 'Justice League', file: 'jl_chars.html' },
  { key: 'batman2004', show: 'The Batman', file: 'batman2004_chars.html' },
  { key: 'jlu', show: 'Justice League Unlimited', file: 'jlu_chars.html' },
];

interface Portrait {
  name: string;
  section: string; // Main Characters | Recurring Roles | Guest Roles | ...
  charUrl: string;
  thumbUrl: string;
  fullUrl: string;
}

function fullSize(thumb: string): string {
  // .../_img/chars/thumbs/{slug}.N_thumb.jpg → .../_img/chars/{slug}.N.jpg
  const m = thumb.match(/\/_img\/chars\/thumbs\/(.+?)(_thumb)?\.jpg$/);
  if (m) return thumb.replace('/_img/chars/thumbs/', '/_img/chars/').replace('_thumb.jpg', '.jpg');
  return thumb;
}

function parsePage(html: string): Portrait[] {
  const out: Portrait[] = [];
  // walk sections: <h2>Main … Cast</h2> | <h2>Recurring Roles</h2> | <h2>Guest Stars</h2> …
  const sectionRe = /<h2[^>]*>([\s\S]*?)<\/h2>/g;
  const marks: { start: number; label: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = sectionRe.exec(html))) {
    const label = m[1].replace(/<[^>]+>/g, '').trim();
    marks.push({ start: m.index, label });
  }
  marks.push({ start: html.length, label: '' });

  // anchor starts (title attr carries the canonical name); card body may contain
  // nested anchors (confirmed-credit badges), so scan by anchor-to-anchor span
  const anchorRe = /<a class="credit_pic_float" href="([^"]+)" title="([^"]*)">/g;
  for (let s = 0; s < marks.length - 1; s++) {
    const label = marks[s].label;
    if (!/^(Main .*Cast|Recurring Roles|Guest Stars|Additional Voices)$/i.test(label)) continue;
    const chunkStart = marks[s].start;
    const chunkEnd = marks[s + 1].start;
    const chunk = html.slice(chunkStart, chunkEnd);
    const anchors: { pos: number; href: string; title: string }[] = [];
    let a: RegExpExecArray | null;
    while ((a = anchorRe.exec(chunk))) anchors.push({ pos: a.index, href: a[1], title: a[2].trim() });
    for (let i = 0; i < anchors.length; i++) {
      const cur = anchors[i];
      const bodyEnd = i + 1 < anchors.length ? anchors[i + 1].pos : chunk.length - chunkStart;
      const body = chunk.slice(cur.pos, bodyEnd);
      if (!cur.href.includes('/tv-shows/')) continue;
      const imgM = body.match(/(?:data-src|src)="([^"]+\/_img\/chars\/[^"]+)"/);
      if (!imgM) continue;
      const name = cur.title || '';
      if (!name) continue;
      out.push({ name, section: label, charUrl: cur.href, thumbUrl: imgM[1], fullUrl: fullSize(imgM[1]) });
    }
  }
  // de-dup by charUrl (confirmed_credit wrappers can duplicate)
  const seen = new Set<string>();
  return out.filter(p => (seen.has(p.charUrl) ? false : (seen.add(p.charUrl), true)));
}

// ---- matching helpers (shared logic with tvtropes matcher) ----
export function normalizeName(name: string): string {
  return (name || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .replace(/^the/, '')
    .trim();
}

export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';
}

async function main() {
  const all: Record<string, Portrait[]> = {};
  let total = 0;
  for (const s of SHOWS) {
    let html = '';
    try {
      html = await readFile(path.join(RAW_DIR, s.file), 'utf-8');
    } catch {
      console.log(`✗ ${s.file} missing — skipped`);
      continue;
    }
    const portraits = parsePage(html);
    all[s.key] = portraits;
    total += portraits.length;
    const bySec: Record<string, number> = {};
    for (const p of portraits) bySec[p.section] = (bySec[p.section] || 0) + 1;
    console.log(`✓ ${s.key}: ${portraits.length} portraits`, JSON.stringify(bySec));
  }
  await writeFile(path.join(DATA_DIR, 'btva-portraits.json'), JSON.stringify(all, null, 1));
  console.log(`\nWROTE btva-portraits.json — ${total} portraits across ${Object.keys(all).length} shows`);

  // ---- match against merged canonical names ----
  const merged: any[] = JSON.parse(await readFile(path.join(DATA_DIR, 'characters-merged.json'), 'utf-8'));
  const slugCount = new Map<string, number>();
  const slugOf = (canonical: string) => {
    const base = slugify(canonical);
    const n = slugCount.get(base) || 0;
    slugCount.set(base, n + 1);
    return n === 0 ? base : `${base}-${n + 1}`;
  };

  // index portraits by normalized name
  const portraitIndex = new Map<string, { show: string; p: Portrait }[]>();
  for (const [show, list] of Object.entries(all)) {
    for (const p of list) {
      const k = normalizeName(p.name);
      if (!k) continue;
      const arr = portraitIndex.get(k) || [];
      arr.push({ show, p });
      portraitIndex.set(k, arr);
    }
  }

  const match: Record<string, { show: string; name: string; thumbUrl: string; fullUrl: string; charUrl: string; section: string }> = {};
  let matched = 0;
  for (const c of merged) {
    const canonical = (c.canonicalName || '').split(' / ')[0].trim();
    if (!canonical) continue;
    const slug = slugOf(c.canonicalName);
    const candidates = [canonical, ...(c.aliases || [])].map(normalizeName).filter(Boolean);
    let hit: { show: string; p: Portrait } | undefined;
    for (const k of candidates) {
      const arr = portraitIndex.get(k);
      if (arr && arr.length) {
        // prefer portrait from the same show as the character's primary appearance
        const primaryShow = (c.appearances || [])[0]?.show;
        hit = arr.find((a) => a.show === primaryShow) || arr[0];
        break;
      }
    }
    if (hit) {
      match[slug] = {
        show: hit.show, name: hit.p.name, thumbUrl: hit.p.thumbUrl,
        fullUrl: hit.p.fullUrl, charUrl: hit.p.charUrl, section: hit.p.section,
      };
      matched++;
    }
  }
  await writeFile(path.join(DATA_DIR, 'btva-match.json'), JSON.stringify(match, null, 1));
  console.log(`WROTE btva-match.json — ${matched}/${merged.length} merged characters matched to a BTVA portrait`);
}

main();
