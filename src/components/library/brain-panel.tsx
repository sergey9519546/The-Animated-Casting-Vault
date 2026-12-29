'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BrainCircuit, FileText, Download, Loader2, Sparkles,
} from 'lucide-react';
import { useLibrary } from '@/store/library';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { KIND_ORDER, sectionTitle } from '@/lib/brain-kinds';
import { openBrainTarget, type BrainTarget } from './brain-nav';
import type { BrainConnection, BrainEdgeKind, BrainNode, BrainNodeDossier, BrainNodeType } from '@/lib/brain';

/**
 * The Brain panel — the backend knowledge graph surfaced INSIDE the page you
 * are already reading. Every character dossier, trope entry, show bible and
 * episode dossier carries one of these: the node's BrainScore, the Obsidian
 * note behind the node (the exact .md the vault zip holds, [[links]] rendered
 * as navigation), the note download, and the way into the full graph.
 *
 * Each host surface passes `hideKinds` for the wiring it already shows in its
 * own voice above the panel — the panel complements the page, it never
 * re-lists what the reader just read. The wiring chips that remain open the
 * other side's real page in-app through the shared brain router.
 */

/** How many chips a wiring section shows before its "show all" toggle. */
const CHIP_CAP = 18;

interface NotePayload {
  id: string;
  type: BrainNodeType;
  name: string;
  path: string;
  markdown: string;
  links: Array<{ name: string; targetId: string | null; kind: BrainEdgeKind | 'ref' }>;
}

