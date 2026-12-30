'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Clapperboard, Lightbulb, PenLine, Search, SearchX, Star, Tv, User } from 'lucide-react';
import { parseTags, type NoteDTO, type Suggestions } from '@/lib/vault/core';
import { cn } from '@/lib/utils';

type SearchViewProps = {
  initialQuery: string;
  notes: NoteDTO[];
  onOpenNote: (id: string) => void;
  onOpenWiki: (title: string) => void;
  autoFocus?: boolean;
};

type TagHit = { tag: string; count: number };

export function SearchView({ initialQuery, notes, onOpenNote, onOpenWiki, autoFocus }: SearchViewProps) {
  const [query, setQuery] = useState(initialQuery);
  const [remote, setRemote] = useState<Suggestions | null>(null);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    if (debounce.current) clearTimeout(debounce.current);
    const q = query.trim();
    if (!q) {
      setRemote(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    debounce.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/vault/suggest?q=${encodeURIComponent(q)}`);
        if (res.ok) {
          const data = (await res.json()) as { suggestions: Suggestions };
          setRemote(data.suggestions);
        }
      } catch {
        setRemote(null);
      } finally {
        setLoading(false);
      }
    }, 220);
    return () => {
      if (debounce.current) clearTimeout(debounce.current);
    };
  }, [query]);

  const tagMode = query.trim().startsWith('#');
  const tagQuery = tagMode ? query.trim().slice(1).toLowerCase() : '';

  const tagHits = useMemo<TagHit[]>(() => {
    if (!tagMode) return [];
    const counts = new Map<string, number>();
    for (const n of notes) {
      for (const t of parseTags(n.content)) {
        if (t.toLowerCase().includes(tagQuery)) counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 30);
  }, [tagMode, tagQuery, notes]);

  const taggedNotes = useMemo(() => {
    if (!tagMode || tagHits.length === 0) return [] as { note: NoteDTO; snippet: string }[];
    const wanted = new Set(tagHits.map((t) => t.tag.toLowerCase()));
    const out: { note: NoteDTO; snippet: string }[] = [];
    for (const n of notes) {
      const hit = parseTags(n.content).find((t) => wanted.has(t.toLowerCase()));
      if (hit) {
        const idx = n.content.toLowerCase().indexOf(`#${hit.toLowerCase()}`);
        const start = Math.max(0, idx - 40);
        const end = Math.min(n.content.length, idx + hit.length + 80);
        const snippet = `${start > 0 ? '… ' : ''}${n.content.slice(start, end).replace(/\s+/g, ' ').trim()}…`;
        out.push({ note: n, snippet });
      }
    }
    return out.slice(0, 12);
  }, [tagMode, tagHits, notes]);

  const noteHits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || tagMode) return [];
    return notes
      .filter((n) => n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q))
      .slice(0, 12)
      .map((n) => {
        const idx = n.content.toLowerCase().indexOf(q);
        const contentHit = idx >= 0;
        const start = Math.max(0, idx - 36);
        const snippet = contentHit
          ? `${start > 0 ? '… ' : ''}${n.content.slice(start, idx + q.length + 60).replace(/\s+/g, ' ').trim()}…`
          : '';
        return { note: n, snippet, inTitle: n.title.toLowerCase().includes(q) };
      });
  }, [query, notes, tagMode]);

  const extraRemoteNotes = (remote?.notes ?? []).filter((n) => !noteHits.some((h) => h.note.id === n.id));

  const hasAny =
    !query.trim()
      ? notes.length > 0
      : tagMode
        ? tagHits.length > 0
        : noteHits.length > 0 ||
          extraRemoteNotes.length > 0 ||
          (remote?.characters.length ?? 0) > 0 ||
          (remote?.tropes.length ?? 0) > 0 ||
          (remote?.episodes.length ?? 0) > 0 ||
          (remote?.films?.length ?? 0) > 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-zinc-800/80 bg-zinc-950/60 px-3">
        <Search className="h-4 w-4 shrink-0 text-zinc-500" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search notes, characters, tropes, episodes… (#tag for tags)"
          className="min-w-0 flex-1 bg-transparent text-sm text-zinc-200 outline-none placeholder:text-zinc-600"
          aria-label="Search the vault"
        />
        {loading && <span className="text-[11px] text-zinc-600">searching…</span>}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <div className="mx-auto max-w-2xl px-4 py-4">
          {!query.trim() && (
            <div className="space-y-3">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">Recent notes</h2>
              {notes.slice(0, 6).map((n) => (
                <ResultRow
                  key={n.id}
                  icon={<PenLine className="h-3.5 w-3.5 text-violet-400" />}
                  title={n.title}
                  meta={n.folder}
                  onClick={() => onOpenNote(n.id)}
                />
              ))}
            </div>
          )}

          {tagMode && (
            <>
              {taggedNotes.length > 0 && (
                <Section title={`Notes (${taggedNotes.length})`}>
                  {taggedNotes.map(({ note, snippet }) => (
                    <button
                      key={note.id}
                      type="button"
                      onClick={() => onOpenNote(note.id)}
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-left transition-colors hover:border-violet-500/40 hover:bg-violet-500/5"
                    >
                      <span className="flex items-center gap-2">
                        <PenLine className="h-3.5 w-3.5 shrink-0 text-violet-400" />
                        <span className="truncate text-[13px] font-medium text-zinc-200">{note.title}</span>
                        <span className="ml-auto shrink-0 text-[10px] text-zinc-600">{note.folder}</span>
                      </span>
                      <p className="mt-1 line-clamp-2 text-xs leading-5 text-zinc-500">{snippet}</p>
                    </button>
                  ))}
                </Section>
              )}
              <Section title={`Tags (${tagHits.length})`}>
                {tagHits.map((t) => (
                  <ResultRow
                    key={t.tag}
                    icon={<span className="text-xs text-purple-300">#</span>}
                    title={`#${t.tag}`}
                    meta={`${t.count} note${t.count === 1 ? '' : 's'}`}
                    onClick={() => {
                      setQuery(`#${t.tag}`);
                    }}
                  />
                ))}
                {tagHits.length === 0 && <Empty label="No tags match." />}
              </Section>
            </>
          )}

          {!tagMode && query.trim() && (
            <>
              {noteHits.length > 0 && (
                <Section title={`Notes (${noteHits.length})`}>
                  {noteHits.map(({ note, snippet, inTitle }) => (
                    <button
                      key={note.id}
                      type="button"
                      onClick={() => onOpenNote(note.id)}
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-left transition-colors hover:border-violet-500/40 hover:bg-violet-500/5"
                    >
                      <span className="flex items-center gap-2">
                        <PenLine className="h-3.5 w-3.5 shrink-0 text-violet-400" />
                        <span className="truncate text-[13px] font-medium text-zinc-200">{note.title}</span>
                        <span className="ml-auto shrink-0 text-[10px] text-zinc-600">{note.folder}</span>
                      </span>
                      {snippet && <p className="mt-1 line-clamp-2 text-xs leading-5 text-zinc-500">{snippet}</p>}
                      {!inTitle && <span className="sr-only">matched in content</span>}
                    </button>
                  ))}
                </Section>
              )}

              {extraRemoteNotes.length > 0 && (
                <Section title="Other note hits">
                  {extraRemoteNotes.map((n) => (
                    <ResultRow
                      key={n.id}
                      icon={<PenLine className="h-3.5 w-3.5 text-violet-400" />}
                      title={n.title}
                      meta={n.folder}
                      onClick={() => onOpenNote(n.id)}
                    />
                  ))}
                </Section>
              )}

              {(remote?.characters.length ?? 0) > 0 && (
                <Section title={`Characters (${remote?.characters.length ?? 0})`}>
                  {(remote?.characters ?? []).map((c) => (
                    <ResultRow
                      key={c.slug}
                      icon={<User className="h-3.5 w-3.5 text-amber-400" />}
                      title={c.name}
                      meta={`fan ${c.fanScore}`}
                      onClick={() => onOpenWiki(c.name)}
                    />
                  ))}
                </Section>
              )}

              {(remote?.tropes.length ?? 0) > 0 && (
                <Section title={`Tropes (${remote?.tropes.length ?? 0})`}>
                  {(remote?.tropes ?? []).map((t) => (
                    <ResultRow
                      key={t.key}
                      icon={<Lightbulb className="h-3.5 w-3.5 text-emerald-400" />}
                      title={t.title}
                      meta={t.category ?? 'trope'}
                      onClick={() => onOpenWiki(t.title)}
                    />
                  ))}
                </Section>
              )}

              {(remote?.episodes.length ?? 0) > 0 && (
                <Section title={`Episodes (${remote?.episodes.length ?? 0})`}>
                  {(remote?.episodes ?? []).map((ep) => (
                    <ResultRow
                      key={ep.id}
                      icon={<Tv className="h-3.5 w-3.5 text-rose-400" />}
                      title={ep.title}
                      meta={`${ep.show} · ★${ep.rating.toFixed(1)}`}
                      onClick={() => onOpenWiki(ep.title)}
                    />
                  ))}
                </Section>
              )}

              {(remote?.films?.length ?? 0) > 0 && (
                <Section title={`Films (${remote?.films?.length ?? 0})`}>
                  {(remote?.films ?? []).map((f) => (
                    <ResultRow
                      key={f.id}
                      icon={<Clapperboard className="h-3.5 w-3.5 text-violet-400" />}
                      title={f.title}
                      meta={`feature · ${f.year}`}
                      onClick={() => onOpenWiki(f.title)}
                    />
                  ))}
                </Section>
              )}
            </>
          )}

          {query.trim() && !loading && !hasAny && (
            <div className="flex flex-col items-center gap-2 py-14 text-zinc-600">
              <SearchX className="h-7 w-7" />
              <p className="text-sm">Nothing found for “{query.trim()}”.</p>
              <p className="text-xs text-zinc-700">Try a character name, a trope, or an episode title.</p>
            </div>
          )}

          {!query.trim() && notes.length === 0 && (
            <Empty label="The vault is empty — create your first note." />
          )}
        </div>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-5">
      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-500">{title}</h2>
      <div className="space-y-1.5">{children}</div>
    </section>
  );
}

function ResultRow({
  icon,
  title,
  meta,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  meta: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-left transition-colors hover:border-violet-500/40 hover:bg-violet-500/5"
    >
      {icon}
      <span className="truncate text-[13px] font-medium text-zinc-200">{title}</span>
      <span className="ml-auto shrink-0 text-[10px] uppercase tracking-wide text-zinc-600">{meta}</span>
    </button>
  );
}

function Empty({ label }: { label: string }) {
  return (
    <div className="flex flex-col items-center gap-2 py-14 text-zinc-600">
      <Star className="h-6 w-6 opacity-40" />
      <p className="text-sm">{label}</p>
    </div>
  );
}
