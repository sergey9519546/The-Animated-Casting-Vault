/**
 * brain-sim — the Brain's canvas engine, free of React.
 *
 * The engine owns pixels and physics; the shell (brain-view.tsx) owns
 * state, panels and keyboard. Everything the shell needs flows through
 * this public surface:
 *
 *   new BrainSim(canvas, { onHover, onSelect, onRecenter })
 *   setGraph(nodes, edges, centerId, { fit })   replace the space — nodes
 *                                               that survive keep their
 *                                               positions, so re-centers
 *                                               glide instead of scrambling
 *   merge(nodes, edges, anchorId)              grow-in-place: new nodes
 *                                               sprout around the anchor
 *   setCenter(id) / setSelected(id)            chrome emphasis
 *   setMutedKinds(kinds)                       hide edge kinds (from the
 *                                               springs, the draw pass and
 *                                               the hit-degree)
 *   zoomBy(f) / resetView() / fit() / fitIfOversized()
 *   focusNearest(fromId, dx, dy)               keyboard graph walking
 *   destroy()
 *
 * Physics: the same proven spring model as the Constellation — pairwise
 * repulsion, per-kind edge springs, radial gravity, exponential friction —
 * in "sky units" (x,y as 0-100 percents, y pre-multiplied by the canvas
 * aspect k so every distance reads the same in pixels whichever way it
 * points). The center node is softly homed to the middle of the view
 * (HOME_A), so it glides there instead of teleporting. The sim sleeps
 * after SLEEP_TICKS quiet ticks and wakes on demand.
 *
 * Rendering upgrades over the first Brain: character nodes render their
 * vault portraits (circular clip, type-colored ring, dot fallback while
 * loading or when a portrait is missing), and parallel edges between the
 * same pair bow apart on quadratic curves instead of overlapping into one
 * straight hairline.
 */
import type { BrainEdge, BrainEdgeKind, BrainNode, BrainNodeType } from '@/lib/brain';

// ---- chrome ----------------------------------------------------------------

export const TYPE_COLORS: Record<BrainNodeType, string> = {
  character: '#f59e0b',
  trope: '#8b5cf6',
  show: '#34d399',
};

export const EDGE_META: Record<BrainEdgeKind, { color: string; label: string }> = {
  carries: { color: '#8b5cf6', label: 'carries' },
  pairs: { color: 'rgba(139,92,246,0.35)', label: 'plays with' },
  appears: { color: '#f59e0b', label: 'appears in' },
  plays: { color: '#34d399', label: 'played in' },
  bond: { color: '#fb7185', label: 'bond' },
  duo: { color: '#f472b6', label: 'duo' },
};

const EDGE_REST: Record<BrainEdgeKind, number> = {
  carries: 15, pairs: 19, appears: 13, plays: 13, bond: 17, duo: 14,
};

// ---- physics constants (the constellation spring model) --------------------

const REPEL_A = 260;        // pairwise repulsion /s²
const SPRING_A = 0.85;      // edge rest-length pull /s²
const CENTER_A = 0.4;       // radial pull toward (50, 50) /s²
const HOME_A = 5.2;         // soft homing for the pinned center node /s²
const FRICTION = 2.6;       // exponential velocity damping /s
const V_MAX = 90;           // velocity clamp (sky units /s)
const DT_MIN = 1 / 240;
const DT_MAX = 1 / 40;
const SLEEP_TICKS = 140;    // quiet ticks before the sim sleeps
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2.8;
const MIN_SEP = 5.5;        // dot + label personal space (sky units)
const CURVE_STEP = 13;      // px between bowed parallel edges

interface Pos { x: number; y: number }

export interface BrainSimCallbacks {
  /** hovered node label, or null when the pointer left every node */
  onHover?(label: string | null): void;
  /** a clean click (no drag) — id of the clicked node, or null for empty space */
  onSelect?(id: string | null): void;
  /** double-click on a node — the shell re-centers the graph on it */
  onRecenter?(id: string): void;
}

