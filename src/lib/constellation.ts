/**
 * Constellation graph index — the pairwise character-relationship graph mined
 * from every structured source in the vault:
 *
 *   opposition — Character.relationships rows ('opposition' and 'opposed-by',
 *                undirected; evidence = the note)
 *   episode    — Episode.characters co-occurrence, both slugs resolvable
 *                (weight = shared episodes; evidence = up to 3 samples)
 *   film       — co-cast in a scraper/data/films.json feature film
 *   trope      — shared TVTropes titles with shared count ≥ 2 ("DNA")
 *
 * The strict set (everything except trope) powers the six-degrees pathfinder
 * and node degrees; the full set (incl. trope) powers the loose fallback path
 * and the Unlinked list (characters with zero edges of any kind).
 *
 * Lazy, TTL-cached (~10 min), deterministic, invalidated by sync — the same
 * contract as the scene-partner index (lib/partners.ts).
 */
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { ensureCache, type CharacterRow } from '@/lib/character-cache';
import { loadEpisodes } from '@/lib/matcher';
import type {
  ConstellationEdge, ConstellationEdgeType, ConstellationEvidence, ConstellationNode,
} from '@/lib/constellation-types';

export const EDGE_TYPES: ConstellationEdgeType[] = ['opposition', 'episode', 'film', 'trope'];

/** The strict (canon) set — no trope DNA. Pathfinding tries this first. */
const STRICT_TYPES: ConstellationEdgeType[] = ['opposition', 'episode', 'film'];

/** Hop-type priority when several edge types connect the same pair on a
 * path — canon opposition beats shared screen time beats casting trivia. */
const TYPE_PRIORITY: ConstellationEdgeType[] = ['opposition', 'episode', 'film', 'trope'];

/** One typed edge between a pair. Stored once per pair and referenced from
 * both endpoints' adjacency slots (mutate once, read both ways). */
interface EdgeRec {
  weight: number;
  evidence: ConstellationEvidence;
}

/** Per-pair record: at most one EdgeRec per edge type. */
type PairRec = Partial<Record<ConstellationEdgeType, EdgeRec>>;

interface GraphState {
  at: number;
  /** bumped by invalidate — a build in flight when sync lands must not
   * commit its pre-sync edges afterwards */
  gen: number;
  /** slug → neighborSlug → typed pair record (shared object both ways) */
  adjacency: Map<string, Map<string, PairRec>> | null;
  /** distinct strict (non-trope) neighbor count per slug — node sizing */
  strictDegree: Map<string, number> | null;
  /** slugs with at least one edge of ANY type (incl. trope) */
  linked: Set<string> | null;
}

declare global {
  var __constellationGraph: GraphState | undefined;
}

const TTL = 10 * 60 * 1000;

function state(): GraphState {
  if (!globalThis.__constellationGraph) {
    globalThis.__constellationGraph = { at: 0, gen: 0, adjacency: null, strictDegree: null, linked: null };
  }
  return globalThis.__constellationGraph;
}

export function invalidateConstellationGraph() {
  const s = state();
  s.gen = (s.gen || 0) + 1;
  s.adjacency = null;
  s.strictDegree = null;
  s.linked = null;
  s.at = 0;
}

/** The pair record between two slugs, creating it (both directions, same
 * object) on first sight. Self-loops and dead slugs never reach here. */
function pairRec(adjacency: Map<string, Map<string, PairRec>>, bySlug: Map<string, CharacterRow>, a: string, b: string): PairRec | null {
  if (a === b) return null;
  if (!bySlug.has(a) || !bySlug.has(b)) return null;
  let ma = adjacency.get(a);
  if (!ma) { ma = new Map(); adjacency.set(a, ma); }
  let mb = adjacency.get(b);
  if (!mb) { mb = new Map(); adjacency.set(b, mb); }
  let rec = ma.get(b);
  if (!rec) { rec = {}; ma.set(b, rec); mb.set(a, rec); }
  return rec;
}

function pushUniqueText(list: string[], text: string, cap: number) {
  const t = text.trim();
  if (!t || list.includes(t) || list.length >= cap) return;
  list.push(t);
}

interface FilmFile {
  films: Array<{
    id: string; title: string;
    cast: Array<{ slug: string | null; name: string; role?: string; note?: string | null }>;
  }>;
}