export function BrainPanel({ nodeId, hideKinds }: { nodeId: string; hideKinds?: BrainEdgeKind[] }) {
  const [dossier, setDossier] = useState<BrainNodeDossier | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState<NotePayload | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteLoading, setNoteLoading] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const s = ++seq.current;
    setLoading(true);
    setFailed(false);
    setDossier(null);
    setNote(null);
    setNoteOpen(false);
    fetch(`/api/brain?mode=node&id=${encodeURIComponent(nodeId)}`)
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then((d: BrainNodeDossier) => { if (s === seq.current) setDossier(d); })
      .catch(() => { if (s === seq.current) setFailed(true); })
      .finally(() => { if (s === seq.current) setLoading(false); });
  }, [nodeId]);

  const loadNote = () => {
    if (note) { setNoteOpen(o => !o); return; }
    const s = ++seq.current;
    setNoteLoading(true);
    fetch(`/api/brain?mode=note&id=${encodeURIComponent(nodeId)}`)
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then((n: NotePayload) => { if (s === seq.current) { setNote(n); setNoteOpen(true); } })
      .catch(() => { if (s === seq.current) setFailed(true); })
      .finally(() => { if (s === seq.current) setNoteLoading(false); });
  };

  if (failed) return null; // a node outside the graph degrades to nothing — never a dead panel
  if (loading && !dossier) {
    return (
      <section className="rounded-xl border border-zinc-800/80 bg-zinc-900/30 p-4" aria-busy="true">
        <div className="flex items-center gap-2 text-zinc-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          <span className="text-[11px] font-semibold uppercase tracking-[0.18em]">Wiring the brain…</span>
        </div>
      </section>
    );
  }
  if (!dossier) return null;

  const { node, byKind, kindCounts } = dossier;
  const score = node.score;
  const hidden = new Set(hideKinds);
  const ordered = KIND_ORDER[node.type]
    .filter(k => !hidden.has(k) && (byKind[k]?.length ?? 0) > 0)
    .concat((Object.keys(byKind) as BrainEdgeKind[]).filter(k => !hidden.has(k) && !KIND_ORDER[node.type].includes(k) && (byKind[k]?.length ?? 0) > 0));
  // the honest empty state: a node the graph measures but has wired to
  // nothing yet. Hidden kinds are the host page's own sections, not an
  // absence of wiring — they never trigger this line.
  const hasAnyWire = Object.values(kindCounts).some(v => (v ?? 0) > 0);

  return (
    <section aria-label="The Brain — this node in the vault knowledge graph" className="overflow-hidden rounded-xl border border-zinc-800/80 bg-zinc-900/30">
      {/* header — the score sheet */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-zinc-800/70 bg-zinc-900/60 px-4 py-3">
        <div className="flex items-center gap-2">
          <BrainCircuit className="h-4 w-4 text-violet-400" aria-hidden />
          <h3 className="text-[11px] font-bold uppercase tracking-[0.18em] text-violet-300/90">The Brain</h3>
        </div>
        {score && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-400">
            <span title="BrainScore — connectivity, salience, fandom, screen time and narrative depth, 0-100">
              <span className="font-bold tabular-nums text-violet-300">{score.brain}</span> BrainScore
            </span>
            <span title="Distinct connections across the graph">
              <span className="font-bold tabular-nums text-zinc-200">{score.deg}</span> connections
            </span>
            <span title="Weighted degree — the summed salience of every wire">
              <span className="font-bold tabular-nums text-zinc-200">{Math.round(score.wdeg)}</span> salience
            </span>
            <span title="How many distinct kinds of wire touch this node">
              <span className="font-bold tabular-nums text-zinc-200">{score.kinds}</span> wire types
            </span>
          </div>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={loadNote}
            aria-pressed={noteOpen}
            aria-label="Show this node's Obsidian vault note"
            className="h-7 border-zinc-700 bg-zinc-900 px-2 text-[11px] text-zinc-300 hover:border-violet-500/50 hover:text-violet-200"
          >
            {noteLoading ? <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden /> : <FileText className="mr-1 h-3 w-3" aria-hidden />}
            Vault note
          </Button>
          <OpenInBrainButton nodeId={nodeId} />
        </div>
      </div>

      {/* the wiring the host page does not already show — every chip opens
          the other side's real page */}
      {ordered.length > 0 && (
        <div className="divide-y divide-zinc-800/50">
          {ordered.map(kind => (
            <WiringSection
              key={kind}
              kind={kind}
              title={sectionTitle(node.type, kind)}
              connections={byKind[kind]!}
            />
          ))}
        </div>
      )}
      {!hasAnyWire && (
        <p className="px-4 py-3 text-[12px] text-zinc-500">
          This node is wired into the graph but carries no measured connections yet.
        </p>
      )}

      {/* the Obsidian note — the exact markdown the vault zip holds */}
      {noteOpen && note && (
        <div className="border-t border-zinc-800/70 bg-zinc-950/60">
          <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800/50 px-4 py-2">
            <p className="min-w-0 flex-1 truncate font-mono text-[11px] text-zinc-500">{note.path}</p>
            <span className="text-[11px] text-zinc-500">{note.links.length} [[links]]</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                const blob = new Blob([note.markdown], { type: 'text/markdown' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = note.path.split('/').pop() || 'note.md';
                a.click();
                URL.revokeObjectURL(url);
              }}
              aria-label="Download this note as markdown"
              className="h-7 border-zinc-700 bg-zinc-900 px-2 text-[11px] text-zinc-300 hover:border-amber-500/50 hover:text-amber-200"
            >
              <Download className="mr-1 h-3 w-3" aria-hidden /> .md
            </Button>
          </div>
          <NoteMarkdown markdown={note.markdown} links={note.links} />
        </div>
      )}
    </section>
  );
}

/** "Open in Brain" — the same node, blown up to the full graph overlay. */
function OpenInBrainButton({ nodeId }: { nodeId: string }) {
  const openBrain = useLibrary(s => s.openBrain);
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => openBrain(nodeId)}
      aria-label="Open this node in the Brain graph"
      className="h-7 border-zinc-700 bg-zinc-900 px-2 text-[11px] text-zinc-300 hover:border-violet-500/50 hover:text-violet-200"
    >
      <Sparkles className="mr-1 h-3 w-3" aria-hidden /> Open in Brain
    </Button>
  );
}

