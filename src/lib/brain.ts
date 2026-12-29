/**
 * The Vault Brain — an Obsidian-style knowledge graph that connects every
 * character, trope and story in the vault into one navigable mind-map.
 *
 * Brain 3.0 — the everything-wired upgrade.
 * 2.5 proved the salience model; 3.0 finishes the wiring the vault was
 * missing: voice actors (the casting half of a casting vault), episode
 * notes, per-node scores, and a self-measurement pass that audits every
 * join it makes. Every node now carries a BrainScore — a transparent
 * composite of connectivity, salience, fandom, screen time and narrative
 * depth — and brainMeasure() returns the brain's honest report on its own
 * coverage, join integrity and structure. The Obsidian vault export
 * (lib/brain-vault.ts) turns this graph into downloadable markdown notes
 * with [[wiki links]] and frontmatter scores.
 *
 * Brain 2.5 — the salience upgrade (retained below).
 * The original brain stored raw co-occurrence counts, which measure FAME,
 * not MEANING: Batman shares episodes with everyone, so his edges drowned
 * every genuine pairing. Brain 2.5 weighs every edge by lift against an
 * independence null model — how much more likely is this pairing than
 * chance, given both nodes' overall footprint?
 *
 *   lift(a,b)   = observed co-occurrence / expected under independence
 *   salience    = log2(lift)  … "bits of evidence beyond chance"
 *   w (edge)    = salience; n = raw count; lift = 2^salience (1dp)
 *
 * Null models per edge kind:
 *   carries char↔trope   rare tropes are informative: sal = log2(N_carriers / deg)
 *   appears char↔show    expected episodes = eps_char × eps_show / N_cast_eps
 *   plays   trope↔show   expected episodes = eps_trope × eps_show / N_tagged_eps
 *   duo     char↔char    expected shared   = eps_a × eps_b / N_cast_eps (obs ≥ 2)
 *   pairs   trope↔trope  screen co-tags (×1) + corpus co-carriage (×0.5),
 *                         each lifted against its own population
 *   bond    char↔char    canon is canon — no null model, fixed w = 2
 *
 * Brain 3.0 adds factual-casting kinds (no null model — they are records,
 * not claims, so they never out-shout salience edges in rankings):
 *   voices  va↔char      w = 1 + log2(#shows voiced), capped 4 (casting canon)
 *   featured char↔ep     w = 0.4 — membership, never evidence
 *   tagged  trope↔ep     w = 0.4 — membership, never evidence
 *   hosts   ep↔show      w = 0.5 — membership
 *   guests  va↔ep        w = 0.6 — guest credit, resolved against known VAs
 *
 * Node types:  character:<slug> · trope:<key> · show:<key> ·
 *              va:<name-slug> · episode:<epId>
 * Queries: overview · neighborhood · path (shortest + strongest route) ·
 *           suggest · stats · insights (derived judgments) ·
 *           measure (self-audit) · scores · node (full dossier) · export
 */
import { db } from '@/lib/db';
import { ensureCache } from '@/lib/character-cache';
import { tropeNormKey } from '@/lib/trope-cache';
import { ledgerForCharacter } from '@/lib/ledger';
import { fanRankFor } from '@/lib/fan-ledger';
import { SHOW_META } from '@/lib/types';

export type BrainNodeType = 'character' | 'trope' | 'show' | 'va' | 'episode';
export type BrainEdgeKind =
  | 'carries' | 'pairs' | 'appears' | 'plays' | 'bond' | 'duo'
  | 'voices' | 'featured' | 'tagged' | 'hosts' | 'guests';

/** The transparent score sheet every node carries after 3.0. All percentiles
 *  are within-type (a character is measured against characters, not tropes). */
export interface BrainScore {
  /** 0-100 composite — the formula is type-specific and documented below */
  brain: number;
  /** 0-100 percentile of weighted degree (Σ salience) within the node's type */
  conn: number;
  /** raw degree (distinct connections) */
  deg: number;
  /** raw weighted degree */
  wdeg: number;
  /** how many distinct edge kinds touch this node (wiring breadth) */
  kinds: number;
  fan?: number;      // characters: fandom 0-100 composite
  screen?: number;   // characters: episode footprint pct · shows: episode count pct
  depth?: number;    // characters: narrative bible completeness 0-100
  usage?: number;    // tropes: TVTropes write-ups
  carriers?: number; // tropes: vault characters carrying it
  epsTagged?: number; // tropes: episodes tagging it
  roles?: number;    // vas: distinct characters voiced
  eps?: number;      // shows: archived episode count · episodes: (unused)
  rating?: number;   // shows: mean episode IMDb rating · episodes: own rating
  votes?: number;    // episodes: IMDb votes
}

export interface BrainNode {
  id: string;
  type: BrainNodeType;
  label: string;
  sub?: string;
  weight: number;
  /** 3.0: every node leaves build() with its score sheet attached */
  score?: BrainScore;
  /** nav payload — exactly one of these is set per type */
  slug?: string;
  key?: string;
  show?: string;
  hasImage?: boolean;
  imagePath?: string | null;
  btvaImage?: string | null;
}

export interface BrainEdge {
  a: string;
  b: string;
  kind: BrainEdgeKind;
  /** salience — log2(lift), bits of evidence beyond chance */
  w: number;
  /** raw co-occurrence count (episodes, carriers…) for labels */
  n?: number;
  /** 2^salience, rounded — "13× more likely than chance"; omitted when trivial */
  lift?: number;
  label?: string;
}

function parseJson<T>(v: string | null | undefined, fallback: T): T {
  if (!v) return fallback;
  try { return JSON.parse(v) as T; } catch { return fallback; }
}

/** Kneser-Kleenesque smoothed lift — +0.5 keeps zero-observed pairs finite. */
function salienceBits(observed: number, expected: number): number {
  const lift = (observed + 0.5) / (expected + 0.5);
  return lift <= 1 ? 0 : Math.log2(lift);
}

/** Lift badge for the payload — omitted below 1.15× (not worth claiming). */
function liftBadge(sal: number): number | undefined {
  const lift = Math.pow(2, sal);
  return lift >= 1.15 ? Math.round(lift * 10) / 10 : undefined;
}

function fmtX(v: number): string {
  return v >= 10 ? String(Math.round(v)) : String(Math.round(v * 10) / 10);
}

/** Join-integrity accumulators — every resolution the brain attempts is
 *  tallied, so brainMeasure() can report how well the vault's sources actually
 *  connect instead of silently dropping failures. Samples are capped. */
interface MeasureAcc {
  tropeMentions: { total: number; resolved: number; samples: Set<string> };
  epTags: { total: number; resolved: number; samples: Set<string> };
  castRefs: { total: number; resolved: number; samples: Set<string> };
  guests: { total: number; resolved: number; samples: Set<string> };
  bonds: { total: number; resolved: number; samples: Set<string> };
  voiceCredits: { fromCast: number; fromShows: number; fromFlat: number };
}

function emptyAcc(): MeasureAcc {
  const cell = () => ({ total: 0, resolved: 0, samples: new Set<string>() });
  return {
    tropeMentions: cell(), epTags: cell(), castRefs: cell(), guests: cell(), bonds: cell(),
    voiceCredits: { fromCast: 0, fromShows: 0, fromFlat: 0 },
  };
}

const ACC_SAMPLES = 12;

/** The 25 substantive fields of the 26-field story bible (slug excluded) —
 *  the denominator for narrative depth on character scores. */
const NARRATIVE_FIELDS = [
  'logline', 'theLie', 'theWound', 'theWant', 'theNeed', 'theSkillTrap',
  'theLine', 'theVoice', 'theLook', 'theMask', 'theGhost', 'opposition',
  'pressure', 'inciting', 'escalation', 'stakes', 'cost', 'breakdown',
  'theTurn', 'climax', 'resolution', 'motifs', 'ladder', 'signatureMove', 'quotable',
];

interface BrainState {
  loaded: boolean;
  loading: Promise<void> | null;
  nodes: Map<string, BrainNode>;
  adjacency: Map<string, Array<{ to: string; kind: BrainEdgeKind; w: number; n?: number; lift?: number; label?: string }>>;
  edgeCount: number;
  suggestIndex: Array<{ id: string; labelLower: string; type: BrainNodeType; weight: number }>;
  census: { characters: number; tropes: number; shows: number; vas: number; episodes: number; edges: number };
  acc: MeasureAcc;
  // ---- null-model aggregates (the brain's priors) ----------------------
  /** episodes whose cast includes the character */
  epFoot: Map<string, number>;
  /** episodes per show */
  showEps: Map<string, number>;
  /** episodes tagging each trope */
  tropeEps: Map<string, number>;
  /** characters carrying each trope */
  carrierCount: Map<string, number>;
  /** per trope: carriers grouped by franchise — enrichment input */
  carrierFranchise: Map<string, Map<string, number>>;
  /** episodes with ≥1 archive cast member / ≥1 resolved tag */
  nCastEps: number;
  nTaggedEps: number;
  /** characters with ≥1 resolved trope */
  nCarriers: number;
  /** characters per franchise (enrichment baselines) */
  franchiseChars: Map<string, number>;
  /** per franchise: sorted trope-carry counts (anomaly baselines) */
  franchiseCarries: Map<string, number[]>;
  /** per trope category: sorted usage counts (anomaly baselines) */
  catUsage: Map<string, number[]>;
  /** lazy adjacency sets — bridge checks ask "are x,y adjacent?" a lot */
  adjSets: Map<string, Set<string>>;
}

declare global {
  var __brainCache: BrainState | undefined;
}

