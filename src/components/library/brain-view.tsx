'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BrainCircuit, Search, Loader2, Users, BookOpen, Tv, X, Crosshair,
  Minus, Plus, Route, ArrowRight, CornerDownLeft, Sparkles, Link2, Compass, Heart,
  Maximize2, Sprout,
} from 'lucide-react';
import { useLibrary } from '@/store/library';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { BrainEdge, BrainEdgeKind, BrainNode, BrainNodeType } from '@/lib/brain';
import { BrainSim, TYPE_COLORS, EDGE_META } from './brain-sim';
import { FetchError } from './fetch-error';

/**
 * The Brain — the vault's Obsidian: every character, trope and story as one
 * living knowledge graph, drawn as a galaxy of faces (character portraits on
 * the canvas) and Obsidian-style dots. The space is persistent — re-centering
 * glides instead of scrambling — and any node can be grown in place so the
 * map expands around what you're reading. Trace the strongest shortest chain
 * between any two nodes, walk the graph with the keyboard, mute link kinds
 * you don't care about, and open anything you discover without leaving.
 *
 * The shell owns state, panels and keyboard; the canvas engine (brain-sim)
 * owns pixels, spring physics, pinching and portraits.
 */

interface GraphPayload {
  nodes: BrainNode[];
  edges: BrainEdge[];
  center: string | null;
  census?: { characters: number; tropes: number; shows: number; edges: number };
  topHubs?: BrainNode[];
}

interface PathPayload {
  found: boolean;
  hops: Array<{ id: string; label: string; type: BrainNodeType; via?: BrainEdgeKind; label2?: string }>;
  nodes: BrainNode[];
  edges: BrainEdge[];
}

const TYPE_META: Record<BrainNodeType, { label: string; color: string; icon: typeof Users }> = {
  character: { label: 'Characters', color: TYPE_COLORS.character, icon: Users },
  trope: { label: 'Tropes', color: TYPE_COLORS.trope, icon: BookOpen },
  show: { label: 'Stories', color: TYPE_COLORS.show, icon: Tv },
};

const KIND_ORDER: BrainEdgeKind[] = ['carries', 'pairs', 'appears', 'plays', 'bond', 'duo'];

function undirectedEdgeKey(e: BrainEdge): string {
  const pair = e.a < e.b ? `${e.a}|${e.b}` : `${e.b}|${e.a}`;
  return `${pair}|${e.kind}`;
}

