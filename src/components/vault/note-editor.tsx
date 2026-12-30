'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Lightbulb, Loader2, PenLine, Pin, PinOff, Trash2, Tv, User, Wand2, X } from 'lucide-react';
import { toast } from 'sonner';
import { MarkdownView } from '@/components/vault/markdown-view';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { type NoteDTO, parseLinks, wordCount, type Suggestions, type WikiKind } from '@/lib/vault/core';
import { cn } from '@/lib/utils';

type SaveState = 'saved' | 'unsaved' | 'saving';

type NoteEditorProps = {
  note: NoteDTO;
  notes: NoteDTO[];
  folders: string[];
  mode: 'edit' | 'read';
  onModeChange: (mode: 'edit' | 'read') => void;
  onSave: (id: string, content: string) => Promise<void>;
  onRename: (id: string, title: string) => Promise<boolean>;
  onPin: (id: string, pinned: boolean) => void;
  onDelete: (id: string) => void;
  onMove: (id: string, folder: string) => void;
  onOpenWiki: (title: string) => void;
  onOpenTag: (tag: string) => void;
  resolveTarget: (title: string) => WikiKind | null;
  backlinkCount: number;
};

type ACItem = { kind: 'note' | 'character' | 'trope' | 'episode'; label: string; meta: string };
type ACState = { open: boolean; start: number; fragment: string; items: ACItem[]; index: number };

const IDLE_AC: ACState = { open: false, start: 0, fragment: '', items: [], index: 0 };

function detectAutocomplete(text: string, caret: number): { start: number; fragment: string } | null {
  const before = text.slice(0, caret);
  const open = before.lastIndexOf('[[');
  if (open === -1) return null;
  const fragment = before.slice(open + 2);
  if (fragment.includes('\n') || fragment.includes(']]') || fragment.includes('[') || fragment.length > 40) {
    return null;
  }
  return { start: open, fragment };
}