function state(): BrainState {
  if (!globalThis.__brainCache) {
    globalThis.__brainCache = {
      loaded: false, loading: null, nodes: new Map(), adjacency: new Map(),
      edgeCount: 0, suggestIndex: [],
      census: { characters: 0, tropes: 0, shows: 0, vas: 0, episodes: 0, edges: 0 },
      acc: emptyAcc(),
      epFoot: new Map(), showEps: new Map(), tropeEps: new Map(),
      carrierCount: new Map(), carrierFranchise: new Map(),
      nCastEps: 0, nTaggedEps: 0, nCarriers: 0,
      franchiseChars: new Map(), franchiseCarries: new Map(), catUsage: new Map(),
      adjSets: new Map(),
    };
  }
  return globalThis.__brainCache;
}

/** Pipeline sync landed — drop the memo so the next request rebuilds. */
export function invalidateBrainCache(): void {
  const s = state();
  s.loaded = false;
  s.nodes = new Map();
  s.adjacency = new Map();
  s.loading = null;
  s.suggestIndex = [];
  s.edgeCount = 0;
  s.epFoot = new Map();
  s.showEps = new Map();
  s.tropeEps = new Map();
  s.carrierCount = new Map();
  s.carrierFranchise = new Map();
  s.nCastEps = 0;
  s.nTaggedEps = 0;
  s.nCarriers = 0;
  s.franchiseChars = new Map();
  s.franchiseCarries = new Map();
  s.catUsage = new Map();
  s.adjSets = new Map();
  s.acc = emptyAcc();
}

/** Undirected edge insert — both adjacency lists get the entry. */
function link(
  adjacency: BrainState['adjacency'],
  a: string, b: string,
  kind: BrainEdgeKind, w: number, n?: number, lift?: number, label?: string,
) {
  if (a === b) return;
  let la = adjacency.get(a);
  if (!la) { la = []; adjacency.set(a, la); }
  la.push({ to: b, kind, w, n, lift, label });
  let lb = adjacency.get(b);
  if (!lb) { lb = []; adjacency.set(b, lb); }
  lb.push({ to: a, kind, w, n, lift, label });
  state().edgeCount++;
}

