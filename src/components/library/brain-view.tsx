'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BrainCircuit, Search, Loader2, Users, BookOpen, Tv, X, Crosshair,
  Minus, Plus, Route, ArrowRight, CornerDownLeft, Sparkles, Link2, Compass, Heart,
  Mic, Clapperboard,
} from 'lucide-react';
import { useLibrary } from '@/store/library';
import { openBrainTarget } from './brain-nav';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { BrainEdge, BrainEdgeKind, BrainNode, BrainNodeType } from '@/lib/brain';
import { FetchError } from './fetch-error';

/**
 * The Brain — the vault's Obsidian: every character, trope and story as one
 * living knowledge graph. The canvas runs the same proven spring physics as
 * the Constellation (isotropic sky units, time-based integration, sleep when
 * quiet), with dots-and-labels bodies colored by type. Pick any node as the
 * center to grow its local graph (1 or 2 hops, type-filtered), trace the
 * shortest hop chain between any two nodes across the whole brain, and hop
 * into any node's real page — dossier, codex entry or story bible — without
 * ever leaving the app.
 */

interface GraphPayload {
  nodes: BrainNode[];
  edges: BrainEdge[];
  center: string | null;
  census?: { characters: number; tropes: number; shows: number; vas: number; episodes: number; edges: number };
  topHubs?: BrainNode[];
}

interface PathPayload {
  found: boolean;
  hops: Array<{ id: string; label: string; type: BrainNodeType; via?: BrainEdgeKind; label2?: string }>;
  nodes: BrainNode[];
  edges: BrainEdge[];
  /** the strongest-evidence route — same shape, when it differs */
  salient?: {
    hops: PathPayload['hops'];
    nodes: BrainNode[];
    edges: BrainEdge[];
  } | null;
}

interface InsightItem {
  text: string;
  to?: string;
  lift?: number;
}

interface InsightsPayload {
  id: string;
  type: BrainNodeType;
  label: string;
  signature: InsightItem[];
  bridges: InsightItem[];
  enrichment: InsightItem[];
  anomaly: InsightItem[];
  /** fan ledger vs canon ledger — the cross-verdict judgments */
  verdict: InsightItem[];
}

// ---- type + edge chrome ----------------------------------------------------

const TYPE_META: Record<BrainNodeType, { label: string; singular: string; color: string; icon: typeof Users }> = {
  character: { label: 'Characters', singular: 'Character', color: '#f59e0b', icon: Users },
  trope: { label: 'Tropes', singular: 'Trope', color: '#8b5cf6', icon: BookOpen },
  show: { label: 'Stories', singular: 'Story', color: '#34d399', icon: Tv },
  // Brain 3.0 node types — the casting half of the vault
  va: { label: 'Voice Actors', singular: 'Voice Actor', color: '#60a5fa', icon: Mic },
  episode: { label: 'Episodes', singular: 'Episode', color: '#94a3b8', icon: Clapperboard },
};

const EDGE_META: Record<BrainEdgeKind, { color: string; label: string }> = {
  carries: { color: '#8b5cf6', label: 'carries' },
  pairs: { color: 'rgba(139,92,246,0.35)', label: 'plays with' },
  appears: { color: '#f59e0b', label: 'appears in' },
  plays: { color: '#34d399', label: 'played in' },
  bond: { color: '#fb7185', label: 'bond' },
  duo: { color: '#f472b6', label: 'duo' },
  // Brain 3.0 factual-casting kinds — records, not claims: muted so they
  // never out-shout the salience edges in the picture
  voices: { color: 'rgba(96,165,250,0.45)', label: 'voices' },
  featured: { color: 'rgba(148,163,184,0.28)', label: 'featured in' },
  tagged: { color: 'rgba(139,92,246,0.22)', label: 'tagged in' },
  hosts: { color: 'rgba(52,211,153,0.30)', label: 'hosts' },
  guests: { color: 'rgba(96,165,250,0.35)', label: 'guest in' },
};

const EDGE_REST: Record<BrainEdgeKind, number> = {
  carries: 15, pairs: 19, appears: 13, plays: 13, bond: 17, duo: 14,
  voices: 16, featured: 21, tagged: 21, hosts: 12, guests: 18,
};