export function BrainView() {
  const center = useLibrary(s => s.brainCenter);
  const setBrainCenter = useLibrary(s => s.setBrainCenter);
  const openCharacterPage = useLibrary(s => s.openCharacterPage);
  const openTrope = useLibrary(s => s.openTrope);
  const openBible = useLibrary(s => s.openBible);

  // ---- data ---------------------------------------------------------------
  const [graph, setGraph] = useState<GraphPayload | null>(null); // the base payload
  const [growth, setGrowth] = useState<Array<{ nodes: BrainNode[]; edges: BrainEdge[] }>>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  // ---- controls -----------------------------------------------------------
  const [depth, setDepth] = useState<1 | 2>(1);
  const [types, setTypes] = useState<BrainNodeType[]>(['character', 'trope', 'show']);
  const [selected, setSelected] = useState<string | null>(null);
  const [mutedKinds, setMutedKinds] = useState<Set<BrainEdgeKind>>(() => new Set());
  const [pathMode, setPathMode] = useState(false);
  const [growBusy, setGrowBusy] = useState<string | null>(null);
  const [growNote, setGrowNote] = useState<string | null>(null);

  const toggleType = (t: BrainNodeType) => {
    setTypes(prev => {
      if (prev.includes(t)) {
        const next = prev.filter(x => x !== t);
        return next.length === 0 ? prev : next; // never empty — keep one
      }
      const order: BrainNodeType[] = ['character', 'trope', 'show'];
      return order.filter(x => prev.includes(x) || x === t);
    });
  };

  const toggleMute = (k: BrainEdgeKind) => {
    setMutedKinds(prev => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k); else next.add(k);
      return next;
    });
  };

  // ---- sim wiring ----------------------------------------------------------
  const simRef = useRef<BrainSim | null>(null);
  const displayRef = useRef<{ nodes: BrainNode[]; edges: BrainEdge[]; centerId: string | null }>({
    nodes: [], edges: [], centerId: null,
  });
  const [hoverLabel, setHoverLabel] = useState<string | null>(null);
  const recenterRef = useRef<(id: string) => void>(() => {});

  const attachCanvas = useCallback((el: HTMLCanvasElement | null) => {
    if (simRef.current) { simRef.current.destroy(); simRef.current = null; }
    if (!el) return;
    simRef.current = new BrainSim(el, {
      onHover: label => setHoverLabel(label),
      onSelect: id => setSelected(prev => (id ? (prev === id ? null : id) : null)),
      onRecenter: id => recenterRef.current(id),
    });
    const d = displayRef.current;
    if (d.nodes.length > 0) simRef.current.setGraph(d.nodes, d.edges, d.centerId, { fit: true });
  }, []);

  // the payload the DOM panels read: the traced path while it exists,
  // otherwise the base graph merged with every in-place growth
  const mergedGraph = useMemo(() => {
    if (!graph) return { nodes: [] as BrainNode[], edges: [] as BrainEdge[] };
    const byId = new Map(graph.nodes.map(n => [n.id, n]));
    const edges = [...graph.edges];
    const seen = new Set(graph.edges.map(undirectedEdgeKey));
    for (const g of growth) {
      for (const n of g.nodes) if (!byId.has(n.id)) byId.set(n.id, n);
      for (const e of g.edges) {
        const key = undirectedEdgeKey(e);
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push(e);
      }
    }
    return { nodes: [...byId.values()], edges };
  }, [graph, growth]);

  const [pathData, setPathData] = useState<PathPayload | null>(null);
  const active = useMemo(() => {
    if (pathData?.found) return { nodes: pathData.nodes, edges: pathData.edges };
    return mergedGraph;
  }, [pathData, mergedGraph]);

  const shownEdges = useMemo(
    () => active.edges.filter(e => !mutedKinds.has(e.kind)),
    [active.edges, mutedKinds],
  );
  const byId = useMemo(() => new Map(active.nodes.map(n => [n.id, n])), [active.nodes]);
  const degree = useMemo(() => {
    const d: Record<string, number> = {};
    for (const e of shownEdges) {
      d[e.a] = (d[e.a] || 0) + 1;
      d[e.b] = (d[e.b] || 0) + 1;
    }
    return d;
  }, [shownEdges]);
  const neighborsOf = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const e of shownEdges) {
      if (!m.has(e.a)) m.set(e.a, new Set());
      if (!m.has(e.b)) m.set(e.b, new Set());
      m.get(e.a)!.add(e.b);
      m.get(e.b)!.add(e.a);
    }
    return m;
  }, [shownEdges]);

  const selectedNode = selected ? byId.get(selected) || null : null;
  const centerNode = active.nodes.length > 0 ? byId.get(center || '') || null : null;

  // keep the display mirror in sync so a canvas remount repaints exactly
  // what was on screen (path or merged graph — whichever is showing)
  useEffect(() => {
    if (pathData?.found) return;
    displayRef.current = { nodes: mergedGraph.nodes, edges: mergedGraph.edges, centerId: center };
  }, [mergedGraph, center, pathData]);

  useEffect(() => {
    simRef.current?.setMutedKinds(mutedKinds);
  }, [mutedKinds]);

  useEffect(() => {
    simRef.current?.setSelected(selected);
  }, [selected]);

  // ---- main graph fetch (center / depth / type-filtered) -------------------
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setFailed(false);
    setSelected(null);
    setGrowth([]);
    setGrowNote(null);
    setPathData(null); // a fresh space replaces any traced path
    (async () => {
      try {
        const params = new URLSearchParams();
        if (center) {
          params.set('mode', 'graph');
          params.set('id', center);
          params.set('depth', String(depth));
          if (types.length < 3) params.set('types', types.join(','));
        } else {
          params.set('mode', 'overview');
        }
        const res = await fetch(`/api/brain?${params.toString()}`);
        if (!alive) return;
        if (!res.ok) throw new Error('brain request failed');
        const d: GraphPayload = await res.json();
        if (!alive) return;
        setGraph(d);
        simRef.current?.setGraph(d.nodes, d.edges, d.center, { fit: true });
      } catch {
        if (alive) { setFailed(true); setGraph(null); }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [center, depth, types, retryToken]);

  // restore the merged graph whenever a traced path is cleared — positions
  // of every surviving node are kept, so the map just settles back
  const pathShownRef = useRef(false);
  useEffect(() => {
    const shown = !!pathData?.found;
    if (pathShownRef.current && !shown && mergedGraph.nodes.length > 0) {
      simRef.current?.setGraph(mergedGraph.nodes, mergedGraph.edges, center, { fit: true });
    }
    pathShownRef.current = shown;
  }, [pathData, mergedGraph, center]);

  // ---- grow-in-place -------------------------------------------------------
  const growAround = useCallback(async (id: string) => {
    if (growBusy) return;
    setGrowBusy(id);
    setGrowNote(null);
    try {
      const res = await fetch(`/api/brain?mode=expand&id=${encodeURIComponent(id)}&limit=12`);
      if (!res.ok) throw new Error('grow failed');
      const d: { nodes: BrainNode[]; edges: BrainEdge[] } = await res.json();
      setPathData(null); // growing always returns to the live map
      setGrowth(prev => [...prev, { nodes: d.nodes, edges: d.edges }]);
      const r = simRef.current?.merge(d.nodes, d.edges, id);
      simRef.current?.fitIfOversized();
      if (r && r.fresh === 0 && r.newEdges === 0) {
        setGrowNote('Everything around this one is already on the map.');
      }
    } catch {
      setGrowNote('The neighbors could not be fetched — try again.');
    } finally {
      setGrowBusy(null);
      window.setTimeout(() => setGrowNote(n => (n ? null : n)), 4200);
    }
  }, [growBusy]);

  // ---- node search (center picker) ----------------------------------------
  const [query, setQuery] = useState('');
  const [suggests, setSuggests] = useState<BrainNode[]>([]);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const suggestSeq = useRef(0);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setSuggests([]); return; }
    const seq = ++suggestSeq.current;
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/brain?mode=suggest&q=${encodeURIComponent(q)}&limit=8`);
        if (seq !== suggestSeq.current) return;
        const d = await res.json();
        if (seq !== suggestSeq.current) return;
        setSuggests(d.items || []);
        setSuggestOpen(true);
      } catch { /* suggest is best-effort */ }
    }, 240);
    return () => clearTimeout(t);
  }, [query]);

  // ---- path finder ---------------------------------------------------------
  const [pathFrom, setPathFrom] = useState<BrainNode | null>(null);
  const [pathTo, setPathTo] = useState<BrainNode | null>(null);
  const [pathLoading, setPathLoading] = useState(false);
  const [pathError, setPathError] = useState<string | null>(null);

  const runPath = async () => {
    if (!pathFrom || !pathTo) return;
    setPathLoading(true);
    setPathError(null);
    try {
      const res = await fetch(`/api/brain?mode=path&from=${encodeURIComponent(pathFrom.id)}&to=${encodeURIComponent(pathTo.id)}`);
      const d: PathPayload = await res.json();
      setPathData(d);
      if (d.found) {
        simRef.current?.setGraph(d.nodes, d.edges, pathFrom.id, { fit: true });
      } else {
        setPathError('No connection exists between these two nodes.');
      }
    } catch {
      setPathError('The trace failed — try again in a moment.');
    } finally {
      setPathLoading(false);
    }
  };

  // ---- navigation helpers ---------------------------------------------------
  const openNode = useCallback((n: BrainNode) => {
    if (n.type === 'character' && n.slug) openCharacterPage(n.slug);
    else if (n.type === 'trope' && n.key) openTrope(n.key, n.label);
    else if (n.type === 'show' && n.show) { openTrope(null); openBible(n.show); }
  }, [openCharacterPage, openTrope, openBible]);

  recenterRef.current = (id: string) => {
    if (id !== center) {
      setBrainCenter(id);
      setSelected(null);
      setPathData(null);
    }
  };

  const searchRef = useRef<HTMLInputElement | null>(null);
  const onCanvasKeyDown = (e: React.KeyboardEvent) => {
    const sim = simRef.current;
    if (!sim) return;
    const dir = e.key === 'ArrowLeft' ? { dx: -1, dy: 0 }
      : e.key === 'ArrowRight' ? { dx: 1, dy: 0 }
        : e.key === 'ArrowUp' ? { dx: 0, dy: -1 }
          : e.key === 'ArrowDown' ? { dx: 0, dy: 1 } : null;
    if (dir) {
      e.preventDefault();
      const next = sim.focusNearest(selected ?? center, dir.dx, dir.dy);
      if (next) setSelected(next);
      return;
    }
    if (e.key === 'Escape') { setSelected(null); return; }
    if (e.key === '+' || e.key === '=') { e.preventDefault(); sim.zoomBy(1.25); return; }
    if (e.key === '-' || e.key === '_') { e.preventDefault(); sim.zoomBy(0.8); return; }
    if (e.key === '0') { e.preventDefault(); sim.resetView(); return; }
    if (e.key === 'g' || e.key === 'G') {
      if (selected) { e.preventDefault(); growAround(selected); }
      return;
    }
    if (e.key === 'Enter' && selected && e.shiftKey) {
      e.preventDefault();
      const n = byId.get(selected);
      if (n) openNode(n);
    }
    if (e.key === '/') { e.preventDefault(); searchRef.current?.focus(); }
  };

  // the selected character's on-screen duos — the strongest 'who goes with
  // who' links visible in this subgraph, ranked by shared episodes
  const selectedDuos = useMemo(() => {
    if (!selectedNode || selectedNode.type !== 'character') return [];
    const out: Array<{ node: BrainNode; shared: number; label: string }> = [];
    for (const e of shownEdges) {
      if (e.kind !== 'duo') continue;
      const otherId = e.a === selectedNode.id ? e.b : e.b === selectedNode.id ? e.a : null;
      if (!otherId) continue;
      const n = byId.get(otherId);
      if (!n) continue;
      out.push({ node: n, shared: e.w, label: e.label || '' });
    }
    return out.sort((x, y) => y.shared - x.shared).slice(0, 8);
  }, [selectedNode, shownEdges, byId]);

  // can we run a chemistry readout against the centered character?
  const chemPartner = selectedNode && centerNode
    && selectedNode.type === 'character' && centerNode.type === 'character'
    && selectedNode.id !== centerNode.id ? centerNode : null;
  const [chem, setChem] = useState<
    | { state: 'loading' }
    | { state: 'error' }
    | { state: 'done'; verdict: string; sparks: Array<{ key: string; status: string }> }
    | null
  >(null);
  const chemSeq = useRef(0);
  const runChemistry = useCallback(() => {
    if (!selectedNode || !chemPartner) return;
    const seq = ++chemSeq.current;
    setChem({ state: 'loading' });
    (async () => {
      try {
        const slugs = [selectedNode.slug, chemPartner.slug].filter(Boolean).join(',');
        if (!slugs || slugs.split(',').length < 2) { setChem(null); return; }
        const res = await fetch(`/api/chemistry?slugs=${encodeURIComponent(slugs)}`);
        if (seq !== chemSeq.current) return;
        if (!res.ok) throw new Error('chemistry failed');
        const d = await res.json();
        if (seq !== chemSeq.current) return;
        setChem({ state: 'done', verdict: d.verdict as string, sparks: (d.signals || []).map((s: { key: string; status: string }) => ({ key: s.key, status: s.status })) });
      } catch {
        if (seq === chemSeq.current) setChem({ state: 'error' });
      }
    })();
  }, [selectedNode, chemPartner]);
  // reset the readout whenever the pair changes
  useEffect(() => { setChem(null); chemSeq.current++; }, [selected, center]);

  const census = graph?.census;
  const hubs = graph?.topHubs ?? [];
  const hasCenter = !!center;
  const tracing = !!pathData?.found;
  const typedCounts: Record<BrainNodeType, number> = useMemo(() => {
    const c: Record<BrainNodeType, number> = { character: 0, trope: 0, show: 0 };
    for (const n of active.nodes) c[n.type] += 1;
    return c;
  }, [active.nodes]);

  // ---- render --------------------------------------------------------------
  return (
    <div className="flex flex-col gap-4">
      {/* intro */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-serif text-xl font-bold text-zinc-100">
            <BrainCircuit className="h-5 w-5 text-violet-400" aria-hidden /> The Brain
          </h2>
          <p className="mt-1 max-w-2xl text-[12.5px] leading-relaxed text-zinc-400">
            One connected mind-map of the whole vault — every character (drawn with their
            portrait), every trope and every story, wired by the patterns they share. Pink
            links are proven duos: the pairs the archive keeps casting together. Pick a node
            to re-center the graph, grow any node in place to explore, or trace how any two
            things connect.
          </p>
        </div>
        {census && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]" role="status">
            <span className="rounded-full border border-amber-500/25 bg-amber-500/[0.07] px-2.5 py-1 text-amber-300/90">
              <span className="font-semibold tabular-nums">{census.characters.toLocaleString()}</span> characters
            </span>
            <span className="rounded-full border border-violet-500/25 bg-violet-500/[0.07] px-2.5 py-1 text-violet-300/90">
              <span className="font-semibold tabular-nums">{census.tropes.toLocaleString()}</span> tropes
            </span>
            <span className="rounded-full border border-emerald-500/25 bg-emerald-500/[0.07] px-2.5 py-1 text-emerald-300/90">
              <span className="font-semibold tabular-nums">{census.shows.toLocaleString()}</span> series
            </span>
            <span className="rounded-full border border-zinc-700 bg-zinc-900/60 px-2.5 py-1 text-zinc-400">
              <Link2 className="mr-1 inline h-3 w-3" aria-hidden />
              <span className="font-semibold tabular-nums">{(census.edges || 0).toLocaleString()}</span> connections
            </span>
          </div>
        )}
      </div>

      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2.5">
        {/* center picker */}
        <div className="relative min-w-0 flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" aria-hidden />
          <Input
            ref={searchRef}
            type="search"
            value={query}
            onChange={e => { setQuery(e.target.value); setSuggestOpen(true); }}
            onFocus={() => setSuggestOpen(true)}
            onBlur={() => setTimeout(() => setSuggestOpen(false), 160)}
            placeholder="Search the brain…  (character, trope, story, franchise)"
            aria-label="Pick a node to center the graph on"
            className="h-9 border-zinc-800 bg-zinc-900/70 pl-9 text-[13px] text-zinc-200 placeholder:text-zinc-500 focus-visible:border-violet-500/50 focus-visible:ring-violet-500/30"
          />
          {suggestOpen && suggests.length > 0 && (
            <ul className="absolute left-0 right-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-900 shadow-xl shadow-black/40">
              {suggests.map(s => {
                const M = TYPE_META[s.type];
                const Icon = M.icon;
                return (
                  <li key={s.id}>
                    <button
                      type="button"
                      onMouseDown={e => { e.preventDefault(); setBrainCenter(s.id); setQuery(s.label); setSuggestOpen(false); setPathData(null); setSelected(null); }}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-zinc-800"
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" style={{ color: M.color }} aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-[12.5px] text-zinc-200">{s.label}</span>
                      {s.sub && <span className="hidden shrink-0 truncate text-[10px] text-zinc-500 sm:inline">{s.sub}</span>}
                      <span className="shrink-0 text-[10px] uppercase tracking-wider text-zinc-500">{s.type}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* depth — only meaningful with a center; the overview is fixed */}
        <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/60 p-1" role="group" aria-label="Graph radius">
          <Compass className="ml-1.5 mr-0.5 h-3.5 w-3.5 text-zinc-500" aria-hidden />
          <button
            type="button"
            aria-pressed={!hasCenter}
            disabled={!hasCenter}
            onClick={() => { setBrainCenter(null); setPathData(null); }}
            className={cn('rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-40', !hasCenter ? 'bg-violet-500/20 text-violet-200' : 'text-zinc-500 hover:text-zinc-300')}
          >
            Overview
          </button>
          <button
            type="button"
            aria-pressed={hasCenter && depth === 1}
            disabled={!hasCenter}
            onClick={() => { setDepth(1); setPathData(null); }}
            className={cn('rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-40', hasCenter && depth === 1 ? 'bg-violet-500/20 text-violet-200' : 'text-zinc-500 hover:text-zinc-300')}
          >
            1 hop
          </button>
          <button
            type="button"
            aria-pressed={hasCenter && depth === 2}
            disabled={!hasCenter}
            onClick={() => { setDepth(2); setPathData(null); }}
            className={cn('rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-40', hasCenter && depth === 2 ? 'bg-violet-500/20 text-violet-200' : 'text-zinc-500 hover:text-zinc-300')}
          >
            2 hops
          </button>
        </div>

        {/* type lenses */}
        <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/60 p-1" role="group" aria-label="Node types">
          {(Object.keys(TYPE_META) as BrainNodeType[]).map(t => {
            const M = TYPE_META[t];
            const Icon = M.icon;
            const on = types.includes(t);
            return (
              <button
                key={t}
                type="button"
                aria-pressed={on}
                onClick={() => { toggleType(t); setPathData(null); }}
                className={cn('inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors', on ? 'text-zinc-100' : 'text-zinc-600 hover:text-zinc-400')}
                style={on ? { background: M.color + '22', color: M.color } : undefined}
              >
                <Icon className="h-3 w-3" aria-hidden />
                <span className="hidden sm:inline">{M.label}</span>
                <span className="tabular-nums opacity-70">{typedCounts[t]}</span>
              </button>
            );
          })}
        </div>

        <span className="ml-auto text-[11px] tabular-nums text-zinc-500" role="status">
          {loading ? 'Growing…' : `${active.nodes.length} nodes · ${shownEdges.length} links`}
        </span>
      </div>

      {/* canvas + overlays */}
      <div className="relative overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
        <div
          className="h-[58vh] min-h-[420px] w-full touch-none select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500/40 sm:h-[560px]"
          tabIndex={0}
          onKeyDown={onCanvasKeyDown}
          role="application"
          aria-label={`The vault brain graph${tracing ? ' showing the traced connection' : centerNode ? ` centered on ${centerNode.label}` : ' overview'} — ${active.nodes.length} nodes, ${shownEdges.length} links. Arrow keys walk the graph, Enter inspects, G grows, Escape clears, slash focuses search.`}
        >
          <canvas ref={attachCanvas} className="block h-full w-full cursor-grab active:cursor-grabbing" />
        </div>

        {/* selection announcements for screen readers */}
        <div className="sr-only" role="status" aria-live="polite">
          {selectedNode
            ? `Selected ${selectedNode.label}, ${selectedNode.type}, ${degree[selectedNode.id] || 0} links shown.`
            : ''}
        </div>

        {/* hover tooltip */}
        {hoverLabel && (
          <div className="pointer-events-none absolute left-1/2 top-2 -translate-x-1/2 rounded-full border border-zinc-700 bg-zinc-900/90 px-3 py-1 text-[11px] text-zinc-200 shadow-lg">
            {hoverLabel} <span className="text-zinc-500">— click to inspect, double-click to re-center</span>
          </div>
        )}

        {/* zoom + fit + reset controls */}
        <div className="absolute bottom-3 right-3 flex flex-col gap-1">
          <Button size="icon" variant="outline" onClick={() => simRef.current?.zoomBy(1.25)} aria-label="Zoom in" className="h-8 w-8 border-zinc-700 bg-zinc-900/80 text-zinc-300 hover:border-violet-500/50">
            <Plus className="h-4 w-4" aria-hidden />
          </Button>
          <Button size="icon" variant="outline" onClick={() => simRef.current?.zoomBy(0.8)} aria-label="Zoom out" className="h-8 w-8 border-zinc-700 bg-zinc-900/80 text-zinc-300 hover:border-violet-500/50">
            <Minus className="h-4 w-4" aria-hidden />
          </Button>
          <Button size="icon" variant="outline" onClick={() => simRef.current?.fit()} aria-label="Fit the whole graph in view" className="h-8 w-8 border-zinc-700 bg-zinc-900/80 text-zinc-300 hover:border-violet-500/50">
            <Maximize2 className="h-4 w-4" aria-hidden />
          </Button>
          <Button size="icon" variant="outline" onClick={() => simRef.current?.resetView()} aria-label="Reset the view" className="h-8 w-8 border-zinc-700 bg-zinc-900/80 text-zinc-300 hover:border-violet-500/50">
            <Crosshair className="h-4 w-4" aria-hidden />
          </Button>
        </div>

        {/* selected node card */}
        {selectedNode && (
          <div className="absolute left-3 top-3 w-60 rounded-xl border border-zinc-700 bg-zinc-900/95 p-3.5 shadow-xl shadow-black/40 backdrop-blur">
            <div className="flex items-start justify-between gap-2">
              <span className="flex items-center gap-1.5">
                {(() => { const M = TYPE_META[selectedNode.type]; const Icon = M.icon; return <Icon className="h-4 w-4" style={{ color: M.color }} aria-hidden />; })()}
                <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">{selectedNode.type}</span>
              </span>
              <button type="button" onClick={() => setSelected(null)} aria-label="Close the node card" className="text-zinc-500 transition-colors hover:text-zinc-200">
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </div>
            <NodePortrait node={selectedNode} />
            <h3 className="mt-1 font-serif text-[15px] font-semibold leading-snug text-zinc-100">{selectedNode.label}</h3>
            {selectedNode.sub && <p className="text-[11px] text-zinc-500">{selectedNode.sub}</p>}
            <p className="mt-1.5 text-[10.5px] text-zinc-500">
              <span className="font-semibold tabular-nums text-zinc-300">{degree[selectedNode.id] || 0}</span> links shown
              {selectedNode.weight > 0 && <> · <span className="font-semibold tabular-nums text-zinc-300">{selectedNode.weight.toLocaleString()}</span> {selectedNode.type === 'trope' ? 'uses' : selectedNode.type === 'character' ? 'fan score' : 'episodes'}</>}
            </p>
            <div className="mt-2.5 flex gap-1.5">
              <Button
                size="sm"
                onClick={() => { setBrainCenter(selectedNode.id); setPathData(null); }}
                className="h-7 flex-1 bg-violet-600 text-[11px] font-semibold text-white hover:bg-violet-500"
              >
                <Crosshair className="mr-1 h-3 w-3" aria-hidden /> Re-center
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => openNode(selectedNode)}
                className="h-7 flex-1 border-zinc-700 bg-zinc-900 text-[11px] font-semibold text-zinc-200 hover:border-amber-500/50 hover:text-amber-300"
              >
                Open
              </Button>
            </div>
            <Button
              size="sm"
              onClick={() => growAround(selectedNode.id)}
              disabled={growBusy === selectedNode.id}
              className="mt-1.5 h-7 w-full border border-emerald-500/30 bg-emerald-500/10 text-[11px] font-semibold text-emerald-300 hover:border-emerald-400/50 hover:bg-emerald-500/20 disabled:opacity-50"
              variant="outline"
            >
              {growBusy === selectedNode.id
                ? <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden />
                : <Sprout className="mr-1 h-3 w-3" aria-hidden />}
              {growBusy === selectedNode.id ? 'Sprouting neighbors…' : 'Grow its neighbors in place'}
            </Button>
            {growNote && <p className="mt-1.5 text-[10.5px] leading-relaxed text-zinc-500">{growNote}</p>}

            {/* proven duos — who this character goes with on screen */}
            {selectedDuos.length > 0 && (
              <div className="mt-3 border-t border-zinc-800 pt-2.5">
                <h4 className="flex items-center gap-1 text-[9.5px] font-bold uppercase tracking-[0.16em] text-zinc-500">
                  <Users className="h-3 w-3 text-pink-400" aria-hidden /> Goes with
                </h4>
                <ul className="mt-1.5 max-h-36 space-y-1 overflow-y-auto pr-1">
                  {selectedDuos.map(d => (
                    <li key={d.node.id}>
                      <button
                        type="button"
                        onClick={() => { setBrainCenter(d.node.id); setSelected(null); setPathData(null); }}
                        aria-label={`${d.node.label} — ${d.label}`}
                        className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-zinc-800/70"
                      >
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: EDGE_META.duo.color }} aria-hidden />
                        <span className="min-w-0 flex-1 truncate text-[11.5px] text-zinc-300 hover:text-pink-300">{d.node.label}</span>
                        <span className="shrink-0 text-[9.5px] tabular-nums text-zinc-600">×{d.shared}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* chemistry readout vs the centered character */}
            {chemPartner && (
              <div className="mt-3 border-t border-zinc-800 pt-2.5">
                {chem?.state === 'done' ? (
                  <div>
                    <h4 className="flex items-center gap-1 text-[9.5px] font-bold uppercase tracking-[0.16em] text-zinc-500">
                      <Heart className="h-3 w-3 text-pink-400" aria-hidden /> Chemistry vs {chemPartner.label}
                    </h4>
                    <p className="mt-1 text-[11px] leading-relaxed text-zinc-300">{chem.verdict}</p>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {chem.sparks.map(s => (
                        <span
                          key={s.key}
                          className={cn(
                            'rounded-full px-1.5 py-0.5 text-[9px] font-semibold',
                            s.status === 'spark' ? 'bg-pink-500/15 text-pink-300'
                              : s.status === 'friction' ? 'bg-red-500/15 text-red-300'
                                : 'bg-zinc-800 text-zinc-500',
                          )}
                        >
                          {s.key}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={runChemistry}
                    disabled={chem?.state === 'loading'}
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-pink-500/30 bg-pink-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-pink-300 transition-colors hover:border-pink-400/60 hover:bg-pink-500/20 disabled:opacity-50"
                  >
                    {chem?.state === 'loading'
                      ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                      : <Heart className="h-3.5 w-3.5" aria-hidden />}
                    {chem?.state === 'loading' ? 'Reading the pair…' : `Chemistry check vs ${chemPartner.label}`}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* legend — node types + clickable link-kind mutes */}
        <div className="absolute bottom-3 left-3 flex max-w-[calc(100%-3.5rem)] flex-col gap-1 rounded-lg border border-zinc-800 bg-zinc-900/80 px-2.5 py-2 backdrop-blur">
          <div className="flex flex-wrap gap-x-2.5">
            {(Object.keys(TYPE_META) as BrainNodeType[]).map(t => (
              <span key={t} className="flex items-center gap-1 text-[10px] text-zinc-400">
                <span className="h-2 w-2 rounded-full" style={{ background: TYPE_META[t].color }} aria-hidden />
                {TYPE_META[t].label.slice(0, -1)}
              </span>
            ))}
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-1.5 gap-y-0.5">
            {KIND_ORDER.map(k => {
              const muted = mutedKinds.has(k);
              return (
                <button
                  key={k}
                  type="button"
                  aria-pressed={!muted}
                  onClick={() => toggleMute(k)}
                  title={muted ? `Show ${EDGE_META[k].label} links again` : `Hide ${EDGE_META[k].label} links`}
                  className={cn(
                    'flex items-center gap-1 rounded px-0.5 text-[9px] transition-colors',
                    muted ? 'text-zinc-600 line-through decoration-zinc-700' : 'text-zinc-400 hover:text-zinc-200',
                  )}
                >
                  <span
                    className="inline-block h-px w-3"
                    style={{ background: EDGE_META[k].color, opacity: muted ? 0.25 : 1 }}
                    aria-hidden
                  />
                  {EDGE_META[k].label}
                </button>
              );
            })}
          </div>
        </div>

        {loading && (
          <div className="absolute inset-0 flex items-center justify-center bg-zinc-950/50" role="status">
            <div className="flex items-center gap-2 rounded-full border border-zinc-700 bg-zinc-900/90 px-4 py-2 text-[12px] text-zinc-300">
              <Loader2 className="h-4 w-4 animate-spin text-violet-400" aria-hidden /> Growing the graph…
            </div>
          </div>
        )}
      </div>

      {/* path tracer */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3.5">
        <button
          type="button"
          onClick={() => { setPathMode(v => !v); if (pathMode) { setPathData(null); setPathError(null); } }}
          aria-expanded={pathMode}
          className="flex w-full items-center gap-2 text-left"
        >
          <Route className="h-4 w-4 text-violet-400" aria-hidden />
          <span className="flex-1 text-[12px] font-bold uppercase tracking-[0.14em] text-zinc-300">Trace a connection</span>
          <span className="text-[11px] text-zinc-500">{pathMode ? 'Hide' : 'How do any two things connect?'}</span>
        </button>

        {pathMode && (
          <div className="mt-3 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <PathPicker
                label="From"
                value={pathFrom}
                onPick={n => { setPathFrom(n); setPathData(null); setPathError(null); }}
              />
              <ArrowRight className="hidden h-4 w-4 text-zinc-600 sm:block" aria-hidden />
              <PathPicker
                label="To"
                value={pathTo}
                onPick={n => { setPathTo(n); setPathData(null); setPathError(null); }}
              />
              <Button
                size="sm"
                onClick={runPath}
                disabled={!pathFrom || !pathTo || pathLoading || pathFrom.id === pathTo.id}
                className="h-9 bg-violet-600 text-[12px] font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
              >
                {pathLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <><Sparkles className="mr-1 h-3.5 w-3.5" aria-hidden /> Trace</>}
              </Button>
              {pathData && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => { setPathData(null); setPathError(null); }}
                  className="h-9 border-zinc-700 bg-zinc-900 text-[12px] text-zinc-300"
                >
                  <X className="mr-1 h-3.5 w-3.5" aria-hidden /> Clear
                </Button>
              )}
            </div>

            {pathError && (
              <p className="rounded-lg border border-dashed border-zinc-700 px-3.5 py-2.5 text-[12px] text-zinc-400">{pathError}</p>
            )}

            {pathData?.found && (
              <ol className="flex flex-wrap items-center gap-1.5">
                {pathData.hops.map((h, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-1.5">
                    {i > 0 && (
                      <span className="flex items-center gap-1 rounded-full border border-zinc-800 bg-zinc-900/70 px-2 py-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-zinc-400">
                        {EDGE_META[h.via || 'carries'].label}{h.label2 ? ` · ${h.label2}` : ''}
                        <ArrowRight className="h-2.5 w-2.5" aria-hidden />
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        const n = pathData.nodes.find(x => x.id === h.id);
                        if (n) { setBrainCenter(n.id); setSelected(null); setPathData(null); }
                      }}
                      className="rounded-full border px-2.5 py-1 text-[11px] font-medium transition-transform hover:scale-105"
                      style={{
                        borderColor: TYPE_META[h.type].color + '55',
                        color: TYPE_META[h.type].color,
                        background: TYPE_META[h.type].color + '14',
                      }}
                    >
                      {h.label}
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </div>

      {/* quick hubs */}
      {hubs.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">Busiest hubs</span>
          {hubs.map(h => (
            <button
              key={h.id}
              type="button"
              onClick={() => { setBrainCenter(h.id); setPathData(null); }}
              className="rounded-full border border-zinc-800 bg-zinc-900/60 px-2.5 py-1 text-[11px] text-zinc-300 transition-colors hover:border-violet-500/40 hover:text-violet-200"
            >
              {h.label}
            </button>
          ))}
        </div>
      )}

      {failed && (
        <FetchError
          title="The Brain could not be reached"
          message="The graph request failed or was interrupted."
          onRetry={() => setRetryToken(t => t + 1)}
        />
      )}

      {/* keyboard + gesture hints */}
      <p className="text-[11px] leading-relaxed text-zinc-600">
        Drag dots to pull them out of the weave, drag empty space to pan, scroll or pinch to zoom. Click
        a node to inspect it, double-click any node to re-center on it, and press{' '}
        <span className="text-zinc-500">Grow</span> (or G) to sprout its neighbors right where they
        belong. Keyboard: arrows walk the graph, Shift+Enter opens the selection, Esc clears,{' '}
        <span className="text-zinc-500">/</span> focuses search. The URL shares the view —{' '}
        <span className="text-zinc-500">?brain=character:joker</span> re-opens this exact graph.
      </p>
    </div>
  );
}

/** The inspector card's portrait chip — the character's vault art when it
 *  exists, nothing otherwise (the canvas already shows a dot fallback). */
function NodePortrait({ node }: { node: BrainNode }) {
  const [broken, setBroken] = useState(false);
  const src = node.imagePath || node.btvaImage || null;
  if (!src || broken || node.type !== 'character') return null;
  return (
    <img
      src={src}
      alt={`Portrait of ${node.label}`}
      onError={() => setBroken(true)}
      className="mt-2 h-12 w-12 rounded-full border border-zinc-700 object-cover"
    />
  );
}

/** One endpoint picker for the path tracer — a mini suggest box bound to the
 *  brain's node search, with the picked node shown as a colored chip. */
function PathPicker({ label, value, onPick }: {
  label: string;
  value: BrainNode | null;
  onPick: (n: BrainNode) => void;
}) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<BrainNode[]>([]);
  const [open, setOpen] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) { setItems([]); return; }
    const s = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/brain?mode=suggest&q=${encodeURIComponent(query)}&limit=6`);
        if (s !== seq.current) return;
        const d = await res.json();
        if (s !== seq.current) return;
        setItems(d.items || []);
        setOpen(true);
      } catch { /* best-effort */ }
    }, 240);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <div className="relative min-w-0 flex-1 sm:max-w-[240px]">
      {value ? (
        <button
          type="button"
          onClick={() => { setQ(''); setOpen(true); onPick(value); }}
          className="flex h-9 w-full items-center gap-2 rounded-lg border px-2.5 text-left"
          style={{ borderColor: TYPE_META[value.type].color + '55', background: TYPE_META[value.type].color + '14' }}
        >
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: TYPE_META[value.type].color }} aria-hidden />
          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-zinc-100">{value.label}</span>
          <CornerDownLeft className="h-3 w-3 shrink-0 text-zinc-500" aria-hidden />
        </button>
      ) : (
        <>
          <span className="sr-only">{label}</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" aria-hidden />
          <Input
            type="search"
            value={q}
            onChange={e => { setQ(e.target.value); setOpen(true); }}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 160)}
            placeholder={label.toLowerCase()}
            aria-label={`Pick the ${label} node`}
            className="h-9 border-zinc-800 bg-zinc-900/70 pl-9 text-[12.5px] text-zinc-200 placeholder:text-zinc-500 focus-visible:border-violet-500/50"
          />
        </>
      )}
      {open && items.length > 0 && !value && (
        <ul className="absolute left-0 right-0 top-full z-30 mt-1 max-h-60 overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-900 shadow-xl shadow-black/40">
          {items.map(n => {
            const M = TYPE_META[n.type];
            const Icon = M.icon;
            return (
              <li key={n.id}>
                <button
                  type="button"
                  onMouseDown={e => { e.preventDefault(); onPick(n); setQ(''); setOpen(false); }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-zinc-800"
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" style={{ color: M.color }} aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-200">{n.label}</span>
                  <span className="shrink-0 text-[9.5px] uppercase tracking-wider text-zinc-500">{n.type}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