async function build(): Promise<void> {
  const s = state();
  const nodes = s.nodes;
  const adjacency = s.adjacency;

  // ---- trope dictionary: every row becomes a node -----------------------
  const tropeRows = await db.trope.findMany({ select: { key: true, title: true, usage: true, category: true } });
  const tropeKeySet = new Set<string>();
  for (const t of tropeRows) {
    if (!t.key) continue;
    tropeKeySet.add(t.key);
    nodes.set(`trope:${t.key}`, {
      id: `trope:${t.key}`, type: 'trope', label: t.title, weight: t.usage,
      sub: t.category ?? undefined, key: t.key,
    });
    if (t.category) {
      const arr = s.catUsage.get(t.category) || [];
      arr.push(t.usage);
      s.catUsage.set(t.category, arr);
    }
  }

  // raw-title -> dictionary-key resolver (normKey ladder; the dictionary
  // key IS tropeNormKey(title) for imported rows, and legacy keys match their
  // titles' normal form — the trope-cache ladder in lib/trope-cache.ts)
  const byNormKey = new Map<string, string>();
  for (const t of tropeRows) {
    if (!t.key) continue;
    const nk = tropeNormKey(t.title);
    if (!byNormKey.has(nk)) byNormKey.set(nk, t.key);
    const knk = tropeNormKey(t.key);
    if (!byNormKey.has(knk)) byNormKey.set(knk, t.key);
  }
  const resolveTrope = (raw: string): string | null => {
    if (!raw) return null;
    if (tropeKeySet.has(raw)) return raw;
    return byNormKey.get(tropeNormKey(raw)) ?? null;
  };

  // ---- ONE pass over the episode archive --------------------------------
  // Everything episode-derived is tallied here: show sizes, character
  // footprints, trope episode counts, duo/pairs/plays/appears aggregates.
  // 3.0: each row also becomes an episode node, and its raw cast/trope/guest
  // refs are kept for the integrity-audited edge pass below (edges are cut
  // only after character/va nodes exist).
  const epRows = await db.episode.findMany({
    select: {
      id: true, show: true, season: true, episode: true, title: true,
      rating: true, votes: true, tropes: true, characters: true, guests: true,
    },
  });

  /** epId -> row-ish record kept for the second (edge-cutting) pass */
  interface EpRaw {
    id: string; show: string; season: number; episode: number; title: string;
    rating: number; votes: number;
    rawTropes: string[]; keys: string[];   // keys = pass-1 resolved trope keys
    castSlugs: string[]; rawGuests: string[];
  }
  const epRaw: EpRaw[] = [];
  /** show -> Σ ratings / n — for show node scores */
  const showRating = new Map<string, { sum: number; n: number }>();

  /** slug|show -> episodes casting the slug in that show */
  const epAppearPair = new Map<string, number>();
  /** tropeKey|show -> episodes playing the trope in that show */
  const playPair = new Map<string, number>();
  /** normalized "a|b" (a<b) -> co-tagged episode count */
  const pairVotesE = new Map<string, number>();
  /** slug -> partner -> shared episodes */
  const duoVotes = new Map<string, Map<string, number>>();

  for (const e of epRows) {
    s.showEps.set(e.show, (s.showEps.get(e.show) || 0) + 1);
    {
      const sr = showRating.get(e.show) || { sum: 0, n: 0 };
      sr.sum += e.rating || 0; sr.n += 1;
      showRating.set(e.show, sr);
    }

    // resolved trope tags
    const epKeys: string[] = [];
    const seenT = new Set<string>();
    const rawTropes: string[] = [];
    for (const raw of parseJson<string[]>(e.tropes, [])) {
      const str = String(raw ?? '');
      if (str) rawTropes.push(str);
      const k = resolveTrope(str);
      if (k && !seenT.has(k)) { seenT.add(k); epKeys.push(k); }
    }
    if (epKeys.length > 0) {
      s.nTaggedEps++;
      for (const k of epKeys) s.tropeEps.set(k, (s.tropeEps.get(k) || 0) + 1);
      for (const k of epKeys) {
        const kk = `${k}|${e.show}`;
        playPair.set(kk, (playPair.get(kk) || 0) + 1);
      }
      for (let i = 0; i < epKeys.length; i++) {
        for (let j = i + 1; j < epKeys.length; j++) {
          const a = epKeys[i], b = epKeys[j];
          if (a === b) continue;
          const key = a < b ? `${a}|${b}` : `${b}|${a}`;
          pairVotesE.set(key, (pairVotesE.get(key) || 0) + 1);
        }
      }
    }

    // resolved cast slugs
    const castRefs = parseJson<Array<{ slug?: string }>>(e.characters, []);
    const slugs: string[] = [];
    const seenC = new Set<string>();
    for (const ref of castRefs) {
      const slug = ref?.slug;
      if (!slug || seenC.has(slug)) continue;
      seenC.add(slug);
      slugs.push(slug);
    }
    if (slugs.length > 0) {
      s.nCastEps++;
      for (const slug of slugs) {
        s.epFoot.set(slug, (s.epFoot.get(slug) || 0) + 1);
        const ck = `${slug}|${e.show}`;
        epAppearPair.set(ck, (epAppearPair.get(ck) || 0) + 1);
      }
      for (let i = 0; i < slugs.length; i++) {
        for (let j = i + 1; j < slugs.length; j++) {
          const a = slugs[i], b = slugs[j];
          if (a === b) continue;
          let ma = duoVotes.get(a);
          if (!ma) { ma = new Map(); duoVotes.set(a, ma); }
          ma.set(b, (ma.get(b) || 0) + 1);
          let mb = duoVotes.get(b);
          if (!mb) { mb = new Map(); duoVotes.set(b, mb); }
          mb.set(a, (mb.get(a) || 0) + 1);
        }
      }
    }

    // the episode node itself — weight = rating ×10 so a 9.2 episode reads 92
    nodes.set(`episode:${e.id}`, {
      id: `episode:${e.id}`, type: 'episode',
      label: `S${String(e.season).padStart(2, '0')}E${String(e.episode).padStart(2, '0')} ${e.title}`,
      sub: SHOW_META[e.show]?.name || e.show,
      weight: Math.round((e.rating || 0) * 10),
    });
    epRaw.push({
      id: e.id, show: e.show, season: e.season, episode: e.episode, title: e.title,
      rating: e.rating || 0, votes: e.votes || 0,
      rawTropes, keys: epKeys, castSlugs: slugs,
      rawGuests: parseJson<string[]>(e.guests, []).map(g => String(g ?? '').trim()).filter(Boolean),
    });
  }

  // ---- show nodes (episode-backed only — a filmography entry alone
  //      has no screen evidence to show) -----------------------------------
  for (const [show, eps] of s.showEps) {
    const meta = SHOW_META[show];
    nodes.set(`show:${show}`, {
      id: `show:${show}`, type: 'show',
      label: meta?.name || show,
      sub: meta?.year || undefined,
      weight: eps,
      show,
    });
  }

  // ---- characters: nodes + carrier aggregates ---------------------------
  const chars = await ensureCache();
  /** slug -> resolved, deduped trope keys (the char's true Trope DNA) */
  const charTropeKeys = new Map<string, string[]>();
  /** slug -> fandom composite (score input) */
  const charFan = new Map<string, number>();
  /** slug -> narrative bible completeness 0-100 (score input) */
  const charDepth = new Map<string, number>();
  for (const c of chars) {
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const raw of (c.tropes || [])) {
      const str = String(raw ?? '');
      s.acc.tropeMentions.total++;
      const k = resolveTrope(str);
      if (k) {
        if (!seen.has(k)) { seen.add(k); keys.push(k); }
      } else if (s.acc.tropeMentions.samples.size < ACC_SAMPLES) {
        s.acc.tropeMentions.samples.add(str);
      }
    }
    s.acc.tropeMentions.resolved += keys.length;
    {
      let depth = 0;
      if (c.narrative && typeof c.narrative === 'object') {
        const narr = c.narrative as Record<string, unknown>;
        let filled = 0;
        for (const key of NARRATIVE_FIELDS) {
          const v = narr[key];
          if (typeof v === 'string' ? v.trim().length > 0 : v != null) filled++;
        }
        depth = Math.round((filled / NARRATIVE_FIELDS.length) * 100);
      }
      charFan.set(c.slug, c.fanScore || 0);
      charDepth.set(c.slug, depth);
    }
    if (keys.length > 0) {
      charTropeKeys.set(c.slug, keys);
      s.nCarriers++;
      s.franchiseChars.set(c.franchise, (s.franchiseChars.get(c.franchise) || 0) + 1);
      const fc = s.franchiseCarries.get(c.franchise) || [];
      fc.push(keys.length);
      s.franchiseCarries.set(c.franchise, fc);
      for (const k of keys) {
        s.carrierCount.set(k, (s.carrierCount.get(k) || 0) + 1);
        let ff = s.carrierFranchise.get(k);
        if (!ff) { ff = new Map(); s.carrierFranchise.set(k, ff); }
        ff.set(c.franchise, (ff.get(c.franchise) || 0) + 1);
      }
    }
    nodes.set(`character:${c.slug}`, {
      id: `character:${c.slug}`, type: 'character', label: c.name.split(' / ')[0],
      sub: c.franchise, weight: c.fanScore || Math.min(20, c.showCount * 2),
      slug: c.slug, hasImage: c.hasImage,
      imagePath: c.imagePath ?? null, btvaImage: c.btvaImage ?? null,
    });
  }

  // ---- voice actors — the casting half of the vault (3.0) ----------------
  // Character.voiceCast (per-VA show credits) is the authoritative source;
  // per-show filmography vas[] then the flat voiceActors list are fallbacks
  // so every credit the vault holds becomes a wire. Edge weight = casting
  // canon: 1 + log2(#shows voiced together), capped 4 — Conroy↔Batman is a
  // stronger wire than a one-episode guest, and it says so honestly.
  const vaNorm = (name: string) => name
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  /** placeholder credits ("No Voice Actor") are data hygiene, not people */
  const isPlaceholderVa = (name: string) =>
    /^(no voice actor|none|unknown|n\/a|not credited|various)$/i.test(name.trim());
  /** vaId -> { label, roles: charSlug -> shows voiced } */
  const vaRoles = new Map<string, { label: string; roles: Map<string, number> }>();
  /** normalized VA name -> vaId (guest-credit join index) */
  const vaNameIndex = new Map<string, string>();
  const addVaCredit = (rawName: string, slug: string, shows: number) => {
    const name = String(rawName ?? '').trim();
    if (!name || shows <= 0 || isPlaceholderVa(name) || !nodes.has(`character:${slug}`)) return;
    const id = `va:${vaNorm(name)}`;
    let rec = vaRoles.get(id);
    if (!rec) {
      rec = { label: name, roles: new Map() };
      vaRoles.set(id, rec);
      const nk = vaNorm(name);
      if (!vaNameIndex.has(nk)) vaNameIndex.set(nk, id);
    }
    rec.roles.set(slug, Math.max(rec.roles.get(slug) || 0, shows));
  };
  for (const c of chars) {
    const vc = c.voiceCast as { cast?: Array<{ name?: string; count?: number; shows?: unknown[] }> } | null;
    if (vc && Array.isArray(vc.cast) && vc.cast.length > 0) {
      for (const entry of vc.cast) {
        if (!entry?.name) continue;
        const n = typeof entry.count === 'number' && entry.count > 0
          ? entry.count
          : Array.isArray(entry.shows) ? entry.shows.length : 1;
        addVaCredit(entry.name, c.slug, n);
        s.acc.voiceCredits.fromCast++;
      }
    } else {
      const fromShows = new Map<string, number>();
      for (const sh of (c.shows || [])) {
        for (const v of (sh?.vas || [])) {
          const nm = typeof v === 'string' ? v.trim() : '';
          if (nm) fromShows.set(nm, (fromShows.get(nm) || 0) + 1);
        }
      }
      if (fromShows.size > 0) {
        for (const [nm, n] of fromShows) { addVaCredit(nm, c.slug, n); s.acc.voiceCredits.fromShows++; }
      } else {
        for (const v of (c.voiceActors || [])) {
          const nm = typeof v === 'string' ? v.trim() : '';
          if (nm) { addVaCredit(nm, c.slug, 1); s.acc.voiceCredits.fromFlat++; }
        }
      }
    }
  }
  for (const [id, rec] of vaRoles) {
    nodes.set(id, { id, type: 'va', label: rec.label, weight: rec.roles.size });
    for (const [slug, n] of rec.roles) {
      const w = Math.min(4, Math.round((1 + Math.log2(Math.max(1, n))) * 100) / 100);
      link(adjacency, id, `character:${slug}`, 'voices', w, n,
        undefined, `voiced across ${n} show${n === 1 ? '' : 's'}`);
    }
  }

  // ---- episode wiring — hosts · featured · tagged · guests (3.0) ----------
  // Every cut is integrity-audited: a cast slug that resolves to no vault
  // character, a tag that matches no dictionary row, a guest credit that
  // matches no known VA — all tallied, sampled and reported by brainMeasure().
  const epVotes = new Map<string, number>();
  for (const ep of epRaw) {
    const epId = `episode:${ep.id}`;
    epVotes.set(epId, ep.votes);
    const showNode = `show:${ep.show}`;
    if (nodes.has(showNode)) {
      link(adjacency, epId, showNode, 'hosts', 0.5, 1,
        undefined, `${SHOW_META[ep.show]?.name || ep.show} episode`);
    }
    for (const slug of ep.castSlugs) {
      s.acc.castRefs.total++;
      if (nodes.has(`character:${slug}`)) {
        s.acc.castRefs.resolved++;
        link(adjacency, epId, `character:${slug}`, 'featured', 0.4, 1);
      } else if (s.acc.castRefs.samples.size < ACC_SAMPLES) {
        s.acc.castRefs.samples.add(slug);
      }
    }
    for (const raw of ep.rawTropes) {
      s.acc.epTags.total++;
      if (resolveTrope(raw)) {
        s.acc.epTags.resolved++;
      } else if (s.acc.epTags.samples.size < ACC_SAMPLES) {
        s.acc.epTags.samples.add(raw);
      }
    }
    for (const k of ep.keys) {
      link(adjacency, epId, `trope:${k}`, 'tagged', 0.4, 1);
    }
    for (const g of ep.rawGuests) {
      s.acc.guests.total++;
      const va = vaNameIndex.get(vaNorm(g));
      if (va) {
        s.acc.guests.resolved++;
        link(adjacency, epId, va, 'guests', 0.6, 1);
      } else if (s.acc.guests.samples.size < ACC_SAMPLES) {
        s.acc.guests.samples.add(g);
      }
    }
  }

  // ---- carries — rare tropes are the informative ones -------------------
  // carrying "The Ace" (700 carriers) says nothing; a 12-carrier trope
  // places the character precisely. The claim "this character carries it"
  // is smoothed against the vault base rate exactly like behavioral kinds:
  // sal = log2((1 + 0.5) / (deg/N + 0.5)) — monotone in rarity, bounded at
  // ~1.6 bits, so a single-source wiki label can never outrank filmed
  // episodes (duos reach ~17 bits). No lift badge: the honest claim is the
  // carrier count, not a probability.
  for (const [slug, keys] of charTropeKeys) {
    const id = `character:${slug}`;
    for (const k of keys) {
      const deg = s.carrierCount.get(k) || 1;
      const base = deg / Math.max(1, s.nCarriers);
      const sal = Math.max(0.15, salienceBits(1, base));
      link(adjacency, id, `trope:${k}`, 'carries', Math.round(sal * 100) / 100, 1);
    }
  }

  // ---- appears — char ↔ show, lifted against both footprints ------------
  // one edge per pair: episode co-cast evidence when it exists, else a
  // plain filmography edge (w = 1, no lift claimed — no episodes, no proof).
  const filmoLinked = new Set<string>();
  const nCast = Math.max(1, s.nCastEps);
  for (const [ck, obs] of epAppearPair) {
    const [slug, show] = ck.split('|');
    if (!nodes.has(`character:${slug}`) || !nodes.has(`show:${show}`)) continue;
    filmoLinked.add(`${slug}|${show}`);
    const exp = ((s.epFoot.get(slug) || 0) * (s.showEps.get(show) || 0)) / nCast;
    const sal = salienceBits(obs, exp);
    link(adjacency, `character:${slug}`, `show:${show}`, 'appears',
      Math.max(0.15, sal), obs, liftBadge(sal));
  }
  for (const c of chars) {
    for (const sRec of (c.shows || [])) {
      const show = sRec?.show;
      if (!show || !nodes.has(`show:${show}`)) continue;
      const key = `${c.slug}|${show}`;
      if (filmoLinked.has(key)) continue;
      link(adjacency, `character:${c.slug}`, `show:${show}`, 'appears', 1, 0);
    }
  }

  // ---- bond — typed canon relationships (no null model; canon is canon) --
  for (const c of chars) {
    for (const r of (c.relationships || [])) {
      const slug = r?.slug;
      if (!slug) continue;
      s.acc.bonds.total++;
      if (slug === c.slug) continue;
      const other = `character:${slug}`;
      if (!nodes.has(other)) {
        if (s.acc.bonds.samples.size < ACC_SAMPLES) s.acc.bonds.samples.add(slug);
        continue; // relationship to a non-vault name
      }
      s.acc.bonds.resolved++;
      // NB: the relationship rows are {slug, type, note} — `type` is the bond
      // kind (opposition, ally…). 2.5 read a nonexistent `kind` field, which
      // silently flattened every bond to "linked" and lost the typed graph.
      link(adjacency, `character:${c.slug}`, other, 'bond', 2, 1,
        undefined, String(r?.type || 'linked'));
    }
  }

  // ---- duos — screen chemistry, lifted against both footprints -----------
  // Expected shared episodes under independence: eps_a × eps_b / N_cast.
  // Two ubiquitous characters sharing a table read is chance; two homebodies
  // sharing 25 episodes is chemistry. obs ≥ 2 kills one-off noise.
  const DUOS_PER_CHAR = 8;
  const duoPairs = new Map<string, { n: number; sal: number }>();
  for (const [slug, partners] of duoVotes) {
    if (!nodes.has(`character:${slug}`)) continue;
    const fa = s.epFoot.get(slug) || 0;
    const ranked: Array<{ o: string; n: number; sal: number }> = [];
    for (const [o, n] of partners) {
      if (!nodes.has(`character:${o}`) || n < 2) continue;
      const fb = s.epFoot.get(o) || 0;
      const exp = (fa * fb) / nCast;
      ranked.push({ o, n, sal: salienceBits(n, exp) });
    }
    ranked.sort((x, y) => y.sal - x.sal);
    for (const { o, n, sal } of ranked.slice(0, DUOS_PER_CHAR)) {
      const key = slug < o ? `${slug}|${o}` : `${o}|${slug}`;
      const prev = duoPairs.get(key);
      if (!prev || sal > prev.sal) duoPairs.set(key, { n, sal });
    }
  }
  for (const [key, { n, sal }] of duoPairs) {
    const [a, b] = key.split('|');
    link(adjacency, `character:${a}`, `character:${b}`, 'duo',
      Math.max(0.1, Math.round(sal * 100) / 100), n, liftBadge(sal),
      `${n} episode${n === 1 ? '' : 's'} together`);
  }

  // ---- plays — trope ↔ show, lifted against both footprints --------------
  const nTagged = Math.max(1, s.nTaggedEps);
  for (const [kk, obs] of playPair) {
    const [k, show] = kk.split('|');
    if (!nodes.has(`trope:${k}`) || !nodes.has(`show:${show}`)) continue;
    const exp = ((s.tropeEps.get(k) || 0) * (s.showEps.get(show) || 0)) / nTagged;
    const sal = salienceBits(obs, exp);
    link(adjacency, `trope:${k}`, `show:${show}`, 'plays',
      Math.max(0.15, Math.round(sal * 100) / 100), obs, liftBadge(sal));
  }

  // ---- trope↔trope companions — two populations, each lifted -------------
  // screen co-tags (episodes that play both) count full; corpus co-carriage
  // (characters that carry both) counts half — screen truth is the truth.
  const PAIRS_PER_TROPE = 6;
  /** normalized "a|b" -> { obsE, obsC } */
  const pairEvidence = new Map<string, { obsE: number; obsC: number }>();
  for (const [key, obsE] of pairVotesE) {
    let e = pairEvidence.get(key);
    if (!e) { e = { obsE: 0, obsC: 0 }; pairEvidence.set(key, e); }
    e.obsE = obsE;
  }
  for (const [, keys] of charTropeKeys) {
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        const a = keys[i], b = keys[j];
        if (a === b) continue;
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        let e = pairEvidence.get(key);
        if (!e) { e = { obsE: 0, obsC: 0 }; pairEvidence.set(key, e); }
        e.obsC++;
      }
    }
  }
  const pairSal = new Map<string, number>();
  const pairN = new Map<string, number>();
  for (const [key, { obsE, obsC }] of pairEvidence) {
    if (obsE + obsC < 2) continue; // single sightings carry no weight
    const [a, b] = key.split('|');
    const expE = ((s.tropeEps.get(a) || 0) * (s.tropeEps.get(b) || 0)) / nTagged;
    const expC = ((s.carrierCount.get(a) || 0) * (s.carrierCount.get(b) || 0)) / Math.max(1, s.nCarriers);
    const sal = salienceBits(obsE, expE) + 0.5 * salienceBits(obsC, expC);
    pairSal.set(key, sal);
    pairN.set(key, obsE + obsC);
  }
  const companionRank = new Map<string, Array<{ o: string; sal: number; n: number }>>();
  for (const [key, sal] of pairSal) {
    const [a, b] = key.split('|');
    const n = pairN.get(key) || 0;
    for (const [self, other] of [[a, b], [b, a]] as Array<[string, string]>) {
      let arr = companionRank.get(self);
      if (!arr) { arr = []; companionRank.set(self, arr); }
      arr.push({ o: other, sal, n });
    }
  }
  const linkedPairs = new Set<string>();
  for (const [k, arr] of companionRank) {
    if (!tropeKeySet.has(k)) continue;
    arr.sort((x, y) => y.sal - x.sal);
    for (const { o, sal, n } of arr.slice(0, PAIRS_PER_TROPE)) {
      const key = k < o ? `${k}|${o}` : `${o}|${k}`;
      if (linkedPairs.has(key)) continue;
      linkedPairs.add(key);
      link(adjacency, `trope:${k}`, `trope:${o}`, 'pairs',
        Math.max(0.1, Math.round(sal * 100) / 100), n, liftBadge(sal));
    }
  }

  // ---- scores — every node leaves build() with a sheet (3.0) --------------
  // Formulas (within-type percentiles — a character is measured against
  // characters, never against tropes):
  //   character  brain = .35·conn + .25·fan + .25·screen + .15·depth
  //   trope      brain = .50·conn + .30·spreadPct + .20·usagePct
  //   show       brain = conn (+ screen = episode-count pct, rating = mean)
  //   va         brain = conn (roles carried in the sheet)
  //   episode    brain = rating ×10 — the archive's own measurement, unchanged
  const degOf = new Map<string, number>();
  const wdegOf = new Map<string, number>();
  const kindsOf = new Map<string, number>();
  for (const id of nodes.keys()) {
    const adj = adjacency.get(id) || [];
    let wsum = 0;
    const kinds = new Set<string>();
    for (const ed of adj) { wsum += ed.w; kinds.add(ed.kind); }
    degOf.set(id, adj.length);
    wdegOf.set(id, wsum);
    kindsOf.set(id, kinds.size);
  }
  /** share of peers strictly below v — 0..100 */
  const pctIn = (sorted: number[], v: number): number => {
    let lo = 0, hi = sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < v) lo = mid + 1; else hi = mid; }
    return Math.round((lo / Math.max(1, sorted.length)) * 100);
  };
  const distOf = (t: BrainNodeType, pick: (n: BrainNode) => number) =>
    [...nodes.values()].filter(n => n.type === t).map(pick).sort((x, y) => x - y);
  const charWdegS = distOf('character', n => wdegOf.get(n.id) || 0);
  const charFootS = distOf('character', n => s.epFoot.get(n.slug!) || 0);
  const tropeWdegS = distOf('trope', n => wdegOf.get(n.id) || 0);
  const tropeCarriersS = distOf('trope', n => s.carrierCount.get(n.key!) || 0);
  const tropeUsageS = distOf('trope', n => n.weight);
  const showWdegS = distOf('show', n => wdegOf.get(n.id) || 0);
  const showEpsS = distOf('show', n => s.showEps.get(n.show!) || 0);
  const vaWdegS = distOf('va', n => wdegOf.get(n.id) || 0);
  const epWdegS = distOf('episode', n => wdegOf.get(n.id) || 0);

  for (const n of nodes.values()) {
    const deg = degOf.get(n.id) || 0;
    const wdeg = Math.round((wdegOf.get(n.id) || 0) * 100) / 100;
    const kinds = kindsOf.get(n.id) || 0;
    if (n.type === 'character' && n.slug) {
      const conn = pctIn(charWdegS, wdegOf.get(n.id) || 0);
      const fan = charFan.get(n.slug) || 0;
      const screen = pctIn(charFootS, s.epFoot.get(n.slug) || 0);
      const depth = charDepth.get(n.slug) || 0;
      n.score = {
        brain: Math.min(100, Math.round(0.35 * conn + 0.25 * fan + 0.25 * screen + 0.15 * depth)),
        conn, fan, screen, depth, deg, wdeg, kinds,
      };
    } else if (n.type === 'trope' && n.key) {
      const conn = pctIn(tropeWdegS, wdegOf.get(n.id) || 0);
      const carriers = s.carrierCount.get(n.key) || 0;
      n.score = {
        brain: Math.min(100, Math.round(
          0.5 * conn
          + 0.3 * pctIn(tropeCarriersS, carriers)
          + 0.2 * pctIn(tropeUsageS, n.weight))),
        conn, usage: n.weight, carriers, epsTagged: s.tropeEps.get(n.key) || 0, deg, wdeg, kinds,
      };
    } else if (n.type === 'show' && n.show) {
      const conn = pctIn(showWdegS, wdegOf.get(n.id) || 0);
      const eps = s.showEps.get(n.show) || 0;
      const sr = showRating.get(n.show);
      n.score = {
        brain: conn, conn, screen: pctIn(showEpsS, eps), eps,
        rating: sr && sr.n > 0 ? Math.round((sr.sum / sr.n) * 10) / 10 : undefined,
        deg, wdeg, kinds,
      };
    } else if (n.type === 'va') {
      const conn = pctIn(vaWdegS, wdegOf.get(n.id) || 0);
      n.score = { brain: conn, conn, roles: n.weight, deg, wdeg, kinds };
    } else if (n.type === 'episode') {
      const rating = Math.round((n.weight / 10) * 10) / 10;
      n.score = {
        brain: n.weight, conn: pctIn(epWdegS, wdegOf.get(n.id) || 0),
        rating, votes: epVotes.get(n.id) || 0, deg, wdeg, kinds,
      };
    }
  }

  // ---- search index -------------------------------------------------------
  s.suggestIndex = [...nodes.values()].map(n => ({
    id: n.id, labelLower: n.label.toLowerCase(), type: n.type, weight: n.weight,
  }));

  s.census = {
    characters: [...nodes.values()].filter(n => n.type === 'character').length,
    tropes: [...nodes.values()].filter(n => n.type === 'trope').length,
    shows: [...nodes.values()].filter(n => n.type === 'show').length,
    vas: [...nodes.values()].filter(n => n.type === 'va').length,
    episodes: [...nodes.values()].filter(n => n.type === 'episode').length,
    edges: s.edgeCount,
  };
  s.loaded = true;
}