// ---- physics ---------------------------------------------------------------
// sky units: x,y in 0-100 percent; y pre-multiplied by the canvas aspect k so
// every distance reads the same in pixels whichever way it points.
interface Pos { x: number; y: number }

const REPEL_A = 260;        // pairwise repulsion /s²
const SPRING_A = 0.85;      // edge rest-length pull /s²
const CENTER_A = 0.4;       // radial pull toward (50, 50) /s²
const FRICTION = 2.6;       // exponential velocity damping /s
const V_MAX = 90;           // velocity clamp (sky units /s)
const DT_MIN = 1 / 240;
const DT_MAX = 1 / 40;
const SLEEP_TICKS = 140;    // quiet ticks before the sim sleeps
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2.8;

/** deterministic multi-ring initial layout — the center in the middle,
 *  everything else on concentric rings so the sim starts spread out */
function seedLayout(ids: string[], center: string | null, k: number): Record<string, Pos> {
  const pos: Record<string, Pos> = {};
  const others = ids.filter(id => id !== center);
  if (center) pos[center] = { x: 50, y: 50 / k };
  others.forEach((id, i) => {
    const ring = i < 18 ? 0 : i < 54 ? 1 : 2;
    const r = 16 + ring * 13;
    const per = ring === 0 ? 18 : ring === 1 ? 36 : others.length - 54;
    const idx = ring === 0 ? i : ring === 1 ? i - 18 : i - 54;
    const a = (idx / Math.max(1, per)) * Math.PI * 2 + ring * 0.4;
    pos[id] = { x: 50 + Math.cos(a) * r, y: (50 + Math.sin(a) * r) / k };
  });
  return pos;
}

