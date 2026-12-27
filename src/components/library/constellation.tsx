'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Search, RotateCcw, Move } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { useLibrary } from '@/store/library';
import { useCharacterSuggest } from '@/hooks/use-character-suggest';
import { Monogram } from './monogram';
import { FetchError } from './fetch-error';
import { EDGE_TYPE_META, shortenName } from './constellation-shared';
import type { ConstellationEdge, ConstellationNode } from '@/lib/constellation-types';
import { cn } from '@/lib/utils';

interface EgoPayload {
  nodes: ConstellationNode[];
  edges: ConstellationEdge[];
  perTypeCounts: Record<string, number>;
}

type Pos = { x: number; y: number };

/** Local portrait chain (local file → BTVA hotlink → monogram), SVG-node
 *  flavor: a broken image must never leave an empty dark circle. */
function NodePortrait({ node }: { node: ConstellationNode }) {
  const [broken, setBroken] = useState(false);
  const [fbBroken, setFbBroken] = useState(false);
  const src = !node.imagePath || broken
    ? (node.btvaImage && !fbBroken ? node.btvaImage : null)
    : node.imagePath;
  if (!src) return <Monogram name={node.name} franchise={node.franchise} />;
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      onError={() => (node.imagePath && !broken ? setBroken(true) : setFbBroken(true))}
      className="h-full w-full object-cover object-top"
    />
  );
}

/** Deterministic starting arrangement — seed at the heart of the system,
 *  neighbors on a golden-angle phyllotaxis spread (area-uniform, so the
 *  whole sky starts evenly spaced instead of crushed onto one ring).
 *  The mapping runs in isotropic sky units (see kRef): the spread is a
 *  circle in PIXEL space — no vertical crush, no opening explosion. */
function ringLayout(nodes: ConstellationNode[], star: string, k: number): Record<string, Pos> {
  const pos: Record<string, Pos> = { [star]: { x: 50, y: 50 } };
  const others = nodes.filter(n => n.slug !== star);
  const n = Math.max(1, others.length);
  // x radius bounded by the walls (3..97); the y radius compensates aspect
  // (k = H/W ≤ 1 usually) so the circle stays a circle on screen
  const RX = Math.min(40, 46 * k);
  const RY = RX / k;
  const GA = 2.399963; // golden angle in radians
  others.forEach((node, i) => {
    const t = Math.sqrt((i + 0.5) / n); // area-uniform radius growth
    const ang = -Math.PI / 2 + i * GA;  // first neighbor at the top
    pos[node.slug] = {
      x: 50 + RX * t * Math.cos(ang),
      y: 50 + RY * t * Math.sin(ang),
    };
  });
  return pos;
}

// ---- physics constants (isotropic sky units: 1 unit = 1% of canvas WIDTH;
//      y is pre-scaled by k = H/W so distances match what the eye sees).
//      All dynamics are TIME-BASED (per second), integrated with the real
//      frame delta — identical behavior on a 30fps phone, a 144Hz monitor
//      or a throttled background tab. ----
const SPRING_A = 0.55;       // edge rest-length acceleration /s² (gentle — springs guide,
                             // repulsion sets the rhythm; strong springs jam the web)
const REPEL_A = 320;         // pairwise repulsion acceleration /s²
// Hard-core personal space, PIXEL-AWARE: each body's radius is derived from
// its actually-rendered portrait (deg-bucketed size ÷ canvas width → sky
// units), so the guaranteed separation reads identically on a 343px phone
// canvas and a 1232px desktop (a flat desktop-tuned constant let mobile
// portraits overlap by design). Inside the shell the push grows LINEARLY
// with penetration — smooth to converge, and exactly zero at the shell edge
// (an inverse-square boost spike overshot and oscillated). The shell rides
// CORE_RAMP units PAST the hard distance: at the boundary itself the push
// is CORE_A × CORE_RAMP ≈ 130 units/s² — comfortably above the strongest
// measured spring+center squeeze (~100) — so force balance lands INSIDE the
// shell but ABOVE the hard distance. Portraits never touch, the equilibrium
// keeps zero velocity, and the sky still sleeps.
const CORE_A = 26;           // shell acceleration per sky unit of penetration /s²
const CORE_RAMP = 5;         // shell reach beyond the hard distance (sky units)
const CORE_GAP = 0.8;        // breathing room between circles (sky units)
const CENTER_A = 0.54;       // radial pull toward the middle /s²
const DAMP = 0.86;           // velocity retained per 1/60s of elapsed time
const VMAX = 108;            // sky units per second — nothing can be flung
const V_EPS = 0.6;          // below this speed (~7px/s — imperceptible) a
                             // body's velocity zeroes out; kills the settle tail