async function ensureBrain(): Promise<BrainState> {
  const s = state();
  if (s.loaded) return s;
  if (!s.loading) s.loading = build().finally(() => { s.loading = null; });
  await s.loading;
  return s;
}

/** Adjacency as a set — bridge checks in insights hammer this. */
function adjSet(s: BrainState, id: string): Set<string> {
  let set = s.adjSets.get(id);
  if (!set) {
    set = new Set((s.adjacency.get(id) || []).map(e => e.to));
    s.adjSets.set(id, set);
  }
  return set;
}

// ---------------------------------------------------------------------------
// query surface
// ---------------------------------------------------------------------------

export interface BrainSubgraph {
  nodes: BrainNode[];
  edges: BrainEdge[];
  center: string | null;
}

/** Budgeted induced subgraph: keeps only edges whose BOTH endpoints were
 *  selected, capped for a readable canvas. Sorted by salience. */
function induced(s: BrainState, ids: Set<string>, cap: number): BrainEdge[] {
  const out: BrainEdge[] = [];
  for (const id of ids) {
    for (const e of s.adjacency.get(id) || []) {
      if (!ids.has(e.to)) continue;
      // undirected dedupe: keep when id < to (string order)
      if (id < e.to) out.push({ a: id, b: e.to, kind: e.kind, w: e.w, n: e.n, lift: e.lift, label: e.label });
    }
  }
  out.sort((x, y) => y.w - x.w);
  return out.slice(0, cap);
}