export function BrainView() {
  const center = useLibrary(s => s.brainCenter);
  const setBrainCenter = useLibrary(s => s.setBrainCenter);

  // ---- data ---------------------------------------------------------------
  const [graph, setGraph] = useState<GraphPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  // ---- controls -----------------------------------------------------------
  const [depth, setDepth] = useState<1 | 2>(1);
  const [types, setTypes] = useState<BrainNodeType[]>(['character', 'trope', 'show', 'va', 'episode']);
  const [selected, setSelected] = useState<string | null>(null);
  const [pathMode, setPathMode] = useState(false);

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

  // ---- main graph fetch (center / depth / type-filtered) -------------------
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setFailed(false);
    setSelected(null);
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
      } catch {
        if (alive) { setFailed(true); setGraph(null); }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [center, depth, types, retryToken]);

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
  const [pathData, setPathData] = useState<PathPayload | null>(null);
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
      if (!d.found) setPathError('No connection exists between these two nodes.');
    } catch {
      setPathError('The trace failed — try again in a moment.');
    } finally {
      setPathLoading(false);
    }
  };

  // whichever payload owns the canvas: the traced path while it exists,
  // otherwise the center's local graph
  const active = useMemo(() => {
    if (pathData && pathData.found) {
      return { nodes: pathData.nodes, edges: pathData.edges };
    }
    return { nodes: graph?.nodes ?? [], edges: graph?.edges ?? [] };
  }, [graph, pathData]);

  const byId = useMemo(() => new Map(active.nodes.map(n => [n.id, n])), [active.nodes]);
  const degree = useMemo(() => {
    const d: Record<string, number> = {};
    for (const e of active.edges) {
      d[e.a] = (d[e.a] || 0) + 1;
      d[e.b] = (d[e.b] || 0) + 1;
    }
    return d;
  }, [active.edges]);
  const neighborsOf = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const e of active.edges) {
      if (!m.has(e.a)) m.set(e.a, new Set());
      if (!m.has(e.b)) m.set(e.b, new Set());
      m.get(e.a)!.add(e.b);
      m.get(e.b)!.add(e.a);
    }
    return m;
  }, [active.edges]);

  const selectedNode = selected ? byId.get(selected) || null : null;
  const centerNode = active ? byId.get(center || '') || null : null;

  // the selected character's on-screen duos — the strongest 'who goes with
  // who' links visible in this subgraph, ranked by shared episodes
  const selectedDuos = useMemo(() => {
    if (!selectedNode || selectedNode.type !== 'character') return [];
    const out: Array<{ node: BrainNode; shared: number; lift?: number; label: string }> = [];
    for (const e of active.edges) {
      if (e.kind !== 'duo') continue;
      const otherId = e.a === selectedNode.id ? e.b : e.b === selectedNode.id ? e.a : null;
      if (!otherId) continue;
      const n = byId.get(otherId);
      if (!n) continue;
      out.push({ node: n, shared: e.n ?? e.w, lift: e.lift, label: e.label || '' });
    }
    return out.sort((x, y) => y.shared - x.shared).slice(0, 8);
  }, [selectedNode, active.edges, byId]);

  // ---- insights: the brain's derived judgments about the selected node ----
  const [insights, setInsights] = useState<InsightsPayload | null>(null);
  const insightsSeq = useRef(0);
  useEffect(() => {
    setInsights(null);
    const seq = ++insightsSeq.current;
    if (!selectedNode) return;
    (async () => {
      try {
        const res = await fetch(`/api/brain?mode=insights&id=${encodeURIComponent(selectedNode.id)}`);
        if (seq !== insightsSeq.current) return;
        if (!res.ok) return;
        const d: InsightsPayload = await res.json();
        if (seq !== insightsSeq.current) return;
        setInsights(d);
      } catch { /* insights are best-effort — the card still works */ }
    })();
  }, [selectedNode]);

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

  // ---- canvas physics + rendering ------------------------------------------
  const canvasElRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const roRef = useRef<ResizeObserver | null>(null);
  const kRef = useRef(0.625);
  const sizeRef = useRef({ w: 800, h: 500 });
  const dprRef = useRef(1);
  const posRef = useRef<Record<string, Pos>>({});
  const velRef = useRef<Record<string, Pos>>({});
  const nodesRef = useRef<BrainNode[]>([]);
  const edgesRef = useRef<BrainEdge[]>([]);
  const rafRef = useRef<number | null>(null);
  const quietRef = useRef(0);
  const hoverRef = useRef<string | null>(null);
  const [hoverLabel, setHoverLabel] = useState<string | null>(null);
  const dragRef = useRef<{ id: string; dx: number; dy: number; sx: number; sy: number } | null>(null);
  const panRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const didDragRef = useRef(false);
  const [view, setView] = useState({ scale: 1, tx: 0, ty: 0 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const centerRef = useRef<string | null>(center);
  centerRef.current = center;
  const selectedRef = useRef<string | null>(selected);
  selectedRef.current = selected;

  const attachWrap = useCallback((el: HTMLDivElement | null) => {
    wrapRef.current = el;
    roRef.current?.disconnect();
    roRef.current = null;
    if (!el) return;
    const upd = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        kRef.current = r.height / r.width;
        sizeRef.current = { w: r.width, h: r.height };
        dprRef.current = Math.min(2, window.devicePixelRatio || 1);
        wakeSim();
      }
    };
    upd();
    roRef.current = new ResizeObserver(upd);
    roRef.current.observe(el);
  }, []);

  // (re)seed physics whenever the active payload changes
  useEffect(() => {
    const ids = active.nodes.map(n => n.id);
    const effCenter = pathData?.found ? (ids[0] ?? null) : center;
    posRef.current = seedLayout(ids, effCenter, kRef.current);
    velRef.current = {};
    nodesRef.current = active.nodes;
    edgesRef.current = active.edges;
    quietRef.current = 0;
    setView({ scale: 1, tx: 0, ty: 0 });
    wakeSim();
  }, [active, center, pathData]);

  const wakeSim = () => {
    if (rafRef.current !== null) return;
    quietRef.current = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const nodes = nodesRef.current;
      const edges = edgesRef.current;
      const pos = posRef.current;
      const vel = velRef.current;
      const k = kRef.current || 0.625;
      if (nodes.length === 0) { rafRef.current = null; return; }
      const dt = Math.min(DT_MAX, Math.max(DT_MIN, (now - last) / 1000));
      last = now;
      let energy = 0;
      const dragged = dragRef.current?.id ?? null;
      const pinned = centerRef.current;

      // pairwise repulsion (O(n²), n ≤ ~140 — a few ms per tick)
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i].id;
        const pa = pos[a];
        if (!pa) continue;
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j].id;
          const pb = pos[b];
          if (!pb) continue;
          let dx = pa.x - pb.x;
          let dy = (pa.y - pb.y) * k;
          let d2 = dx * dx + dy * dy;
          if (d2 < 0.01) { dx = 0.5 - Math.random(); dy = (0.5 - Math.random()) * k; d2 = dx * dx + dy * dy; }
          const d = Math.sqrt(d2);
          const minSep = 5.5; // dot + label personal space (sky units)
          const core = d < minSep ? REPEL_A * 2 * (minSep - d) / minSep : 0;
          const f = ((REPEL_A / d2) + core) * dt;
          const fx = (dx / d) * f;
          const fy = (dy / d) * f / k;
          if (a !== dragged) { vel[a] = vel[a] || { x: 0, y: 0 }; vel[a].x += fx; vel[a].y += fy; }
          if (b !== dragged) { vel[b] = vel[b] || { x: 0, y: 0 }; vel[b].x -= fx; vel[b].y -= fy; }
        }
      }

      // springs — each edge pulls toward its rest length by kind
      for (const e of edges) {
        const pa = pos[e.a], pb = pos[e.b];
        if (!pa || !pb) continue;
        const dx = pa.x - pb.x;
        const dy = (pa.y - pb.y) * k;
        const d = Math.max(0.01, Math.sqrt(dx * dx + dy * dy));
        const rest = EDGE_REST[e.kind] || 16;
        const f = SPRING_A * (d - rest) * dt;
        const fx = (dx / d) * f;
        const fy = (dy / d) * f / k;
        if (e.a !== dragged) { vel[e.a] = vel[e.a] || { x: 0, y: 0 }; vel[e.a].x -= fx; vel[e.a].y -= fy; energy += Math.abs(f); }
        if (e.b !== dragged) { vel[e.b] = vel[e.b] || { x: 0, y: 0 }; vel[e.b].x += fx; vel[e.b].y += fy; }
      }

      // center gravity + integration + damping
      const fr = Math.exp(-FRICTION * dt);
      for (const n of nodes) {
        const id = n.id;
        if (id === dragged) continue;
        const p = pos[id]; const v = vel[id] || (vel[id] = { x: 0, y: 0 });
        if (id === pinned) { v.x = 0; v.y = 0; p.x = 50; p.y = 50 / k; continue; }
        v.x += (50 - p.x) * CENTER_A * dt;
        v.y += ((50 / k) - p.y) * CENTER_A * dt;
        v.x *= fr; v.y *= fr;
        const sp = Math.hypot(v.x, v.y);
        if (sp > V_MAX) { v.x = v.x / sp * V_MAX; v.y = v.y / sp * V_MAX; }
        energy += sp;
        p.x = Math.max(2, Math.min(98, p.x + v.x * dt));
        p.y = Math.max(2 / k, Math.min(98 / k, p.y + v.y * dt));
      }

      draw();
      quietRef.current = energy < 0.6 ? quietRef.current + 1 : 0;
      if (quietRef.current >= SLEEP_TICKS) { rafRef.current = null; return; }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  // ---- render pass ---------------------------------------------------------
  const draw = () => {
    const canvas = canvasElRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const { w, h } = sizeRef.current;
    const dpr = dprRef.current;
    if (w < 10 || h < 10) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { scale, tx, ty } = viewRef.current;
    const pos = posRef.current;
    const nodes = nodesRef.current;
    const edges = edgesRef.current;
    const k = kRef.current;
    const hovered = hoverRef.current;
    const sel = selectedRef.current;
    const cId = centerRef.current;
    const isPath = !!pathData?.found;
    const hoverSet = hovered ? neighborsOf.get(hovered) : undefined;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // canvas space transform: percent -> px (with aspect), then pan/zoom
    const px = (p: Pos) => ({
      x: (p.x * (w / 100)) * scale + tx,
      y: (p.y * k * (h / 100)) * scale + ty,
    });

    // vignette backdrop
    const bg = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.7);
    bg.addColorStop(0, 'rgba(24,24,27,0.55)');
    bg.addColorStop(1, 'rgba(9,9,11,0)');
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // edges
    for (const e of edges) {
      const pa = pos[e.a], pb = pos[e.b];
      if (!pa || !pb) continue;
      const A = px(pa), B = px(pb);
      const meta = EDGE_META[e.kind] || EDGE_META.carries;
      const dim = (hoverSet && hovered !== e.a && hovered !== e.b && !hoverSet.has(e.a) && !hoverSet.has(e.b)) ? 0.18 : 1;
      const alphaBase = e.kind === 'pairs' ? 0.16 : e.kind === 'bond' ? 0.5 : e.kind === 'duo' ? 0.55 : 0.34;
      const alpha = Math.min(0.75, alphaBase + Math.min(0.3, e.w * 0.035)) * dim;
      ctx.strokeStyle = meta.color;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = (isPath || sel === e.a || sel === e.b) ? 1.8 : 1.1;
      ctx.beginPath();
      ctx.moveTo(A.x, A.y);
      ctx.lineTo(B.x, B.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // nodes
    for (const n of nodes) {
      const p = pos[n.id];
      if (!p) continue;
      const P = px(p);
      const deg = degree[n.id] || 0;
      const r = n.id === cId ? 12
        : Math.max(4.5, Math.min(10, 4.5 + deg * 0.55)) * (n.type === 'show' ? 1.15 : 1);
      const meta = TYPE_META[n.type];
      const dim = hoverSet && hovered !== n.id && !hoverSet.has(n.id) ? 0.3 : 1;
      ctx.globalAlpha = dim;

      // glow for the center / selected / hovered
      if (n.id === cId || n.id === sel || n.id === hovered) {
        const g = ctx.createRadialGradient(P.x, P.y, 0, P.x, P.y, r * 3.2);
        g.addColorStop(0, meta.color + '55');
        g.addColorStop(1, meta.color + '00');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(P.x, P.y, r * 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = meta.color;
      ctx.beginPath();
      ctx.arc(P.x, P.y, r, 0, Math.PI * 2);
      ctx.fill();
      // hollow core — Obsidian-style dot
      ctx.fillStyle = '#09090b';
      ctx.beginPath();
      ctx.arc(P.x, P.y, Math.max(1.5, r * 0.42), 0, Math.PI * 2);
      ctx.fill();
      // rings: center (amber halo) + selected (white)
      if (n.id === cId) {
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(P.x, P.y, r + 4, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (n.id === sel) {
        ctx.strokeStyle = '#fafafa';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(P.x, P.y, r + 3, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // labels — always for center/selected/hovered/deg>=4 hubs at any zoom;
      // the rest fade in above 0.8 zoom
      const major = n.id === cId || n.id === sel || n.id === hovered || deg >= 4;
      if (major || scale > 0.82) {
        const fs = Math.max(9.5, Math.min(12, 10 * scale));
        ctx.font = `${n.id === cId ? '700' : '500'} ${fs}px ui-sans-serif, system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const label = n.label.length > 22 ? n.label.slice(0, 21) + '…' : n.label;
        const ly = P.y + r + 4;
        ctx.fillStyle = 'rgba(9,9,11,0.72)';
        const tw = ctx.measureText(label).width;
        ctx.fillRect(P.x - tw / 2 - 3, ly, tw + 6, fs + 3);
        ctx.fillStyle = n.id === cId ? '#fde68a' : dim < 1 ? '#71717a' : '#d4d4d8';
        ctx.fillText(label, P.x, ly + 1.5);
      }
    }
  };

  // redraw on view transform changes (pan/zoom while asleep)
  useEffect(() => { draw(); });

  // ---- pointer interaction -------------------------------------------------
  const toSky = (cx: number, cy: number): Pos => {
    const { w, h } = sizeRef.current;
    const { scale, tx, ty } = viewRef.current;
    return {
      x: (cx - tx) / scale / (w / 100),
      y: (cy - ty) / scale / (kRef.current * (h / 100)),
    };
  };
  const hit = (cx: number, cy: number): string | null => {
    const { w, h } = sizeRef.current;
    const { scale, tx, ty } = viewRef.current;
    let best: string | null = null;
    let bestD2 = Infinity;
    for (const n of nodesRef.current) {
      const p = posRef.current[n.id];
      if (!p) continue;
      const nx = p.x * (w / 100) * scale + tx;
      const ny = p.y * kRef.current * (h / 100) * scale + ty;
      const d2 = (nx - cx) ** 2 + (ny - cy) ** 2;
      const deg = degree[n.id] || 0;
      const r = n.id === centerRef.current ? 12 : Math.min(10, 4.5 + deg * 0.55) + 8;
      if (d2 < r * r && d2 < bestD2) { best = n.id; bestD2 = d2; }
    }
    return best;
  };
  const localPt = (e: { currentTarget: EventTarget & Element; clientX: number; clientY: number }) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // capture is an optimization — a stale pointer id must never break the
      // drag itself (synthetic events, released pointers, Safari edge cases)
    }
    const { x, y } = localPt(e);
    const id = hit(x, y);
    didDragRef.current = false;
    if (id) {
      const p = posRef.current[id];
      const sky = toSky(x, y);
      dragRef.current = { id, dx: sky.x - p.x, dy: sky.y - p.y, sx: e.clientX, sy: e.clientY };
      wakeSim();
    } else {
      panRef.current = { sx: e.clientX, sy: e.clientY, ox: viewRef.current.tx, oy: viewRef.current.ty };
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const { x, y } = localPt(e);
    if (dragRef.current) {
      const d = dragRef.current;
      const sky = toSky(x, y);
      const p = posRef.current[d.id];
      if (!p) return;
      const k = kRef.current;
      p.x = Math.max(2, Math.min(98, sky.x - d.dx));
      p.y = Math.max(2 / k, Math.min(98 / k, sky.y - d.dy));
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 3) didDragRef.current = true;
      wakeSim();
      return;
    }
    if (panRef.current) {
      const p = panRef.current;
      setView(v => ({ ...v, tx: p.ox + (e.clientX - p.sx), ty: p.oy + (e.clientY - p.sy) }));
      return;
    }
    const id = hit(x, y);
    if (id !== hoverRef.current) {
      hoverRef.current = id;
      setHoverLabel(id ? byId.get(id)?.label ?? null : null);
      wakeSim();
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const wasDrag = didDragRef.current;
    const { x, y } = localPt(e);
    const id = dragRef.current && wasDrag ? null : hit(x, y);
    dragRef.current = null;
    panRef.current = null;
    if (!wasDrag) {
      if (id) setSelected(id === selectedRef.current ? null : id);
      else setSelected(null);
    }
  };
  const onDoubleClick = (e: React.MouseEvent) => {
    const { x, y } = localPt(e);
    const id = hit(x, y);
    if (id && id !== centerRef.current) {
      setBrainCenter(id);
      setPathData(null);
      setSelected(null);
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const { x, y } = localPt(e);
    const factor = Math.exp(-e.deltaY * 0.0016);
    setView(v => {
      const scale = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, v.scale * factor));
      const kx = 1 - scale / v.scale; // zoom anchored at cursor
      return {
        scale,
        tx: v.tx + (x - v.tx) * kx,
        ty: v.ty + (y - v.ty) * kx,
      };
    });
  };
  const zoomBy = (f: number) => {
    setView(v => {
      const scale = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, v.scale * f));
      const kx = 1 - scale / v.scale;
      const { w, h } = sizeRef.current;
      return { scale, tx: v.tx + (w / 2 - v.tx) * kx, ty: v.ty + (h / 2 - v.ty) * kx };
    });
  };
  const resetView = () => setView({ scale: 1, tx: 0, ty: 0 });

  const openNode = (n: BrainNode) => openBrainTarget({
    type: n.type, slug: n.slug, key: n.key, show: n.show, id: n.id, label: n.label,
  });

  const census = graph?.census;
  const hubs = graph?.topHubs ?? [];
  const hasCenter = !!center;
  const typedCounts: Record<BrainNodeType, number> = useMemo(() => {
    const c: Record<BrainNodeType, number> = { character: 0, trope: 0, show: 0, va: 0, episode: 0 };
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
            One connected mind-map of the whole vault — every character, every trope and every
            story, wired by the patterns they share. Pink links are proven duos: the pairs the
            archive keeps casting together — who goes with who. Pick a node to grow its local
            graph, trace how any two things connect, and open anything you discover.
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
            {(census.vas ?? 0) > 0 && (
              <span className="rounded-full border border-sky-500/25 bg-sky-500/[0.07] px-2.5 py-1 text-sky-300/90">
                <span className="font-semibold tabular-nums">{census.vas.toLocaleString()}</span> voices
              </span>
            )}
            {(census.episodes ?? 0) > 0 && (
              <span className="rounded-full border border-zinc-600/60 bg-zinc-800/40 px-2.5 py-1 text-zinc-300/90">
                <span className="font-semibold tabular-nums">{census.episodes.toLocaleString()}</span> episodes
              </span>
            )}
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
            type="search"
            value={query}
            onChange={e => { setQuery(e.target.value); setSuggestOpen(true); }}
            onFocus={() => setSuggestOpen(true)}
            onBlur={() => setTimeout(() => setSuggestOpen(false), 160)}
            placeholder="Search the brain…  (character, trope, story)"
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
            onClick={() => setBrainCenter(null)}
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
          {loading ? 'Growing…' : `${active.nodes.length} nodes · ${active.edges.length} links`}
        </span>
      </div>

      {/* canvas + overlays */}
      <div className="relative overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
        <div
          ref={attachWrap}
          className="h-[58vh] min-h-[420px] w-full touch-none select-none sm:h-[560px]"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onDoubleClick={onDoubleClick}
          onWheel={onWheel}
          role="application"
          aria-label={`The vault brain graph${centerNode ? ` centered on ${centerNode.label}` : ' overview'} — ${active.nodes.length} nodes, ${active.edges.length} links. Use the search field to pick a center.`}
        >
          <canvas ref={canvasElRef} className="block h-full w-full cursor-grab active:cursor-grabbing" />
        </div>

        {/* hover tooltip */}
        {hoverLabel && !dragRef.current && (
          <div className="pointer-events-none absolute left-1/2 top-2 -translate-x-1/2 rounded-full border border-zinc-700 bg-zinc-900/90 px-3 py-1 text-[11px] text-zinc-200 shadow-lg">
            {hoverLabel} <span className="text-zinc-500">— click to inspect, double-click to re-center</span>
          </div>
        )}

        {/* zoom + reset controls */}
        <div className="absolute bottom-3 right-3 flex flex-col gap-1">
          <Button size="icon" variant="outline" onClick={() => zoomBy(1.25)} aria-label="Zoom in" className="h-8 w-8 border-zinc-700 bg-zinc-900/80 text-zinc-300 hover:border-violet-500/50">
            <Plus className="h-4 w-4" aria-hidden />
          </Button>
          <Button size="icon" variant="outline" onClick={() => zoomBy(0.8)} aria-label="Zoom out" className="h-8 w-8 border-zinc-700 bg-zinc-900/80 text-zinc-300 hover:border-violet-500/50">
            <Minus className="h-4 w-4" aria-hidden />
          </Button>
          <Button size="icon" variant="outline" onClick={resetView} aria-label="Reset the view" className="h-8 w-8 border-zinc-700 bg-zinc-900/80 text-zinc-300 hover:border-violet-500/50">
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
                        {d.lift
                          ? (
                            <span
                              className="shrink-0 rounded-full bg-pink-500/15 px-1.5 text-[9.5px] font-semibold tabular-nums text-pink-300"
                              title={`${d.shared} episodes together — ${d.lift}× more likely than chance`}
                            >{d.lift}×</span>
                          )
                          : <span className="shrink-0 text-[9.5px] tabular-nums text-zinc-600">×{d.shared}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* insights — what the brain has worked out about this node */}
            {insights && (insights.signature.length + insights.bridges.length + insights.enrichment.length + insights.anomaly.length + insights.verdict.length) > 0 && (
              <div className="mt-3 border-t border-zinc-800 pt-2.5">
                <h4 className="flex items-center gap-1 text-[9.5px] font-bold uppercase tracking-[0.16em] text-zinc-500">
                  <Sparkles className="h-3 w-3 text-violet-400" aria-hidden /> The brain judges
                </h4>
                <ul className="mt-1.5 max-h-44 space-y-1.5 overflow-y-auto pr-1">
                  {[
                    ...insights.verdict.map(x => ({ ...x, tag: 'verdict' })),
                    ...insights.signature.map(x => ({ ...x, tag: 'signature' })),
                    ...insights.bridges.map(x => ({ ...x, tag: 'bridge' })),
                    ...insights.enrichment.map(x => ({ ...x, tag: 'pattern' })),
                    ...insights.anomaly.map(x => ({ ...x, tag: 'anomaly' })),
                  ].map((x, i) => (
                    <li key={i} className="text-[10.5px] leading-relaxed text-zinc-400">
                      <span
                        className={cn(
                          'mr-1 rounded px-1 py-px text-[8.5px] font-bold uppercase tracking-wider',
                          x.tag === 'verdict' && 'bg-rose-500/15 text-rose-300',
                          x.tag === 'signature' && 'bg-pink-500/15 text-pink-300',
                          x.tag === 'bridge' && 'bg-violet-500/15 text-violet-300',
                          x.tag === 'pattern' && 'bg-emerald-500/15 text-emerald-300',
                          x.tag === 'anomaly' && 'bg-amber-500/15 text-amber-300',
                        )}
                      >
                        {x.tag}
                      </span>
                      {x.to
                        ? (
                          <button
                            type="button"
                            onClick={() => { setBrainCenter(x.to!); setSelected(null); setPathData(null); }}
                            className="text-left text-zinc-300 underline decoration-zinc-700 underline-offset-2 transition-colors hover:text-violet-300"
                          >
                            {x.text}
                          </button>
                        )
                        : x.text}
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

        {/* legend */}
        <div className="absolute bottom-3 left-3 flex flex-col gap-1 rounded-lg border border-zinc-800 bg-zinc-900/80 px-2.5 py-2 backdrop-blur">
          {(Object.keys(TYPE_META) as BrainNodeType[]).map(t => (
            <span key={t} className="flex items-center gap-1.5 text-[10px] text-zinc-400">
              <span className="h-2 w-2 rounded-full" style={{ background: TYPE_META[t].color }} aria-hidden />
              {TYPE_META[t].singular}
            </span>
          ))}
          <span className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[9px] text-zinc-500">
            <span className="flex items-center gap-1"><span className="inline-block h-px w-3" style={{ background: EDGE_META.duo.color }} aria-hidden />duo</span>
            <span className="flex items-center gap-1"><span className="inline-block h-px w-3" style={{ background: EDGE_META.bond.color }} aria-hidden />bond</span>
            <span className="flex items-center gap-1"><span className="inline-block h-px w-3" style={{ background: EDGE_META.carries.color }} aria-hidden />carries</span>
            <span className="flex items-center gap-1"><span className="inline-block h-px w-3" style={{ background: EDGE_META.appears.color }} aria-hidden />appears</span>
          </span>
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
              <div className="space-y-2.5">
                <RouteChain
                  hops={pathData.hops}
                  nodes={pathData.nodes}
                  onHop={n => { setBrainCenter(n.id); setSelected(null); }}
                />
                {pathData.salient && (
                  <div>
                    <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">
                      Strongest route — every hop earns its place
                    </p>
                    <RouteChain
                      hops={pathData.salient.hops}
                      nodes={pathData.salient.nodes}
                      onHop={n => { setBrainCenter(n.id); setSelected(null); }}
                    />
                  </div>
                )}
              </div>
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

      {/* keyboard hints */}
      <p className="text-[11px] leading-relaxed text-zinc-600">
        Drag dots to pull them out of the weave, drag empty space to pan, scroll to zoom. Click a node to
        inspect it; double-click the canvas empty space to deselect. The URL shares the graph —{' '}
        <span className="text-zinc-500">?brain=character:joker</span> re-opens this exact view.
      </p>
    </div>
  );
}

/** One rendered hop chain for the tracer — shortest or strongest route. */
function RouteChain({ hops, nodes, onHop }: {
  hops: PathPayload['hops'];
  nodes: BrainNode[];
  onHop: (n: BrainNode) => void;
}) {
  return (
    <ol className="flex flex-wrap items-center gap-1.5">
      {hops.map((h, i) => (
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
              const n = nodes.find(x => x.id === h.id);
              if (n) onHop(n);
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
