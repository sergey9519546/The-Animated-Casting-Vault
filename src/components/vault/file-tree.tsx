'use client';

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, FileText, Folder, Hash, Pin, Plus } from 'lucide-react';
import type { NoteDTO } from '@/lib/vault/core';
import { cn } from '@/lib/utils';

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const min = Math.floor(ms / 60000);
  if (min < 1) return 'now';
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const d = Math.floor(hr / 24);
  if (d < 30) return `${d}d`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return `${mo}mo`;
  return `${Math.floor(mo / 12)}y`;
}

type FileTreeProps = {
  notes: NoteDTO[];
  activeId: string | null;
  filter: string;
  loading: boolean;
  onOpen: (id: string) => void;
  onNew: () => void;
  onTag: (tag: string) => void;
};

export function FileTree({ notes, activeId, filter, loading, onOpen, onNew, onTag }: FileTreeProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of notes) {
      for (const tag of extractTagList(n.content)) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }, [notes]);

  const { pinned, folders } = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const visible = q
      ? notes.filter(
          (n) => n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q),
        )
      : notes;
    const pinned = visible.filter((n) => n.pinned).sort(byUpdated);
    const byFolder = new Map<string, NoteDTO[]>();
    for (const n of visible) {
      if (n.pinned) continue;
      const list = byFolder.get(n.folder) ?? [];
      list.push(n);
      byFolder.set(n.folder, list);
    }
    const folders = Array.from(byFolder.entries())
      .map(([name, list]) => ({ name, notes: list.sort(byUpdated) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { pinned, folders };
  }, [notes, filter]);

  const toggleFolder = (name: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-2 p-3">
        {Array.from({ length: 9 }).map((_, i) => (
          <div key={i} className="h-6 animate-pulse rounded-md bg-zinc-900" />
        ))}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 overflow-y-auto px-2 pb-2 scrollbar-thin">
        {pinned.length > 0 && !filter && (
          <TreeSection
            label="Pinned"
            count={pinned.length}
            icon={<Pin className="h-3.5 w-3.5 text-amber-400/80" />}
          >
            {pinned.map((n) => (
              <TreeNote key={n.id} note={n} active={n.id === activeId} onOpen={onOpen} />
            ))}
          </TreeSection>
        )}

        {folders.map((folder) => (
          <TreeSection
            key={folder.name}
            label={folder.name}
            count={folder.notes.length}
            icon={<Folder className="h-3.5 w-3.5 text-violet-400/80" />}
            collapsed={collapsed.has(folder.name)}
            onToggle={() => toggleFolder(folder.name)}
          >
            {folder.notes.map((n) => (
              <TreeNote key={n.id} note={n} active={n.id === activeId} onOpen={onOpen} />
            ))}
          </TreeSection>
        ))}

        {pinned.length === 0 && folders.length === 0 && (
          <p className="px-3 py-6 text-center text-xs text-zinc-600">
            {filter ? 'Nothing matches the filter.' : 'The vault is empty.'}
          </p>
        )}

        {tags.length > 0 && (
          <div className="mt-4 border-t border-zinc-800/80 px-2 pt-3">
            <div className="mb-2 flex items-center gap-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              <Hash className="h-3 w-3" /> Tags
            </div>
            <div className="flex flex-wrap gap-1.5 px-1">
              {tags.map(({ tag, count }) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => onTag(tag)}
                  className="rounded-full border border-purple-400/15 bg-purple-400/5 px-2 py-0.5 text-[11px] text-purple-300/90 transition-colors hover:border-purple-400/40 hover:bg-purple-400/15"
                >
                  #{tag}
                  <span className="ml-1 text-zinc-600">{count}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="border-t border-zinc-800/80 p-2">
        <button
          type="button"
          onClick={onNew}
          className="flex w-full items-center justify-center gap-1.5 rounded-md bg-violet-500/10 py-1.5 text-xs font-medium text-violet-300 transition-colors hover:bg-violet-500/20"
        >
          <Plus className="h-3.5 w-3.5" /> New note
        </button>
      </div>
    </div>
  );
}

function byUpdated(a: NoteDTO, b: NoteDTO): number {
  return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
}

function extractTagList(content: string): string[] {
  const re = /(?:^|\s)#([A-Za-z][A-Za-z0-9_-]*)/g;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) out.push(m[1]);
  return out;
}

type TreeSectionProps = {
  label: string;
  count: number;
  icon: React.ReactNode;
  collapsed?: boolean;
  onToggle?: () => void;
  children: React.ReactNode;
};

function TreeSection({ label, count, icon, collapsed, onToggle, children }: TreeSectionProps) {
  return (
    <div className="mb-1">
      {onToggle ? (
        <button
          type="button"
          onClick={onToggle}
          className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs font-semibold text-zinc-400 transition-colors hover:bg-zinc-800/60 hover:text-zinc-200"
          aria-expanded={!collapsed}
        >
          {collapsed ? (
            <ChevronRight className="h-3.5 w-3.5 text-zinc-600" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-zinc-600" />
          )}
          {icon}
          <span className="truncate">{label}</span>
          <span className="ml-auto text-[10px] font-normal text-zinc-600">{count}</span>
        </button>
      ) : (
        <div className="flex items-center gap-1.5 px-1.5 py-1 text-xs font-semibold text-zinc-400">
          {icon}
          <span className="truncate">{label}</span>
          <span className="ml-auto text-[10px] font-normal text-zinc-600">{count}</span>
        </div>
      )}
      {!collapsed && <div className="mt-0.5">{children}</div>}
    </div>
  );
}

type TreeNoteProps = {
  note: NoteDTO;
  active: boolean;
  onOpen: (id: string) => void;
};

function TreeNote({ note, active, onOpen }: TreeNoteProps) {
  return (
    <button
      type="button"
      onClick={() => onOpen(note.id)}
      className={cn(
        'group flex w-full items-center gap-1.5 rounded-md px-1.5 py-[5px] text-left text-[13px] transition-colors',
        active ? 'bg-violet-500/15 text-violet-100' : 'text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200',
      )}
    >
      <FileText
        className={cn('h-3.5 w-3.5 shrink-0', active ? 'text-violet-400' : 'text-zinc-600')}
      />
      <span className="truncate">{note.title}</span>
      <span className="ml-auto shrink-0 text-[10px] text-zinc-600 opacity-0 transition-opacity group-hover:opacity-100">
        {timeAgo(note.updatedAt)}
      </span>
    </button>
  );
}