/** The brain at a glance — the most-connected vault faces, the most-used
 *  tropes and every series, with the edges among them. The landing graph
 *  before a center is picked. */
export async function brainOverview(): Promise<BrainSubgraph> {
  const s = await ensureBrain();
  const chars = [...s.nodes.values()].filter(n => n.type === 'character').sort((a, b) => b.weight - a.weight).slice(0, 18);
  const tropes = [...s.nodes.values()].filter(n => n.type === 'trope').sort((a, b) => b.weight - a.weight).slice(0, 18);
  const shows = [...s.nodes.values()].filter(n => n.type === 'show').sort((a, b) => b.weight - a.weight);
  const vas = [...s.nodes.values()].filter(n => n.type === 'va').sort((a, b) => b.weight - a.weight).slice(0, 12);
  const ids = new Set([...chars, ...tropes, ...shows, ...vas].map(n => n.id));
  return { nodes: [...chars, ...tropes, ...shows, ...vas], edges: induced(s, ids, 260), center: null };
}

/** The local graph around one node. Depth 1 takes the strongest neighbors
 *  (salience-sorted, budgeted); depth 2 lets each frontier node contribute a
 *  few of its own. Type filters let the canvas focus without rebuilding. */
export async function brainNeighborhood(
  centerId: string,
  opts: { depth?: 1 | 2; types?: BrainNodeType[]; budget?: number } = {},
): Promise<BrainSubgraph | null> {
  const s = await ensureBrain();
  const center = s.nodes.get(centerId);
  if (!center) return null;
  const depth = opts.depth === 2 ? 2 : 1;
  const budget = Math.min(140, Math.max(20, opts.budget ?? 90));
  const typeAllow: Set<BrainNodeType> | null = opts.types && opts.types.length > 0 && opts.types.length < 5
    ? new Set(opts.types) : null;

  const picked = new Set<string>([centerId]);
  const pickBest = (id: string, n: number, exclude: Set<string>) => {
    const list = (s.adjacency.get(id) || [])
      .filter(e => {
        const node = s.nodes.get(e.to);
        if (!node) return false; // dangling target (shouldn't happen; guard)
        if (exclude.has(e.to)) return false;
        return !typeAllow || typeAllow.has(node.type);
      })
      .sort((x, y) => y.w - x.w);
    const out: string[] = [];
    for (const e of list) {
      if (picked.size >= budget + 1) break;
      if (picked.has(e.to)) continue;
      picked.add(e.to);
      out.push(e.to);
      if (out.length >= n) break;
    }
    return out;
  };

  // depth 1 — the center's most meaningful connections
  const frontier = pickBest(centerId, Math.min(46, budget), new Set([centerId]));
  // depth 2 — each neighbor contributes a few of its own
  if (depth === 2) {
    const done = new Set<string>([centerId, ...frontier]);
    for (const f of [...frontier]) {
      if (picked.size >= budget + 1) break;
      const allow = new Set(done);
      pickBest(f, 4, allow);
    }
  }

  const nodes = [...picked].map(id => s.nodes.get(id)!).filter(Boolean);
  return { nodes, edges: induced(s, picked, 300), center: centerId };
}

export interface BrainPath {
  found: boolean;
  hops: Array<{ node: BrainNode; via?: BrainEdgeKind; label?: string }>;
  nodes: BrainNode[];
  edges: BrainEdge[];
  /** the strongest-evidence route — same shape as the shortest chain, null
   *  when the shortest route already IS the strongest */
  salient?: {
    hops: BrainPath['hops'];
    nodes: BrainNode[];
    edges: BrainEdge[];
  } | null;
}

/** Shortest hop chain between any two nodes — BFS over the full graph.
 *  The Obsidian "how is X connected to Y" answer: Batman → carries →
 *  Anti-Villain → pairs → Knight Templar → carried by → Doctor Doom. */
export async function brainPath(fromId: string, toId: string): Promise<BrainPath> {
  const s = await ensureBrain();
  const from = s.nodes.get(fromId);
  const to = s.nodes.get(toId);
  if (!from || !to) return { found: false, hops: [], nodes: [], edges: [], salient: null };
  if (fromId === toId) {
    return { found: true, hops: [{ node: from }], nodes: [from], edges: [], salient: null };
  }

  const prev = new Map<string, { from: string; kind: BrainEdgeKind; w: number; n?: number; lift?: number; label?: string }>();
  const seen = new Set<string>([fromId]);
  let queue = [fromId];
  let found = false;
  while (queue.length > 0 && !found) {
    const next: string[] = [];
    for (const cur of queue) {
      for (const e of s.adjacency.get(cur) || []) {
        if (seen.has(e.to)) continue;
        seen.add(e.to);
        prev.set(e.to, { from: cur, kind: e.kind, w: e.w, n: e.n, lift: e.lift, label: e.label });
        if (e.to === toId) { found = true; break; }
        next.push(e.to);
      }
      if (found) break;
    }
    queue = next;
  }
  if (!found) return { found: false, hops: [], nodes: [], edges: [], salient: null };

  // reconstruct the shortest chain
  const chain: string[] = [toId];
  let cursor = toId;
  while (cursor !== fromId) {
    const p = prev.get(cursor);
    if (!p) break;
    cursor = p.from;
    chain.unshift(cursor);
  }
  const hops: BrainPath['hops'] = [];
  for (let i = 0; i < chain.length; i++) {
    const node = s.nodes.get(chain[i])!;
    if (i === 0) { hops.push({ node }); continue; }
    const p = prev.get(chain[i])!;
    hops.push({ node, via: p.kind, label: p.label });
  }
  const nodes = chain.map(id => s.nodes.get(id)!);
  const edges: BrainEdge[] = [];
  for (let i = 1; i < chain.length; i++) {
    const p = prev.get(chain[i])!;
    edges.push({ a: p.from, b: chain[i], kind: p.kind, w: p.w, n: p.n, lift: p.lift, label: p.label });
  }

  // ---- the strongest route: Dijkstra over evidence costs ------------------
  // cost per edge = 1 / (1 + salience) — strong edges are nearly free, hub
  // noise is expensive, so the chain the brain prefers is the one where
  // every hop carries actual evidence. Hops capped so it can't wander.
  const MAX_HOPS = 8;
  const cost = new Map<string, number>([[fromId, 0]]);
  const hopsTaken = new Map<string, number>([[fromId, 0]]);
  const prevS = new Map<string, { from: string; kind: BrainEdgeKind; w: number; n?: number; lift?: number; label?: string }>();
  // array-based binary min-heap — the graph is ~10⁴ nodes, so this is enough
  const heap: Array<{ id: string; c: number }> = [{ id: fromId, c: 0 }];
  const push = (n: { id: string; c: number }) => {
    heap.push(n);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p].c <= heap[i].c) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = (): { id: string; c: number } | undefined => {
    if (heap.length === 0) return undefined;
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l].c < heap[m].c) m = l;
        if (r < heap.length && heap[r].c < heap[m].c) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  while (heap.length > 0) {
    const cur = pop()!;
    const dc = cost.get(cur.id) ?? Infinity;
    if (cur.c > dc + 1e-12) continue; // stale heap entry
    if (cur.id === toId) break;
    const ch = hopsTaken.get(cur.id) ?? 0;
    if (ch >= MAX_HOPS) continue;
    for (const e of s.adjacency.get(cur.id) || []) {
      const step = 1 / (1 + Math.max(0, e.w));
      const nc = cur.c + step;
      const nh = ch + 1;
      if (nh > MAX_HOPS) continue;
      if (nc < (cost.get(e.to) ?? Infinity) - 1e-12) {
        cost.set(e.to, nc);
        hopsTaken.set(e.to, nh);
        prevS.set(e.to, { from: cur.id, kind: e.kind, w: e.w, n: e.n, lift: e.lift, label: e.label });
        push({ id: e.to, c: nc });
      }
    }
  }

  let salient: BrainPath['salient'] = null;
  if (prevS.has(toId)) {
    const chainS: string[] = [toId];
    let c2 = toId;
    while (c2 !== fromId) {
      const p = prevS.get(c2);
      if (!p) break;
      c2 = p.from;
      chainS.unshift(c2);
    }
    const same = chainS.length === chain.length && chainS.every((id, i) => id === chain[i]);
    if (!same) {
      const hopsS: BrainPath['hops'] = [];
      for (let i = 0; i < chainS.length; i++) {
        const node = s.nodes.get(chainS[i])!;
        if (i === 0) { hopsS.push({ node }); continue; }
        const p = prevS.get(chainS[i])!;
        hopsS.push({ node, via: p.kind, label: p.label });
      }
      const nodesS = chainS.map(id => s.nodes.get(id)!);
      const edgesS: BrainEdge[] = [];
      for (let i = 1; i < chainS.length; i++) {
        const p = prevS.get(chainS[i])!;
        edgesS.push({ a: p.from, b: chainS[i], kind: p.kind, w: p.w, n: p.n, lift: p.lift, label: p.label });
      }
      salient = { hops: hopsS, nodes: nodesS, edges: edgesS };
    }
  }

  return { found: true, hops, nodes, edges, salient };
}