/** Feature-film cast sheets, read the same way /api/stories reads them —
 * a missing/unreadable file degrades to an empty list, never a crash. */
function loadFilmSheets(): FilmFile {
  try {
    const p = path.join(process.cwd(), 'scraper', 'data', 'films.json');
    if (!existsSync(p)) return { films: [] };
    return JSON.parse(readFileSync(p, 'utf-8')) as FilmFile;
  } catch {
    return { films: [] };
  }
}

async function buildGraph() {
  const all = await ensureCache();
  const bySlug = new Map(all.map(c => [c.slug, c]));

  const adjacency = new Map<string, Map<string, PairRec>>();

  // ---- opposition (Character.relationships, both directions) ----
  for (const c of all) {
    for (const rel of c.relationships || []) {
      if (!rel?.slug || rel.slug === c.slug) continue;
      if (rel.type !== 'opposition' && rel.type !== 'opposed-by') continue;
      const rec = pairRec(adjacency, bySlug, c.slug, rel.slug);
      if (!rec) continue;
      if (!rec.opposition) {
        rec.opposition = { weight: 1, evidence: [] };
      }
      const ev = rec.opposition.evidence as string[];
      pushUniqueText(ev, String(rel.note || ''), 2);
    }
  }

  // ---- episode co-occurrence (both slugs non-null, deduped per episode) ----
  const episodes = await loadEpisodes();
  for (const ep of episodes) {
    const slugs = [...new Set((ep.cast || []).map(m => m.slug).filter((s): s is string => Boolean(s) && bySlug.has(s as string)))];
    if (slugs.length < 2) continue;
    for (let i = 0; i < slugs.length; i++) {
      for (let j = i + 1; j < slugs.length; j++) {
        const rec = pairRec(adjacency, bySlug, slugs[i], slugs[j]);
        if (!rec) continue;
        if (!rec.episode) rec.episode = { weight: 0, evidence: [] };
        rec.episode.weight += 1;
        const ev = rec.episode.evidence as Array<{ title: string; show: string }>;
        if (ev.length < 3) ev.push({ title: ep.title, show: ep.showName });
      }
    }
  }

  // ---- film co-cast (feature-film cast sheets) ----
  const filmSheets = loadFilmSheets();
  for (const film of filmSheets.films || []) {
    const slugs = [...new Set((film.cast || []).map(c => c.slug).filter((s): s is string => typeof s === 'string' && s !== '' && bySlug.has(s)))];
    if (slugs.length < 2) continue;
    for (let i = 0; i < slugs.length; i++) {
      for (let j = i + 1; j < slugs.length; j++) {
        const rec = pairRec(adjacency, bySlug, slugs[i], slugs[j]);
        if (!rec) continue;
        if (!rec.film) rec.film = { weight: 0, evidence: [] };
        rec.film.weight += 1;
        const ev = rec.film.evidence as string[];
        pushUniqueText(ev, film.title, 3);
      }
    }
  }

  // ---- shared trope DNA (shared titles ≥ 2) ----
  // trope → carriers, then every carrier pair accumulates +1 per shared
  // trope; pairs reaching ≥2 become trope edges (evidence = the titles).
  const tropeCarriers = new Map<string, string[]>();
  for (const c of all) {
    for (const t of c.tropes || []) {
      if (!t) continue;
      const arr = tropeCarriers.get(t) || [];
      arr.push(c.slug);
      tropeCarriers.set(t, arr);
    }
  }
  const tropePairs = new Map<string, { a: string; b: string; count: number; titles: string[] }>();
  for (const [trope, carriers] of tropeCarriers) {
    const unique = [...new Set(carriers)];
    if (unique.length < 2) continue;
    for (let i = 0; i < unique.length; i++) {
      for (let j = i + 1; j < unique.length; j++) {
        const key = `${unique[i]}|${unique[j]}`;
        let p = tropePairs.get(key);
        if (!p) { p = { a: unique[i], b: unique[j], count: 0, titles: [] }; tropePairs.set(key, p); }
        p.count += 1;
        if (p.titles.length < 3) p.titles.push(trope);
      }
    }
  }
  for (const p of tropePairs.values()) {
    if (p.count < 2) continue;
    const rec = pairRec(adjacency, bySlug, p.a, p.b);
    if (!rec) continue;
    rec.trope = { weight: p.count, evidence: p.titles.slice(0, 3) };
  }

  // ---- derived indexes: strict degree + any-type linked set ----
  const strictDegree = new Map<string, number>();
  const linked = new Set<string>();
  for (const [slug, neighbors] of adjacency) {
    let strict = 0;
    for (const rec of neighbors.values()) {
      if (rec.opposition || rec.episode || rec.film) strict += 1;
      linked.add(slug);
    }
    strictDegree.set(slug, strict);
  }

  return { adjacency, strictDegree, linked };
}