/** One wiring bundle — chips sorted the way the note sorts them. */
function WiringSection({ kind, title, connections }: {
  kind: BrainEdgeKind;
  title: string;
  connections: BrainConnection[];
}) {
  const [expanded, setExpanded] = useState(false);
  // One chip per partner. The graph can hold several edges to the same node —
  // a bond recorded once per direction ("opposition" / "opposed-by") or per
  // episode batch — and rendering those as separate chips duplicated names
  // and collided React keys. Merge per target: episode counts sum, weight
  // keeps its max, the first label wins.
  const merged = useMemo(() => {
    const out: BrainConnection[] = [];
    const idx = new Map<string, number>();
    for (const c of connections) {
      const i = idx.get(c.node.id);
      if (i == null) {
        idx.set(c.node.id, out.length);
        out.push(c);
        continue;
      }
      const prev = out[i];
      out[i] = {
        node: prev.node,
        edge: {
          ...prev.edge,
          n: (prev.edge.n ?? 0) + (c.edge.n ?? 0),
          w: Math.max(prev.edge.w ?? 0, c.edge.w ?? 0),
          label: prev.edge.label || c.edge.label,
          lift: prev.edge.lift ?? c.edge.lift,
        },
      };
    }
    return out;
  }, [connections]);
  const visible = expanded ? merged : merged.slice(0, CHIP_CAP);
  return (
    <div className="px-4 py-2.5">
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <h4 className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-zinc-500">{title}</h4>
        <span className="shrink-0 text-[10.5px] tabular-nums text-zinc-600">{merged.length}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {visible.map(c => <NodeChip key={`${kind}-${c.node.id}`} node={c.node} meta={chipMeta(c)} />)}
        {!expanded && merged.length > CHIP_CAP && (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="rounded-full border border-dashed border-zinc-700 px-2 py-1 text-[11px] text-zinc-500 transition-colors hover:border-violet-500/50 hover:text-violet-300"
          >
            +{merged.length - CHIP_CAP} more
          </button>
        )}
      </div>
    </div>
  );
}

/** The evidence tail the note prints after a link — shown on the chip title. */
function chipMeta(c: BrainConnection): string {
  const parts: string[] = [];
  if (c.edge.n != null && c.edge.n > 0) parts.push(`×${c.edge.n}`);
  if (c.edge.lift != null) parts.push(`${c.edge.lift}× chance`);
  if (c.edge.label) parts.push(c.edge.label);
  return parts.join(' · ');
}

/** The graph node as a routable target — the shared router's input shape. */
function targetOf(node: BrainNode): BrainTarget {
  return {
    type: node.type,
    slug: node.slug,
    key: node.key,
    show: node.show,
    id: node.id,
    label: node.label,
  };
}

/** A connection chip — clicking navigates to the other side's real page. */
function NodeChip({ node, meta }: { node: BrainNode; meta: string }) {
  return (
    <button
      type="button"
      onClick={() => openBrainTarget(targetOf(node))}
      title={meta || node.label}
      className={cn(
        'max-w-full truncate rounded-full border px-2 py-1 text-[11px] transition-colors',
        node.type === 'character' && 'border-amber-500/25 bg-amber-500/10 text-amber-200 hover:border-amber-400/60',
        node.type === 'trope' && 'border-violet-500/25 bg-violet-500/10 text-violet-200 hover:border-violet-400/60',
        node.type === 'show' && 'border-emerald-500/25 bg-emerald-500/10 text-emerald-200 hover:border-emerald-400/60',
        node.type === 'episode' && 'border-sky-500/25 bg-sky-500/10 text-sky-200 hover:border-sky-400/60',
        node.type === 'va' && 'border-zinc-600/60 bg-zinc-800/60 text-zinc-300 hover:border-zinc-500',
      )}
    >
      {node.label}
    </button>
  );
}

// ---------------------------------------------------------------------------
// the note renderer — headings, lists, quotes, bold, links and [[wiki links]]
// ---------------------------------------------------------------------------