/** Node search for the graph picker — substring over labels, ranked by
 *  weight so the most-connected vault faces surface first. */
export async function brainSuggest(q: string, limit = 8): Promise<BrainNode[]> {
  const s = await ensureBrain();
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  const starts: BrainNode[] = [];
  const contains: BrainNode[] = [];
  for (const rec of s.suggestIndex) {
    if (rec.labelLower.startsWith(needle)) {
      const n = s.nodes.get(rec.id)!;
      if (n) starts.push(n);
    } else if (rec.labelLower.includes(needle)) {
      const n = s.nodes.get(rec.id)!;
      if (n) contains.push(n);
    }
  }
  const rank = (a: BrainNode, b: BrainNode) => b.weight - a.weight || a.label.localeCompare(b.label);
  return [...starts.sort(rank), ...contains.sort(rank)].slice(0, limit);
}

export async function brainStats(): Promise<BrainState['census'] & { topHubs: BrainNode[] }> {
  const s = await ensureBrain();
  const hubs = [...s.nodes.values()]
    .map(n => ({ n, deg: (s.adjacency.get(n.id) || []).length }))
    .sort((a, b) => b.deg - a.deg)
    .slice(0, 5)
    .map(x => x.n);
  return { ...s.census, topHubs: hubs };
}

// ---------------------------------------------------------------------------
// insights — the brain's derived judgments, not just its stored facts
// ---------------------------------------------------------------------------

export interface BrainInsight {
  /** one human sentence the brain is willing to defend */
  text: string;
  /** node id the claim points at — clicking navigates there */
  to?: string;
  /** lift when the claim is a beyond-chance pairing */
  lift?: number;
}

export interface BrainInsights {
  id: string;
  type: BrainNodeType;
  label: string;
  /** pairings that beat chance — "shared screen with X, 13× more likely" */
  signature: BrainInsight[];
  /** "the only known bridge between X and Y" — structural brokerage */
  bridges: BrainInsight[];
  /** concentration the node didn't choose but the data did */
  enrichment: BrainInsight[];
  /** how the node deviates from its peers */
  anomaly: BrainInsight[];
  /** where the two ledgers meet — fan rank vs episode-quality delta */
  verdict: BrainInsight[];
}

