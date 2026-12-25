/**
 * The Vault Brain — an Obsidian-style knowledge graph that connects every
 * character, trope and story in the vault into one navigable mind-map.
 *
 * Node types:
 *   character:<slug>  — every vault character (weight = fan score)
 *   trope:<key>      — every dictionary trope (weight = blended usage)
 *   show:<key>       — every series/film with episodes in the archive
 *
 * Edge kinds:
 *   carries  character ↔ trope   the character's Trope DNA
 *   pairs    trope ↔ trope       shared carriers + episode co-occurrence
 *   appears  character ↔ show    filmography (BTVA credits + episode casts)
 *   plays    trope ↔ show        episode recaps that play the trope
 *   bond     character ↔ char    typed canon relationship (rival, mentor…)
 *   duo      character ↔ char    screen chemistry — who goes with who
 *                                 (episodes that cast them together)
 *
 * The whole graph is built once in memory on first request and served by
 * every /api/brain mode; pipeline sync drops the memo. Queries:
 *   overview()       — curated hub subgraph (the brain at a glance)
 *   neighborhood(id) — the local graph around one node (1 or 2 hops,
 *                      type-filtered, budgeted so hubs stay readable)
 *   expand(id)       — a node's strongest neighbors (grow-in-place on the
 *                      canvas: the client merges them into its graph)
 *   path(a, b)       — the strongest shortest hop chain across the brain
 *   suggest(q)        — node search (labels + franchises) for the picker
 *   stats()           — node/edge census for the header
 */
import { db } from '@/lib/db';
import { ensureCache } from '@/lib/character-cache';
import { SHOW_META } from '@/lib/types';

export type BrainNodeType = 'character' | 'trope' | 'show';
export type BrainEdgeKind = 'carries' | 'pairs' | 'appears' | 'plays' | 'bond' | 'duo';

export interface BrainNode {
  id: string;
  type: BrainNodeType;
  label: string;
  sub?: string;
  weight: number;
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
  w: number;
  label?: string;
}