interface ShownEdge extends BrainEdge {
  /** sibling index around the pair's midpoint, centered at 0 */
  curve: number;
}

function pairKey(e: BrainEdge): string {
  return e.a < e.b ? `${e.a}|${e.b}` : `${e.b}|${e.a}`;
}

function edgeKey(e: BrainEdge): string {
  return `${pairKey(e)}|${e.kind}`;
}

export class BrainSim {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private cb: BrainSimCallbacks;
  private ro: ResizeObserver | null = null;

  // metrics
  private w = 800;
  private h = 500;
  private k = 0.625;
  private dpr = 1;

  // graph state
  private nodes: BrainNode[] = [];
  private allEdges: BrainEdge[] = [];
  private edges: ShownEdge[] = [];
  private byId = new Map<string, BrainNode>();
  private degree = new Map<string, number>();
  private neighbors = new Map<string, Set<string>>();
  private muted = new Set<BrainEdgeKind>();
  private centerId: string | null = null;
  private selectedId: string | null = null;

  // motion
  private pos = new Map<string, Pos>();
  private vel = new Map<string, Pos>();
  private raf: number | null = null;
  private quiet = 0;

  // view + pointer
  private view = { scale: 1, tx: 0, ty: 0 };
  private hover: string | null = null;
  private drag: { id: string; dx: number; dy: number; sx: number; sy: number; moved: boolean } | null = null;
  private pan: { sx: number; sy: number; ox: number; oy: number } | null = null;
  private pinch: { d: number; cx: number; cy: number } | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinchGuard = 0;

  // portraits — url -> loaded image (or null while pending / permanently failed)
  private imgCache = new Map<string, HTMLImageElement | null>();