/** Inline markdown: [[wiki links]] → chips, **bold**, [text](url) → anchors. */
function Inline({ text, onWiki }: { text: string; onWiki: (name: string) => void }) {
  const parts: React.ReactNode[] = [];
  const re = /(\[\[[^\]|#]+(?:#[^\]|]*)?(?:\|[^\]]*)?\]\])|(\*\*[^*]+\*\*)|(\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('[[')) {
      const inner = tok.slice(2, -2);
      const bar = inner.indexOf('|');
      const name = (bar >= 0 ? inner.slice(0, bar) : inner).split('#')[0].trim();
      parts.push(
        <button
          key={i++}
          type="button"
          onClick={() => onWiki(name)}
          className="mx-0.5 inline-block max-w-[16rem] truncate rounded border border-violet-500/30 bg-violet-500/10 px-1.5 align-baseline text-[11px] text-violet-200 transition-colors hover:border-violet-400/70"
          title={`Open ${name}`}
        >
          {name}
        </button>
      );
    } else if (tok.startsWith('**')) {
      parts.push(<strong key={i++} className="font-semibold text-zinc-200">{tok.slice(2, -2)}</strong>);
    } else {
      const mm = /\[([^\]]+)\]\(([^)]+)\)/.exec(tok);
      if (mm) {
        parts.push(
          <a key={i++} href={mm[2]} target="_blank" rel="noreferrer" className="text-amber-300/90 underline decoration-amber-500/30 hover:text-amber-200">
            {mm[1]}
          </a>
        );
      }
    }
    last = m.index + tok.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

/** Block-level markdown — the note as a readable document. */
function NoteMarkdown({ markdown, links }: { markdown: string; links: Array<{ name: string; targetId: string | null }> }) {
  // the note API already resolved every [[name]] it could to a graph node —
  // navigate by the structured id through the shared router; an unresolved
  // name stays inert
  const byName = new Map(links.map(l => [l.name, l.targetId]));
  const onWiki = (name: string) => {
    const id = byName.get(name);
    if (!id) return;
    const [type, rest] = id.split(/:(.+)/);
    switch (type) {
      case 'character': openBrainTarget({ type: 'character', slug: rest }); break;
      case 'trope': openBrainTarget({ type: 'trope', key: rest, label: name }); break;
      case 'show': openBrainTarget({ type: 'show', show: rest }); break;
      case 'episode': openBrainTarget({ type: 'episode', id: `episode:${rest}` }); break;
      case 'va': openBrainTarget({ type: 'va', label: name }); break;
    }
  };

  const lines = markdown.replace(/^---\n[\s\S]*?\n---\n/, '').split('\n');
  const out: React.ReactNode[] = [];
  let list: string[] | null = null;
  const flush = (key: string) => {
    if (!list) return;
    out.push(
      <ul key={key} className="ml-1 space-y-1 border-l border-zinc-800 pl-3">
        {list.map((item, j) => (
          <li key={j} className="text-[12px] leading-relaxed text-zinc-300">
            <Inline text={item.replace(/^- /, '')} onWiki={onWiki} />
          </li>
        ))}
      </ul>,
    );
    list = null;
  };
  lines.forEach((raw, idx) => {
    const line = raw.trimEnd();
    if (line.startsWith('- ')) {
      if (!list) list = [];
      list.push(line);
      return;
    }
    flush(`l${idx}`);
    if (!line.trim()) return;
    if (line.startsWith('## ')) {
      out.push(<h5 key={idx} className="mt-3 mb-1 text-[10.5px] font-bold uppercase tracking-[0.14em] text-violet-300/80">{line.slice(3)}</h5>);
    } else if (line.startsWith('# ')) {
      out.push(<h4 key={idx} className="text-sm font-bold text-zinc-100">{line.slice(2)}</h4>);
    } else if (line.startsWith('> ')) {
      out.push(
        <blockquote key={idx} className="border-l-2 border-amber-500/40 pl-2.5 text-[12.5px] italic leading-relaxed text-zinc-300">
          <Inline text={line.slice(2)} onWiki={onWiki} />
        </blockquote>,
      );
    } else {
      out.push(<p key={idx} className="text-[12.5px] leading-relaxed text-zinc-300"><Inline text={line} onWiki={onWiki} /></p>);
    }
  });
  flush('end');
  return <div className="max-h-[26rem] space-y-1.5 overflow-y-auto px-4 py-3">{out}</div>;
}
