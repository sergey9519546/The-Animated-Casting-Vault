'use client';

/**
 * The Brain Console — the front door of the vault and the inspector of the
 * wired graph. This is deliberately NOT a graph canvas: it is numbers,
 * sentences and connections. Three surfaces:
 *
 *   1. Measurement dashboard (center = null) — the brain's report on itself:
 *      census, wiring coverage, join integrity, structure, salience, and the
 *      BrainScore leaderboards. Every number is counted server-side.
 *   2. Node dossier (center = id) — one entity's score sheet, the brain's
 *      derived judgments (insights), and every measured connection grouped
 *      by wire kind, each navigable.
 *   3. Pathfinder — the strongest evidence route between any two nodes.
 *
 * Plus the Obsidian vault download: the whole brain as markdown notes with
 * [[wiki links]] and frontmatter scores, zipped on demand.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, BrainCircuit, Download, Loader2, Route, Search, ShieldCheck,
  Unplug, GitBranch, Gauge, Trophy, Sparkles,
} from 'lucide-react';
import { useLibrary } from '@/store/library';
import type {
  BrainConnection, BrainEdgeKind, BrainInsights, BrainMeasureReport,
  BrainNode, BrainNodeDossier, BrainNodeType,
} from '@/app/api/brain/route';
import { cn } from '@/lib/utils';

// ---------------------------------------------------------------------------
// vocabulary
// ---------------------------------------------------------------------------

const TYPE_PLURAL: Record<BrainNodeType, string> = {
  character: 'Characters',
  trope: 'Tropes',
  show: 'Series',
  va: 'Voice actors',
  episode: 'Episodes',
};

const TYPE_META: Record<BrainNodeType, { label: string; accent: string; chip: string }> = {
  character: { label: 'Character', accent: 'text-amber-300', chip: 'bg-amber-500/10 text-amber-300 border-amber-500/25' },
  trope: { label: 'Trope', accent: 'text-violet-300', chip: 'bg-violet-500/10 text-violet-300 border-violet-500/25' },
  show: { label: 'Series', accent: 'text-emerald-300', chip: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25' },
  va: { label: 'Voice actor', accent: 'text-pink-300', chip: 'bg-pink-500/10 text-pink-300 border-pink-500/25' },
  episode: { label: 'Episode', accent: 'text-orange-300', chip: 'bg-orange-500/10 text-orange-300 border-orange-500/25' },
};

const KIND_TITLE: Record<BrainEdgeKind, string> = {
  carries: 'Trope DNA',
  pairs: 'Companion tropes',
  appears: 'Appears in',
  plays: 'Plays in series',
  bond: 'Canon bonds',
  duo: 'Screen chemistry',
  voices: 'Voice casting',
  featured: 'Featured episodes',
  tagged: 'Tagged tropes',
  hosts: 'Hosted by',
  guests: 'Guest voices',
};

/** dossier sections ordered by what the center node IS */
const KIND_ORDER: Record<BrainNodeType, BrainEdgeKind[]> = {
  character: ['carries', 'bond', 'duo', 'voices', 'appears', 'featured'],
  trope: ['carries', 'pairs', 'plays', 'tagged'],
  show: ['appears', 'plays', 'hosts'],
  episode: ['hosts', 'featured', 'tagged', 'guests'],
  va: ['voices', 'guests'],
};

interface CoverageBar { label: string; have: number; total: number; pct: number }

function Bar({ label, have, total, pct }: CoverageBar) {
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-zinc-300">{label}</span>
        <span className="text-[11px] tabular-nums text-zinc-500">
          {have.toLocaleString('en-US')} / {total.toLocaleString('en-US')}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-800" role="img" aria-label={`${label}: ${pct}%`}>
          <div
            className={cn('h-full rounded-full', pct >= 70 ? 'bg-emerald-400' : pct >= 40 ? 'bg-amber-400' : 'bg-rose-400')}
            style={{ width: `${Math.max(pct, 1.5)}%` }}
          />
        </div>
        <span className={cn(
          'w-9 text-right text-[11px] font-semibold tabular-nums',
          pct >= 70 ? 'text-emerald-300' : pct >= 40 ? 'text-amber-300' : 'text-rose-300',
        )}>{pct}%</span>
      </div>
    </div>
  );
}