interface Graph {
  adjacency: Map<string, Map<string, PairRec>>;
  strictDegree: Map<string, number>;
  linked: Set<string>;
}

async function ensureGraph(): Promise<Graph> {
  const s = state();
  if (s.adjacency && s.strictDegree && s.linked && Date.now() - s.at < TTL) {
    return { adjacency: s.adjacency, strictDegree: s.strictDegree, linked: s.linked };
  }
  const gen = s.gen || 0;
  const built = await buildGraph();
  // sync invalidated while the graph was building — commit nothing, rebuild
  if (gen !== (state().gen || 0)) return ensureGraph();
  s.adjacency = built.adjacency;
  s.strictDegree = built.strictDegree;
  s.linked = built.linked;
  s.at = Date.now();
  return built;
}

/** Identity projection for the API response — exactly what the canvas needs. */
function toNode(c: CharacterRow, degree: number): ConstellationNode {
  return {
    slug: c.slug,
    name: c.name,
    imagePath: c.imagePath ?? null,
    btvaImage: c.btvaImage ?? null,
    hasImage: c.hasImage,
    alignment: c.alignment,
    tier: c.tier,
    roleClass: c.roleClass,
    franchise: c.franchise,
    fanScore: c.fanScore || 0,
    degree,
  };
}

/** Ego neighbor budgets (spec): all opposition, top episode, all film, top
 * trope — capped overall so the SVG stays legible. */
const BUDGETS: Array<{ type: ConstellationEdgeType; take: number }> = [
  { type: 'opposition', take: Infinity },
  { type: 'episode', take: 18 },
  { type: 'film', take: Infinity },
  { type: 'trope', take: 8 },
];
const NEIGHBOR_CAP = 44;

export interface EgoResult {
  nodes: ConstellationNode[];
  edges: ConstellationEdge[];
  perTypeCounts: Record<ConstellationEdgeType, number>;
}

/** The ego graph around a seed: priority-merged neighbor selection, then
 * every typed edge among the chosen node set (seed→neighbor AND
 * neighbor↔neighbor — the local constellation, not just spokes). */
export async function egoGraph(seedSlug: string): Promise<EgoResult | null> {
  const all = await ensureCache();
  const graph = await ensureGraph();
  const seed = all.find(c => c.slug === seedSlug);
  if (!seed) return null;

  const neighbors = graph.adjacency.get(seedSlug) || new Map<string, PairRec>();
  const fanScore = new Map(all.map(c => [c.slug, c.fanScore || 0]));

  const chosen: string[] = [];
  const chosenSet = new Set<string>([seedSlug]);
  for (const { type, take } of BUDGETS) {
    const bucket = [...neighbors.entries()]
      .filter(([, rec]) => rec[type])
      .map(([slug, rec]) => ({ slug, weight: rec[type]!.weight }))
      // strongest first; ties by fan score, then name — deterministic
      .sort((x, y) => y.weight - x.weight
        || (fanScore.get(y.slug) || 0) - (fanScore.get(x.slug) || 0)
        || x.slug.localeCompare(y.slug));
    for (const { slug } of bucket) {
      if (chosen.length >= NEIGHBOR_CAP) break;
      if (chosenSet.has(slug)) continue;
      chosenSet.add(slug);
      chosen.push(slug);
    }
  }

  const bySlug = new Map(all.map(c => [c.slug, c]));
  const nodes: ConstellationNode[] = [toNode(seed, graph.strictDegree.get(seedSlug) || 0)];
  for (const slug of chosen) {
    const c = bySlug.get(slug);
    if (c) nodes.push(toNode(c, graph.strictDegree.get(slug) || 0));
  }

  // every typed edge whose endpoints both made the cut
  const edges: ConstellationEdge[] = [];
  const perTypeCounts: Record<ConstellationEdgeType, number> = { opposition: 0, episode: 0, film: 0, trope: 0 };
  const nodeSlugs = new Set(nodes.map(n => n.slug));
  for (const [a, nbs] of graph.adjacency) {
    if (!nodeSlugs.has(a)) continue;
    for (const [b, rec] of nbs) {
      if (!nodeSlugs.has(b)) continue;
      // canonical pair order (a < b) so each edge is emitted exactly once
      if (a > b) continue;
      for (const type of EDGE_TYPES) {
        const e = rec[type];
        if (!e) continue;
        edges.push({ a, b, type, weight: e.weight, evidence: e.evidence });
        perTypeCounts[type] += 1;
      }
    }
  }
  // seed spokes first — the renderer draws them under the cross-links
  const isSpoke = (e: ConstellationEdge) => e.a === seedSlug || e.b === seedSlug;
  edges.sort((x, y) => (isSpoke(x) ? 0 : 1) - (isSpoke(y) ? 0 : 1) || TYPE_PRIORITY.indexOf(x.type) - TYPE_PRIORITY.indexOf(y.type));

  return { nodes, edges, perTypeCounts };
}