function median(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** What the brain has worked out about one node — the derived layer no
 *  co-occurrence store can offer: which pairings are real, where the node
 *  sits structurally, and how it deviates from its own kind. */
export async function brainInsights(id: string): Promise<BrainInsights | null> {
  const s = await ensureBrain();
  const node = s.nodes.get(id);
  if (!node) return null;

  // ---- signature: strongest evidence-backed pairings ----------------------
  // a portfolio, not a monotone dump — max 2 claims per edge kind, so one
  // category of evidence can't crowd out the rest of the story.
  const signature: BrainInsight[] = [];
  const others = (s.adjacency.get(id) || [])
    .map(e => ({ e, n: s.nodes.get(e.to) }))
    .filter(x => x.n)
    .sort((x, y) => y.e.w - x.e.w);
  const PER_KIND = 2;
  const kindTaken = new Map<BrainEdgeKind, number>();
  const take = (kind: BrainEdgeKind): boolean => {
    const t = kindTaken.get(kind) || 0;
    if (t >= PER_KIND) return false;
    kindTaken.set(kind, t + 1);
    return true;
  };
  for (const { e, n } of others) {
    if (signature.length >= 6) break;
    if (e.kind === 'bond') {
      if (!take('bond')) continue;
      signature.push({
        text: `Canon bond with ${n!.label} — ${e.label || 'linked'}.`,
        to: e.to,
      });
      continue;
    }
    if (e.kind === 'voices') {
      // casting canon — a vault of casting lives or dies by these claims
      if (!take('voices')) continue;
      const nShows = e.n || 1;
      signature.push({
        text: node.type === 'va'
          ? `Voices ${n!.label} — across ${nShows} show${nShows === 1 ? '' : 's'}.`
          : `Voiced by ${n!.label} — across ${nShows} show${nShows === 1 ? '' : 's'}.`,
        to: e.to,
      });
      continue;
    }
    if (e.kind === 'carries') {
      // attributive: ranked by damped rarity; the carrier count is the claim
      if (!take('carries')) continue;
      const deg = s.carrierCount.get(n!.key!) || 0;
      const unit = deg === 1 ? 'vault character does' : 'vault characters do';
      if (node.type === 'character') {
        signature.push({
          text: `Carries ${n!.label} — only ${deg.toLocaleString()} ${unit}.`,
          to: e.to,
        });
      } else {
        signature.push({
          text: `Carried by ${n!.label}${deg <= 15 ? ' — one of only a handful of carriers' : ''}.`,
          to: e.to,
        });
      }
      continue;
    }
    // behavioral kinds must beat chance before the brain will defend them
    const lift = e.lift ?? 0;
    if (lift < 1.15) continue;
    if (!take(e.kind)) continue;
    const bits = fmtX(lift);
    if (e.kind === 'duo') {
      signature.push({
        text: `Shared screen with ${n!.label} — ${e.n || 0} episodes together, ${bits}× more likely than chance.`,
        to: e.to, lift,
      });
    } else if (e.kind === 'pairs') {
      signature.push({
        text: `Plays with ${n!.label} — ${bits}× more likely to share a stage than chance.`,
        to: e.to, lift,
      });
    } else if (e.kind === 'appears') {
      const eps = e.n || 0;
      if (node.type === 'character') {
        signature.push({
          text: `Appears in ${n!.label}${eps ? ` — ${eps.toLocaleString()} episode${eps === 1 ? '' : 's'}, ${bits}× chance` : ' (filmography)'}.`,
          to: e.to, lift: eps ? lift : undefined,
        });
      } else {
        signature.push({
          text: `${n!.label} appears here — ${eps.toLocaleString()} episode${eps === 1 ? '' : 's'}, ${bits}× chance.`,
          to: e.to, lift,
        });
      }
    } else if (e.kind === 'plays') {
      const eps = e.n || 0;
      signature.push({
        text: node.type === 'show'
          ? `Plays ${n!.label} — ${eps.toLocaleString()} episode${eps === 1 ? '' : 's'}, ${bits}× chance.`
          : `Played in ${n!.label} — ${eps.toLocaleString()} episode${eps === 1 ? '' : 's'}, ${bits}× chance.`,
        to: e.to, lift,
      });
    }
  }

  // ---- bridges: pairs this node uniquely connects -------------------------
  // both endpoints must have a life outside this pairing (adjacency ≥ 3) —
  // otherwise every character is trivially the sole bridge between its own
  // private tropes, and the claim means nothing.
  const bridges: BrainInsight[] = [];
  const near = others
    .filter(x => x.e.w >= 0.3 && x.n && (s.adjacency.get(x.e.to) || []).length >= 3)
    .slice(0, 24)
    .map(x => ({ id: x.e.to, w: x.e.w, n: x.n! }));
  if (near.length >= 2) {
    const seenBridges = new Set<string>();
    const candidates: Array<{ text: string; strength: number }> = [];
    for (let i = 0; i < near.length; i++) {
      for (let j = i + 1; j < near.length; j++) {
        const x = near[i], y = near[j];
        if (adjSet(s, x.id).has(y.id)) continue; // they know each other
        const bkey = x.id < y.id ? `${x.id}|${y.id}` : `${y.id}|${x.id}`;
        if (seenBridges.has(bkey)) continue;
        seenBridges.add(bkey);
        candidates.push({
          text: `The only known bridge between ${x.n.label} and ${y.n.label}.`,
          strength: Math.min(x.w, y.w),
        });
      }
    }
    candidates.sort((a, b) => b.strength - a.strength);
    for (const c of candidates.slice(0, 6)) bridges.push({ text: c.text });
  }

  // ---- enrichment: concentration the data found, not the canon ----------
  const enrichment: BrainInsight[] = [];
  if (node.type === 'trope' && node.key) {
    const carriers = s.carrierCount.get(node.key) || 0;
    const ff = s.carrierFranchise.get(node.key);
    if (ff && carriers >= 5) {
      const [topFr, topN] = [...ff.entries()].sort((a, b) => b[1] - a[1])[0];
      const share = topN / carriers;
      const base = (s.franchiseChars.get(topFr) || 0) / Math.max(1, s.census.characters);
      const boost = base > 0 ? share / base : 0;
      if (share >= 0.35 && boost >= 2) {
        enrichment.push({
          text: `${Math.round(share * 100)}% of its ${carriers.toLocaleString()} carriers come from ${topFr} media — ${fmtX(boost)}× the vault rate.${share >= 0.5 ? ' A signature trope of the franchise.' : ''}`,
        });
      }
    }
  }
  if (node.type === 'character' && node.slug) {
    const keys = (s.adjacency.get(id) || []).filter(e => e.kind === 'carries');
    let rare = 0;
    for (const e of keys) {
      const k = s.nodes.get(e.to)?.key;
      if (k && (s.carrierCount.get(k) || 0) <= 15) rare++;
    }
    if (rare >= 3) {
      enrichment.push({
        text: `Owns ${rare} tropes carried by ≤15 vault characters — a distinctive DNA, not a stock build.`,
      });
    }
  }
  if (node.type === 'show' && node.show) {
    const playsLifts = (s.adjacency.get(id) || [])
      .filter(e => e.kind === 'plays' && (e.lift ?? 0) >= 2)
      .sort((a, b) => (b.lift ?? 0) - (a.lift ?? 0))
      .slice(0, 3);
    if (playsLifts.length > 0) {
      for (const e of playsLifts) {
        const n = s.nodes.get(e.to);
        if (n) {
          enrichment.push({
            text: `Runs on ${n.label} — ${fmtX(e.lift!)}× the archive's baseline for this series size.`,
            to: e.to, lift: e.lift,
          });
        }
      }
    }
  }

  // ---- anomaly: deviation from the node's own kind ------------------------
  const anomaly: BrainInsight[] = [];
  if (node.type === 'character') {
    const keys = (s.adjacency.get(id) || []).filter(e => e.kind === 'carries').length;
    const peers = (s.franchiseCarries.get(node.sub || '') || []).slice().sort((a, b) => a - b);
    if (peers.length >= 8) {
      const med = median(peers);
      if (med >= 2) {
        const ratio = keys / med;
        if (ratio >= 1.5) {
          anomaly.push({
            text: `Carries ${keys.toLocaleString()} tropes — ${fmtX(ratio)}× the ${node.sub} median (${Math.round(med)}). Trope-heavy by design.`,
          });
        } else if (ratio <= 0.6) {
          anomaly.push({
            text: `Carries only ${keys.toLocaleString()} tropes vs the ${node.sub} median of ${Math.round(med)} — defined by presence, not pattern.`,
          });
        }
      }
    }
  }
  if (node.type === 'trope' && node.key) {
    const cat = node.sub;
    const peers = cat ? (s.catUsage.get(cat) || []).slice().sort((a, b) => a - b) : [];
    if (peers.length >= 10) {
      const med = median(peers);
      if (med > 0) {
        const ratio = node.weight / med;
        if (ratio >= 1.5) {
          anomaly.push({
            text: `${node.weight.toLocaleString()} write-ups — ${fmtX(ratio)}× the "${cat}" category median (${Math.round(med)}).`,
          });
        }
      }
    }
  }
  if (node.type === 'show') {
    const peers = [...s.showEps.values()].sort((a, b) => a - b);
    const med = median(peers);
    const mine = s.showEps.get(node.show!) || 0;
    if (med >= 4 && mine >= med * 1.5) {
      anomaly.push({
        text: `${mine.toLocaleString()} episodes archived — ${fmtX(mine / med)}× the median series size (${Math.round(med)}).`,
      });
    }
  }

  // ---- verdict: where the two ledgers meet -------------------------------
  // The brain's cross-ledger judgment layer: the fan ledger (researched
  // 0-100 fan ratings, lib/fan-ledger) and the canon ledger (IMDb
  // episode-quality deltas, lib/ledger) are independent measurements of the
  // same characters. Agreement is confirmation; divergence is a story worth
  // defending. Thresholds are calibrated on the live index, not guessed:
  // |delta| >= 0.15 is the band where the gated corpus thins out (34 above /
  // 11 below of 86 characters), and rank <= 100 matches the favorites'
  // own top-100 analysis pool (score 52+). The dossier footer quotes the
  // same edge, so the two surfaces can never tell different stories.
  const verdict: BrainInsight[] = [];
  if (node.type === 'character' && node.slug) {
    const [led, rank] = await Promise.all([
      ledgerForCharacter(node.slug),
      fanRankFor(node.slug),
    ]);
    const fmtDelta = (d: number) => `${d >= 0 ? '+' : '-'}${Math.abs(d).toFixed(2)}`;
    if (rank && rank.rank <= 100 && typeof led?.delta === 'number' && Math.abs(led.delta) >= 0.15) {
      if (led.delta > 0) {
        verdict.push({
          text: `Both ledgers agree: #${rank.rank} of ${rank.scored.toLocaleString('en-US')} with the fans, and their episodes run ${fmtDelta(led.delta)} above their shows' baseline.`,
        });
      } else {
        verdict.push({
          text: `The fandom's love outruns the canon: #${rank.rank} with the fans, yet their episodes run ${fmtDelta(led.delta)} below their shows' baseline.`,
        });
      }
    } else if (typeof led?.delta === 'number' && led.delta >= 0.25 && (!rank || rank.rank > 150)) {
      verdict.push({
        text: rank
          ? `A canon magnet the fandom hasn't adopted: episodes with them run ${fmtDelta(led.delta)} above their shows' base, but the fans rank them only #${rank.rank}.`
          : `A canon magnet the fan ledger hasn't scored: episodes with them run ${fmtDelta(led.delta)} above their shows' base.`,
      });
    } else if (rank && rank.rank <= 100 && (led === null || led.delta === null)) {
      verdict.push({
        text: `Fans rank them #${rank.rank} of ${rank.scored.toLocaleString('en-US')} — ${led === null ? 'no rated linked episodes' : 'too few rated episodes'} for a canon baseline read.`,
      });
    }
  }

  return { id, type: node.type, label: node.label, signature, bridges, enrichment, anomaly, verdict };
}

// ---------------------------------------------------------------------------
// measurement — the brain audits its own wiring (3.0)
// ---------------------------------------------------------------------------

export interface BrainCoverage { total: number; have: number; pct: number }

function coverage(total: number, have: number): BrainCoverage {
  return { total, have, pct: total > 0 ? Math.round((have / total) * 100) : 0 };
}

export interface BrainMeasureReport {
  generatedAt: string;
  nodes: Record<BrainNodeType, number> & { total: number };
  edges: Partial<Record<BrainEdgeKind, number>> & { total: number };
  characters: {
    total: number;
    tropeCarriers: BrainCoverage;
    canonBonds: BrainCoverage;
    screenDuos: BrainCoverage;
    voiceCredited: BrainCoverage;
    episodeFeatured: BrainCoverage;
    showAppearances: BrainCoverage;
    narrativeBibles: BrainCoverage;
    fanScored: BrainCoverage;
    fullyWired: BrainCoverage;
    avgKinds: number;
  };
  tropes: {
    total: number;
    carried: BrainCoverage;
    taggedOnScreen: BrainCoverage;
    orphaned: number;
    orphanSamples: Array<{ id: string; label: string; usage: number }>;
  };
  voiceActors: {
    total: number;
    creditsFromCast: number;
    creditsFromShows: number;
    creditsFromFlat: number;
    multiRole: BrainCoverage;
    topByRoles: BrainNode[];
  };
  integrity: {
    tropeMentions: { total: number; resolved: number; pct: number; unresolvedSamples: string[] };
    episodeTropeTags: { total: number; resolved: number; pct: number; unresolvedSamples: string[] };
    episodeCastRefs: { total: number; resolved: number; pct: number; unresolvedSamples: string[] };
    episodeGuestCredits: { total: number; resolved: number; pct: number; unresolvedSamples: string[] };
    bondTargets: { total: number; resolved: number; pct: number; unresolvedSamples: string[] };
  };
  structure: {
    orphanCount: number;
    orphans: Array<{ id: string; label: string; type: BrainNodeType; weight: number }>;
    islands: number;
    avgDegree: Partial<Record<BrainNodeType, number>>;
    topHubs: Array<{ id: string; label: string; type: BrainNodeType; deg: number }>;
    salience: Partial<Record<BrainEdgeKind, { count: number; median: number; max: number }>>;
  };
}

function medianOf(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function integrityOf(cell: { total: number; resolved: number; samples: Set<string> }) {
  return {
    total: cell.total,
    resolved: cell.resolved,
    pct: cell.total > 0 ? Math.round((cell.resolved / cell.total) * 100) : 100,
    unresolvedSamples: [...cell.samples].slice(0, ACC_SAMPLES),
  };
}

/** The brain's report on itself: what is wired, how well the joins hold, and
 *  what the structure looks like. Coverage counts which characters actually
 *  have each kind of wire; integrity counts every failed resolution the
 *  build tallied; structure measures the graph that came out. Nothing here
 *  is aspirational — every number is counted from the loaded state. */
export async function brainMeasure(): Promise<BrainMeasureReport> {
  const s = await ensureBrain();

  const nodesByType = { character: 0, trope: 0, show: 0, va: 0, episode: 0 } as Record<BrainNodeType, number>;
  const degSum = { character: 0, trope: 0, show: 0, va: 0, episode: 0 } as Record<BrainNodeType, number>;
  const edgeByKind: Partial<Record<BrainEdgeKind, number>> = {};
  const salW: Partial<Record<BrainEdgeKind, number[]>> = {};
  const orphanNodes: BrainNode[] = [];

  // one sweep: census, degree sums, edge-kind census, salience samples, orphans
  for (const n of s.nodes.values()) {
    nodesByType[n.type]++;
    const adj = s.adjacency.get(n.id) || [];
    degSum[n.type] += adj.length;
    if (adj.length === 0) orphanNodes.push(n);
    for (const e of adj) {
      if (n.id < e.to) { // each undirected edge once
        edgeByKind[e.kind] = (edgeByKind[e.kind] || 0) + 1;
        (salW[e.kind] ||= []).push(e.w);
      }
    }
  }

  const salience: Partial<Record<BrainEdgeKind, { count: number; median: number; max: number }>> = {};
  for (const kind of Object.keys(salW) as BrainEdgeKind[]) {
    const ws = (salW[kind] || []).sort((x, y) => x - y);
    salience[kind] = {
      count: ws.length,
      median: Math.round(medianOf(ws) * 100) / 100,
      max: Math.round(ws[ws.length - 1] * 100) / 100,
    };
  }

  // character coverage — counted from the wires each character actually has
  const charNodes = [...s.nodes.values()].filter(n => n.type === 'character');
  const charsWith = (pred: (id: string, kinds: Set<BrainEdgeKind>) => boolean) => {
    let have = 0;
    for (const c of charNodes) {
      const kinds = new Set<BrainEdgeKind>((s.adjacency.get(c.id) || []).map(e => e.kind));
      if (pred(c.id, kinds)) have++;
    }
    return have;
  };
  const hasCarries = charsWith((_, k) => k.has('carries'));
  const hasBonds = charsWith((_, k) => k.has('bond'));
  const hasDuos = charsWith((_, k) => k.has('duo'));
  const hasVoices = charsWith((_, k) => k.has('voices'));
  const hasFeatured = charsWith((_, k) => k.has('featured'));
  const hasAppears = charsWith((_, k) => k.has('appears'));
  const hasNarrative = charsWith(id => (s.nodes.get(id)?.score?.depth || 0) > 0);
  const hasFan = charsWith(id => (s.nodes.get(id)?.score?.fan || 0) > 0);
  const fullyWiredCount = charsWith((id, k) =>
    k.has('carries') && k.has('voices') && (k.has('bond') || k.has('duo'))
    && (s.nodes.get(id)?.score?.depth || 0) > 0);
  const totalChars = charNodes.length;
  const avgKinds = totalChars > 0
    ? Math.round((charNodes.reduce((a, c) => a + (c.score?.kinds || 0), 0) / totalChars) * 10) / 10
    : 0;

  const tropeNodes = [...s.nodes.values()].filter(n => n.type === 'trope');
  const carriedCount = tropeNodes.filter(n => (n.score?.carriers || 0) > 0).length;
  const taggedCount = tropeNodes.filter(n => (n.score?.epsTagged || 0) > 0).length;
  const orphanTropes = orphanNodes.filter(n => n.type === 'trope')
    .sort((a, b) => b.weight - a.weight);

  const vaNodes = [...s.nodes.values()].filter(n => n.type === 'va');
  const multiRole = vaNodes.filter(n => n.weight >= 2).length;

  // islands — connected components over the whole graph
  const seen = new Set<string>();
  let islands = 0;
  for (const n of s.nodes.values()) {
    if (seen.has(n.id)) continue;
    islands++;
    const stack = [n.id];
    seen.add(n.id);
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const e of s.adjacency.get(cur) || []) {
        if (!seen.has(e.to)) { seen.add(e.to); stack.push(e.to); }
      }
    }
  }

  const topHubs = [...s.nodes.values()]
    .map(n => ({ n, deg: (s.adjacency.get(n.id) || []).length }))
    .sort((a, b) => b.deg - a.deg)
    .slice(0, 8)
    .map(x => ({ id: x.n.id, label: x.n.label, type: x.n.type, deg: x.deg }));

  const avgDegree: Partial<Record<BrainNodeType, number>> = {};
  for (const t of Object.keys(nodesByType) as BrainNodeType[]) {
    avgDegree[t] = nodesByType[t] > 0
      ? Math.round((degSum[t] / nodesByType[t]) * 10) / 10 : 0;
  }

  const acc = s.acc;
  const totalNodes = Object.values(nodesByType).reduce((a, b) => a + b, 0);
  const totalEdges = Object.values(edgeByKind).reduce((a, b) => a + (b || 0), 0);

  return {
    generatedAt: new Date().toISOString(),
    nodes: { ...nodesByType, total: totalNodes },
    edges: { ...edgeByKind, total: totalEdges },
    characters: {
      total: totalChars,
      tropeCarriers: coverage(totalChars, hasCarries),
      canonBonds: coverage(totalChars, hasBonds),
      screenDuos: coverage(totalChars, hasDuos),
      voiceCredited: coverage(totalChars, hasVoices),
      episodeFeatured: coverage(totalChars, hasFeatured),
      showAppearances: coverage(totalChars, hasAppears),
      narrativeBibles: coverage(totalChars, hasNarrative),
      fanScored: coverage(totalChars, hasFan),
      fullyWired: coverage(totalChars, fullyWiredCount),
      avgKinds,
    },
    tropes: {
      total: tropeNodes.length,
      carried: coverage(tropeNodes.length, carriedCount),
      taggedOnScreen: coverage(tropeNodes.length, taggedCount),
      orphaned: orphanTropes.length,
      orphanSamples: orphanTropes.slice(0, 10).map(t => ({ id: t.id, label: t.label, usage: t.weight })),
    },
    voiceActors: {
      total: vaNodes.length,
      creditsFromCast: acc.voiceCredits.fromCast,
      creditsFromShows: acc.voiceCredits.fromShows,
      creditsFromFlat: acc.voiceCredits.fromFlat,
      multiRole: coverage(vaNodes.length, multiRole),
      topByRoles: vaNodes.sort((a, b) => b.weight - a.weight).slice(0, 8),
    },
    integrity: {
      tropeMentions: integrityOf(acc.tropeMentions),
      episodeTropeTags: integrityOf(acc.epTags),
      episodeCastRefs: integrityOf(acc.castRefs),
      episodeGuestCredits: integrityOf(acc.guests),
      bondTargets: integrityOf(acc.bonds),
    },
    structure: {
      orphanCount: orphanNodes.length,
      orphans: orphanNodes.sort((a, b) => b.weight - a.weight).slice(0, 10)
        .map(n => ({ id: n.id, label: n.label, type: n.type, weight: n.weight })),
      islands,
      avgDegree,
      topHubs,
      salience,
    },
  };
}