const SETTLE_V = 3.2;        // summed body speed (units/s) under which it may sleep
const QUIET_MS = 400;        // continuous quiet time before the sim sleeps
const DT_MIN = 0.008, DT_MAX = 0.034; // clamped frame delta (s)
// Rest lengths sized so the equilibrium GEOMETRY FITS the sky: 45 bodies
// with ~10 edges each can never rest at 26–36 units inside a 94-unit sky —
// oversized rests left the web permanently jammed against the walls. A pair
// under these values settles ~8–9 units apart (~100px): clear of the
// hard-core personal space, comfortable for portrait + label.
const EDGE_REST = { opposition: 15, episode: 19, film: 18, trope: 22 } as Record<string, number>;

const DRAG_THRESHOLD_PX = 4;
const POS_MIN = 3;
const POS_MAX = 97;
const ZOOM_MIN = 0.55;
const ZOOM_MAX = 2.6;

/**
 * The Constellation view — the ego graph around a seed character: every
 * canon opposition, top shared-episode co-stars, film co-cast and trope-DNA
 * twins, laid out as a LIVING star system. Every body — the seed included —
 * can be grabbed and thrown; a lightweight spring simulation gives the web
 * its physics: edges pull their endpoints toward a rest length, bodies push
 * each other apart, and everything settles with friction. Distances run in
 * isotropic sky units, so a rest length is the same pixel length in every
 * direction and the layout breathes instead of twitching. Hovering a body
 * spotlights its neighborhood. The wheel zooms (anchored under the cursor)
 * and dragging empty space pans the whole sky. When the sky runs out of
 * energy it sleeps — zero CPU, zero jitter — until the next grab.
 */
