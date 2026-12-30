'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Brain,
  FileText,
  Network,
  PanelRight,
  Plus,
  Search as SearchIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { ContextPanel } from '@/components/vault/context-panel';
import { EntityPage } from '@/components/vault/entity-page';
import { FileTree } from '@/components/vault/file-tree';
import { GraphCanvas } from '@/components/vault/graph-canvas';
import { NoteEditor } from '@/components/vault/note-editor';
import { SearchView } from '@/components/vault/search-view';
import { Skeleton } from '@/components/ui/skeleton';
import {
  linkSnippet,
  parseLinks,
  type EntityPage as EntityPageData,
  type GraphEdge,
  type GraphEntities,
  type GraphNode,
  type NoteDTO,
  type WikiKind,
} from '@/lib/vault/core';
import { cn } from '@/lib/utils';

type View = 'editor' | 'graph' | 'search';
type Selection = { type: 'note'; id: string } | { type: 'entity'; title: string } | null;

const JSON_HEADERS = { 'Content-Type': 'application/json' };

export function VaultApp() {
  const [notes, setNotes] = useState<NoteDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>('editor');
  const [selection, setSelection] = useState<Selection>(null);
  const [mode, setMode] = useState<'edit' | 'read'>('read');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [sidebarQuery, setSidebarQuery] = useState('');
  const [searchSeed, setSearchSeed] = useState('');
  const [entityPage, setEntityPage] = useState<EntityPageData | null>(null);
  const [entityLoading, setEntityLoading] = useState(false);
  const [entityGraph, setEntityGraph] = useState<GraphEntities | null>(null);

  // ------------------------------------------------------------ load

  const loadNotes = useCallback(async (): Promise<NoteDTO[]> => {
    const res = await fetch('/api/vault/notes', { cache: 'no-store' });
    if (!res.ok) {
      toast.error('Could not load the vault.');
      return [];
    }
    const data = (await res.json()) as { notes: NoteDTO[] };
    setNotes(data.notes);
    return data.notes;
  }, []);

  useEffect(() => {
    void loadNotes().finally(() => setLoading(false));
  }, [loadNotes]);

  useEffect(() => {
    if (window.innerWidth >= 768) setSidebarOpen(true);
    if (window.innerWidth >= 1280) setContextOpen(true);
  }, []);

  // ------------------------------------------------------------ derived

  const titleToKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const n of notes) map.set(n.title.toLowerCase(), `note:${n.id}`);
    return map;
  }, [notes]);

  const noteTitleSet = useMemo(() => new Set(notes.map((n) => n.title.toLowerCase())), [notes]);

  const resolveTarget = useCallback(
    (title: string): WikiKind | null => {
      if (noteTitleSet.has(title.toLowerCase())) return 'note';
      return entityGraph?.resolved?.[title]?.kind ?? null;
    },
    [noteTitleSet, entityGraph],
  );

  const activeNote = useMemo(() => {
    if (selection?.type !== 'note') return null;
    return notes.find((n) => n.id === selection.id) ?? null;
  }, [selection, notes]);

  const totalLinks = useMemo(
    () => notes.reduce((sum, n) => sum + parseLinks(n.content).length, 0),
    [notes],
  );

  const activeBacklinks = useMemo(() => {
    const title =
      activeNote?.title ??
      (entityPage && entityPage.kind !== 'note' && entityPage.kind !== 'ghost'
        ? entityPage.kind === 'character'
          ? entityPage.name
          : entityPage.title
        : selection?.type === 'entity'
          ? selection.title
          : null);
    if (!title) return [] as { id: string; title: string; snippet: string }[];
    const out: { id: string; title: string; snippet: string }[] = [];
    for (const n of notes) {
      if (n.title.toLowerCase() === title.toLowerCase()) continue;
      const snippet = linkSnippet(n.content, title);
      if (snippet) out.push({ id: n.id, title: n.title, snippet });
    }
    return out.slice(0, 20);
  }, [activeNote, entityPage, selection, notes]);

  const folders = useMemo(
    () => Array.from(new Set(notes.map((n) => n.folder))).sort((a, b) => a.localeCompare(b)),
    [notes],
  );

  // ------------------------------------------------------------ entity graph

  const notesRef = useRef(notes);
  notesRef.current = notes;

  useEffect(() => {
    const timer = setTimeout(async () => {
      const targets = new Set<string>();
      const t2k = new Map(notesRef.current.map((n) => [n.title.toLowerCase(), `note:${n.id}`]));
      for (const n of notesRef.current) {
        for (const t of parseLinks(n.content)) {
          if (!t2k.has(t.toLowerCase())) targets.add(t);
        }
      }
      const list = Array.from(targets).slice(0, 80);
      if (list.length === 0) {
        setEntityGraph(null);
        return;
      }
      try {
        const res = await fetch('/api/vault/graph', {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({ titles: list }),
        });
        if (res.ok) {
          const data = (await res.json()) as { graph: GraphEntities };
          setEntityGraph(data.graph);
        }
      } catch {
        // graph enrichment is best-effort
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [notes]);

  const graph = useMemo(() => {
    const nodes: GraphNode[] = notes.map((n) => ({
      key: `note:${n.id}`,
      title: n.title,
      kind: 'note' as const,
    }));
    const seenKeys = new Set(nodes.map((n) => n.key));
    const edges: GraphEdge[] = [];
    const seenEdges = new Set<string>();
    const pushEdge = (a: string, b: string) => {
      if (a === b) return;
      const id = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (seenEdges.has(id)) return;
      seenEdges.add(id);
      edges.push({ source: a, target: b });
    };

    for (const n of notes) {
      const src = `note:${n.id}`;
      for (const target of parseLinks(n.content)) {
        const noteKey = titleToKey.get(target.toLowerCase());
        if (noteKey) {
          pushEdge(src, noteKey);
          continue;
        }
        const resolved = entityGraph?.resolved?.[target];
        if (resolved?.key) {
          pushEdge(src, resolved.key);
        } else {
          const ghostKey = `ghost:${target}`;
          if (!seenKeys.has(ghostKey)) {
            nodes.push({ key: ghostKey, title: target, kind: 'ghost' });
            seenKeys.add(ghostKey);
          }
          pushEdge(src, ghostKey);
        }
      }
    }

    if (entityGraph) {
      for (const en of entityGraph.nodes) {
        if (!seenKeys.has(en.key)) {
          nodes.push(en);
          seenKeys.add(en.key);
        }
      }
      for (const ee of entityGraph.edges) pushEdge(ee.source, ee.target);
    }

    return { nodes, edges };
  }, [notes, titleToKey, entityGraph]);

  const activeKey = activeNote ? `note:${activeNote.id}` : null;

  // ------------------------------------------------------------ actions

  const openNote = useCallback(
    (id: string) => {
      const note = notes.find((n) => n.id === id);
      setSelection({ type: 'note', id });
      setView('editor');
      setMode(note && note.content.trim() === '' ? 'edit' : 'read');
    },
    [notes],
  );

  const openWiki = useCallback(
    (title: string) => {
      const noteKey = titleToKey.get(title.toLowerCase());
      if (noteKey) {
        openNote(noteKey.slice('note:'.length));
        return;
      }
      setSelection({ type: 'entity', title });
      setEntityPage(null);
      setView('editor');
      setMode('read');
    },
    [titleToKey, openNote],
  );

  // Resolve entity selections into pages (server call)
  useEffect(() => {
    if (!selection || selection.type !== 'entity') return;
    let cancelled = false;
    setEntityLoading(true);
    (async () => {
      try {
        const res = await fetch(`/api/vault/resolve?title=${encodeURIComponent(selection.title)}`);
        if (cancelled) return;
        if (res.ok) {
          const data = (await res.json()) as { page: EntityPageData };
          if (data.page.kind === 'note') {
            setSelection({ type: 'note', id: data.page.id });
          } else {
            setEntityPage(data.page);
          }
        } else {
          setEntityPage({ kind: 'ghost', title: selection.title });
        }
      } catch {
        if (!cancelled) setEntityPage({ kind: 'ghost', title: selection.title });
      } finally {
        if (!cancelled) setEntityLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selection]);

  const createNote = useCallback(
    async (title?: string, folder?: string) => {
      const activeFolder =
        folder ??
        (selection?.type === 'note' ? notes.find((n) => n.id === selection.id)?.folder : undefined) ??
        'Inbox';
      try {
        const res = await fetch('/api/vault/notes', {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({ title: title ?? 'Untitled', folder: activeFolder }),
        });
        if (!res.ok) {
          toast.error('Could not create the note.');
          return;
        }
        const data = (await res.json()) as { note: NoteDTO };
        await loadNotes();
        setSelection({ type: 'note', id: data.note.id });
        setView('editor');
        setMode('edit');
        if (title) toast.success(`Created “${data.note.title}”`);
      } catch {
        toast.error('Could not create the note.');
      }
    },
    [selection, notes, loadNotes],
  );

  const saveNote = useCallback(async (id: string, content: string) => {
    const res = await fetch(`/api/vault/notes/${id}`, {
      method: 'PATCH',
      headers: JSON_HEADERS,
      body: JSON.stringify({ content }),
    });
    if (!res.ok) throw new Error('save failed');
    const data = (await res.json()) as { note: NoteDTO };
    setNotes((prev) => prev.map((n) => (n.id === id ? data.note : n)));
  }, []);

  const renameNote = useCallback(
    async (id: string, title: string): Promise<boolean> => {
      const res = await fetch(`/api/vault/notes/${id}`, {
        method: 'PATCH',
        headers: JSON_HEADERS,
        body: JSON.stringify({ title }),
      });
      if (res.status === 409) {
        toast.error('A page with this title already exists.');
        return false;
      }
      if (!res.ok) {
        toast.error('Rename failed.');
        return false;
      }
      await loadNotes();
      toast.success('Renamed — links across the vault were updated.');
      return true;
    },
    [loadNotes],
  );

  const patchAndReload = useCallback(
    async (id: string, body: Record<string, unknown>, okMessage?: string) => {
      const res = await fetch(`/api/vault/notes/${id}`, {
        method: 'PATCH',
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        toast.error('Update failed.');
        return;
      }
      await loadNotes();
      if (okMessage) toast.success(okMessage);
    },
    [loadNotes],
  );

  const deleteNote = useCallback(
    async (id: string) => {
      const res = await fetch(`/api/vault/notes/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        toast.error('Delete failed.');
        return;
      }
      setSelection(null);
      await loadNotes();
      toast.success('Note deleted.');
    },
    [loadNotes],
  );

  const openTag = useCallback((tag: string) => {
    setSearchSeed(`#${tag}`);
    setView('search');
  }, []);

  const openGraphNode = useCallback(
    (node: GraphNode) => {
      if (node.kind === 'note') openNote(node.key.slice('note:'.length));
      else if (node.kind === 'ghost') void createNote(node.title);
      else openWiki(node.title);
    },
    [openNote, openWiki, createNote],
  );

  // ------------------------------------------------------------ shortcuts

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'k') {
        e.preventDefault();
        setSearchSeed('');
        setView('search');
      } else if (k === 'g') {
        e.preventDefault();
        setView('graph');
      } else if (k === 'e') {
        e.preventDefault();
        setMode((m) => (m === 'edit' ? 'read' : 'edit'));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ------------------------------------------------------------ context panel data

  const currentContext = useMemo(() => {
    if (selection?.type === 'note' && activeNote) {
      return { title: activeNote.title, kind: 'note' as WikiKind, content: activeNote.content, entityOutgoing: [] as string[] };
    }
    if (selection?.type === 'entity' && entityPage) {
      const outgoing: string[] =
        entityPage.kind === 'character'
          ? [...entityPage.tropes, ...entityPage.relationships.map((r) => r.name), ...entityPage.episodes.map((ep) => ep.label)]
          : entityPage.kind === 'trope'
            ? entityPage.characters
            : entityPage.kind === 'episode'
              ? [
                  ...entityPage.characters,
                  ...entityPage.tropes,
                  // the one-pager wires the show, the leads and the kindred stories
                  ...(entityPage.onePager?.logline.comparables.map((c) => c.ref.label) ?? []),
                  entityPage.onePager?.container,
                  entityPage.onePager?.characters.ally?.ref.label,
                ].filter(Boolean)
              : entityPage.kind === 'film'
                ? [
                    ...(entityPage.onePager?.premise.expectedScenes.map((r) => r.label) ?? []),
                    ...(entityPage.onePager?.logline.comparables.map((c) => c.ref.label) ?? []),
                    ...entityPage.cast,
                  ]
                : [];
      const title = entityPage.kind === 'character' ? entityPage.name : entityPage.kind === 'ghost' ? entityPage.title : entityPage.title;
      return { title, kind: entityPage.kind === 'ghost' ? ('ghost' as WikiKind) : (entityPage.kind as WikiKind), content: null, entityOutgoing: outgoing };
    }
    return null;
  }, [selection, activeNote, entityPage]);

  // ------------------------------------------------------------ render

  const ribbonButtons = [
    { icon: <FileText className="h-[18px] w-[18px]" />, label: 'Files (Ctrl+K search)', onClick: () => setSidebarOpen((s) => !s), active: sidebarOpen },
    { icon: <SearchIcon className="h-[18px] w-[18px]" />, label: 'Search (Ctrl+K)', onClick: () => { setSearchSeed(''); setView('search'); }, active: view === 'search' },
    { icon: <Network className="h-[18px] w-[18px]" />, label: 'Graph (Ctrl+G)', onClick: () => setView('graph'), active: view === 'graph' },
    { icon: <Plus className="h-[18px] w-[18px]" />, label: 'New note', onClick: () => void createNote(), active: false },
    { icon: <PanelRight className="h-[18px] w-[18px]" />, label: 'Context panel', onClick: () => setContextOpen((s) => !s), active: contextOpen },
  ];

  return (
    <div className="flex h-screen overflow-hidden bg-zinc-950 text-zinc-200 antialiased">
      {/* ribbon */}
      <nav className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-zinc-800/80 bg-zinc-950 py-3" aria-label="Vault navigation">
        <div className="mb-3 flex h-8 w-8 items-center justify-center rounded-lg bg-violet-500/15 text-violet-300" title="The Brain">
          <Brain className="h-4.5 w-4.5" />
        </div>
        {ribbonButtons.map((b) => (
          <button
            key={b.label}
            type="button"
            title={b.label}
            aria-label={b.label}
            onClick={b.onClick}
            className={cn(
              'flex h-9 w-9 items-center justify-center rounded-lg transition-colors',
              b.active ? 'bg-violet-500/15 text-violet-300' : 'text-zinc-500 hover:bg-zinc-800/80 hover:text-zinc-300',
            )}
          >
            {b.icon}
          </button>
        ))}
      </nav>

      {/* sidebar */}
      <div
        className={cn(
          'flex min-h-0 shrink-0 flex-col overflow-hidden border-r border-zinc-800/80 bg-zinc-950 transition-[width] duration-200',
          sidebarOpen ? 'w-64' : 'w-0',
        )}
      >
        <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-zinc-800/80 px-4">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-violet-500/15">
            <Brain className="h-4 w-4 text-violet-300" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-[13px] font-semibold text-zinc-100">The Brain</p>
            <p className="truncate text-[10px] text-zinc-500">
              {notes.length} notes · {totalLinks} links
            </p>
          </div>
        </div>
        <div className="shrink-0 px-3 py-2">
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-600" />
            <input
              value={sidebarQuery}
              onChange={(e) => setSidebarQuery(e.target.value)}
              placeholder="Filter notes…"
              className="h-7 w-full rounded-md border border-zinc-800 bg-zinc-900 pl-8 pr-2 text-xs text-zinc-300 outline-none transition-colors placeholder:text-zinc-600 focus:border-violet-500/50"
              aria-label="Filter notes"
            />
          </div>
        </div>
        <FileTree
          notes={notes}
          activeId={selection?.type === 'note' ? selection.id : null}
          filter={sidebarQuery}
          loading={loading}
          onOpen={openNote}
          onNew={() => void createNote()}
          onTag={openTag}
        />
      </div>

      {/* main */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-zinc-950">
        {view === 'graph' ? (
          <GraphCanvas nodes={graph.nodes} edges={graph.edges} activeKey={activeKey} onOpenNode={openGraphNode} />
        ) : view === 'search' ? (
          <SearchView
            key={searchSeed}
            initialQuery={searchSeed}
            notes={notes}
            onOpenNote={openNote}
            onOpenWiki={openWiki}
            autoFocus
          />
        ) : loading ? (
          <div className="mx-auto w-full max-w-2xl space-y-3 px-8 py-10">
            <Skeleton className="h-8 w-2/3 bg-zinc-900" />
            <Skeleton className="h-4 w-full bg-zinc-900" />
            <Skeleton className="h-4 w-5/6 bg-zinc-900" />
            <Skeleton className="h-4 w-3/4 bg-zinc-900" />
          </div>
        ) : selection === null ? (
          <Welcome onNew={() => void createNote()} onSearch={() => { setSearchSeed(''); setView('search'); }} onGraph={() => setView('graph')} />
        ) : selection.type === 'note' && activeNote ? (
          <NoteEditor
            note={activeNote}
            notes={notes}
            folders={folders}
            mode={mode}
            onModeChange={setMode}
            onSave={saveNote}
            onRename={renameNote}
            onPin={(id, pinned) => void patchAndReload(id, { pinned }, pinned ? 'Pinned.' : 'Unpinned.')}
            onDelete={(id) => void deleteNote(id)}
            onMove={(id, folder) => void patchAndReload(id, { folder }, `Moved to ${folder}.`)}
            onOpenWiki={openWiki}
            onOpenTag={openTag}
            resolveTarget={resolveTarget}
            backlinkCount={activeBacklinks.length}
          />
        ) : entityLoading || !entityPage ? (
          <div className="mx-auto w-full max-w-2xl space-y-3 px-8 py-10">
            <Skeleton className="h-6 w-40 bg-zinc-900" />
            <Skeleton className="h-8 w-2/3 bg-zinc-900" />
            <Skeleton className="h-4 w-full bg-zinc-900" />
            <Skeleton className="h-4 w-4/5 bg-zinc-900" />
          </div>
        ) : (
          <EntityPage
            page={entityPage}
            mentions={activeBacklinks}
            onOpenWiki={openWiki}
            onGhostCreate={(title) => void createNote(title)}
            onOpenNote={openNote}
          />
        )}
      </main>

      {/* context panel */}
      {contextOpen && currentContext && (
        <ContextPanel
          title={currentContext.title}
          kind={currentContext.kind}
          content={currentContext.content}
          entityOutgoing={currentContext.entityOutgoing}
          notes={notes}
          resolved={entityGraph?.resolved ?? null}
          noteTitleSet={noteTitleSet}
          onOpenWiki={openWiki}
          onOpenNote={openNote}
          onTag={openTag}
        />
      )}
    </div>
  );
}

function Welcome({
  onNew,
  onSearch,
  onGraph,
}: {
  onNew: () => void;
  onSearch: () => void;
  onGraph: () => void;
}) {
  return (
    <div className="flex h-full items-center justify-center px-6">
      <div className="flex max-w-md flex-col items-center text-center">
        <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-violet-500/12">
          <Brain className="h-7 w-7 text-violet-400" />
        </span>
        <h1 className="mt-4 text-xl font-semibold text-zinc-100">Your second brain</h1>
        <p className="mt-2 text-sm leading-6 text-zinc-500">
          Every note, character, trope and episode is a page — connect them with{' '}
          <code className="rounded bg-zinc-800/80 px-1 py-0.5 text-xs text-violet-300">[[wiki links]]</code>{' '}
          and watch the graph wire itself together.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            type="button"
            onClick={onNew}
            className="rounded-lg bg-violet-500/15 px-4 py-2 text-sm font-medium text-violet-300 transition-colors hover:bg-violet-500/25"
          >
            New note
          </button>
          <button
            type="button"
            onClick={onSearch}
            className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-4 py-2 text-sm text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800"
          >
            Search the archive
          </button>
          <button
            type="button"
            onClick={onGraph}
            className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-4 py-2 text-sm text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800"
          >
            Open the graph
          </button>
        </div>
        <p className="mt-6 text-[11px] text-zinc-600">
          Ctrl+K search · Ctrl+G graph · Ctrl+E edit / read
        </p>
      </div>
    </div>
  );
}
