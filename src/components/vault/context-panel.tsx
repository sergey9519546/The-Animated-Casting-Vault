'use client';

import { useMemo } from 'react';
import { ArrowUpRight, Clapperboard, FilePlus2, Hash, Lightbulb, Link2, Tv, User } from 'lucide-react';
import {
  findWikiLinks,
  linkSnippet,
  parseLinks,
  parseTags,
  type NoteDTO,
  type WikiKind,
} from '@/lib/vault/core';
import { cn } from '@/lib/utils';

type ResolvedTarget = { key: string; kind: WikiKind } | null;

type ContextPanelProps = {
  /** Current page title (note title or entity name). */
  title: string;
  kind: WikiKind;
  /** For notes: raw content. For entities: null (links come from relations). */
  content: string | null;
  /** Entity-provided outgoing link titles (already resolved server-side). */
  entityOutgoing: string[];
  notes: NoteDTO[];
  resolved: Record<string, ResolvedTarget> | null;
  noteTitleSet: Set<string>;
  onOpenWiki: (title: string) => void;
  onOpenNote: (id: string) => void;
  onTag: (tag: string) => void;
};

const KIND_ICON: Record<WikiKind, React.ReactNode> = {
  note: <Link2 className="h-3 w-3 text-violet-400" />,
  character: <User className="h-3 w-3 text-amber-400" />,
  trope: <Lightbulb className="h-3 w-3 text-emerald-400" />,
  episode: <Tv className="h-3 w-3 text-rose-400" />,
  film: <Clapperboard className="h-3 w-3 text-violet-400" />,
  ghost: <FilePlus2 className="h-3 w-3 text-zinc-500" />,
};

export function ContextPanel({
  title,
  kind,
  content,
  entityOutgoing,
  notes,
  resolved,
  noteTitleSet,
  onOpenWiki,
  onOpenNote,
  onTag,
}: ContextPanelProps) {
  const outgoing = useMemo(() => {
    if (content !== null) return parseLinks(content);
    return entityOutgoing;
  }, [content, entityOutgoing]);

  const outgoingResolved = useMemo(() => {
    const seen = new Set<string>();
    const list: { title: string; kind: WikiKind; isNote: boolean }[] = [];
    for (const t of outgoing) {
      const lower = t.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      if (noteTitleSet.has(lower)) {
        list.push({ title: t, kind: 'note', isNote: true });
      } else if (resolved?.[t]?.kind) {
        list.push({ title: t, kind: resolved[t]?.kind as WikiKind, isNote: false });
      } else {
        list.push({ title: t, kind: 'ghost', isNote: false });
      }
    }
    return list;
  }, [outgoing, noteTitleSet, resolved]);

  const backlinks = useMemo(() => {
    const out: { id: string; title: string; snippet: string }[] = [];
    for (const n of notes) {
      if (n.title.toLowerCase() === title.toLowerCase()) continue;
      if (findWikiLinks(n.content, title).length > 0) {
        out.push({ id: n.id, title: n.title, snippet: linkSnippet(n.content, title) });
      }
    }
    return out.sort((a, b) => a.title.localeCompare(b.title)).slice(0, 20);
  }, [notes, title]);

  const tags = useMemo(() => (content !== null ? parseTags(content) : []), [content]);

  return (
    <aside className="flex w-72 shrink-0 flex-col border-l border-zinc-800/80 bg-zinc-950/40" aria-label="Page context">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-zinc-800/80 px-4">
        <Link2 className="h-4 w-4 text-zinc-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Context</span>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3 scrollbar-thin">
        <div>
          <h3 className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
            Current page
          </h3>
          <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/50 px-2.5 py-2">
            {KIND_ICON[kind]}
            <span className="truncate text-[13px] font-medium text-zinc-200">{title}</span>
          </div>
        </div>

        <div>
          <h3 className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
            Links out ({outgoingResolved.length})
          </h3>
          {outgoingResolved.length === 0 ? (
            <p className="px-1 text-xs text-zinc-600">No outgoing links.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {outgoingResolved.map((t) => (
                <button
                  key={t.title}
                  type="button"
                  onClick={() => onOpenWiki(t.title)}
                  className={cn(
                    'flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors',
                    t.kind === 'note' && 'border-violet-500/25 bg-violet-500/10 text-violet-300 hover:border-violet-400/60',
                    t.kind === 'character' && 'border-amber-500/25 bg-amber-500/10 text-amber-300 hover:border-amber-400/60',
                    t.kind === 'trope' && 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300 hover:border-emerald-400/60',
                    t.kind === 'episode' && 'border-rose-500/25 bg-rose-500/10 text-rose-300 hover:border-rose-400/60',
                    t.kind === 'ghost' && 'border-dashed border-zinc-600 text-zinc-500 hover:border-zinc-400 hover:text-zinc-300',
                  )}
                >
                  <span className="truncate">{t.title}</span>
                  {t.kind === 'ghost' && <FilePlus2 className="h-2.5 w-2.5 shrink-0" />}
                </button>
              ))}
            </div>
          )}
        </div>

        <div>
          <h3 className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
            Backlinks ({backlinks.length})
          </h3>
          {backlinks.length === 0 ? (
            <p className="px-1 text-xs text-zinc-600">Nothing links here yet.</p>
          ) : (
            <ul className="space-y-1.5">
              {backlinks.map((b) => (
                <li key={b.id}>
                  <button
                    type="button"
                    onClick={() => onOpenNote(b.id)}
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-900/50 px-2.5 py-1.5 text-left transition-colors hover:border-violet-500/40 hover:bg-violet-500/5"
                  >
                    <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-violet-300">
                      <ArrowUpRight className="h-3 w-3 shrink-0" />
                      <span className="truncate">{b.title}</span>
                    </span>
                    {b.snippet && (
                      <p className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-zinc-500">{b.snippet}</p>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {tags.length > 0 && (
          <div>
            <h3 className="mb-1.5 flex items-center gap-1 px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              <Hash className="h-3 w-3" /> Tags ({tags.length})
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {tags.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => onTag(t)}
                  className="rounded-full border border-purple-400/15 bg-purple-400/5 px-2 py-0.5 text-[11px] text-purple-300/90 transition-colors hover:bg-purple-400/15"
                >
                  #{t}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