export function Constellation() {
  const star = useLibrary(s => s.constellationStar);
  const setStar = useLibrary(s => s.setConstellationStar);
  const openCharacterPage = useLibrary(s => s.openCharacterPage);

  const [data, setData] = useState<EgoPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const [seedName, setSeedName] = useState('');

  // seed picker — debounced vault search, same hook as the old pathfinder
  const [query, setQuery] = useState('');
  const sugs = useCharacterSuggest(query, { limit: 8, enabled: query.trim().length > 0 });

  // ---- freeform canvas state --------------------------------------------
  // positions in viewBox percent (0-100 both axes); owned by the physics
  // simulation between drags
  const [positions, setPositions] = useState<Record<string, Pos>>({});
  const [dragging, setDragging] = useState<string | null>(null);
  const [hoverSlug, setHoverSlug] = useState<string | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const roRef = useRef<ResizeObserver | null>(null);
  // aspect of the live canvas (H/W) — y-percent is pre-multiplied by k so
  // all physics distances are isotropic in pixel space; kept current by a
  // ResizeObserver on the canvas element (remounts included)
  const kRef = useRef(0.625);
  const dragRef = useRef<{ slug: string; dx: number; dy: number; sx: number; sy: number } | null>(null);
  const lastPtRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const panRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const didDragRef = useRef(false);
  // physics state lives in refs — the sim runs on rAF without re-rendering
  // React per tick; a positional state sync happens per animation frame
  const posRef = useRef<Record<string, Pos>>({});
  const velRef = useRef<Record<string, Pos>>({});
  const nodesRef = useRef<ConstellationNode[]>([]);
  const edgesRef = useRef<ConstellationEdge[]>([]);
  const rafRef = useRef<number | null>(null);
  const quietRef = useRef(0);
  // zoom + pan (view transform on the sky layer)
  const [view, setView] = useState({ scale: 1, tx: 0, ty: 0 });
  const viewRef = useRef(view);
  viewRef.current = view;

  // pixel-aware hard core: live canvas metrics + degree/radius maps. A
  // body's radius in SKY units = rendered portrait px ÷ 2 ÷ canvas-px × 100,
  // so rA + rB + CORE_GAP is a true pixel separation whatever the viewport
  // or breakpoint. Sizes mirror the render buckets exactly: seed 68px /
  // deg ≥12 → 64px / ≥6 → 56px / else 44px (52/44/40/36 below the sm break)
  const cwRef = useRef(0);
  const smRef = useRef(false);
  const starRef = useRef(star);
  starRef.current = star;
  const degreeRef = useRef<Record<string, number>>({});
  const radiiRef = useRef<Record<string, number>>({});

  const refreshRadii = () => {
    const cw = cwRef.current || 800;
    const sm = smRef.current;
    const seed = starRef.current;
    const deg = degreeRef.current;
    const out: Record<string, number> = {};
    for (const n of nodesRef.current) {
      const dg = deg[n.slug] || 1;
      const px = n.slug === seed ? (sm ? 68 : 52)
        : dg >= 12 ? (sm ? 64 : 44)
        : dg >= 6 ? (sm ? 56 : 40)
        : (sm ? 44 : 36);
      out[n.slug] = (px / 2) / cw * 100;
    }
    radiiRef.current = out;
  };

  // canvas attach: element ref + live aspect tracking in one callback ref.
  // useCallback keeps the identity stable — a fresh arrow function per render
  // would detach/re-attach (and thrash a ResizeObserver) on every 60fps sim
  // re-render
  const attachCanvas = useCallback((el: HTMLDivElement | null) => {
    canvasRef.current = el;
    roRef.current?.disconnect();
    roRef.current = null;
    if (!el) return;
    const upd = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        kRef.current = r.height / r.width;
        cwRef.current = r.width;
        smRef.current = window.matchMedia('(min-width: 640px)').matches;
        // a resize re-scales every radius — wake the sim so the hard core
        // re-enforces the (possibly larger) separations immediately
        refreshRadii();
        wakeSim();
      }
    };
    upd();
    roRef.current = new ResizeObserver(upd);
    roRef.current.observe(el);
  }, []);

  useEffect(() => {
    if (!star) return;
    let alive = true;
    // abort the transport too, not just the handler: a slow ego payload for
    // a star the user already left would still download and parse (the alive
    // flag only stops the setState — the bytes and JSON parse are wasted
    // work on every quick re-center)
    const ctrl = new AbortController();
    setLoading(true);
    setFailed(false);
    (async () => {
      try {
        const res = await fetch(`/api/constellation?star=${encodeURIComponent(star)}`, {
          signal: ctrl.signal,
        });
        if (!alive) return;
        if (!res.ok) throw new Error('constellation request failed');
        const d = await res.json();
        if (!alive) return;
        setData(d as EgoPayload);
        setSeedName(d?.nodes?.[0]?.name || star);
        const layout = ringLayout(d?.nodes || [], star, kRef.current);
        posRef.current = { ...layout };
        velRef.current = {};
        nodesRef.current = d?.nodes || [];
        edgesRef.current = d?.edges || [];
        const deg: Record<string, number> = {};
        for (const e of d?.edges || []) { deg[e.a] = (deg[e.a] || 0) + 1; deg[e.b] = (deg[e.b] || 0) + 1; }
        degreeRef.current = deg;
        refreshRadii();
        setPositions({ ...layout });
        setView({ scale: 1, tx: 0, ty: 0 });
        wakeSim();
      } catch (err) {
        // an aborted request is not a failure — the user simply re-centered
        if (alive && !(err instanceof DOMException && err.name === 'AbortError')) {
          setFailed(true);
          setData(null);
        }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; ctrl.abort(); };
  }, [star, retryToken]);

  // degree per slug — more connections render a larger body
  const degree = useMemo(() => {
    const d: Record<string, number> = {};
    for (const e of data?.edges || []) {
      d[e.a] = (d[e.a] || 0) + 1;
      d[e.b] = (d[e.b] || 0) + 1;
    }
    return d;
  }, [data]);

  // neighborhood sets per slug — hover spotlighting
  const neighborsOf = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const e of data?.edges || []) {
      if (!m.has(e.a)) m.set(e.a, new Set());
      if (!m.has(e.b)) m.set(e.b, new Set());
      m.get(e.a)!.add(e.b);
      m.get(e.b)!.add(e.a);
    }
    return m;
  }, [data]);

  const bySlug = useMemo(() => new Map((data?.nodes || []).map(n => [n.slug, n])), [data]);
  const seedNode = star ? bySlug.get(star) || null : null;

  // ---- spring simulation (isotropic sky units, time-based) ----------------
  const wakeSim = () => {
    if (rafRef.current !== null) return; // already running
    quietRef.current = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const nodes = nodesRef.current;
      const edges = edgesRef.current;
      const pos = posRef.current;
      const vel = velRef.current;
      const k = kRef.current || 0.625;
      const radii = radiiRef.current;
      if (nodes.length === 0) { rafRef.current = null; return; }

      // real elapsed time drives the integration — throttle-proof physics
      const dt = Math.min(DT_MAX, Math.max(DT_MIN, (now - last) / 1000));
      last = now;

      let energy = 0;
      const dragged = dragRef.current?.slug ?? null;

      // repulsion — every pair pushes apart (O(n²) is fine at ~45 bodies).
      // dy is pre-scaled by k: distance is measured in sky units (pixel
      // space), so "6 apart" is the same separation vertically as
      // horizontally — the y axis no longer packs tighter than the x.
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i].slug;
        const pa = pos[a];
        if (!pa) continue;
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j].slug;
          const pb = pos[b];
          if (!pb) continue;
          let dx = pa.x - pb.x;
          let dy = (pa.y - pb.y) * k;
          let d2 = dx * dx + dy * dy;
          if (d2 < 0.01) { dx = 0.5 - Math.random(); dy = (0.5 - Math.random()) * k; d2 = dx * dx + dy * dy; }
          const d = Math.sqrt(d2);
          // pixel-true personal space: the sum of the two rendered radii plus
          // a gap, sheathed in a linear shell reaching CORE_RAMP beyond it.
          // The push at the boundary (CORE_A × CORE_RAMP) outruns the
          // strongest spring+center squeeze, so force balance rests INSIDE
          // the shell but OUTSIDE the portraits — circles never touch and
          // the equilibrium velocity is zero (the sky still sleeps)
          const shell = (radii[a] ?? 3.2) + (radii[b] ?? 3.2) + CORE_GAP + CORE_RAMP;
          const core = d < shell ? CORE_A * (shell - d) : 0;
          const f = ((REPEL_A / d2) + core) * dt; // Δv from this pair
          const fx = (dx / d) * f;
          const fy = (dy / d) * f / k; // back out of sky units into y-percent
          if (a !== dragged) { vel[a] = vel[a] || { x: 0, y: 0 }; vel[a].x += fx; vel[a].y += fy; }
          if (b !== dragged) { vel[b] = vel[b] || { x: 0, y: 0 }; vel[b].x -= fx; vel[b].y -= fy; }
        }
      }

      // springs — each edge pulls its endpoints toward a rest length,
      // measured isotropically so a rest length reads the same in pixels
      // whichever way the edge points
      for (const e of edges) {
        const pa = pos[e.a];
        const pb = pos[e.b];
        if (!pa || !pb) continue;
        const dx = pb.x - pa.x;
        const dy = (pb.y - pa.y) * k;
        const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
        const rest = EDGE_REST[e.type] ?? 30;
        const f = SPRING_A * (d - rest) * dt; // Δv
        const fx = (dx / d) * f;
        const fy = (dy / d) * f / k;
        if (e.a !== dragged) { vel[e.a] = vel[e.a] || { x: 0, y: 0 }; vel[e.a].x += fx; vel[e.a].y += fy; }
        if (e.b !== dragged) { vel[e.b] = vel[e.b] || { x: 0, y: 0 }; vel[e.b].x -= fx; vel[e.b].y -= fy; }
      }

      // integrate + damping + radial centering; the dragged body is pinned.
      // walls absorb velocity (no ricochets), micro-speeds zero out, and a
      // per-body speed cap keeps even the opening spread graceful.
      const damp = Math.pow(DAMP, dt * 60);
      for (const n of nodes) {
        const p = pos[n.slug];
        if (!p) continue;
        if (n.slug === dragged) continue;
        const v = (vel[n.slug] = vel[n.slug] || { x: 0, y: 0 });

        // radial center pull toward (50, 50) in sky units
        const cdx = 50 - p.x;
        const cdy = (50 - p.y) * k;
        const cd = Math.sqrt(cdx * cdx + cdy * cdy) || 0.01;
        const cf = CENTER_A * cd * dt;
        v.x += (cdx / cd) * cf;
        v.y += ((cdy / cd) * cf) / k;

        v.x *= damp;
        v.y *= damp;

        // per-body speed cap in sky units/s
        const sp = Math.sqrt(v.x * v.x + (v.y * k) * (v.y * k));
        if (sp > VMAX) {
          const s = VMAX / sp;
          v.x *= s;
          v.y *= s;
        }
        // numeric noise killer: a body this slow is at rest — snap it there
        if (Math.abs(v.x) + Math.abs(v.y) * k < V_EPS) { v.x = 0; v.y = 0; }

        p.x += v.x * dt;
        p.y += v.y * dt;
        // walls clamp position and absorb the velocity heading into them
        if (p.x < POS_MIN) { p.x = POS_MIN; if (v.x < 0) v.x = 0; }
        else if (p.x > POS_MAX) { p.x = POS_MAX; if (v.x > 0) v.x = 0; }
        if (p.y < POS_MIN) { p.y = POS_MIN; if (v.y < 0) v.y = 0; }
        else if (p.y > POS_MAX) { p.y = POS_MAX; if (v.y > 0) v.y = 0; }

        energy += Math.abs(v.x) + Math.abs(v.y) * k;
      }

      setPositions({ ...pos });

      // sleep discipline: after a sustained quiet spell the whole system's
      // velocities are zeroed and the loop stops — no endless CPU burn, no
      // micro-shiver (the quiet window is TIME-based, so a throttled tab
      // sleeps on the same schedule as a 144Hz one)
      if (energy < SETTLE_V && !dragged) {
        quietRef.current += dt * 1000;
        if (quietRef.current >= QUIET_MS) {
          velRef.current = {};
          setPositions({ ...pos });
          rafRef.current = null;
          return; // the sky sleeps until the next grab
        }
      } else {
        quietRef.current = 0;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  useEffect(() => () => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    roRef.current?.disconnect();
  }, []);

  /** Pointer position → sky-space percent (view transform inverted). */
  const toSky = (clientX: number, clientY: number): Pos | null => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    const v = viewRef.current;
    const px = ((clientX - rect.left) / rect.width) * 100;
    const py = ((clientY - rect.top) / rect.height) * 100;
    // the sky layer is scaled about its center then translated
    return { x: (px - 50 - v.tx) / v.scale + 50, y: (py - 50 - v.ty) / v.scale + 50 };
  };

  const onNodePointerDown = (e: React.PointerEvent, slug: string) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const here = posRef.current[slug];
    if (!here) return;
    const p = toSky(e.clientX, e.clientY);
    if (!p) return;
    dragRef.current = { slug, dx: here.x - p.x, dy: here.y - p.y, sx: e.clientX, sy: e.clientY };
    didDragRef.current = false;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    e.stopPropagation();
  };

  const onNodePointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const moved = Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy);
    if (!didDragRef.current && moved >= DRAG_THRESHOLD_PX) {
      didDragRef.current = true;
      setDragging(d.slug);
      wakeSim();
    }
    if (!didDragRef.current) return;
    const p = toSky(e.clientX, e.clientY);
    if (!p) return;
    lastPtRef.current = { x: p.x, y: p.y, t: performance.now() };
    posRef.current[d.slug] = {
      x: Math.min(POS_MAX, Math.max(POS_MIN, p.x + d.dx)),
      y: Math.min(POS_MAX, Math.max(POS_MIN, p.y + d.dy)),
    };
    // an immediate state sync keeps the grabbed body glued to the pointer
    // even before the next sim tick
    setPositions({ ...posRef.current });
  };

  const onNodePointerUp = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (d) {
      try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId); } catch { /* released */ }
      if (e.type === 'pointercancel') {
        // a CANCELLED gesture never fires the click that consumes the drag
        // flag — without this reset the next tap on any body would be
        // swallowed once (a real glitch on touch, where the OS can hijack
        // the gesture mid-drag: pointercancel fires, no click follows).
        // An interrupted gesture also forfeits its throw momentum.
        didDragRef.current = false;
        velRef.current[d.slug] = { x: 0, y: 0 };
      } else {
        // genuine throw momentum: recent pointer travel becomes the body's
        // release velocity (sky units/s), clamped so a flick can't eject the sky
        const last = lastPtRef.current;
        let vx = 0;
        let vy = 0;
        if (last && didDragRef.current) {
          const p = toSky(e.clientX, e.clientY);
          if (p) {
            const dt = Math.max(40, performance.now() - last.t) / 1000;
            vx = (p.x - last.x) / dt;
            vy = (p.y - last.y) / dt;
          }
        }
        const k = kRef.current || 0.625;
        const cap = 140; // sky units per second
        const sp = Math.sqrt(vx * vx + (vy * k) * (vy * k));
        const mul = (sp > cap ? cap / sp : 1) * 0.45;
        velRef.current[d.slug] = { x: vx * mul, y: vy * mul };
      }
    }
    dragRef.current = null;
    lastPtRef.current = null;
    setDragging(null);
    wakeSim();
  };

  /** A click is a re-center / dossier open ONLY when the pointer never
   *  crossed the drag threshold — dragging a moon must not also navigate. */
  const clickAfterDrag = (): boolean => {
    const wasDrag = didDragRef.current;
    didDragRef.current = false;
    return wasDrag;
  };

  const pick = (slug: string) => {
    if (clickAfterDrag()) return;
    setStar(slug);
    setQuery('');
  };

  // ---- background pan + wheel zoom ----------------------------------------
  const onCanvasPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    panRef.current = { sx: e.clientX, sy: e.clientY, ox: viewRef.current.tx, oy: viewRef.current.ty };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const PAN_MAX = 55; // percent — the sky's heart can never leave the frame
  const onCanvasPointerMove = (e: React.PointerEvent) => {
    const p = panRef.current;
    if (!p) return;
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    setView(v => ({
      ...v,
      tx: Math.max(-PAN_MAX, Math.min(PAN_MAX, p.ox + ((e.clientX - p.sx) / rect.width) * 100)),
      ty: Math.max(-PAN_MAX, Math.min(PAN_MAX, p.oy + ((e.clientY - p.sy) / rect.height) * 100)),
    }));
  };

  const onCanvasPointerUp = (e: React.PointerEvent) => {
    if (panRef.current) {
      try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId); } catch { /* released */ }
    }
    panRef.current = null;
  };

  // ---- wheel zoom (native, non-passive) ----------------------------------
  // React's delegated wheel listener is registered PASSIVE at the root, so
  // preventDefault inside onWheel is ignored and zooming scrolled the page.
  // This listener attaches straight to the canvas element as non-passive —
  // the default scroll is genuinely cancelled. Zoom anchors UNDER the
  // pointer: what you're looking at stays under your hand.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheelNative = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const px = ((e.clientX - rect.left) / rect.width) * 100;
      const py = ((e.clientY - rect.top) / rect.height) * 100;
      setView(v => {
        const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.scale * (e.deltaY < 0 ? 1.12 : 0.89)));
        const sx = (px - 50 - v.tx) / v.scale + 50;
        const sy = (py - 50 - v.ty) / v.scale + 50;
        return {
          scale: next,
          tx: Math.max(-PAN_MAX, Math.min(PAN_MAX, px - 50 - next * (sx - 50))),
          ty: Math.max(-PAN_MAX, Math.min(PAN_MAX, py - 50 - next * (sy - 50))),
        };
      });
    };
    el.addEventListener('wheel', onWheelNative, { passive: false });
    return () => el.removeEventListener('wheel', onWheelNative);
    // re-run when the canvas mounts/unmounts (loading/failed/data transitions)
  }, [data, loading, failed]);

  const resetLayout = () => {
    if (!data) return;
    const layout = ringLayout(data.nodes || [], star, kRef.current || 0.625);
    posRef.current = { ...layout };
    velRef.current = {};
    setPositions({ ...layout });
    setView({ scale: 1, tx: 0, ty: 0 });
    wakeSim();
  };

  const posOf = (slug: string): Pos | undefined =>
    positions[slug] ?? (slug === star ? { x: 50, y: 50 } : undefined);

  // hover spotlight: when a body is hovered only its edges stay lit
  const spotNeighbors = hoverSlug ? neighborsOf.get(hoverSlug) || new Set() : null;

  return (
    <section aria-label="Constellation" className="space-y-4">
      {/* header + seed picker */}
      <div className="flex flex-col gap-3 border-b border-zinc-900 pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-serif text-xl font-semibold text-zinc-100">Constellation</h1>
          <p className="mt-0.5 text-[12px] text-zinc-500">
            The canon web around <span className="font-medium text-amber-400/90">{seedName || '…'}</span> — opposition, shared screen time, film co-cast and trope DNA. Click a moon to re-center.
          </p>
        </div>
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-600" aria-hidden />
          <Input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && sugs.length > 0) { e.preventDefault(); pick(sugs[0].slug); }
            }}
            placeholder="Re-center on another character…"
            aria-label="Search for a character to center the constellation on"
            className="h-9 border-zinc-800 bg-zinc-900/70 pl-9 text-[13px] text-zinc-200 placeholder:text-zinc-500 focus-visible:border-amber-500/50"
          />
          {query.trim() && sugs.length > 0 && (
            <ul role="listbox" aria-label="Seed suggestions" className="scrollbar-thin absolute left-0 right-0 top-10 z-20 max-h-56 space-y-0.5 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950 p-1 shadow-xl">
              {sugs.map(c => (
                <li key={c.slug}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={false}
                    onClick={() => pick(c.slug)}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-zinc-300 transition-colors hover:bg-amber-500/10 hover:text-amber-200"
                  >
                    {shortenName(c.name)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* legend + canvas controls */}
      {data && (
        <div className="flex flex-wrap items-center gap-2" aria-label="Edge types">
          {Object.entries(EDGE_TYPE_META).map(([type, meta]) => (
            <span key={type} className="flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/50 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: meta.stroke }} aria-hidden />
              <span className={meta.text}>{meta.label}</span>
              <span className="tabular-nums text-zinc-600">{data.perTypeCounts?.[type] ?? 0}</span>
            </span>
          ))}
          <span className="ml-auto hidden items-center gap-1.5 text-[10px] text-zinc-600 sm:flex">
            <Move className="h-3 w-3" aria-hidden /> drag bodies · wheel zooms · drag space to pan · click a moon to re-center
          </span>
          <button
            type="button"
            onClick={resetLayout}
            className="flex items-center gap-1.5 rounded-full border border-zinc-700/70 px-2.5 py-1 text-[10px] font-semibold text-zinc-400 transition-colors hover:border-amber-500/40 hover:text-amber-300"
            aria-label="Reset the constellation to its ring arrangement"
          >
            <RotateCcw className="h-3 w-3" aria-hidden /> Reset layout
          </button>
        </div>
      )}

      {/* canvas */}
      {loading && (
        <div className="flex h-[420px] items-center justify-center rounded-xl border border-zinc-900 bg-zinc-900/20" aria-busy="true">
          <Loader2 className="h-6 w-6 animate-spin text-amber-500/80" aria-hidden />
        </div>
      )}
      {!loading && failed && (
        <FetchError
          title="The constellation could not be charted"
          message="The graph request failed or was interrupted."
          onRetry={() => setRetryToken(t => t + 1)}
        />
      )}
      {!loading && !failed && data && (
        <div
          ref={attachCanvas}
          onPointerDown={onCanvasPointerDown}
          onPointerMove={onCanvasPointerMove}
          onPointerUp={onCanvasPointerUp}
          onPointerCancel={onCanvasPointerUp}
          className={cn(
            'relative aspect-[4/3] w-full touch-none select-none overflow-hidden rounded-xl border border-zinc-900 bg-zinc-900/20 sm:aspect-[16/10]',
            dragging ? 'cursor-grabbing' : 'cursor-grab',
          )}
        >
          {/* the sky layer — zoom + pan live on this wrapper; positions stay
              in 0-100 sky space so the simulation is transform-agnostic */}
          <div
            className="absolute inset-0"
            style={{ transform: `translate(${view.tx}%, ${view.ty}%) scale(${view.scale})` }}
          >
            {/* typed edges (SVG underlay, percent coordinates) — they follow
                the bodies because both read the same positions map */}
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden>
              {data.edges.map((e, i) => {
                const p1 = posOf(e.a);
                const p2 = posOf(e.b);
                if (!p1 || !p2) return null;
                const active = dragging && (e.a === dragging || e.b === dragging);
                const lit = spotNeighbors ? (e.a === hoverSlug || e.b === hoverSlug) : true;
                return (
                  <line
                    key={i}
                    x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y}
                    stroke={EDGE_TYPE_META[e.type]?.stroke || '#a1a1aa'}
                    strokeWidth={active ? 2.4 : Math.min(2.5, 0.8 + (e.weight || 1) * 0.2)}
                    strokeOpacity={!lit ? 0.06 : e.type === 'trope' ? (active ? 0.7 : 0.3) : active ? 0.85 : 0.42}
                    vectorEffect="non-scaling-stroke"
                    style={{ transition: lit || active ? 'stroke-opacity 120ms' : 'stroke-opacity 300ms' }}
                  />
                );
              })}
            </svg>

            {/* seed — the star of the system, draggable like every moon */}
            {seedNode && (
              <button
                type="button"
                onClick={() => { if (!clickAfterDrag()) openCharacterPage(seedNode.slug); }}
                onPointerDown={e => onNodePointerDown(e, seedNode.slug)}
                onPointerMove={onNodePointerMove}
                onPointerUp={onNodePointerUp}
                onPointerCancel={onNodePointerUp}
                onPointerEnter={() => setHoverSlug(seedNode.slug)}
                onPointerLeave={() => setHoverSlug(h => (h === seedNode.slug ? null : h))}
                onFocus={() => setHoverSlug(seedNode.slug)}
                onBlur={() => setHoverSlug(h => (h === seedNode.slug ? null : h))}
                aria-label={`Open the dossier for ${seedNode.name} — or drag to move it`}
                className={cn(
                  'absolute z-10 flex w-[74px] cursor-grab flex-col items-center gap-1.5 rounded-lg p-1 transition-[transform,scale,opacity] focus-visible:scale-[1.04] focus-visible:outline focus-visible:outline-amber-500 sm:w-[92px]',
                  dragging === seedNode.slug ? 'z-30 scale-[1.06] cursor-grabbing' : 'hover:scale-[1.04]',
                  spotNeighbors && !spotNeighbors.has(seedNode.slug) && dragging !== seedNode.slug && 'opacity-30',
                )}
                style={{ left: `${posOf(seedNode.slug)?.x ?? 50}%`, top: `${posOf(seedNode.slug)?.y ?? 50}%`, transform: 'translate(-50%, -50%)' }}
              >
                <span className="h-[52px] w-[52px] overflow-hidden rounded-full border-2 border-amber-500/80 bg-zinc-800 shadow-[0_0_18px_rgba(245,158,11,0.25)] sm:h-[68px] sm:w-[68px]">
                  <NodePortrait node={seedNode} />
                </span>
                <span className="max-w-full truncate text-[10px] font-semibold text-zinc-200 sm:text-[11px]">{shortenName(seedNode.name)}</span>
              </button>
            )}

            {/* neighbors — moons, each a free body sized by its degree */}
            {(data.nodes || []).filter(n => n.slug !== star).map(n => {
              const p = posOf(n.slug);
              if (!p) return null;
              const deg = degree[n.slug] || 1;
              const size = deg >= 12
                ? 'h-11 w-11 sm:h-16 sm:w-16'
                : deg >= 6
                  ? 'h-10 w-10 sm:h-14 sm:w-14'
                  : 'h-9 w-9 sm:h-11 sm:w-11';
              const dim = spotNeighbors ? !spotNeighbors.has(n.slug) && dragging !== n.slug : false;
              return (
                <button
                  key={n.slug}
                  type="button"
                  onClick={() => pick(n.slug)}
                  onPointerDown={e => onNodePointerDown(e, n.slug)}
                  onPointerMove={onNodePointerMove}
                  onPointerUp={onNodePointerUp}
                  onPointerCancel={onNodePointerUp}
                  onPointerEnter={() => setHoverSlug(n.slug)}
                  onPointerLeave={() => setHoverSlug(h => (h === n.slug ? null : h))}
                  onFocus={() => setHoverSlug(n.slug)}
                  onBlur={() => setHoverSlug(h => (h === n.slug ? null : h))}
                  aria-label={`Re-center the constellation on ${n.name} — or drag to move it`}
                  className={cn(
                    'absolute z-10 flex w-[60px] cursor-grab flex-col items-center gap-1 rounded-lg p-1 transition-[transform,scale,opacity] focus-visible:scale-[1.05] focus-visible:outline focus-visible:outline-amber-500/70 sm:w-[80px]',
                    dragging === n.slug ? 'z-30 scale-[1.08] cursor-grabbing' : 'hover:scale-[1.05]',
                    dim && 'opacity-30',
                  )}
                  style={{ left: `${p.x}%`, top: `${p.y}%`, transform: 'translate(-50%, -50%)' }}
                >
                  <span className={cn('overflow-hidden rounded-full border bg-zinc-800 transition-[height,width] duration-300', size, n.alignment === 'villain' ? 'border-rose-500/50' : n.alignment === 'hero' ? 'border-amber-500/50' : 'border-zinc-700')}>
                    <NodePortrait node={n} />
                  </span>
                  <span className="max-w-full truncate text-[9px] leading-tight text-zinc-400 sm:text-[10px]">{shortenName(n.name)}</span>
                </button>
              );
            })}
          </div>

          {/* degree footnote */}
          <p className="pointer-events-none absolute bottom-2 left-3 z-10 text-[10px] text-zinc-600">
            {data.nodes.length} characters · {data.edges.length} typed edges · living layout — drag, zoom, pan
          </p>
        </div>
      )}
      {!loading && !failed && !data && (
        <p className="py-10 text-center text-[13px] text-zinc-600">Pick a seed to chart its constellation.</p>
      )}
    </section>
  );
}