export interface PathHop {
  from: string;
  to: string;
  type: ConstellationEdgeType;
  evidence: ConstellationEvidence;
}

export interface PathResult {
  found: boolean;
  path: string[];
  hops: PathHop[];
  loose: boolean;
}

/** BFS shortest path over the given edge-type set. Deterministic (insertion
 * order); when several types connect a hop, the highest-priority type wins. */
function bfsPath(graph: Graph, start: string, end: string, types: ConstellationEdgeType[]): PathHop[] | null {
  const prev = new Map<string, { node: string; hop: PathHop }>();
  const seen = new Set<string>([start]);
  let queue = [start];
  while (queue.length > 0) {
    const next: string[] = [];
    for (const cur of queue) {
      const nbs = graph.adjacency.get(cur);
      if (!nbs) continue;
      for (const [slug, rec] of nbs) {
        if (seen.has(slug)) continue;
        // best edge type available between these two (priority order)
        let type: ConstellationEdgeType | null = null;
        for (const t of TYPE_PRIORITY) {
          if (types.includes(t) && rec[t]) { type = t; break; }
        }
        if (!type) continue;
        seen.add(slug);
        prev.set(slug, { node: cur, hop: { from: cur, to: slug, type, evidence: rec[type]!.evidence } });
        if (slug === end) {
          // walk the chain back to start
          const hops: PathHop[] = [];
          let at = end;
          while (at !== start) {
            const p = prev.get(at)!;
            hops.unshift(p.hop);
            at = p.node;
          }
          return hops;
        }
        next.push(slug);
      }
    }
    queue = next;
  }
  return null;
}

/** Six degrees: strict (canon) graph first; trope DNA only as a loose
 * fallback. Returns found=false when neither connects them. */
export async function shortestPath(a: string, b: string): Promise<PathResult> {
  const graph = await ensureGraph();
  const strict = bfsPath(graph, a, b, STRICT_TYPES);
  if (strict) return { found: true, path: [a, ...strict.map(h => h.to)], hops: strict, loose: false };
  const loose = bfsPath(graph, a, b, EDGE_TYPES);
  if (loose) return { found: true, path: [a, ...loose.map(h => h.to)], hops: loose, loose: true };
  return { found: false, path: [], hops: [], loose: false };
}

/** Characters with zero edges of ANY kind (incl. trope) — the Unlinked. */
export async function unlinkedCharacters(): Promise<Array<{ slug: string; name: string; tier: string; roleClass: string }>> {
  const all = await ensureCache();
  const graph = await ensureGraph();
  return all
    .filter(c => !graph.linked.has(c.slug))
    .map(c => ({ slug: c.slug, name: c.name, tier: c.tier, roleClass: c.roleClass }))
    .sort((x, y) => x.name.localeCompare(y.name));
}

export type { Graph };
