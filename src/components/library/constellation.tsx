'use client';

import { useEffect, useMemo, useState } from 'react';
import { Loader2, Search } from 'lucide-react';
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

/**
 * The Constellation view — the ego graph around a seed character: every
 * canon opposition, top shared-episode co-stars, film co-cast and trope-DNA
 * twins, laid out as a star system (seed at center, neighbors on a ring)
 * with typed edges drawn underneath. Clicking a moon re-centers the graph
 * on that character; clicking the star opens the full dossier.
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

  // seed picker — debounced vault search, same hook as the pathfinder
  const [query, setQuery] = useState('');
  const sugs = useCharacterSuggest(query, { limit: 8, enabled: query.trim().length > 0 });

  useEffect(() => {
    if (!star) return;
    let alive = true;
    setLoading(true);
    setFailed(false);
    (async () => {
      try {
        const res = await fetch(`/api/constellation?star=${encodeURIComponent(star)}`);
        if (!alive) return;
        if (!res.ok) throw new Error('constellation request failed');
        const d = await res.json();
        if (!alive) return;
        setData(d as EgoPayload);
        setSeedName(d?.nodes?.[0]?.name || star);
      } catch {
        if (alive) { setFailed(true); setData(null); }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [star, retryToken]);

  // layout — seed at center, neighbors on a ring (deterministic order)
  const { center, ring, bySlug, seedNode } = useMemo(() => {
    const nodes = data?.nodes || [];
    const map = new Map(nodes.map(n => [n.slug, n]));
    const c = map.get(star) || null;
    const others = nodes.filter(n => n.slug !== star);
    const pos = new Map<string, { x: number; y: number }>();
    others.forEach((n, i) => {
      const angle = (-90 + (i * 360) / Math.max(1, others.length)) * (Math.PI / 180);
      pos.set(n.slug, { x: 50 + 38 * Math.cos(angle), y: 50 + 40 * Math.sin(angle) });
    });
    return { center: { x: 50, y: 50 }, ring: pos, bySlug: map, seedNode: c };
  }, [data, star]);

  const pick = (slug: string) => {
    setStar(slug);
    setQuery('');
  };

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

      {/* legend */}
      {data && (
        <div className="flex flex-wrap items-center gap-2" aria-label="Edge types">
          {Object.entries(EDGE_TYPE_META).map(([type, meta]) => (
            <span key={type} className="flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/50 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: meta.stroke }} aria-hidden />
              <span className={meta.text}>{meta.label}</span>
              <span className="tabular-nums text-zinc-600">{data.perTypeCounts?.[type] ?? 0}</span>
            </span>
          ))}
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
        <div className="relative aspect-[16/10] w-full overflow-hidden rounded-xl border border-zinc-900 bg-zinc-900/20">
          {/* typed edges (SVG underlay, percent coordinates) */}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden>
            {data.edges.map((e, i) => {
              const p1 = e.a === star ? center : ring.get(e.a);
              const p2 = e.b === star ? center : ring.get(e.b);
              if (!p1 || !p2) return null;
              return (
                <line
                  key={i}
                  x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y}
                  stroke={EDGE_TYPE_META[e.type]?.stroke || '#a1a1aa'}
                  strokeWidth={Math.min(2.5, 0.8 + (e.weight || 1) * 0.2)}
                  strokeOpacity={e.type === 'trope' ? 0.28 : 0.4}
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
          </svg>

          {/* seed — the star of the system */}
          {seedNode && (
            <button
              type="button"
              onClick={() => openCharacterPage(seedNode.slug)}
              aria-label={`Open the dossier for ${seedNode.name}`}
              className="absolute z-10 flex w-[92px] flex-col items-center gap-1.5 rounded-lg p-1 transition-transform hover:scale-[1.04] focus-visible:scale-[1.04] focus-visible:outline focus-visible:outline-amber-500"
              style={{ left: `${center.x}%`, top: `${center.y}%`, transform: 'translate(-50%, -50%)' }}
            >
              <span className="h-[68px] w-[68px] overflow-hidden rounded-full border-2 border-amber-500/80 bg-zinc-800 shadow-[0_0_18px_rgba(245,158,11,0.25)]">
                <NodePortrait node={seedNode} />
              </span>
              <span className="max-w-full truncate text-[11px] font-semibold text-zinc-200">{shortenName(seedNode.name)}</span>
            </button>
          )}

          {/* neighbors — moons on the ring */}
          {[...ring.entries()].map(([slug, p]) => {
            const n = bySlug.get(slug);
            if (!n) return null;
            return (
              <button
                key={slug}
                type="button"
                onClick={() => pick(slug)}
                aria-label={`Re-center the constellation on ${n.name}`}
                className="absolute z-10 flex w-[80px] flex-col items-center gap-1 rounded-lg p-1 transition-transform hover:scale-[1.05] focus-visible:scale-[1.05] focus-visible:outline focus-visible:outline-amber-500/70"
                style={{ left: `${p.x}%`, top: `${p.y}%`, transform: 'translate(-50%, -50%)' }}
              >
                <span className={cn('h-12 w-12 overflow-hidden rounded-full border bg-zinc-800', n.alignment === 'villain' ? 'border-rose-500/50' : n.alignment === 'hero' ? 'border-amber-500/50' : 'border-zinc-700')}>
                  <NodePortrait node={n} />
                </span>
                <span className="max-w-full truncate text-[10px] leading-tight text-zinc-400">{shortenName(n.name)}</span>
              </button>
            );
          })}

          {/* degree footnote */}
          <p className="absolute bottom-2 left-3 z-10 text-[10px] text-zinc-600">
            {data.nodes.length} characters · {data.edges.length} typed edges · seed shown at center
          </p>
        </div>
      )}
      {!loading && !failed && !data && (
        <p className="py-10 text-center text-[13px] text-zinc-600">Pick a seed to chart its constellation.</p>
      )}
    </section>
  );
}