// ---------------------------------------------------------------------------
// scores · node dossier · whole-graph export (3.0)
// ---------------------------------------------------------------------------

/** Type leaderboards by BrainScore — the scored view of the vault. */
export async function brainScores(type: BrainNodeType, limit = 20, offset = 0) {
  const s = await ensureBrain();
  const all = [...s.nodes.values()].filter(n => n.type === type && n.score);
  all.sort((a, b) => (b.score!.brain - a.score!.brain) || (b.weight - a.weight));
  return {
    type,
    total: all.length,
    offset,
    items: all.slice(offset, offset + limit),
  };
}

/** One measured connection — the edge plus the node it leads to. */
export interface BrainConnection {
  edge: BrainEdge;
  node: BrainNode;
}

export interface BrainNodeDossier {
  node: BrainNode;
  /** every wire on this node, strongest first (capped for sanity) */
  connections: BrainConnection[];
  /** the same wires grouped by kind — strongest first, capped PER KIND so no
   *  high-salience kind starves another (Batman's 282 featured episodes
   *  must not crowd out his bonds and duos, and vice versa) */
  byKind: Partial<Record<BrainEdgeKind, BrainConnection[]>>;
  /** full, uncapped counts per kind — the honest size of each wire bundle */
  kindCounts: Partial<Record<BrainEdgeKind, number>>;
}

const KIND_CAP = 120;

/** The full dossier of one node — everything the brain knows about how this
 *  entity is wired: the node, its score sheet, and every measured connection
 *  grouped by kind. This is the Obsidian "note + its backlinks" answer. */
export async function brainNode(id: string): Promise<BrainNodeDossier | null> {
  const s = await ensureBrain();
  const node = s.nodes.get(id);
  if (!node) return null;
  const connections: BrainConnection[] = [];
  for (const e of s.adjacency.get(id) || []) {
    const other = s.nodes.get(e.to);
    if (!other) continue;
    connections.push({
      edge: { a: id, b: e.to, kind: e.kind, w: e.w, n: e.n, lift: e.lift, label: e.label },
      node: other,
    });
  }
  connections.sort((x, y) => y.edge.w - x.edge.w);
  const capped = connections.slice(0, 400);
  const byKind: Partial<Record<BrainEdgeKind, BrainConnection[]>> = {};
  const kindCounts: Partial<Record<BrainEdgeKind, number>> = {};
  for (const c of connections) {
    kindCounts[c.edge.kind] = (kindCounts[c.edge.kind] || 0) + 1;
    const arr = byKind[c.edge.kind] || [];
    if (arr.length < KIND_CAP) arr.push(c);
    byKind[c.edge.kind] = arr;
  }
  return { node, connections: capped, byKind, kindCounts };
}

/** The whole graph, each undirected edge once — the vault-export input. */
export async function brainGraphExport(): Promise<{ nodes: BrainNode[]; edges: BrainEdge[] }> {
  const s = await ensureBrain();
  const edges: BrainEdge[] = [];
  for (const [id, adj] of s.adjacency) {
    for (const e of adj) {
      if (id > e.to) continue;
      edges.push({ a: id, b: e.to, kind: e.kind, w: e.w, n: e.n, lift: e.lift, label: e.label });
    }
  }
  return { nodes: [...s.nodes.values()], edges };
}