function Panel({ title, icon, children, className }: {
  title: string; icon?: React.ReactNode; children: React.ReactNode; className?: string;
}) {
  return (
    <section className={cn('rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5', className)}>
      <h2 className="mb-3 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.14em] text-zinc-400">
        {icon}{title}
      </h2>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------
// suggest picker (shared by the search field and the pathfinder)
// ---------------------------------------------------------------------------

function SuggestPicker({ placeholder, onPick, value }: {
  placeholder: string;
  onPick: (node: BrainNode) => void;
  value?: string;
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [hits, setHits] = useState<BrainNode[]>([]);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const needle = q.trim();
    if (needle.length < 2) { setHits([]); return; }
    const mySeq = ++seq.current;
    setBusy(true);
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/brain?mode=suggest&q=${encodeURIComponent(needle)}&limit=8`);
        if (!res.ok) return;
        const data = await res.json();
        if (seq.current !== mySeq) return;
        setHits((data.items as BrainNode[]) || []);
        setOpen(true);
      } catch { /* suggestions are best-effort */ } finally {
        if (seq.current === mySeq) setBusy(false);
      }
    }, 220);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  return (
    <div ref={boxRef} className="relative">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-600" aria-hidden />
      <input
        type="search"
        value={q}
        onChange={e => setQ(e.target.value)}
        onFocus={() => hits.length > 0 && setOpen(true)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900/70 pl-8 pr-3 text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-violet-500/50 focus:outline-none"
      />
      {busy && <Loader2 className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-zinc-600" aria-hidden />}
      {value && !open && (
        <span className="pointer-events-none absolute -bottom-5 left-1 text-[10px] text-zinc-500">{value}</span>
      )}
      {open && hits.length > 0 && (
        <ul className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950 shadow-xl shadow-black/50">
          {hits.map(n => (
            <li key={n.id}>
              <button
                type="button"
                onClick={() => { onPick(n); setOpen(false); setQ(''); }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-zinc-900"
              >
                <span className={cn('rounded border px-1.5 py-px text-[9px] font-bold uppercase', TYPE_META[n.type].chip)}>
                  {TYPE_META[n.type].label}
                </span>
                <span className="flex-1 truncate text-zinc-200">{n.label}</span>
                {n.score && (
                  <span className="tabular-nums text-[10px] font-semibold text-zinc-500">{n.score.brain}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// the console
// ---------------------------------------------------------------------------

export function BrainConsole() {
  const brainCenter = useLibrary(s => s.brainCenter);
  const setBrainCenter = useLibrary(s => s.setBrainCenter);

  return (
    <>
      {brainCenter
        ? <NodeDossier id={brainCenter} onBack={() => setBrainCenter(null)} />
        : <Dashboard onOpen={id => setBrainCenter(id)} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// dashboard — the brain's measurement report + leaderboards
// ---------------------------------------------------------------------------

type BoardType = 'character' | 'trope' | 'va' | 'show' | 'episode';

function Dashboard({ onOpen }: { onOpen: (id: string) => void }) {
  const [report, setReport] = useState<BrainMeasureReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [board, setBoard] = useState<BoardType>('character');
  const [boardData, setBoardData] = useState<BrainNode[] | null>(null);
  const [vaultState, setVaultState] = useState<'idle' | 'building' | 'failed'>('idle');

  useEffect(() => {
    let dead = false;
    const ac = new AbortController();
    (async () => {
      try {
        const res = await fetch('/api/brain?mode=measure', { signal: ac.signal });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as BrainMeasureReport;
        if (!dead) { setReport(data); setError(null); }
      } catch {
        if (!dead) setError('The brain could not measure itself right now. Try again in a moment.');
      }
    })();
    return () => { dead = true; ac.abort(); };
  }, []);

  useEffect(() => {
    let dead = false;
    const ac = new AbortController();
    setBoardData(null);
    (async () => {
      try {
        const res = await fetch(`/api/brain?mode=scores&type=${board}&limit=10`, { signal: ac.signal });
        if (!res.ok) return;
        const data = await res.json();
        if (!dead) setBoardData((data.items as BrainNode[]) || []);
      } catch { /* leaderboard is best-effort */ }
    })();
    return () => { dead = true; ac.abort(); };
  }, [board]);

  const downloadVault = useCallback(async () => {
    setVaultState('building');
    try {
      const res = await fetch('/api/brain?mode=vault');
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'animated-casting-vault-brain.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setVaultState('idle');
    } catch {
      setVaultState('failed');
    }
  }, []);

  if (error) {
    return (
      <div className="rounded-xl border border-rose-900/50 bg-rose-950/20 p-6 text-sm text-rose-200" role="alert">
        {error}
      </div>
    );
  }
  if (!report) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-6 text-sm text-zinc-400" aria-busy="true">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        Counting the brain&apos;s wiring, scores and join integrity…
      </div>
    );
  }

  const coverageRows: CoverageBar[] = [
    { label: 'Trope DNA (carries)', ...report.characters.tropeCarriers },
    { label: 'Canon bonds', ...report.characters.canonBonds },
    { label: 'Screen duos', ...report.characters.screenDuos },
    { label: 'Voice credits', ...report.characters.voiceCredited },
    { label: 'Featured episodes', ...report.characters.episodeFeatured },
    { label: 'Show appearances', ...report.characters.showAppearances },
    { label: 'Narrative bibles', ...report.characters.narrativeBibles },
    { label: 'Fan scores', ...report.characters.fanScored },
    { label: 'Fully wired (trope + casting + bond + bible)', ...report.characters.fullyWired },
  ];
  const integrityRows = [
    { label: 'Character trope mentions → dictionary', cell: report.integrity.tropeMentions },
    { label: 'Episode trope tags → dictionary', cell: report.integrity.episodeTropeTags },
    { label: 'Episode cast refs → vault characters', cell: report.integrity.episodeCastRefs },
    { label: 'Episode guest credits → known VAs', cell: report.integrity.episodeGuestCredits },
    { label: 'Bond targets → vault characters', cell: report.integrity.bondTargets },
  ];

  const metricFor = (n: BrainNode): string => {
    const sc = n.score!;
    switch (n.type) {
      case 'character': return `fan ${sc.fan ?? 0} · screen ${sc.screen ?? 0} · depth ${sc.depth ?? 0}`;
      case 'trope': return `${(sc.carriers ?? 0).toLocaleString('en-US')} carriers · usage ${(sc.usage ?? 0).toLocaleString('en-US')}`;
      case 'va': return `${sc.roles ?? 0} roles`;
      case 'show': return `${sc.eps ?? 0} episodes · rating ${sc.rating ?? '—'}`;
      case 'episode': return `rating ${sc.rating ?? '—'} · ${(sc.votes ?? 0).toLocaleString('en-US')} votes`;
    }
  };

  return (
    <div className="space-y-4 pb-10">
      {/* header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold text-zinc-100">
            <BrainCircuit className="h-5 w-5 text-violet-300" aria-hidden />
            The Vault Brain
          </h1>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-zinc-500">
            Every character, trope, series, episode and voice actor wired into one graph —
            each connection salience-measured against a chance baseline, each node scored,
            each join audited. Search any entity below, or read the brain&apos;s report on itself.
          </p>
        </div>
        <button
          type="button"
          onClick={downloadVault}
          disabled={vaultState === 'building'}
          className="flex shrink-0 items-center gap-2 rounded-lg border border-violet-500/30 bg-violet-500/10 px-3 py-2 text-xs font-semibold text-violet-200 transition-colors hover:border-violet-400/60 disabled:opacity-60"
        >
          {vaultState === 'building'
            ? <><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Building {report.nodes.total.toLocaleString('en-US')} notes…</>
            : <><Download className="h-3.5 w-3.5" aria-hidden /> Download the Obsidian vault</>}
        </button>
      </div>
      {vaultState === 'failed' && (
        <p className="text-xs text-rose-300" role="alert">The vault build failed — the brain may still be warming up. Try again.</p>
      )}

      {/* entity search — the fastest way into a dossier */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5">
        <h2 className="sr-only">Search the brain</h2>
        <div className="max-w-xl">
          <SuggestPicker
            placeholder="Search any wired entity — Batman, Evil Is Cool, Kevin Conroy, BTAS…"
            onPick={n => onOpen(n.id)}
          />
        </div>
      </div>

      {/* census */}
      <div className="flex flex-wrap gap-2" aria-label="Graph census">
        {(['character', 'trope', 'show', 'va', 'episode'] as BrainNodeType[]).map(t => (
          <button
            key={t}
            type="button"
            onClick={() => { setBoard(t as BoardType); }}
            className={cn(
              'rounded-lg border px-3 py-1.5 text-left transition-colors',
              TYPE_META[t].chip,
              board === t ? 'border-current' : 'border-zinc-800 opacity-70 hover:opacity-100',
            )}
          >
            <span className="block text-sm font-bold tabular-nums">{report.nodes[t].toLocaleString('en-US')}</span>
            <span className="block text-[10px] font-semibold uppercase tracking-wider opacity-80">{TYPE_PLURAL[t]}</span>
          </button>
        ))}
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-1.5">
          <span className="block text-sm font-bold tabular-nums text-zinc-200">{report.edges.total.toLocaleString('en-US')}</span>
          <span className="block text-[10px] font-semibold uppercase tracking-wider text-zinc-500">measured wires</span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* character wiring coverage */}
        <Panel title="Character wiring coverage" icon={<GitBranch className="h-3.5 w-3.5 text-amber-400" aria-hidden />}>
          <div className="space-y-2.5">
            {coverageRows.map(r => <Bar key={r.label} {...r} />)}
          </div>
          <p className="mt-3 text-[11px] leading-relaxed text-zinc-500">
            Average wiring breadth: <span className="font-semibold text-zinc-300">{report.characters.avgKinds} distinct wire kinds</span> per character.
          </p>
        </Panel>

        {/* join integrity */}
        <Panel title="Join integrity — every resolution attempted" icon={<ShieldCheck className="h-3.5 w-3.5 text-emerald-400" aria-hidden />}>
          <ul className="space-y-2.5">
            {integrityRows.map(({ label, cell }) => (
              <li key={label}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs text-zinc-300">{label}</span>
                  <span className={cn(
                    'text-[11px] font-semibold tabular-nums',
                    cell.pct >= 95 ? 'text-emerald-300' : cell.pct >= 80 ? 'text-amber-300' : 'text-rose-300',
                  )}>
                    {cell.pct}% ({cell.resolved.toLocaleString('en-US')}/{cell.total.toLocaleString('en-US')})
                  </span>
                </div>
                {cell.unresolvedSamples.length > 0 && (
                  <details className="mt-0.5">
                    <summary className="cursor-pointer list-none text-[10px] text-zinc-600 transition-colors hover:text-zinc-400">
                      unresolved samples ({(cell.total - cell.resolved).toLocaleString('en-US')})
                    </summary>
                    <span className="text-[10px] leading-relaxed text-zinc-500">
                      {cell.unresolvedSamples.slice(0, 6).map(s => `"${s}"`).join(', ')}…
                    </span>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      {/* structure */}
      <Panel title="Structure & salience" icon={<Gauge className="h-3.5 w-3.5 text-violet-400" aria-hidden />}>
        <div className="grid grid-cols-1 gap-x-8 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <p className="text-[10px] uppercase tracking-wider text-zinc-600">Islands</p>
            <p className="text-sm font-bold tabular-nums text-zinc-200">
              {report.structure.islands.toLocaleString('en-US')}
              <span className="ml-1 text-[10px] font-normal text-zinc-500">— mostly unwired dictionary rows</span>
            </p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wider text-zinc-600">Orphan nodes</p>
            <p className="text-sm font-bold tabular-nums text-zinc-200">{report.structure.orphanCount.toLocaleString('en-US')}</p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wider text-zinc-600">Hubs</p>
            <p className="text-sm font-bold text-zinc-200">
              {report.structure.topHubs.slice(0, 3).map(h => `${h.label} (${h.deg})`).join(', ')}
            </p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wider text-zinc-600">Avg degree</p>
            <p className="text-sm font-bold tabular-nums text-zinc-200">
              {Object.entries(report.structure.avgDegree).map(([k, v]) => `${k} ${(v || 0).toFixed(1)}`).join(' · ')}
            </p>
          </div>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-1.5 sm:grid-cols-4 lg:grid-cols-6">
          {(Object.entries(report.structure.salience) as Array<[BrainEdgeKind, { count: number; median: number; max: number }]>).map(([kind, s]) => (
            <div key={kind} className="rounded-lg border border-zinc-800 bg-zinc-950/50 px-2.5 py-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">{kind}</p>
              <p className="text-[11px] tabular-nums text-zinc-500">
                {s.count.toLocaleString('en-US')} wires · med {s.median} · max {s.max}
              </p>
            </div>
          ))}
        </div>
        {report.tropes.orphanSamples.length > 0 && (
          <p className="mt-3 text-[11px] leading-relaxed text-zinc-500">
            Largest unwired tropes: {report.tropes.orphanSamples.slice(0, 5).map(t => `${t.label} (usage ${t.usage.toLocaleString('en-US')})`).join(', ')}
            — dictionary rows the carrier corpus never touches.
          </p>
        )}
      </Panel>

      {/* leaderboards */}
      <Panel title="BrainScore leaderboards" icon={<Trophy className="h-3.5 w-3.5 text-amber-400" aria-hidden />}>
        <div className="mb-3 flex flex-wrap gap-1.5" role="tablist" aria-label="Score type">
          {(['character', 'trope', 'va', 'show', 'episode'] as BoardType[]).map(t => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={board === t}
              onClick={() => setBoard(t)}
              className={cn(
                'rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors',
                board === t ? TYPE_META[t].chip + ' border' : 'border border-zinc-800 text-zinc-500 hover:text-zinc-300',
              )}
            >
              {TYPE_PLURAL[t]}
            </button>
          ))}
        </div>
        {boardData === null ? (
          <p className="flex items-center gap-2 py-4 text-xs text-zinc-500" aria-busy="true">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Scoring…
          </p>
        ) : boardData.length === 0 ? (
          <p className="py-4 text-xs text-zinc-500">No scored nodes of this type.</p>
        ) : (
          <ol className="max-h-96 overflow-y-auto pr-1">
            {boardData.map((n, i) => (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => onOpen(n.id)}
                  className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-zinc-900"
                >
                  <span className="w-5 text-right text-[11px] font-bold tabular-nums text-zinc-600">{i + 1}</span>
                  <span className={cn('rounded border px-1.5 py-px text-[9px] font-bold uppercase', TYPE_META[n.type].chip)}>
                    {TYPE_META[n.type].label}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-zinc-200">{n.label}</span>
                  <span className="hidden truncate text-[10px] text-zinc-500 sm:block sm:max-w-[180px]">{metricFor(n)}</span>
                  <span className="w-9 text-right text-sm font-bold tabular-nums text-violet-300">{n.score!.brain}</span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </Panel>

      <Pathfinder />
    </div>
  );
}

// ---------------------------------------------------------------------------
// dossier — one entity, fully wired
// ---------------------------------------------------------------------------

function NodeDossier({ id, onBack }: { id: string; onBack: () => void }) {
  const [dossier, setDossier] = useState<BrainNodeDossier | null>(null);
  const [insights, setInsights] = useState<BrainInsights | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let dead = false;
    setDossier(null);
    setInsights(null);
    setMissing(false);
    (async () => {
      try {
        const [dRes, iRes] = await Promise.all([
          fetch(`/api/brain?mode=node&id=${encodeURIComponent(id)}`),
          fetch(`/api/brain?mode=insights&id=${encodeURIComponent(id)}`),
        ]);
        if (dead) return;
        if (!dRes.ok) { setMissing(true); return; }
        setDossier(await dRes.json() as BrainNodeDossier);
        if (iRes.ok) setInsights(await iRes.json() as BrainInsights);
      } catch {
        if (!dead) setMissing(true);
      }
    })();
    return () => { dead = true; };
  }, [id]);

  const openNode = useLibrary(s => s.setBrainCenter);
  const go = useCallback((target: string) => openNode(target), [openNode]);

  if (missing) {
    return (
      <div className="rounded-xl border border-rose-900/50 bg-rose-950/20 p-6">
        <p className="text-sm text-rose-200">That node is not in the brain (it may have been removed in a sync).</p>
        <button type="button" onClick={onBack} className="mt-3 rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:text-zinc-100">
          Back to the measurement dashboard
        </button>
      </div>
    );
  }
  if (!dossier) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-6 text-sm text-zinc-400" aria-busy="true">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        Opening the dossier…
      </div>
    );
  }

  const { node, byKind, kindCounts } = dossier;
  const sc = node.score;
  const meta = TYPE_META[node.type];
  const orderedKinds = (Object.keys(kindCounts || {}) as BrainEdgeKind[])
    .sort((a, b) => {
      const ia = KIND_ORDER[node.type].indexOf(a);
      const ib = KIND_ORDER[node.type].indexOf(b);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });

  const insightGroups: Array<{ title: string; items: BrainInsights['signature'] }> = insights ? [
    { title: 'Signature — the claims the brain will defend', items: insights.signature },
    { title: 'Verdict — where the ledgers meet', items: insights.verdict },
    { title: 'Enrichment — concentration the data found', items: insights.enrichment },
    { title: 'Anomaly — deviation from its own kind', items: insights.anomaly },
    { title: 'Bridges — the only known connection between…', items: insights.bridges },
  ] : [];

  return (
    <div className="space-y-4 pb-10">
      {/* header */}
      <div>
        <button
          type="button"
          onClick={onBack}
          className="mb-3 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 transition-colors hover:text-zinc-300"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Measurement dashboard
        </button>
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn('rounded border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider', meta.chip)}>
            {meta.label}
          </span>
          <h1 className={cn('text-xl font-bold', meta.accent)}>{node.label}</h1>
          {node.sub && <span className="text-xs text-zinc-500">{node.sub}</span>}
          {sc && (
            <span className="ml-auto flex items-baseline gap-1 rounded-lg border border-violet-500/30 bg-violet-500/10 px-3 py-1">
              <span className="text-lg font-bold tabular-nums text-violet-200">{sc.brain}</span>
              <span className="text-[10px] font-semibold uppercase tracking-wider text-violet-300/70">BrainScore</span>
            </span>
          )}
        </div>
      </div>

      {/* score sheet */}
      {sc && (
        <Panel title="Score sheet" icon={<Gauge className="h-3.5 w-3.5 text-violet-400" aria-hidden />}>
          <div className="grid grid-cols-2 gap-x-8 gap-y-2 sm:grid-cols-3 lg:grid-cols-6">
            {([
              ['connectivity', `${sc.conn}`],
              ['degree', `${sc.deg}`],
              ['salience sum', `${sc.wdeg}`],
              ['wire kinds', `${sc.kinds}`],
              sc.fan != null ? ['fan score', `${sc.fan}`] : null,
              sc.screen != null ? ['screen', `${sc.screen}`] : null,
              sc.depth != null ? ['bible depth', `${sc.depth}`] : null,
              sc.usage != null ? ['usage', sc.usage.toLocaleString('en-US')] : null,
              sc.carriers != null ? ['carriers', sc.carriers.toLocaleString('en-US')] : null,
              sc.epsTagged != null ? ['episodes tagged', sc.epsTagged.toLocaleString('en-US')] : null,
              sc.roles != null ? ['roles', `${sc.roles}`] : null,
              sc.eps != null ? ['episodes', `${sc.eps}`] : null,
              sc.rating != null ? ['rating', `${sc.rating}`] : null,
              sc.votes != null ? ['votes', sc.votes.toLocaleString('en-US')] : null,
            ].filter(Boolean) as Array<[string, string]>).map(([k, v]) => (
              <div key={k}>
                <p className="text-[10px] uppercase tracking-wider text-zinc-600">{k}</p>
                <p className="text-sm font-bold tabular-nums text-zinc-200">{v}</p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-[10px] leading-relaxed text-zinc-600">
            {node.type === 'character'
              ? 'brain = .35·connectivity + .25·fan + .25·screen + .15·bible depth — within-type percentiles'
              : node.type === 'trope'
                ? 'brain = .50·connectivity + .30·carrier spread + .20·usage percentile'
                : node.type === 'episode'
                  ? 'brain = rating ×10 — the archive\'s own measurement'
                  : 'brain = connectivity percentile among its own type'}
          </p>
        </Panel>
      )}

      {/* insights */}
      {insights && (
        <Panel title="The brain's judgments" icon={<Sparkles className="h-3.5 w-3.5 text-amber-400" aria-hidden />}>
          <div className="space-y-4">
            {insightGroups.map(({ title, items }) =>
              items.length === 0 ? null : (
                <div key={title}>
                  <h3 className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500">{title}</h3>
                  <ul className="space-y-1">
                    {items.map((ins, i) => (
                      <li key={i}>
                        <button
                          type="button"
                          disabled={!ins.to}
                          onClick={() => ins.to && go(ins.to)}
                          className={cn(
                            'text-left text-xs leading-relaxed text-zinc-300',
                            ins.to && 'underline decoration-zinc-700 underline-offset-2 transition-colors hover:text-amber-200 hover:decoration-amber-400',
                          )}
                        >
                          {ins.text}
                          {ins.lift != null && <span className="ml-1 text-[10px] font-semibold text-emerald-400">({ins.lift}× chance)</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ),
            )}
          </div>
        </Panel>
      )}

      {/* wires by kind */}
      <Panel title={`Every measured connection — ${dossier.connections.length.toLocaleString('en-US')} wires`} icon={<Unplug className="h-3.5 w-3.5 text-emerald-400" aria-hidden />}>
        {orderedKinds.length === 0 ? (
          <p className="flex items-center gap-2 text-xs text-zinc-500">
            <Unplug className="h-3.5 w-3.5" aria-hidden />
            Nothing wires into this node yet — an orphan the measurement dashboard can count.
          </p>
        ) : (
          <div className="space-y-4">
            {orderedKinds.map(kind => {
              const list = byKind[kind] || [];
              const total = kindCounts[kind] || list.length;
              return (
                <div key={kind}>
                  <h3 className="mb-1.5 flex items-baseline gap-2 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                    {KIND_TITLE[kind]}
                    <span className="font-normal text-zinc-600">
                      {total.toLocaleString('en-US')} wire{total === 1 ? '' : 's'}
                      {total > list.length ? ` — strongest ${list.length} shown` : ''}
                    </span>
                  </h3>
                  <ul className="max-h-72 overflow-y-auto pr-1">
                    {list.map((c: BrainConnection, i) => (
                      <li key={`${c.node.id}-${i}`}>
                        <button
                          type="button"
                          onClick={() => go(c.node.id)}
                          className="flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-zinc-900"
                        >
                          <span className={cn('rounded border px-1 py-px text-[9px] font-bold uppercase', TYPE_META[c.node.type].chip)}>
                            {TYPE_META[c.node.type].label}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-xs text-zinc-200">{c.node.label}</span>
                          {c.edge.label && <span className="hidden truncate text-[10px] text-zinc-500 sm:block sm:max-w-[220px]">{c.edge.label}</span>}
                          {c.edge.n != null && c.edge.n > 0 && (
                            <span className="shrink-0 text-[10px] font-semibold tabular-nums text-zinc-400">{c.edge.n}</span>
                          )}
                          {c.edge.lift != null && (
                            <span className="shrink-0 text-[10px] font-semibold tabular-nums text-emerald-400">{c.edge.lift}×</span>
                          )}
                          <span className="w-10 shrink-0 text-right text-[10px] font-semibold tabular-nums text-violet-300">{c.edge.w}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      <Pathfinder initialFrom={id} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// pathfinder — the strongest evidence route between two nodes
// ---------------------------------------------------------------------------

interface PathHops { found: boolean; hops: Array<{ id: string; label: string; type: BrainNodeType; via?: BrainEdgeKind; label2?: string }> }

function Pathfinder({ initialFrom }: { initialFrom?: string }) {
  const [from, setFrom] = useState<BrainNode | null>(null);
  const [to, setTo] = useState<BrainNode | null>(null);
  const [result, setResult] = useState<PathHops | null>(null);
  const [busy, setBusy] = useState(false);

  const fromRef = useRef(from);
  useEffect(() => {
    // a dossier deep-link primes the pathfinder with the inspected node
    if (initialFrom && fromRef.current === null) {
      setFrom({ id: initialFrom, label: initialFrom.split(':').slice(1).join(':'), type: 'character', weight: 0 } as BrainNode);
      setResult(null);
    }
  }, [initialFrom]);

  const run = useCallback(async () => {
    if (!from || !to) return;
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch(`/api/brain?mode=path&from=${encodeURIComponent(from.id)}&to=${encodeURIComponent(to.id)}`);
      if (res.ok) setResult(await res.json() as PathHops);
    } catch { /* shown by the empty result state */ } finally { setBusy(false); }
  }, [from, to]);

  return (
    <Panel title="Pathfinder — how is X connected to Y" icon={<Route className="h-3.5 w-3.5 text-pink-400" aria-hidden />}>
      <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-[1fr_auto_1fr_auto]">
        <div className="relative">
          <SuggestPicker
            placeholder="From — any node"
            onPick={n => { setFrom(n); setResult(null); }}
            value={from ? `from: ${from.label}` : undefined}
          />
        </div>
        <span className="hidden self-center text-zinc-600 sm:block" aria-hidden>→</span>
        <div className="relative">
          <SuggestPicker
            placeholder="To — any node"
            onPick={n => { setTo(n); setResult(null); }}
            value={to ? `to: ${to.label}` : undefined}
          />
        </div>
        <button
          type="button"
          onClick={run}
          disabled={!from || !to || busy}
          className="flex h-9 items-center justify-center gap-2 rounded-lg border border-violet-500/30 bg-violet-500/10 px-4 text-xs font-semibold text-violet-200 transition-colors hover:border-violet-400/60 disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Route className="h-3.5 w-3.5" aria-hidden />}
          Trace
        </button>
      </div>
      {result && !result.found && (
        <p className="mt-3 text-xs text-rose-300">No route exists — these nodes live on different islands of the graph.</p>
      )}
      {result?.found && (
        <ol className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-2 text-xs">
          {result.hops.map((h, i) => (
            <li key={`${h.id}-${i}`} className="flex items-center gap-1.5">
              {i > 0 && (
                <span className="text-[10px] uppercase tracking-wider text-zinc-600">
                  {h.via ? `${h.via}${h.label2 ? ` (${h.label2})` : ''} →` : '→'}
                </span>
              )}
              <span className="flex items-center gap-1.5">
                <span className={cn('rounded border px-1 py-px text-[9px] font-bold uppercase', TYPE_META[h.type].chip)}>
                  {TYPE_META[h.type].label}
                </span>
                <span className="font-medium text-zinc-200">{h.label}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
