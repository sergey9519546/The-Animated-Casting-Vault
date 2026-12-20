/**
 * Parse raw BTVA HTML into structured JSON.
 * Sources:
 *  - *_chars.html : character list per show (name, slug, image, section)
 *  - *_va.html    : side-by-side character->VA blocks (name, slug, VA names)
 *  - franchise_*.html : multi-incarnation characters (name, slug, image, incarnation count)
 */
import { readdir } from 'fs/promises';

const RAW_DIR = `${import.meta.dir}/raw`;
const OUT = `${import.meta.dir}/data`;

const SHOWS: Record<string, { name: string; urlSlug: string; franchise: 'DC' | 'Marvel' }> = {
  btas: { name: 'Batman: The Animated Series', urlSlug: 'Batman-The-Animated-Series', franchise: 'DC' },
  tnba: { name: 'The New Batman Adventures', urlSlug: 'The-New-Batman-Adventures', franchise: 'DC' },
  beyond: { name: 'Batman Beyond', urlSlug: 'Batman-Beyond', franchise: 'DC' },
  stas: { name: 'Superman: The Animated Series', urlSlug: 'Superman-The-Animated-Series', franchise: 'DC' },
  spiderman: { name: 'Spider-Man (1994)', urlSlug: 'Spider-Man-1994', franchise: 'Marvel' },
  jl: { name: 'Justice League', urlSlug: 'Justice-League', franchise: 'DC' },
  batman2004: { name: 'The Batman (2004)', urlSlug: 'The-Batman', franchise: 'DC' },
  jlu: { name: 'Justice League Unlimited', urlSlug: 'Justice-League-Unlimited', franchise: 'DC' },
};

interface RawChar {
  name: string;
  slug: string;
  image: string;
  section: 'main' | 'recurring' | 'guest';
}
interface ShowChar extends RawChar {
  vas: string[];
  otherVaCount: number;
}

/** Normalize whitespace inside tags (BTVA HTML has newlines inside hrefs) */
function squash(s: string): string {
  return s.replace(/\s+/g, ' ');
}

function sectionFromHeader(h2Text: string): 'main' | 'recurring' | 'guest' {
  const t = h2Text.toLowerCase();
  if (t.includes('main')) return 'main';
  if (t.includes('recurring')) return 'recurring';
  return 'guest';
}

/** Parse a characters-list page into entries with sections */
function parseCharsPage(html: string, showUrlSlug: string): RawChar[] {
  const out: RawChar[] = [];
  // Split by h2 headers to track sections
  const parts = html.split(/<h2[^>]*>(.*?)<\/h2>/s);
  let section: 'main' | 'recurring' | 'guest' = 'main';
  for (let i = 1; i < parts.length; i += 2) {
    const header = squash(parts[i]).replace(/<[^>]+>/g, '').trim();
    if (header.toLowerCase().includes('cast') || header.toLowerCase().includes('roles') || header.toLowerCase().includes('stars')) {
      section = sectionFromHeader(header);
    }
    const body = parts[i + 1] || '';
    // entries: <a class="credit_pic_float" href=".../tv-shows/{Show}/{Slug}/" title="{Name}">
    const re = /<a\s+class="credit_pic_float"\s+href="https:\/\/www\.behindthevoiceactors\.com\/tv-shows\/[^/]+\/([^/]+)\/"\s+title="([^"]*)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body)) !== null) {
      const slug = m[1];
      const name = m[2];
      // find image within this entry (next ~600 chars after match)
      const after = body.substring(m.index, m.index + 800);
      const imgM = after.match(/data-src="(https:\/\/www\.behindthevoiceactors\.com\/_img\/chars\/thumbs\/[^"]+)"/);
      out.push({ name, slug, image: imgM ? imgM[1] : '', section });
    }
  }
  return out;
}