export function NoteEditor(props: NoteEditorProps) {
  const { note, notes, folders, mode, onModeChange, onSave, onRename, onPin, onDelete, onMove, onOpenWiki, onOpenTag, resolveTarget, backlinkCount } = props;

  const [content, setContent] = useState(note.content);
  const [titleDraft, setTitleDraft] = useState(note.title);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [newFolderMode, setNewFolderMode] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [ac, setAc] = useState<ACState>(IDLE_AC);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const acTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingCaret = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const contentRef = useRef(note.content);

  contentRef.current = content;

  // Reset local state when switching notes, flushing any pending save first.
  const noteIdRef = useRef(note.id);
  useEffect(() => {
    if (noteIdRef.current === note.id) return;
    const prevId = noteIdRef.current;
    noteIdRef.current = note.id;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    if (dirtyRef.current) {
      void onSave(prevId, contentRef.current).catch(() => undefined);
    }
    dirtyRef.current = false;
    setContent(note.content);
    setTitleDraft(note.title);
    setSaveState('saved');
    setConfirmDelete(false);
    setAc(IDLE_AC);
  }, [note.id, note.content, note.title, onSave]);

  const scheduleSave = useCallback(
    (next: string) => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      setSaveState('unsaved');
      dirtyRef.current = true;
      saveTimer.current = setTimeout(async () => {
        setSaveState('saving');
        try {
          await onSave(note.id, next);
          dirtyRef.current = false;
          setSaveState('saved');
        } catch {
          setSaveState('unsaved');
          toast.error('Could not save the note.');
        }
      }, 900);
    },
    [note.id, onSave],
  );

  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      if (acTimer.current) clearTimeout(acTimer.current);
    },
    [],
  );

  const links = useMemo(() => parseLinks(content), [content]);
  const stats = useMemo(
    () => ({ words: wordCount(content), chars: content.length, links: links.length }),
    [content, links.length],
  );

  // ------------------------------------------------------- autocomplete

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const next = e.target.value;
      const caret = e.target.selectionStart ?? next.length;
      setContent(next);
      scheduleSave(next);

      const hit = detectAutocomplete(next, caret);
      if (!hit) {
        setAc(IDLE_AC);
        return;
      }
      setAc((prev) => ({ ...prev, open: true, start: hit.start, fragment: hit.fragment, index: 0 }));

      if (acTimer.current) clearTimeout(acTimer.current);
      acTimer.current = setTimeout(async () => {
        try {
          const res = await fetch(`/api/vault/suggest?q=${encodeURIComponent(hit.fragment)}`);
          if (!res.ok) return;
          const data = (await res.json()) as { suggestions: Suggestions };
          const q = hit.fragment.toLowerCase();
          const localNotes = notes
            .filter((n) => n.title.toLowerCase().includes(q))
            .slice(0, 5)
            .map<ACItem>((n) => ({ kind: 'note', label: n.title, meta: n.folder }));
          const seen = new Set(localNotes.map((i) => i.label.toLowerCase()));
          const items: ACItem[] = [...localNotes];
          for (const c of data.suggestions.characters) {
            if (items.length >= 9) break;
            if (!seen.has(c.name.toLowerCase())) {
              items.push({ kind: 'character', label: c.name, meta: c.franchise });
              seen.add(c.name.toLowerCase());
            }
          }
          for (const t of data.suggestions.tropes) {
            if (items.length >= 9) break;
            if (!seen.has(t.title.toLowerCase())) {
              items.push({ kind: 'trope', label: t.title, meta: t.category ?? 'trope' });
              seen.add(t.title.toLowerCase());
            }
          }
          for (const ep of data.suggestions.episodes) {
            if (items.length >= 9) break;
            if (!seen.has(ep.title.toLowerCase())) {
              items.push({ kind: 'episode', label: ep.title, meta: ep.show });
              seen.add(ep.title.toLowerCase());
            }
          }
          setAc((prev) => (prev.open ? { ...prev, items, index: 0 } : prev));
        } catch {
          // suggestions are best-effort
        }
      }, 160);
    },
    [notes, scheduleSave],
  );

  const insertAutocomplete = useCallback(
    (item: ACItem) => {
      const el = textareaRef.current;
      const caret = el?.selectionStart ?? content.length;
      const before = content.slice(0, ac.start);
      const after = content.slice(caret);
      const next = `${before}[[${item.label}]]${after}`;
      pendingCaret.current = before.length + item.label.length + 4;
      setContent(next);
      setAc(IDLE_AC);
      scheduleSave(next);
    },
    [ac.start, content, scheduleSave],
  );

  useEffect(() => {
    if (pendingCaret.current !== null && textareaRef.current) {
      const pos = pendingCaret.current;
      pendingCaret.current = null;
      textareaRef.current.focus();
      textareaRef.current.setSelectionRange(pos, pos);
    }
  }, [content]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (!ac.open || ac.items.length === 0) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setAc((p) => ({ ...p, index: (p.index + 1) % p.items.length }));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setAc((p) => ({ ...p, index: (p.index - 1 + p.items.length) % p.items.length }));
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        insertAutocomplete(ac.items[ac.index]);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setAc((p) => ({ ...p, open: false }));
      }
    },
    [ac.open, ac.index, ac.items, insertAutocomplete],
  );

  // ------------------------------------------------------- actions

  const commitTitle = useCallback(async () => {
    const t = titleDraft.trim();
    if (!t) {
      setTitleDraft(note.title);
      return;
    }
    if (t === note.title) return;
    const ok = await onRename(note.id, t);
    if (!ok) setTitleDraft(note.title);
  }, [titleDraft, note.title, note.id, onRename]);

  const commitNewFolder = useCallback(() => {
    const name = newFolderName.trim();
    if (name) onMove(note.id, name);
    setNewFolderName('');
    setNewFolderMode(false);
  }, [newFolderName, note.id, onMove]);

  // ------------------------------------------------------- story one-pager forge
  const [forging, setForging] = useState(false);

  const forgeOnePager = useCallback(async () => {
    if (forging) return;
    const links = parseLinks(content);
    if (links.length === 0 && content.trim().length < 10) {
      toast.error('Cast the story first: link characters with [[ ]], or write a first-line idea.');
      return;
    }
    setForging(true);
    try {
      const res = await fetch('/api/one-pager', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ note: content }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.markdown) {
        toast.error(typeof data?.error === 'string' ? data.error : 'The forge could not build a one-pager from this note.');
        return;
      }
      const sep = content.trim().length ? '\n\n---\n\n' : '';
      const next = `${content}${sep}${data.markdown}\n`;
      setContent(next);
      scheduleSave(next);
      onModeChange('read');
      if (data.source === 'llm') {
        toast.success(`Story one-pager forged${Array.isArray(data.cast) && data.cast.length ? ` for ${data.cast.slice(0, 3).join(', ')}${data.cast.length > 3 ? ` +${data.cast.length - 3}` : ''}` : ''}.`);
      } else {
        toast.message('Forge ran locally (LLM unavailable) — the cast\u2019s dramatic bibles filled the one-pager.');
      }
    } catch {
      toast.error('The forge could not be reached.');
    } finally {
      setForging(false);
    }
  }, [forging, content, scheduleSave, onModeChange]);

  const acKindIcon: Record<ACItem['kind'], React.ReactNode> = {
    note: <PenLine className="h-3.5 w-3.5 text-violet-400" />,
    character: <User className="h-3.5 w-3.5 text-amber-400" />,
    trope: <Lightbulb className="h-3.5 w-3.5 text-emerald-400" />,
    episode: <Tv className="h-3.5 w-3.5 text-rose-400" />,
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* top bar */}
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-zinc-800/80 bg-zinc-950/60 px-3">
        {newFolderMode ? (
          <>
            <Input
              autoFocus
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitNewFolder();
                if (e.key === 'Escape') setNewFolderMode(false);
              }}
              placeholder="Folder name…"
              className="h-6 w-32 border-zinc-700 bg-zinc-900 text-xs"
            />
            <button
              type="button"
              onClick={commitNewFolder}
              className="rounded px-2 py-0.5 text-xs text-violet-300 hover:bg-violet-500/15"
            >
              Add
            </button>
            <button
              type="button"
              onClick={() => setNewFolderMode(false)}
              className="rounded p-1 text-zinc-500 hover:bg-zinc-800"
              aria-label="Cancel new folder"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        ) : (
          <Select value={note.folder} onValueChange={(v) => (v === '__new' ? setNewFolderMode(true) : onMove(note.id, v))}>
            <SelectTrigger
              size="sm"
              className="h-6 w-[130px] shrink-0 gap-1 border-zinc-800 bg-zinc-900 text-xs text-zinc-400"
              aria-label="Folder"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-zinc-800 bg-zinc-900 text-zinc-200">
              {folders.map((f) => (
                <SelectItem key={f} value={f} className="text-xs">
                  {f}
                </SelectItem>
              ))}
              <SelectItem value="__new" className="text-xs text-violet-300">
                + New folder…
              </SelectItem>
            </SelectContent>
          </Select>
        )}

        <input
          value={titleDraft}
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
          placeholder="Untitled"
          className="min-w-0 flex-1 truncate bg-transparent text-sm font-semibold text-zinc-100 outline-none placeholder:text-zinc-600"
          aria-label="Note title"
        />

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={forgeOnePager}
            disabled={forging}
            className={cn(
              'mr-1 flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors',
              forging
                ? 'cursor-wait bg-violet-500/10 text-violet-300'
                : 'text-violet-300 hover:bg-violet-500/15',
            )}
            title="Forge story one-pager — the cast's [[links]] and first line become the input"
          >
            {forging ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{forging ? 'Forging…' : 'Forge'}</span>
          </button>
          <button
            type="button"
            onClick={() => onPin(note.id, !note.pinned)}
            className="rounded-md p-1.5 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-amber-300"
            title={note.pinned ? 'Unpin' : 'Pin'}
          >
            {note.pinned ? <Pin className="h-4 w-4 text-amber-400" /> : <PinOff className="h-4 w-4" />}
          </button>
          <div className="mx-1 flex overflow-hidden rounded-md border border-zinc-800">
            <button
              type="button"
              onClick={() => onModeChange('read')}
              className={cn(
                'flex items-center gap-1 px-2 py-1 text-xs transition-colors',
                mode === 'read' ? 'bg-violet-500/20 text-violet-200' : 'text-zinc-500 hover:text-zinc-300',
              )}
              aria-label="Reading view"
            >
              <BookOpen className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onModeChange('edit')}
              className={cn(
                'flex items-center gap-1 px-2 py-1 text-xs transition-colors',
                mode === 'edit' ? 'bg-violet-500/20 text-violet-200' : 'text-zinc-500 hover:text-zinc-300',
              )}
              aria-label="Editing view"
            >
              <PenLine className="h-3.5 w-3.5" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              if (confirmDelete) onDelete(note.id);
              else {
                setConfirmDelete(true);
                setTimeout(() => setConfirmDelete(false), 2600);
              }
            }}
            className={cn(
              'ml-1 flex items-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors',
              confirmDelete ? 'bg-red-500/20 text-red-300' : 'text-zinc-500 hover:bg-zinc-800 hover:text-red-300',
            )}
            title={confirmDelete ? 'Click again to delete' : 'Delete note'}
          >
            <Trash2 className="h-4 w-4" />
            {confirmDelete && <span className="text-[11px] font-medium">Delete?</span>}
          </button>
        </div>
      </div>

      {/* body */}
      <div className="relative min-h-0 flex-1">
        {mode === 'edit' ? (
          <textarea
            ref={textareaRef}
            value={content}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            placeholder="Start writing. Type [[ to link a page, #tag to tag it."
            className="h-full w-full resize-none bg-transparent px-6 py-5 font-mono text-[13.5px] leading-7 text-zinc-300 outline-none placeholder:text-zinc-700 scrollbar-thin sm:px-10"
          />
        ) : (
          <div className="mx-auto h-full max-w-3xl overflow-y-auto px-6 py-6 sm:px-10 scrollbar-thin">
            <MarkdownView
              content={content}
              resolveTarget={resolveTarget}
              onOpenWiki={onOpenWiki}
              onOpenTag={onOpenTag}
            />
          </div>
        )}

        {/* [[ autocomplete */}
        {ac.open && ac.items.length > 0 && mode === 'edit' && (
          <div className="absolute bottom-4 left-6 z-20 w-80 max-w-[calc(100%-3rem)] overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900/97 shadow-2xl shadow-black/60 backdrop-blur">
            <div className="border-b border-zinc-800 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Link to page
            </div>
            <div className="max-h-64 overflow-y-auto scrollbar-thin">
              {ac.items.map((item, i) => (
                <button
                  key={`${item.kind}:${item.label}`}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    insertAutocomplete(item);
                  }}
                  onMouseEnter={() => setAc((p) => ({ ...p, index: i }))}
                  className={cn(
                    'flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px]',
                    i === ac.index ? 'bg-violet-500/20 text-violet-100' : 'text-zinc-400 hover:bg-zinc-800/70',
                  )}
                >
                  {acKindIcon[item.kind]}
                  <span className="truncate">{item.label}</span>
                  <span className="ml-auto shrink-0 text-[10px] uppercase tracking-wide text-zinc-600">{item.meta}</span>
                </button>
              ))}
            </div>
            <div className="border-t border-zinc-800 px-3 py-1 text-[10px] text-zinc-600">
              ↑↓ browse · Enter insert · Esc close
            </div>
          </div>
        )}
      </div>

      {/* status bar */}
      <div className="flex h-7 shrink-0 items-center gap-4 border-t border-zinc-800/80 bg-zinc-950/60 px-4 text-[11px] text-zinc-500">
        <span>{stats.words} words</span>
        <span>{stats.links} links</span>
        <span>{backlinkCount} backlinks</span>
        <span className="ml-auto">
          {saveState === 'saving' ? 'Saving…' : saveState === 'unsaved' ? 'Unsaved' : `Saved · ${new Date(note.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
        </span>
      </div>
    </div>
  );
}
