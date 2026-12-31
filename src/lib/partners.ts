/**
 * Scene-partner index — who actually shares screen time with whom, built
 * from the episode casts via the matcher's loaders.
 */

export interface ScenePartner {
  slug: string;
  name: string;
  imagePath?: string | null;
  btvaImage?: string | null;
  hasImage?: boolean;
  franchise?: string;
  alignment?: string;
  shared: number;
  /** first co-occurrence title, for the UI's "met in" line */
  sampleTitle?: string;
  sampleShow?: string;
}

type PartnerRec = { slug: string; count: number; firstTitle: string; firstShow: string };

let index: Map<string, PartnerRec[]> | null = null;

async function buildIndex(): Promise<Map<string, PartnerRec[]>> {
  const { loadEpisodes } = await import('@/lib/matcher');
  const episodes = await loadEpisodes();
  const per = new Map<string, Map<string, PartnerRec>>();

  const bump = (a: string, b: string, title: string, show: string) => {
    if (!a || !b || a === b) return;
    let m = per.get(a);
    if (!m) { m = new Map(); per.set(a, m); }
    let rec = m.get(b);
    if (!rec) { rec = { slug: b, count: 0, firstTitle: title, firstShow: show }; m.set(b, rec); }
    rec.count += 1;
  };

  for (const ep of episodes) {
    const slugs = (ep.cast || []).map(c => c.slug).filter((s): s is string => !!s);
    for (let i = 0; i < slugs.length; i++) {
      for (let j = i + 1; j < slugs.length; j++) {
        bump(slugs[i], slugs[j], ep.title, ep.showName);
        bump(slugs[j], slugs[i], ep.title, ep.showName);
      }
    }
  }

  const out = new Map<string, PartnerRec[]>();
  for (const [slug, m] of per) {
    out.set(slug, [...m.values()].sort((a, b) => b.count - a.count || a.slug.localeCompare(b.slug)));
  }
  return out;
}

/** The most frequent on-screen partners of a character, hydrated with
 *  display fields. Empty array for a character with no episode appearances. */
export async function scenePartnersFor(slug: string, limit = 8): Promise<ScenePartner[]> {
  if (!index) index = await buildIndex();
  const recs = index.get(slug) || [];
  if (recs.length === 0) return [];

  const { ensureCache } = await import('@/lib/character-cache');
  const all = await ensureCache();
  const bySlug = new Map(all.map(c => [c.slug, c]));

  return recs.slice(0, limit).map(r => {
    const c = bySlug.get(r.slug);
    return {
      slug: r.slug,
      name: c?.name || r.slug,
      imagePath: c?.imagePath ?? null,
      btvaImage: c?.btvaImage ?? null,
      hasImage: c?.hasImage ?? false,
      franchise: c?.franchise,
      alignment: c?.alignment,
      // 2026-12-31: field renamed shared→count to match the ScenePartnerLite
      // contract (use-character-profile) — the page rendered "undefined
      // stories" aria-labels and a missing count with the old name.
      count: r.count,
      sampleTitle: r.firstTitle,
      sampleShow: r.firstShow,
    };
  });
}

/** Pipeline sync landed — drop the memo so the next call rebuilds. */
export function invalidatePartnerIndex(): void {
  index = null;
}