/** Parse VA side-by-side page into slug -> {vas, otherVaCount} */
function parseVaPage(html: string, showUrlSlug: string): Map<string, { vas: string[]; otherVaCount: number }> {
  const map = new Map<string, { vas: string[]; otherVaCount: number }>();
  const blocks = html.split('<div class="credit_pic_float credit_pic_float_sidebyside">');
  for (const b of blocks.slice(1)) {
    const block = squash(b.substring(0, 4000));
    // character anchor: href to /tv-shows/{anything}/{slug}/ with title
    const charM = block.match(/href="https:\/\/www\.behindthevoiceactors\.com\/tv-shows\/[^/]+\/([^/]+)\/"\s+title="([^"]*)"/);
    if (!charM) continue;
    const slug = charM[1];
    // VA anchors: href to /{VA-Name}/ (not tv-shows, not characters/)
    const vaAnchors = [...block.matchAll(/href="https:\/\/www\.behindthevoiceactors\.com\/([A-Za-z0-9-]+(?:\/[A-Za-z0-9.-]+)*)\/"\s+title="([^"]*)"/g)]
      .map(mm => ({ path: mm[1], title: mm[2] }))
      .filter(x => !x.path.startsWith('tv-shows/') && !x.path.startsWith('characters/') && !x.path.startsWith('voice-actors/'));
    // VA titles come after the "voiced by" marker; VA anchors have no "/" in path (person pages)
    const vas: string[] = [];
    for (const a of vaAnchors) {
      if (!a.path.includes('/') && !vas.includes(a.title)) vas.push(a.title);
    }
    const othersM = block.match(/and (\d+) others/);
    map.set(slug, { vas, otherVaCount: othersM ? parseInt(othersM[1]) : 0 });
  }
  return map;
}

interface FranchiseChar {
  name: string;
  slug: string;
  image: string;
  imageTitle: string;
  incarnations: number;
}

/** Parse franchise character page */
function parseFranchisePage(html: string, franchiseSlug: string): FranchiseChar[] {
  const out: FranchiseChar[] = [];
  const re = /<a\s+class="\s*credit_pics credit_pic_float\s*"\s+href="https:\/\/www\.behindthevoiceactors\.com\/characters\/[^/]+\/([^/]+)\/">([\s\S]*?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const slug = m[1];
    const inner = squash(m[2]);
    const imgM = inner.match(/data-src="https:\/\/www\.behindthevoiceactors\.com\/_img\/chars\/thumbs\/([a-z0-9-]+)-[^"]*"/);
    const altM = inner.match(/alt="([^"]*)"/);
    const incM = inner.match(/(\d+) incarnations/);
    const name = (altM ? altM[1] : inner.replace(/<[^>]+>/g, '').replace(/\d+ incarnations/, '').trim());
    out.push({
      name,
      slug,
      image: imgM ? imgM[1] : '', // image title slug, e.g. "zatanna-justice-league-unlimited-61.1_thumb.jpg"
      imageTitle: imgM ? imgM[1] : '',
      incarnations: incM ? parseInt(incM[1]) : 1,
    });
  }
  return out;
}

async function main() {
  const files = await readdir(RAW_DIR);
  const result: any = { shows: {}, franchise: {} };

  for (const key of Object.keys(SHOWS)) {
    const show = SHOWS[key];
    const charsFile = files.find(f => f === `${key}_chars.html`);
    const vaFile = files.find(f => f === `${key}_va.html`);
    const chars: ShowChar[] = [];
    if (charsFile) {
      const html = await Bun.file(`${RAW_DIR}/${charsFile}`).text();
      const raw = parseCharsPage(html, show.urlSlug);
      let vaMap = new Map<string, { vas: string[]; otherVaCount: number }>();
      if (vaFile) {
        const vaHtml = await Bun.file(`${RAW_DIR}/${vaFile}`).text();
        vaMap = parseVaPage(vaHtml, show.urlSlug);
      }
      for (const c of raw) {
        const va = vaMap.get(c.slug) || { vas: [], otherVaCount: 0 };
        chars.push({ ...c, vas: va.vas, otherVaCount: va.otherVaCount });
      }
    }
    result.shows[key] = { name: show.name, franchise: show.franchise, characters: chars };
    const counts = chars.reduce((acc: any, c) => { acc[c.section] = (acc[c.section] || 0) + 1; return acc; }, {});
    console.log(`${key}: ${chars.length} chars`, counts, `| with VA: ${chars.filter(c => c.vas.length).length}`);
  }

  for (const [key, slug] of [['batman', 'Batman'], ['dcu', 'DC-Universe']] as const) {
    const html = await Bun.file(`${RAW_DIR}/franchise_${key}.html`).text();
    const chars = parseFranchisePage(html, slug);
    result.franchise[key] = chars;
    console.log(`franchise_${key}: ${chars.length} multi-incarnation characters`);
  }

  await Bun.write(`${OUT}/characters-raw.json`, JSON.stringify(result, null, 1));
  console.log('\nSaved to', `${OUT}/characters-raw.json`);
}

main();