/** Codex key normalization — must agree with lib/trope-cache and the APIs. */
function normKey(s: string): string {
  return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function parseJson<T>(v: string | null | undefined, fallback: T): T {
  if (!v) return fallback;
  try { return JSON.parse(v) as T; } catch { return fallback; }
}

interface BrainState {
  loaded: boolean;
  loading: Promise<void> | null;
  nodes: Map<string, BrainNode>;
  adjacency: Map<string, Array<{ to: string; kind: BrainEdgeKind; w: number; label?: string }>>;
  edgeCount: number;
  suggestIndex: Array<{ id: string; labelLower: string; subLower: string; type: BrainNodeType; weight: number }>;
  census: { characters: number; tropes: number; shows: number; edges: number };
}

declare global {
  var __brainCache: BrainState | undefined;
}

function state(): BrainState {
  if (!globalThis.__brainCache) {
    globalThis.__brainCache = {
      loaded: false, loading: null, nodes: new Map(), adjacency: new Map(),
      edgeCount: 0, suggestIndex: [], census: { characters: 0, tropes: 0, shows: 0, edges: 0 },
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
}

/** Undirected edge insert — both adjacency lists get the entry. */
function link(
  adjacency: BrainState['adjacency'],
  a: string, b: string,
  kind: BrainEdgeKind, w: number, label?: string,
) {
  if (a === b) return;
  let la = adjacency.get(a);
  if (!la) { la = []; adjacency.set(a, la); }
  la.push({ to: b, kind, w, label });
  let lb = adjacency.get(b);
  if (!lb) { lb = []; adjacency.set(b, lb); }
  lb.push({ to: a, kind, w, label });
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
  }

  // raw-title -> dictionary-key resolver (normKey ladder; the dictionary
  // key IS normKey(title) for imported rows, and legacy keys match their
  // titles' normal form — the trope-cache ladder in lib/trope-cache.ts)
  const byNormKey = new Map<string, string>();
  for (const t of tropeRows) {
    if (!t.key) continue;
    const nk = normKey(t.title);
    if (!byNormKey.has(nk)) byNormKey.set(nk, t.key);
    const knk = normKey(t.key);
    if (!byNormKey.has(knk)) byNormKey.set(knk, t.key);
  }
  const resolveTrope = (raw: string): string | null => {
    if (!raw) return null;
    if (tropeKeySet.has(raw)) return raw;
    return byNormKey.get(normKey(raw)) ?? null;
  };

  // ---- characters + carries/appears/bond edges ---------------------------
  const chars = await ensureCache();
  let bondCount = 0;
  for (const c of chars) {
    const id = `character:${c.slug}`;
    nodes.set(id, {
      id, type: 'character', label: c.name.split(' / ')[0],
      sub: c.franchise, weight: c.fanScore || Math.min(20, c.showCount * 2),
      slug: c.slug, hasImage: c.hasImage,
      imagePath: c.imagePath ?? null, btvaImage: c.btvaImage ?? null,
    });
    // carries — the character's trope DNA, resolved to dictionary keys
    for (const raw of (c.tropes || [])) {
      const k = resolveTrope(String(raw ?? ''));
      if (k) link(adjacency, id, `trope:${k}`, 'carries', 1 + Math.min(2, (c.fanScore || 0) / 40));
    }
    // appears — filmography
    const seenShows = new Set<string>();
    for (const sRec of (c.shows || [])) {
      const show = sRec?.show;
      if (!show || seenShows.has(show)) continue;
      seenShows.add(show);
      link(adjacency, id, `show:${show}`, 'appears', 1);
    }
    // bond — typed canon relationships
    for (const r of (c.relationships || [])) {
      const slug = r?.slug;
      if (!slug || slug === c.slug) continue;
      const other = `character:${slug}`;
      if (!nodes.has(other)) continue; // relationship to a non-vault name
      link(adjacency, id, other, 'bond', 2, String(r.kind || 'linked'));
      bondCount++;
    }
  }
  void bondCount;

  // ---- shows + plays/appears edges from the episode archive --------------
  const epRows = await db.episode.findMany({
    select: { show: true, tropes: true, characters: true },
  });
  const showsSeen = new Set<string>();
  const epPerShow = new Map<string, number>();   // show -> episodes in the archive
  const playCount = new Map<string, number>();      // `${tropeKey}|${show}` -> episodes
  const epAppear = new Map<string, number>();        // `${slug}|${show}` -> episodes
  for (const e of epRows) {
    showsSeen.add(e.show);
    epPerShow.set(e.show, (epPerShow.get(e.show) || 0) + 1);
    const tropeTitles = parseJson<string[]>(e.tropes, []);
    const seenT = new Set<string>();
    for (const raw of tropeTitles) {
      const k = resolveTrope(String(raw ?? ''));
      if (!k || seenT.has(k)) continue;
      seenT.add(k);
      const kk = `${k}|${e.show}`;
      playCount.set(kk, (playCount.get(kk) || 0) + 1);
    }
    const castRefs = parseJson<Array<{ slug?: string }>>(e.characters, []);
    const seenC = new Set<string>();
    for (const ref of castRefs) {
      const slug = ref?.slug;
      if (!slug || seenC.has(slug)) continue;
      seenC.add(slug);
      const ck = `${slug}|${e.show}`;
      epAppear.set(ck, (epAppear.get(ck) || 0) + 1);
    }
  }
  for (const show of [...showsSeen].sort()) {
    const meta = SHOW_META[show];
    nodes.set(`show:${show}`, {
      id: `show:${show}`, type: 'show',
      label: meta?.name || show,
      sub: meta?.year || undefined,
      weight: epPerShow.get(show) || 1,
      show,
    });
  }
  for (const [kk, n] of playCount) {
    const [k, show] = kk.split('|');
    link(adjacency, `trope:${k}`, `show:${show}`, 'plays', n);
  }
  for (const [ck, n] of epAppear) {
    const [slug, show] = ck.split('|');
    if (!nodes.has(`character:${slug}`)) continue;
    link(adjacency, `character:${slug}`, `show:${show}`, 'appears', Math.max(1, n));
  }

  // ---- duos — who goes with who (screen chemistry) -----------------------
  // Every episode casts its characters together: each pair of co-stars
  // earns a shared-screen vote. Each character keeps its strongest partners
  // (top 8), so the canvas reads as proven duos — Batman & Joker, Harley &
  // Ivy — instead of a hairball. Weight = episodes casting both.
  const DUOS_PER_CHAR = 8;
  const duoVotes = new Map<string, Map<string, number>>(); // slug -> (other -> shared eps)
  const voteDuo = (slugs: string[]) => {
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
  };
  for (const e of epRows) {
    const castRefs = parseJson<Array<{ slug?: string }>>(e.characters, []);
    const slugs: string[] = [];
    const seenDuo = new Set<string>();
    for (const ref of castRefs) {
      const slug = ref?.slug;
      if (!slug || seenDuo.has(slug)) continue;
      seenDuo.add(slug);
      slugs.push(slug);
    }
    voteDuo(slugs);
  }
  // union the per-character top-8s into unique unordered pairs, then link
  // each pair exactly once (link() writes both adjacency sides).
  const duoPairs = new Map<string, number>(); // "a|b" (a<b) -> shared episodes
  for (const [slug, partners] of duoVotes) {
    if (!nodes.has(`character:${slug}`)) continue;
    const top = [...partners.entries()]
      .filter(([o]) => nodes.has(`character:${o}`))
      .sort((x, y) => y[1] - x[1])
      .slice(0, DUOS_PER_CHAR);
    for (const [o, n] of top) {
      const key = slug < o ? `${slug}|${o}` : `${o}|${slug}`;
      duoPairs.set(key, Math.max(duoPairs.get(key) || 0, n));
    }
  }
  for (const [key, n] of duoPairs) {
    const [a, b] = key.split('|');
    link(adjacency, `character:${a}`, `character:${b}`, 'duo', n, `${n} episode${n === 1 ? '' : 's'} together`);
  }

  // ---- trope↔trope companions (co-occurrence votes) ----------------------
  // every character votes once per pair of tropes it carries; every episode
  // once per pair it tags. Each trope keeps its strongest companions (top 6)
  // so the graph reads as a thesaurus web, not a hairball.
  const PAIRS_PER_TROPE = 6;
  const votes = new Map<string, Map<string, number>>(); // tropeKey -> (other -> count)
  const votePair = (keys: string[]) => {
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        const a = keys[i], b = keys[j];
        if (a === b) continue;
        let ma = votes.get(a);
        if (!ma) { ma = new Map(); votes.set(a, ma); }
        ma.set(b, (ma.get(b) || 0) + 1);
        let mb = votes.get(b);
        if (!mb) { mb = new Map(); votes.set(b, mb); }
        mb.set(a, (mb.get(a) || 0) + 1);
      }
    }
  };
  for (const c of chars) {
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const raw of (c.tropes || [])) {
      const k = resolveTrope(String(raw ?? ''));
      if (k && !seen.has(k)) { seen.add(k); keys.push(k); }
    }
    votePair(keys);
  }
  for (const e of epRows) {
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const raw of parseJson<string[]>(e.tropes, [])) {
      const k = resolveTrope(String(raw ?? ''));
      if (k && !seen.has(k)) { seen.add(k); keys.push(k); }
    }
    votePair(keys);
  }
  for (const [k, others] of votes) {
    const top = [...others.entries()]
      .filter(([o]) => tropeKeySet.has(o))
      .sort((x, y) => y[1] - x[1])
      .slice(0, PAIRS_PER_TROPE);
    for (const [o, n] of top) {
      link(adjacency, `trope:${k}`, `trope:${o}`, 'pairs', n);
    }
  }

  // ---- search index -------------------------------------------------------
  s.suggestIndex = [...nodes.values()].map(n => ({
    id: n.id, labelLower: n.label.toLowerCase(),
    subLower: (n.sub ?? '').toLowerCase(),
    type: n.type, weight: n.weight,
  }));

  s.census = {
    characters: [...nodes.values()].filter(n => n.type === 'character').length,
    tropes: [...nodes.values()].filter(n => n.type === 'trope').length,
    shows: [...nodes.values()].filter(n => n.type === 'show').length,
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

// ---------------------------------------------------------------------------
// query surface
// ---------------------------------------------------------------------------

export interface BrainSubgraph {
  nodes: BrainNode[];
  edges: BrainEdge[];
  center: string | null;
}

/** Budgeted induced subgraph: keeps only edges whose BOTH endpoints were
 *  selected, capped for a readable canvas. */
function induced(s: BrainState, ids: Set<string>, cap: number): BrainEdge[] {
  const out: BrainEdge[] = [];
  for (const id of ids) {
    for (const e of s.adjacency.get(id) || []) {
      if (!ids.has(e.to)) continue;
      // undirected dedupe: keep when id < to (string order)
      if (id < e.to) out.push({ a: id, b: e.to, kind: e.kind, w: e.w, label: e.label });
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
  const ids = new Set([...chars, ...tropes, ...shows].map(n => n.id));
  return { nodes: [...chars, ...tropes, ...shows], edges: induced(s, ids, 260), center: null };
}

/** The local graph around one node. Depth 1 takes the strongest neighbors
 *  (weight-sorted, budgeted); depth 2 lets each frontier node contribute a
 *  few of its own. Type filters let the canvas focus (characters only,
 *  tropes only, …) without rebuilding the index. */
export async function brainNeighborhood(
  centerId: string,
  opts: { depth?: 1 | 2; types?: BrainNodeType[]; budget?: number } = {},
): Promise<BrainSubgraph | null> {
  const s = await ensureBrain();
  const center = s.nodes.get(centerId);
  if (!center) return null;
  const depth = opts.depth === 2 ? 2 : 1;
  const budget = Math.min(140, Math.max(20, opts.budget ?? 90));
  const typeAllow: Set<BrainNodeType> | null = opts.types && opts.types.length > 0 && opts.types.length < 3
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

  // depth 1 — the center's strongest connections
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

/** A node's strongest neighbors plus every edge among them — the payload
 *  behind "grow this node in place" on the canvas. The client merges it
 *  into the graph it already holds, so exploring never scrambles the
 *  user's mental map (nodes keep their positions, new ones sprout around
 *  the seed). */
export async function brainExpand(
  centerId: string, limit = 12,
): Promise<BrainSubgraph | null> {
  const s = await ensureBrain();
  const center = s.nodes.get(centerId);
  if (!center) return null;
  const cap = Math.max(4, Math.min(24, limit));
  const neighbors = (s.adjacency.get(centerId) || [])
    .map(e => ({ e, n: s.nodes.get(e.to) }))
    .filter(x => !!x.n)
    .sort((x, y) => y.e.w - x.e.w)
    .slice(0, cap)
    .map(x => x.n!);
  const ids = new Set<string>([centerId, ...neighbors.map(n => n.id)]);
  const edges: BrainEdge[] = [];
  for (const id of ids) {
    for (const e of s.adjacency.get(id) || []) {
      if (!ids.has(e.to)) continue;
      // undirected dedupe — keep when id < to (string order)
      if (id < e.to) edges.push({ a: id, b: e.to, kind: e.kind, w: e.w, label: e.label });
    }
  }
  edges.sort((x, y) => y.w - x.w);
  return { nodes: [center, ...neighbors], edges, center: centerId };
}

export interface BrainPath {
  found: boolean;
  hops: Array<{ node: BrainNode; via?: BrainEdgeKind; label?: string }>;
  nodes: BrainNode[];
  edges: BrainEdge[];
}

/** The strongest shortest chain between any two nodes. One BFS from the
 *  target maps the hop distance for the whole graph; the walk back from
 *  the source then always takes the heaviest edge that stays on a
 *  shortest chain (ties broken by node weight). Same cost as a plain BFS
 *  — but the answer is the most meaningful route, not whichever neighbor
 *  a scan happened to meet first. The Obsidian "how is X connected to Y"
 *  readout: Batman → carries → Anti-Villain → pairs → Knight Templar →
 *  carried by → Doctor Doom. */
export async function brainPath(fromId: string, toId: string): Promise<BrainPath> {
  const s = await ensureBrain();
  const from = s.nodes.get(fromId);
  const to = s.nodes.get(toId);
  if (!from || !to) return { found: false, hops: [], nodes: [], edges: [] };
  if (fromId === toId) {
    return { found: true, hops: [{ node: from }], nodes: [from], edges: [] };
  }

  // 1) BFS from the TARGET — hop distance for every node (early exit at source)
  const dist = new Map<string, number>([[toId, 0]]);
  let frontier = [toId];
  let d = 0;
  while (frontier.length > 0 && !dist.has(fromId)) {
    d++;
    const next: string[] = [];
    for (const cur of frontier) {
      for (const e of s.adjacency.get(cur) || []) {
        if (dist.has(e.to)) continue;
        dist.set(e.to, d);
        if (e.to === fromId) break;
        next.push(e.to);
      }
    }
    frontier = next;
  }
  if (!dist.has(fromId)) return { found: false, hops: [], nodes: [], edges: [] };

  // 2) greedy walk from the SOURCE — strongest edge among the neighbors
  //    that stay one hop closer to the target
  const prev = new Map<string, { from: string; kind: BrainEdgeKind; w: number; label?: string }>();
  const chain: string[] = [fromId];
  let cursor = fromId;
  while (cursor !== toId) {
    const want = (dist.get(cursor) ?? 0) - 1;
    let best: { to: string; kind: BrainEdgeKind; w: number; label?: string } | null = null;
    let bestNodeW = -1;
    for (const e of s.adjacency.get(cursor) || []) {
      if ((dist.get(e.to) ?? Infinity) !== want) continue;
      const nw = s.nodes.get(e.to)?.weight ?? 0;
      if (!best || e.w > best.w || (e.w === best.w && nw > bestNodeW)) {
        best = { to: e.to, kind: e.kind, w: e.w, label: e.label };
        bestNodeW = nw;
      }
    }
    if (!best) return { found: false, hops: [], nodes: [], edges: [] }; // unreachable
    prev.set(best.to, { from: cursor, kind: best.kind, w: best.w, label: best.label });
    chain.push(best.to);
    cursor = best.to;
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
    edges.push({ a: p.from, b: chain[i], kind: p.kind, w: p.w, label: p.label });
  }
  return { found: true, hops, nodes, edges };
}

/** Node search for the graph picker — substring over labels and
 *  franchises, ranked by weight so the most-connected vault faces surface
 *  first. */
export async function brainSuggest(q: string, limit = 8): Promise<BrainNode[]> {
  const s = await ensureBrain();
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  const starts: BrainNode[] = [];
  const contains: BrainNode[] = [];
  for (const rec of s.suggestIndex) {
    // subLower is ??-guarded: a memo built by an older build of this module
    // can survive hot reloads in dev and lack the field
    const subLower = rec.subLower ?? '';
    if (rec.labelLower.startsWith(needle)) {
      const n = s.nodes.get(rec.id)!;
      if (n) starts.push(n);
    } else if (rec.labelLower.includes(needle) || subLower.includes(needle)) {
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