  constructor(canvas: HTMLCanvasElement, cb: BrainSimCallbacks) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.cb = cb;
    // native listeners so the wheel channel can be non-passive (React's
    // onWheel is passive and cannot stop the page from scrolling)
    canvas.addEventListener('pointerdown', this.pd);
    canvas.addEventListener('pointermove', this.pmv);
    canvas.addEventListener('pointerup', this.pup);
    canvas.addEventListener('pointercancel', this.pup);
    canvas.addEventListener('wheel', this.pw, { passive: false });
    canvas.addEventListener('dblclick', this.pdb);
    this.ro = new ResizeObserver(() => this.measure());
    this.ro.observe(canvas);
    this.measure();
  }

  destroy(): void {
    this.canvas.removeEventListener('pointerdown', this.pd);
    this.canvas.removeEventListener('pointermove', this.pmv);
    this.canvas.removeEventListener('pointerup', this.pup);
    this.canvas.removeEventListener('pointercancel', this.pup);
    this.canvas.removeEventListener('wheel', this.pw);
    this.canvas.removeEventListener('dblclick', this.pdb);
    this.ro?.disconnect();
    this.ro = null;
    if (this.raf !== null) { cancelAnimationFrame(this.raf); this.raf = null; }
  }

  // ---- public surface ------------------------------------------------------

  /** Replace the graph. Surviving nodes keep their positions — only new
   *  ones are seeded, so the space stays continuous across re-centers. */
  setGraph(nodes: BrainNode[], edges: BrainEdge[], centerId: string | null, opts: { fit?: boolean } = {}): void {
    this.centerId = centerId;
    this.reindex(nodes, edges);
    const ids = new Set(this.byId.keys());
    for (const id of [...this.pos.keys()]) {
      if (!ids.has(id)) { this.pos.delete(id); this.vel.delete(id); }
    }
    this.seedRing(nodes.filter(n => !this.pos.has(n.id)), centerId);
    if (opts.fit) this.fit();
    this.wake();
  }

  /** Grow-in-place: merge new nodes/edges around the anchor. Existing
   *  bodies never move beyond what the springs do; new ones sprout in a
   *  fan around the anchor's current position. */
  merge(nodes: BrainNode[], edges: BrainEdge[], anchorId: string | null): { fresh: number; newEdges: number } {
    const fresh: BrainNode[] = [];
    for (const n of nodes) if (!this.byId.has(n.id)) fresh.push(n);
    const nextNodes = new Map(this.byId);
    for (const n of nodes) nextNodes.set(n.id, n);
    const seen = new Set(this.allEdges.map(edgeKey));
    const nextEdges = [...this.allEdges];
    let newEdges = 0;
    for (const e of edges) {
      const key = edgeKey(e);
      if (seen.has(key)) continue;
      seen.add(key);
      nextEdges.push(e);
      newEdges++;
    }
    this.reindex([...nextNodes.values()], nextEdges);
    const anchor = anchorId ? this.pos.get(anchorId) : null;
    const ax = anchor?.x ?? 50;
    const ay = anchor?.y ?? 50 / this.k;
    fresh.forEach((n, i) => {
      const a = (i / Math.max(1, fresh.length)) * Math.PI * 2 + 0.7 * (i % 2);
      const r = 12 + (i % 4) * 3.2;
      this.pos.set(n.id, { x: this.clampSky(ax + Math.cos(a) * r), y: this.clampSkyY(ay + Math.sin(a) * r / this.k) });
      this.vel.set(n.id, { x: 0, y: 0 });
    });
    this.wake();
    return { fresh: fresh.length, newEdges };
  }

  setCenter(id: string | null): void {
    this.centerId = id;
    this.wake();
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
    this.wake();
  }

  setMutedKinds(kinds: Iterable<BrainEdgeKind>): void {
    this.muted = new Set(kinds);
    this.rebuild();
    this.wake();
  }

  zoomBy(f: number): void {
    this.zoomAt(this.w / 2, this.h / 2, f);
    this.draw();
  }

  resetView(): void {
    this.view = { scale: 1, tx: 0, ty: 0 };
    this.draw();
  }

  /** Fit every node into the viewport with breathing room. */
  fit(): void {
    if (this.pos.size === 0) return;
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    for (const p of this.pos.values()) {
      const X = p.x * (this.w / 100);
      const Y = p.y * this.k * (this.h / 100);
      if (X < minx) minx = X; if (X > maxx) maxx = X;
      if (Y < miny) miny = Y; if (Y > maxy) maxy = Y;
    }
    const bw = Math.max(24, maxx - minx);
    const bh = Math.max(24, maxy - miny);
    const scale = Math.max(ZOOM_MIN, Math.min(1.7, Math.min(this.w / bw, this.h / bh) * 0.82));
    this.view = {
      scale,
      tx: this.w / 2 - (minx + bw / 2) * scale,
      ty: this.h / 2 - (miny + bh / 2) * scale,
    };
    this.draw();
  }

  /** Fit only when bodies fall outside the viewport — used after a grow
   *  so the user's framing is never stolen unnecessarily. */
  fitIfOversized(): boolean {
    let out = false;
    for (const p of this.pos.values()) {
      const X = p.x * (this.w / 100) * this.view.scale + this.view.tx;
      const Y = p.y * this.k * (this.h / 100) * this.view.scale + this.view.ty;
      if (X < -16 || X > this.w + 16 || Y < -16 || Y > this.h + 16) { out = true; break; }
    }
    if (out) this.fit();
    return out;
  }

  /** Keyboard walk: the neighbor of `fromId` that lies most in the (dx,dy)
   *  screen direction; falls back to the whole graph when nothing is
   *  selected. Returns the picked node id, or null when nothing lies that
   *  way. */
  focusNearest(fromId: string | null, dx: number, dy: number): string | null {
    const origin = fromId ? this.pos.get(fromId) : null;
    const ox = origin?.x ?? 50;
    const oy = origin?.y ?? 50 / this.k;
    let candidates: string[];
    if (fromId && this.neighbors.get(fromId)?.size) {
      candidates = [...this.neighbors.get(fromId)!];
    } else {
      candidates = this.nodes.map(n => n.id);
      if (!fromId) {
        // nothing selected yet — jump to the busiest node in that direction
        let busiest: string | null = null;
        let bestDeg = -1;
        for (const n of this.nodes) {
          const p = this.pos.get(n.id);
          if (!p) continue;
          const vx = p.x - ox, vy = (p.y - oy) * this.k;
          const len = Math.hypot(vx, vy) || 1;
          if ((vx / len) * dx + (vy / len) * dy < 0.1) continue;
          const d = this.degree.get(n.id) || 0;
          if (d > bestDeg) { bestDeg = d; busiest = n.id; }
        }
        return busiest;
      }
    }
    let best: string | null = null;
    let bestDot = 0.15;
    for (const id of candidates) {
      if (id === fromId) continue;
      const p = this.pos.get(id);
      if (!p) continue;
      const vx = p.x - ox, vy = (p.y - oy) * this.k;
      const len = Math.hypot(vx, vy) || 1;
      const dot = (vx / len) * dx + (vy / len) * dy;
      if (dot > bestDot) { bestDot = dot; best = id; }
    }
    return best;
  }

  // ---- internals: data -----------------------------------------------------

  private reindex(nodes: BrainNode[], allEdges: BrainEdge[]): void {
    this.nodes = nodes;
    this.byId = new Map(nodes.map(n => [n.id, n]));
    this.allEdges = allEdges;
    this.rebuild();
  }

  private rebuild(): void {
    const shown = this.allEdges.filter(e => !this.muted.has(e.kind));
    const degree = new Map<string, number>();
    const neighbors = new Map<string, Set<string>>();
    for (const e of shown) {
      degree.set(e.a, (degree.get(e.a) || 0) + 1);
      degree.set(e.b, (degree.get(e.b) || 0) + 1);
      if (!neighbors.has(e.a)) neighbors.set(e.a, new Set());
      if (!neighbors.has(e.b)) neighbors.set(e.b, new Set());
      neighbors.get(e.a)!.add(e.b);
      neighbors.get(e.b)!.add(e.a);
    }
    this.degree = degree;
    this.neighbors = neighbors;
    // bow parallel edges apart: sibling index within each unordered pair
    const perPair = new Map<string, number>();
    for (const e of shown) perPair.set(pairKey(e), (perPair.get(pairKey(e)) || 0) + 1);
    const idx = new Map<string, number>();
    this.edges = shown.map(e => {
      const pk = pairKey(e);
      const n = perPair.get(pk) || 1;
      const i = idx.get(pk) || 0;
      idx.set(pk, i + 1);
      return { ...e, curve: n > 1 ? i - (n - 1) / 2 : 0 };
    });
  }

  /** deterministic concentric-ring seeding for a replace payload */
  private seedRing(list: BrainNode[], centerId: string | null): void {
    if (list.length === 0) return;
    const anchor = centerId ? this.pos.get(centerId) : null;
    const ax = anchor?.x ?? 50;
    const ay = anchor?.y ?? 50 / this.k;
    list.forEach((n, i) => {
      const ring = i < 18 ? 0 : i < 54 ? 1 : 2;
      const r = 14 + ring * 11;
      const per = ring === 0 ? Math.min(18, list.length)
        : ring === 1 ? Math.min(36, Math.max(1, list.length - 18))
          : Math.max(1, list.length - 54);
      const idx = ring === 0 ? i : ring === 1 ? i - 18 : i - 54;
      const a = (idx / per) * Math.PI * 2 + ring * 0.4 + (i % 3) * 0.22;
      this.pos.set(n.id, {
        x: this.clampSky(ax + Math.cos(a) * r),
        y: this.clampSkyY(ay + Math.sin(a) * r / this.k),
      });
    });
  }

  private clampSky(x: number): number { return Math.max(2, Math.min(98, x)); }
  private clampSkyY(y: number): number { return Math.max(2 / this.k, Math.min(98 / this.k, y)); }

  // ---- internals: metrics + coordinates ------------------------------------

  private measure(): void {
    const r = this.canvas.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      this.w = r.width;
      this.h = r.height;
      this.k = r.height / r.width;
      this.dpr = Math.min(2, window.devicePixelRatio || 1);
      this.wake();
    }
  }

  private local(e: { clientX: number; clientY: number }): Pos {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private toSky(x: number, y: number): Pos {
    return {
      x: (x - this.view.tx) / this.view.scale / (this.w / 100),
      y: (y - this.view.ty) / this.view.scale / (this.k * (this.h / 100)),
    };
  }

  private sx(p: Pos): number { return p.x * (this.w / 100) * this.view.scale + this.view.tx; }
  private sy(p: Pos): number { return p.y * this.k * (this.h / 100) * this.view.scale + this.view.ty; }

  private radiusOf(n: BrainNode): number {
    const deg = this.degree.get(n.id) || 0;
    if (n.type === 'character') {
      const has = !!this.portraitUrl(n);
      let r = has ? 9 + Math.min(4, deg * 0.4) : 4.5 + Math.min(5, deg * 0.5);
      if (n.id === this.centerId) r = Math.max(r, has ? 13.5 : 11);
      return r;
    }
    let r = Math.max(4.5, Math.min(9.5, 4.5 + deg * 0.5)) * (n.type === 'show' ? 1.15 : 1);
    if (n.id === this.centerId) r = Math.max(r, 12);
    return r;
  }

  private hit(x: number, y: number): string | null {
    let best: string | null = null;
    let bestD2 = Infinity;
    for (const n of this.nodes) {
      const p = this.pos.get(n.id);
      if (!p) continue;
      const nx = this.sx(p), ny = this.sy(p);
      const d2 = (nx - x) ** 2 + (ny - y) ** 2;
      const r = this.radiusOf(n) + 8;
      if (d2 < r * r && d2 < bestD2) { best = n.id; bestD2 = d2; }
    }
    return best;
  }

  // ---- internals: portraits -------------------------------------------------

  private portraitUrl(n: BrainNode): string | null {
    if (n.type !== 'character') return null;
    return n.imagePath || n.btvaImage || null;
  }

  /** returns the loaded image, or null while pending / failed / missing */
  private portraitImg(url: string): HTMLImageElement | null {
    const cached = this.imgCache.get(url);
    if (cached !== undefined) return cached;
    this.imgCache.set(url, null); // pending marker — dot until it lands
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => { this.imgCache.set(url, img); this.wake(); };
    img.onerror = () => { this.imgCache.set(url, null); }; // permanent fallback
    img.src = url;
    return null;
  }

  // ---- internals: physics ---------------------------------------------------

  private wake(): void {
    if (this.raf !== null) return;
    this.quiet = 0;
    let last = performance.now();
    const tick = (now: number) => {
      if (this.nodes.length === 0) { this.raf = null; return; }
      const dt = Math.min(DT_MAX, Math.max(DT_MIN, (now - last) / 1000));
      last = now;
      let energy = 0;
      const dragged = this.drag?.id ?? null;

      // pairwise repulsion (O(n²), n ≤ ~140 — a few ms per tick)
      for (let i = 0; i < this.nodes.length; i++) {
        const a = this.nodes[i].id;
        const pa = this.pos.get(a);
        if (!pa) continue;
        for (let j = i + 1; j < this.nodes.length; j++) {
          const b = this.nodes[j].id;
          const pb = this.pos.get(b);
          if (!pb) continue;
          let dx = pa.x - pb.x;
          let dy = (pa.y - pb.y) * this.k;
          let d2 = dx * dx + dy * dy;
          if (d2 < 0.01) { dx = 0.5 - Math.random(); dy = (0.5 - Math.random()) * this.k; d2 = dx * dx + dy * dy; }
          const d = Math.sqrt(d2);
          const core = d < MIN_SEP ? REPEL_A * 2 * (MIN_SEP - d) / MIN_SEP : 0;
          const f = ((REPEL_A / d2) + core) * dt;
          const fx = (dx / d) * f;
          const fy = (dy / d) * f / this.k;
          if (a !== dragged) { const v = this.vel.get(a) || { x: 0, y: 0 }; this.vel.set(a, v); v.x += fx; v.y += fy; }
          if (b !== dragged) { const v = this.vel.get(b) || { x: 0, y: 0 }; this.vel.set(b, v); v.x -= fx; v.y -= fy; }
        }
      }

      // springs — each visible edge pulls toward its rest length by kind
      for (const e of this.edges) {
        const pa = this.pos.get(e.a), pb = this.pos.get(e.b);
        if (!pa || !pb) continue;
        const dx = pa.x - pb.x;
        const dy = (pa.y - pb.y) * this.k;
        const d = Math.max(0.01, Math.sqrt(dx * dx + dy * dy));
        const rest = EDGE_REST[e.kind] || 16;
        const f = SPRING_A * (d - rest) * dt;
        const fx = (dx / d) * f;
        const fy = (dy / d) * f / this.k;
        if (e.a !== dragged) {
          const v = this.vel.get(e.a) || { x: 0, y: 0 }; this.vel.set(e.a, v);
          v.x -= fx; v.y -= fy; energy += Math.abs(f);
        }
        if (e.b !== dragged) {
          const v = this.vel.get(e.b) || { x: 0, y: 0 }; this.vel.set(e.b, v);
          v.x += fx; v.y += fy;
        }
      }

      // gravity (soft home for the center), integration + damping
      const fr = Math.exp(-FRICTION * dt);
      const homing = { x: 50, y: 50 / this.k };
      for (const n of this.nodes) {
        const id = n.id;
        if (id === dragged) continue;
        const p = this.pos.get(id);
        if (!p) continue;
        const v = this.vel.get(id) || { x: 0, y: 0 };
        this.vel.set(id, v);
        const g = id === this.centerId ? HOME_A : CENTER_A;
        v.x += (homing.x - p.x) * g * dt;
        v.y += (homing.y - p.y) * g * dt;
        v.x *= fr; v.y *= fr;
        const sp = Math.hypot(v.x, v.y);
        if (sp > V_MAX) { v.x = v.x / sp * V_MAX; v.y = v.y / sp * V_MAX; }
        energy += sp;
        p.x = this.clampSky(p.x + v.x * dt);
        p.y = this.clampSkyY(p.y + v.y * dt);
      }

      this.draw();
      this.quiet = energy < 0.6 ? this.quiet + 1 : 0;
      if (this.quiet >= SLEEP_TICKS) { this.raf = null; return; }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  // ---- internals: render -----------------------------------------------------

  private draw(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const { w, h, dpr } = this;
    if (w < 10 || h < 10) return;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    const pos = this.pos;
    const hovered = this.hover;
    const sel = this.selectedId;
    const cId = this.centerId;
    const hoverSet = hovered ? this.neighbors.get(hovered) : undefined;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // vignette backdrop
    const bg = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.7);
    bg.addColorStop(0, 'rgba(24,24,27,0.55)');
    bg.addColorStop(1, 'rgba(9,9,11,0)');
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // edges — bowed apart when several kinds share a pair
    for (const e of this.edges) {
      const pa = pos.get(e.a), pb = pos.get(e.b);
      if (!pa || !pb) continue;
      const ax = this.sx(pa), ay = this.sy(pa);
      const bx = this.sx(pb), by = this.sy(pb);
      const meta = EDGE_META[e.kind] || EDGE_META.carries;
      const dim = (hoverSet && hovered !== e.a && hovered !== e.b && !hoverSet.has(e.a) && !hoverSet.has(e.b)) ? 0.18 : 1;
      const alphaBase = e.kind === 'pairs' ? 0.16 : e.kind === 'bond' ? 0.5 : e.kind === 'duo' ? 0.55 : 0.34;
      ctx.globalAlpha = Math.min(0.75, alphaBase + Math.min(0.3, e.w * 0.02)) * dim;
      ctx.strokeStyle = meta.color;
      ctx.lineWidth = (sel === e.a || sel === e.b) ? 1.9 : (cId === e.a || cId === e.b) ? 1.4 : 1.1;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      if (e.curve !== 0) {
        const dx = bx - ax, dy = by - ay;
        const len = Math.hypot(dx, dy) || 1;
        const off = e.curve * CURVE_STEP;
        ctx.quadraticCurveTo(
          (ax + bx) / 2 + (-dy / len) * off,
          (ay + by) / 2 + (dx / len) * off,
          bx, by,
        );
      } else {
        ctx.lineTo(bx, by);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // nodes — portraits for characters with art, Obsidian dots otherwise
    for (const n of this.nodes) {
      const p = pos.get(n.id);
      if (!p) continue;
      const X = this.sx(p), Y = this.sy(p);
      const r = this.radiusOf(n);
      const color = TYPE_COLORS[n.type];
      const dim = hoverSet && hovered !== n.id && !hoverSet.has(n.id) ? 0.3 : 1;
      ctx.globalAlpha = dim;

      // glow for the center / selected / hovered
      if (n.id === cId || n.id === sel || n.id === hovered) {
        const g = ctx.createRadialGradient(X, Y, 0, X, Y, r * 3.2);
        g.addColorStop(0, color + '55');
        g.addColorStop(1, color + '00');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(X, Y, r * 3.2, 0, Math.PI * 2);
        ctx.fill();
      }

      const url = this.portraitUrl(n);
      const img = url ? this.portraitImg(url) : null;
      if (url && img && img.complete && img.naturalWidth > 0) {
        // the vault portrait — circular crop, cover-fit, type-colored ring
        ctx.save();
        ctx.beginPath();
        ctx.arc(X, Y, r, 0, Math.PI * 2);
        ctx.clip();
        const s = (2 * r) / Math.min(img.naturalWidth, img.naturalHeight);
        const dw = img.naturalWidth * s;
        const dh = img.naturalHeight * s;
        ctx.drawImage(img, X - dw / 2, Y - dh / 2, dw, dh);
        ctx.restore();
        ctx.strokeStyle = color;
        ctx.lineWidth = n.id === cId ? 2.4 : 1.6;
        ctx.beginPath();
        ctx.arc(X, Y, r + 0.8, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        // Obsidian-style dot (also the portrait's fallback while loading)
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(X, Y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#09090b';
        ctx.beginPath();
        ctx.arc(X, Y, Math.max(1.5, r * 0.42), 0, Math.PI * 2);
        ctx.fill();
      }

      // rings: center (amber halo) + selected (white)
      if (n.id === cId) {
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(X, Y, r + 4, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (n.id === sel) {
        ctx.strokeStyle = '#fafafa';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(X, Y, r + 3, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // labels — always for center/selected/hovered/deg>=4 hubs at any
      // zoom; the rest fade in above 0.82 zoom
      const deg = this.degree.get(n.id) || 0;
      const major = n.id === cId || n.id === sel || n.id === hovered || deg >= 4;
      if (major || this.view.scale > 0.82) {
        const fs = Math.max(9.5, Math.min(12, 10 * this.view.scale));
        ctx.font = `${n.id === cId ? '700' : '500'} ${fs}px ui-sans-serif, system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const label = n.label.length > 22 ? n.label.slice(0, 21) + '…' : n.label;
        const ly = Y + r + 4;
        ctx.fillStyle = 'rgba(9,9,11,0.72)';
        const tw = ctx.measureText(label).width;
        ctx.fillRect(X - tw / 2 - 3, ly, tw + 6, fs + 3);
        ctx.fillStyle = n.id === cId ? '#fde68a' : dim < 1 ? '#71717a' : '#d4d4d8';
        ctx.fillText(label, X, ly + 1.5);
      }
    }
  }

  // ---- internals: pointer channels (native listeners) ----------------------

  private zoomAt(cx: number, cy: number, factor: number): void {
    const scale = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, this.view.scale * factor));
    const kx = 1 - scale / this.view.scale; // zoom anchored at (cx, cy)
    this.view = {
      scale,
      tx: this.view.tx + (cx - this.view.tx) * kx,
      ty: this.view.ty + (cy - this.view.ty) * kx,
    };
  }

  private pd = (e: PointerEvent) => {
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* capture is an optimization */ }
    const l = this.local(e);
    this.pointers.set(e.pointerId, l);
    if (this.pointers.size === 2) {
      // two fingers down — pinch begins, any drag/pan is cancelled
      this.drag = null;
      this.pan = null;
      const [p1, p2] = [...this.pointers.values()];
      this.pinch = { d: Math.hypot(p1.x - p2.x, p1.y - p2.y) || 1, cx: (p1.x + p2.x) / 2, cy: (p1.y + p2.y) / 2 };
      this.wake();
      return;
    }
    const id = this.hit(l.x, l.y);
    this.drag = null;
    this.pan = null;
    if (id) {
      const p = this.pos.get(id);
      if (p) {
        const sky = this.toSky(l.x, l.y);
        this.drag = { id, dx: sky.x - p.x, dy: sky.y - p.y, sx: e.clientX, sy: e.clientY, moved: false };
      }
    } else {
      this.pan = { sx: e.clientX, sy: e.clientY, ox: this.view.tx, oy: this.view.ty };
    }
    this.wake();
  };

  private pmv = (e: PointerEvent) => {
    const l = this.local(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, l);
    if (this.pinch && this.pointers.size >= 2) {
      const [p1, p2] = [...this.pointers.values()];
      const d = Math.hypot(p1.x - p2.x, p1.y - p2.y) || 1;
      const cx = (p1.x + p2.x) / 2;
      const cy = (p1.y + p2.y) / 2;
      this.zoomAt(cx, cy, d / this.pinch.d);
      this.view = { ...this.view, tx: this.view.tx + (cx - this.pinch.cx), ty: this.view.ty + (cy - this.pinch.cy) };
      this.pinch = { d, cx, cy };
      this.draw();
      return;
    }
    if (this.drag) {
      const d = this.drag;
      const p = this.pos.get(d.id);
      if (!p) return;
      const sky = this.toSky(l.x, l.y);
      p.x = this.clampSky(sky.x - d.dx);
      p.y = this.clampSkyY(sky.y - d.dy);
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 3) d.moved = true;
      this.wake();
      return;
    }
    if (this.pan) {
      const p = this.pan;
      this.view = { ...this.view, tx: p.ox + (e.clientX - p.sx), ty: p.oy + (e.clientY - p.sy) };
      this.draw();
      return;
    }
    const id = this.hit(l.x, l.y);
    if (id !== this.hover) {
      this.hover = id;
      this.cb.onHover?.(id ? this.byId.get(id)?.label ?? null : null);
      this.wake();
    }
  };

  private pup = (e: PointerEvent) => {
    const endedPinch = this.pointers.size === 2;
    if (endedPinch) this.pinchGuard = performance.now();
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    const wasDrag = this.drag?.moved ?? false;
    this.drag = null;
    this.pan = null;
    // a pinch releasing finger-by-finger must never read as a click
    const recentPinch = performance.now() - this.pinchGuard < 400;
    if (endedPinch || recentPinch || wasDrag) return;
    // a clean click: report the node under the pointer (toggle semantics
    // live in the shell), or an empty click to clear the selection
    const l = this.local(e);
    const id = this.hit(l.x, l.y);
    this.cb.onSelect?.(id ?? null);
    if (!id) this.hover = null;
  };

  private pw = (e: WheelEvent) => {
    e.preventDefault();
    const l = this.local(e);
    this.zoomAt(l.x, l.y, Math.exp(-e.deltaY * 0.0016));
    this.draw();
  };

  private pdb = (e: MouseEvent) => {
    const l = this.local(e);
    const id = this.hit(l.x, l.y);
    if (id) this.cb.onRecenter?.(id);
  };
}
