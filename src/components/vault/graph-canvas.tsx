'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, RotateCw } from 'lucide-react';
import type { GraphEdge, GraphNode, WikiKind } from '@/lib/vault/core';

type SimNode = {
  key: string;
  title: string;
  kind: WikiKind;
  auto: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  deg: number;
};

type GraphCanvasProps = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  activeKey: string | null;
  onOpenNode: (node: GraphNode) => void;
};

const KIND_COLOR: Record<WikiKind, string> = {
  note: '#a78bfa',
  character: '#fbbf24',
  trope: '#34d399',
  episode: '#fb7185',
  film: '#c084fc',
  ghost: '#71717a',
};

const BASE_RADIUS: Record<WikiKind, number> = {
  note: 5.5,
  character: 5,
  trope: 3.6,
  episode: 4.4,
  film: 5.2,
  ghost: 3,
};

const REPULSION = 2400;
const SPRING = 0.014;
const SPRING_LENGTH = 110;
const GRAVITY = 0.0028;
const DAMPING = 0.86;
const ALPHA_DECAY = 0.988;
const MIN_ALPHA = 0.02;

export function GraphCanvas({ nodes, edges, activeKey, onOpenNode }: GraphCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const simRef = useRef<SimNode[]>([]);
  const indexRef = useRef(new Map<string, number>());
  const prevPos = useRef(new Map<string, { x: number; y: number }>());
  const alphaRef = useRef(1);
  const panRef = useRef({ x: 0, y: 0 });
  const scaleRef = useRef(1);
  const sizeRef = useRef({ w: 800, h: 600, dpr: 1 });
  const pointer = useRef({
    mode: 'idle' as 'idle' | 'pan' | 'node',
    startX: 0,
    startY: 0,
    moved: 0,
    node: null as SimNode | null,
    hover: null as SimNode | null,
  });
  const nodesInfoRef = useRef(nodes);
  const edgesRef = useRef(edges);
  const activeKeyRef = useRef(activeKey);
  nodesInfoRef.current = nodes;
  edgesRef.current = edges;
  activeKeyRef.current = activeKey;

  const [hoverTitle, setHoverTitle] = useState<string | null>(null);

  const counts = useMemo(() => {
    const c: Record<WikiKind, number> = { note: 0, character: 0, trope: 0, episode: 0, film: 0, ghost: 0 };
    for (const n of nodes) c[n.kind] += 1;
    return c;
  }, [nodes]);

  // Rebuild the simulation when the graph data changes, preserving positions.
  useEffect(() => {
    const degree = new Map<string, number>();
    for (const e of edges) {
      degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
      degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
    }
    const next: SimNode[] = nodes.map((n, i) => {
      const prev = prevPos.current.get(n.key);
      const deg = degree.get(n.key) ?? 0;
      const angle = (i / Math.max(1, nodes.length)) * Math.PI * 2;
      return {
        key: n.key,
        title: n.title,
        kind: n.kind,
        auto: n.auto ?? false,
        x: prev?.x ?? Math.cos(angle) * (140 + (i % 7) * 22),
        y: prev?.y ?? Math.sin(angle) * (140 + (i % 5) * 22),
        vx: 0,
        vy: 0,
        r: (BASE_RADIUS[n.kind] + Math.sqrt(deg) * 1.35) * (n.auto ? 0.82 : 1),
        deg,
      };
    });
    indexRef.current = new Map(next.map((n, i) => [n.key, i]));
    simRef.current = next;
    alphaRef.current = Math.max(alphaRef.current, 0.85);
  }, [nodes, edges]);

  const toWorld = useCallback((sx: number, sy: number) => {
    const { w, h } = sizeRef.current;
    return {
      x: (sx - w / 2 - panRef.current.x) / scaleRef.current,
      y: (sy - h / 2 - panRef.current.y) / scaleRef.current,
    };
  }, []);

  const hitTest = useCallback((sx: number, sy: number): SimNode | null => {
    const p = toWorld(sx, sy);
    const slack = 4 / scaleRef.current;
    for (const n of simRef.current) {
      const dx = p.x - n.x;
      const dy = p.y - n.y;
      if (dx * dx + dy * dy <= (n.r + slack) * (n.r + slack)) return n;
    }
    return null;
  }, [toWorld]);

  // ------------------------------------------------------- render loop

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx0 = canvas.getContext('2d');
    if (!ctx0) return;
    const ctx: CanvasRenderingContext2D = ctx0;

    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      sizeRef.current = { w: rect.width, h: rect.height, dpr };
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);

    let raf = requestAnimationFrame(step);

    function step() {
      const sim = simRef.current;
      const index = indexRef.current;
      const alpha = alphaRef.current;
      const dragging = pointer.current.mode === 'node';

      // ---------------- physics (repulsion + gravity + springs)
      if (alpha > MIN_ALPHA || dragging) {
        for (let i = 0; i < sim.length; i++) {
          const a = sim[i];
          for (let j = i + 1; j < sim.length; j++) {
            const b = sim[j];
            let dx = b.x - a.x;
            let dy = b.y - a.y;
            let d2 = dx * dx + dy * dy;
            if (d2 < 0.01) {
              dx = i % 2 === 0 ? 0.7 : -0.7;
              dy = j % 3 === 0 ? 0.7 : -0.7;
              d2 = dx * dx + dy * dy;
            }
            const d = Math.sqrt(d2);
            const eff = Math.max(d2, 120);
            const f = (REPULSION * alpha) / eff;
            const fx = (dx / d) * f;
            const fy = (dy / d) * f;
            a.vx -= fx;
            a.vy -= fy;
            b.vx += fx;
            b.vy += fy;
          }
        }
        for (const n of sim) {
          n.vx -= n.x * GRAVITY * alpha;
          n.vy -= n.y * GRAVITY * alpha;
        }
        for (const e of edgesRef.current) {
          const si = index.get(e.source);
          const ti = index.get(e.target);
          if (si === undefined || ti === undefined) continue;
          const a = sim[si];
          const b = sim[ti];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d = Math.max(1, Math.sqrt(dx * dx + dy * dy));
          const f = (d - SPRING_LENGTH) * SPRING * alpha;
          const fx = (dx / d) * f;
          const fy = (dy / d) * f;
          a.vx += fx;
          a.vy += fy;
          b.vx -= fx;
          b.vy -= fy;
        }
        for (const n of sim) {
          if (n === pointer.current.node && dragging) continue;
          n.vx *= DAMPING;
          n.vy *= DAMPING;
          n.x += n.vx;
          n.y += n.vy;
        }
        alphaRef.current = Math.max(MIN_ALPHA, alpha * ALPHA_DECAY);
      }

      // ---------------- draw
      const { w, h, dpr } = sizeRef.current;
      const scale = scaleRef.current;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const cx = w / 2 + panRef.current.x;
      const cy = h / 2 + panRef.current.y;
      const hover = pointer.current.hover;
      const active = activeKeyRef.current;

      const anchor = hover ? hover.key : active;
      let focusSet: Set<string> | null = null;
      if (anchor !== null && anchor !== undefined) {
        focusSet = new Set<string>([anchor]);
        for (const e of edgesRef.current) {
          if (e.source === anchor) focusSet.add(e.target);
          else if (e.target === anchor) focusSet.add(e.source);
        }
      }

      // edges
      for (const e of edgesRef.current) {
        const si = index.get(e.source);
        const ti = index.get(e.target);
        if (si === undefined || ti === undefined) continue;
        const a = sim[si];
        const b = sim[ti];
        const touches = anchor !== null && anchor !== undefined && (e.source === anchor || e.target === anchor);
        const dim = focusSet !== null ? !(focusSet.has(e.source) && focusSet.has(e.target)) : false;
        ctx.globalAlpha = dim ? 0.05 : touches ? 0.9 : 1;
        ctx.strokeStyle = touches ? 'rgba(167,139,250,0.55)' : 'rgba(228,228,231,0.10)';
        ctx.lineWidth = touches ? 1.5 : 0.9;
        ctx.beginPath();
        ctx.moveTo(cx + a.x * scale, cy + a.y * scale);
        ctx.lineTo(cx + b.x * scale, cy + b.y * scale);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // nodes
      const showAllLabels = scale > 0.85 && sim.length <= 140;
      for (const n of sim) {
        const sx = cx + n.x * scale;
        const sy = cy + n.y * scale;
        const dim = focusSet !== null ? !focusSet.has(n.key) : false;
        ctx.globalAlpha = dim ? 0.14 : n.auto ? 0.72 : 1;
        const isActive = n.key === active;
        const color = KIND_COLOR[n.kind];
        const radius = Math.max(2, n.r * scale);

        if (isActive) {
          ctx.beginPath();
          ctx.arc(sx, sy, radius + 3.5, 0, Math.PI * 2);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(sx, sy, radius, 0, Math.PI * 2);
        if (n.kind === 'ghost') {
          ctx.fillStyle = '#18181b';
          ctx.fill();
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.1;
          ctx.stroke();
        } else {
          ctx.fillStyle = color;
          ctx.fill();
          if (n === hover || isActive) {
            ctx.strokeStyle = '#fafafa';
            ctx.lineWidth = 1.3;
            ctx.stroke();
          }
        }
        ctx.globalAlpha = 1;

        if (n === hover || isActive || (showAllLabels && !dim)) {
          const label = n.title.length > 18 ? `${n.title.slice(0, 17)}…` : n.title;
          ctx.font = `${n === hover || isActive ? '600 ' : ''}11px ui-sans-serif, system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillStyle = n === hover || isActive ? '#e4e4e7' : '#8b8b96';
          ctx.fillText(label, sx, sy + Math.max(9, radius + 11));
        }
      }

      raf = requestAnimationFrame(step);
    }

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  // ------------------------------------------------------- pointer

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const hit = hitTest(sx, sy);
      pointer.current.startX = sx;
      pointer.current.startY = sy;
      pointer.current.moved = 0;
      if (hit) {
        pointer.current.mode = 'node';
        pointer.current.node = hit;
        alphaRef.current = Math.max(alphaRef.current, 0.45);
      } else {
        pointer.current.mode = 'pan';
      }
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    [hitTest],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const p = pointer.current;
      p.moved += Math.abs(sx - p.startX) + Math.abs(sy - p.startY);
      if (p.mode === 'node' && p.node) {
        const world = toWorld(sx, sy);
        p.node.x = world.x;
        p.node.y = world.y;
        p.node.vx = 0;
        p.node.vy = 0;
      } else if (p.mode === 'pan') {
        panRef.current.x += sx - p.startX;
        panRef.current.y += sy - p.startY;
      } else {
        const hit = hitTest(sx, sy);
        if (hit !== p.hover) {
          p.hover = hit;
          setHoverTitle(hit?.title ?? null);
        }
      }
      p.startX = sx;
      p.startY = sy;
    },
    [hitTest, toWorld],
  );

  const onPointerUp = useCallback(() => {
    const p = pointer.current;
    if (p.mode === 'node' && p.node && p.moved < 6) {
      const info = nodesInfoRef.current.find((n) => n.key === p.node?.key);
      if (info) onOpenNode(info);
    }
    p.mode = 'idle';
    p.node = null;
  }, [onOpenNode]);

  const onWheel = useCallback((e: React.WheelEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const { w, h } = sizeRef.current;
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    const next = Math.min(4, Math.max(0.18, scaleRef.current * factor));
    const wx = (mx - w / 2 - panRef.current.x) / scaleRef.current;
    const wy = (my - h / 2 - panRef.current.y) / scaleRef.current;
    scaleRef.current = next;
    panRef.current.x = mx - w / 2 - wx * next;
    panRef.current.y = my - h / 2 - wy * next;
  }, []);

  const fit = useCallback(() => {
    const sim = simRef.current;
    const { w, h } = sizeRef.current;
    if (sim.length === 0) return;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of sim) {
      minX = Math.min(minX, n.x);
      maxX = Math.max(maxX, n.x);
      minY = Math.min(minY, n.y);
      maxY = Math.max(maxY, n.y);
    }
    const bw = Math.max(1, maxX - minX);
    const bh = Math.max(1, maxY - minY);
    scaleRef.current = Math.min(3, Math.max(0.2, Math.min((w - 120) / bw, (h - 120) / bh)));
    panRef.current.x = -((minX + maxX) / 2) * scaleRef.current;
    panRef.current.y = -((minY + maxY) / 2) * scaleRef.current;
  }, []);

  const reheat = useCallback(() => {
    alphaRef.current = 1;
    for (const n of simRef.current) {
      n.vx += (Math.random() - 0.5) * 6;
      n.vy += (Math.random() - 0.5) * 6;
    }
  }, []);

  useEffect(
    () => () => {
      for (const n of simRef.current) prevPos.current.set(n.key, { x: n.x, y: n.y });
    },
    [],
  );

  const legend: { kind: WikiKind; label: string }[] = [
    { kind: 'note', label: 'Note' },
    { kind: 'character', label: 'Character' },
    { kind: 'trope', label: 'Trope' },
    { kind: 'episode', label: 'Episode' },
    { kind: 'film', label: 'Film' },
    { kind: 'ghost', label: 'Unresolved' },
  ];

  return (
    <div ref={wrapRef} className="relative h-full w-full overflow-hidden bg-zinc-950">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 touch-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => {
          pointer.current.hover = null;
          setHoverTitle(null);
        }}
        onWheel={onWheel}
        aria-label="Vault graph — drag to pan, scroll to zoom, click a node to open it"
        role="img"
      />

      <div className="pointer-events-none absolute left-3 top-3 flex flex-col gap-1 rounded-lg border border-zinc-800/80 bg-zinc-900/85 px-3 py-2 backdrop-blur">
        {legend.map(({ kind, label }) => (
          <div key={kind} className="flex items-center gap-2 text-[11px] text-zinc-400">
            <span
              className="h-2 w-2 rounded-full"
              style={{
                backgroundColor: kind === 'ghost' ? '#18181b' : KIND_COLOR[kind],
                border: kind === 'ghost' ? '1px solid #71717a' : 'none',
              }}
            />
            {label}
            <span className="text-zinc-600">{counts[kind] ?? 0}</span>
          </div>
        ))}
      </div>

      <div className="absolute right-3 top-3 flex gap-1">
        <button
          type="button"
          onClick={reheat}
          className="rounded-md border border-zinc-800 bg-zinc-900/85 p-1.5 text-zinc-400 backdrop-blur transition-colors hover:text-violet-300"
          title="Re-run layout"
        >
          <RotateCw className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={fit}
          className="rounded-md border border-zinc-800 bg-zinc-900/85 p-1.5 text-zinc-400 backdrop-blur transition-colors hover:text-violet-300"
          title="Fit to screen"
        >
          <Maximize2 className="h-4 w-4" />
        </button>
      </div>

      {hoverTitle && (
        <div className="pointer-events-none absolute bottom-3 left-3 rounded-md border border-zinc-800 bg-zinc-900/90 px-2.5 py-1 text-xs text-zinc-300 backdrop-blur">
          {hoverTitle}
        </div>
      )}
      <div className="pointer-events-none absolute bottom-3 right-3 text-[11px] text-zinc-600">
        drag nodes · scroll to zoom · click to open
      </div>
    </div>
  );
}
