'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, Menu, X, Clapperboard, BookOpen, Users, Tv, Trophy, Dices, Waypoints,
  Sparkles, CornerDownLeft, NotebookPen, Scale, Mic, BrainCircuit,
} from 'lucide-react';
import { useLibrary } from '@/store/library';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Monogram } from './monogram';
import { TIER_META, type CharacterSummary } from '@/lib/types';
import { cn } from '@/lib/utils';

type ViewName = 'characters' | 'tropes' | 'stories' | 'cast' | 'favorites' | 'ledger' | 'constellation' | 'brain' | 'room' | 'voices';

const VIEW_LINKS: { view: ViewName; label: string; icon: typeof Users }[] = [
  { view: 'characters', label: 'Characters grid', icon: Users },
  { view: 'tropes', label: 'Trope Codex', icon: BookOpen },
  { view: 'stories', label: 'Stories', icon: Tv },
  { view: 'voices', label: 'Voice Department', icon: Mic },
  { view: 'cast', label: 'Cast a Story', icon: Clapperboard },
  { view: 'favorites', label: 'Fan Favorites', icon: Trophy },
  { view: 'ledger', label: 'The Ledger', icon: Scale },
  { view: 'constellation', label: 'Constellation', icon: Waypoints },
  { view: 'brain', label: 'The Brain', icon: BrainCircuit },
  { view: 'room', label: 'Development Room', icon: NotebookPen },
];

interface TropeSuggest { key: string; title: string; usage: number }

export function VaultHeader() {
  const stats = useLibrary(s => s.stats);
  const query = useLibrary(s => s.query);
  const setQuery = useLibrary(s => s.setQuery);
  const openCharacterPage = useLibrary(s => s.openCharacterPage);
  const castingOpen = useLibrary(s => s.castingOpen);
  const setCastingOpen = useLibrary(s => s.setCastingOpen);
  const castCount = useLibrary(s => s.cast.length);
  const filtersOpen = useLibrary(s => s.filtersOpen);
  const setFiltersOpen = useLibrary(s => s.setFiltersOpen);
  const view = useLibrary(s => s.view);
  const setView = useLibrary(s => s.setView);
  const openTrope = useLibrary(s => s.openTrope);

  const [localQuery, setLocalQuery] = useState(query);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  // ---- global search palette state -------------------------------------
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [charHits, setCharHits] = useState<CharacterSummary[]>([]);
  const [tropeHits, setTropeHits] = useState<TropeSuggest[]>([]);
  const suggestSeq = useRef(0);

  // "/" or ⌘K/Ctrl+K anywhere jumps into the palette
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName?.toLowerCase();
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || t?.isContentEditable;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (typing) return;
      if (document.querySelector('[role="dialog"], [data-state="open"]')) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function fetchSuggest(q: string) {
    const seq = ++suggestSeq.current;
    const needle = q.trim().toLowerCase();
    if (needle.length < 2) {
      setCharHits([]);
      setTropeHits([]);
      return;
    }
    try {
      const [cRes, tRes] = await Promise.all([
        fetch(`/api/characters?q=${encodeURIComponent(q)}&fields=summary&pageSize=6`),
        fetch(`/api/tropes?q=${encodeURIComponent(q)}&pageSize=3`),
      ]);
      if (seq !== suggestSeq.current) return;
      const chars = cRes.ok ? ((await cRes.json()).characters as CharacterSummary[]) : [];
      const trs = tRes.ok ? ((await tRes.json()).tropes as TropeSuggest[]) : [];
      setCharHits(chars.slice(0, 6));
      setTropeHits(trs.slice(0, 3));
    } catch { /* palette suggestions are best-effort */ }
  }

  // one debounce drives both the grid filter (Characters view live filtering,
  // exactly as before) and the palette's own lightweight suggest fetches
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      const s = useLibrary.getState();
      // only drive the grid when the grid is on screen — typing in the
      // palette elsewhere must not fire background grid fetches per keystroke
      if (s.view === 'characters' && localQuery !== s.query) setQuery(localQuery);
      void fetchSuggest(localQuery);
    }, 280);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [localQuery, setQuery]);

  // deep-link sync: when the store query changes from outside the input
  // (?q= URL hydrate), mirror it into the field
  useEffect(() => { setLocalQuery(query); }, [query]);

  const viewHits = useMemo(() => {
    const needle = localQuery.trim().toLowerCase();
    if (!needle) return VIEW_LINKS;
    return VIEW_LINKS.filter(v => v.label.toLowerCase().includes(needle));
  }, [localQuery]);

  // flat, ordered suggestion list — keyboard highlight walks exactly this
  const flat = useMemo(() => [
    ...charHits.map(c => ({ kind: 'character' as const, c })),
    ...tropeHits.map(t => ({ kind: 'trope' as const, t })),
    ...viewHits.map(v => ({ kind: 'view' as const, v })),
  ], [charHits, tropeHits, viewHits]);

  // a fresh result set resets the highlight to the top hit — palette muscle
  // memory: type, Enter, top result opens
  useEffect(() => { setHighlight(0); }, [charHits, tropeHits, viewHits]);

  const closePalette = () => {
    setPaletteOpen(false);
    setHighlight(0);
  };

  const selectSuggestion = (item: typeof flat[number]) => {
    closePalette();
    if (item.kind === 'character') {
      openCharacterPage(item.c.slug);
      searchRef.current?.blur();
    } else if (item.kind === 'trope') {
      setView('tropes');
      openTrope(item.t.key, item.t.title);
    } else {
      // a view jump is a navigation command, not a filter — clear the field
      setLocalQuery('');
      setView(item.v.view);
    }
  };

  const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (paletteOpen && e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight(h => Math.min(h + 1, flat.length - 1));
      return;
    }
    if (paletteOpen && e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight(h => Math.max(h - 1, 0));
      return;
    }
    if (e.key === 'Enter') {
      const item = flat[highlight] || flat[0];
      if (paletteOpen && item) {
        e.preventDefault();
        selectSuggestion(item);
      }
      return;
    }
    if (e.key !== 'Escape') return;
    // Esc first closes the palette, then clears the query, then blurs
    if (paletteOpen) { e.preventDefault(); closePalette(); }
    else if (localQuery) { setLocalQuery(''); }
    else searchRef.current?.blur();
  };

  // ---- smart Surprise me (anti-repeat, session-scoped) ------------------
  const seenRef = useRef<Set<string> | null>(null);
  const getSeen = () => {
    if (seenRef.current) return seenRef.current;
    try { seenRef.current = new Set(JSON.parse(sessionStorage.getItem('vault-random-seen') || '[]')); }
    catch { seenRef.current = new Set(); }
    return seenRef.current;
  };
  const saveSeen = (seen: Set<string>) => {
    seenRef.current = seen;
    try { sessionStorage.setItem('vault-random-seen', JSON.stringify([...seen])); } catch { /* private mode */ }
  };

  const surprise = async () => {
    // weighted random pick — respects the active filters (surprise within the
    // slice you're browsing), falls back to the whole vault. Slips already
    // surfed picks this session via ?exclude=; the API recycles (ignores the
    // exclusion) when the pool would run dry, and we reset the ledger then.
    const s = useLibrary.getState();
    const p = new URLSearchParams();
    if (s.show !== 'all') p.set('show', s.show);
    if (s.franchise !== 'all') p.set('franchise', s.franchise);
    if (s.alignment !== 'all') p.set('alignment', s.alignment);
    if (s.tier !== 'all') p.set('tier', s.tier);
    if (s.roleGroup !== 'all') p.set('role', s.roleGroup);
    if (s.multiShowOnly) p.set('multiShow', 'true');
    if (s.hasImageOnly) p.set('hasImage', 'true');
    if (s.backstoryOnly) p.set('hasBackstory', 'true');
    if (s.curatedOnly) p.set('curated', 'true');
    const seen = getSeen();
    if (seen.size > 0) p.set('exclude', [...seen].slice(-200).join(','));
    const qs = p.toString();
    try {
      const res = await fetch(qs ? `/api/random?${qs}` : '/api/random');
      if (res.ok) {
        const data = await res.json();
        if (data.character?.slug) {
          if (data.recycled) saveSeen(new Set([data.character.slug]));
          else {
            const next = new Set([...seen, data.character.slug]);
            if (next.size > 240) saveSeen(new Set([...next].slice(-240)));
            else saveSeen(next);
          }
          openCharacterPage(data.character.slug);
          return;
        }
      }
    } catch { /* fall back to local pool */ }
    const pool = s.items.length > 0 ? s.items : useLibrary.getState().items;
    if (pool.length === 0) return;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    openCharacterPage(pick.slug);
  };

  return (
    <header className="sticky top-0 z-40 border-b border-zinc-800/70 bg-zinc-950/85 backdrop-blur-md">
      {/* top row — wraps on mobile: the view toggle takes its own full-width
          row under search + actions so nothing overflows or collapses */}
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-2 px-4 py-3 sm:gap-3 sm:px-6">
        {/* brand removed per user — sr-only h1 keeps the page outline for a11y */}
        <h1 className="sr-only">The Animated Casting Vault</h1>

        {/* library / codex / stories view toggle — own row on mobile */}
        <div
          className="order-last mt-0.5 flex w-full basis-full items-center gap-0.5 overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-900/60 p-1 sm:order-none sm:mt-0 sm:w-auto sm:basis-auto sm:overflow-visible"
          role="group"
          aria-label="Library view"
        >
          <button
            type="button"
            aria-pressed={view === 'characters'}
            onClick={() => setView('characters')}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
              view === 'characters' ? 'bg-amber-500/15 text-amber-300' : 'text-zinc-500 hover:text-zinc-300'
            )}
          >
            <Users className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">Characters</span>
            <span className="sr-only">Characters</span>
          </button>
          <button
            type="button"
            aria-pressed={view === 'tropes'}
            onClick={() => setView('tropes')}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
              view === 'tropes' ? 'bg-violet-500/20 text-violet-300' : 'text-zinc-500 hover:text-zinc-300'
            )}
          >
            <BookOpen className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">Trope Codex</span>
            <span className="sr-only">Trope Codex</span>
          </button>
          <button
            type="button"
            aria-pressed={view === 'stories'}
            onClick={() => setView('stories')}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
              view === 'stories' ? 'bg-emerald-500/15 text-emerald-300' : 'text-zinc-500 hover:text-zinc-300'
            )}
          >
            <Tv className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">Stories</span>
            <span className="sr-only">Stories</span>
          </button>
          <button
            type="button"
            aria-pressed={view === 'voices'}
            onClick={() => setView('voices')}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
              view === 'voices' ? 'bg-amber-500/15 text-amber-300' : 'text-zinc-500 hover:text-zinc-300'
            )}
          >
            <Mic className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">Voices</span>
            <span className="sr-only">Voice Department</span>
          </button>
          <button
            type="button"
            aria-pressed={view === 'cast'}
            onClick={() => setView('cast')}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
              view === 'cast' ? 'bg-amber-500/15 text-amber-300' : 'text-zinc-500 hover:text-zinc-300'
            )}
          >
            <Clapperboard className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">Cast a Story</span>
            <span className="sr-only">Cast a Story</span>
          </button>
          <button
            type="button"
            aria-pressed={view === 'favorites'}
            onClick={() => setView('favorites')}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
              view === 'favorites' ? 'bg-amber-500/20 text-amber-300' : 'text-zinc-500 hover:text-zinc-300'
            )}
          >
            <Trophy className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">Favorites</span>
            <span className="sr-only">Fan Favorites</span>
          </button>
          <button
            type="button"
            aria-pressed={view === 'ledger'}
            onClick={() => setView('ledger')}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
              view === 'ledger' ? 'bg-amber-500/15 text-amber-300' : 'text-zinc-500 hover:text-zinc-300'
            )}
          >
            <Scale className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">The Ledger</span>
            <span className="sr-only">The Ledger</span>
          </button>
          <button
            type="button"
            aria-pressed={view === 'constellation'}
            onClick={() => setView('constellation')}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
              view === 'constellation' ? 'bg-amber-500/15 text-amber-300' : 'text-zinc-500 hover:text-zinc-300'
            )}
          >
            <Waypoints className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">Constellation</span>
            <span className="sr-only">Constellation</span>
          </button>
          <button
            type="button"
            aria-pressed={view === 'brain'}
            onClick={() => setView('brain')}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
              view === 'brain' ? 'bg-violet-500/20 text-violet-300' : 'text-zinc-500 hover:text-zinc-300'
            )}
          >
            <BrainCircuit className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">The Brain</span>
            <span className="sr-only">The Brain</span>
          </button>
          {/* Development Room stays reachable — via the search palette (type
              "room"), the footer link, and ?view=room — but no longer holds a
              top-level seat: the episode companion is the front door now */}
        </div>

        {/* global search palette — available in every view (was Characters-only);
            typing live-filters the grid on Characters and offers character,
            trope and view jumps everywhere else */}
        <div className="relative ml-auto w-full max-w-md flex-1 sm:flex-none">
          <Search className="pointer-events-none absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-zinc-500" aria-hidden />
          <Input
            ref={searchRef}
            type="search"
            role="combobox"
            aria-expanded={paletteOpen && flat.length > 0}
            aria-controls="vault-palette-listbox"
            aria-autocomplete="list"
            aria-activedescendant={paletteOpen && flat[highlight] ? `vault-palette-opt-${highlight}` : undefined}
            value={localQuery}
            onChange={e => setLocalQuery(e.target.value)}
            onFocus={() => setPaletteOpen(true)}
            onBlur={() => { /* option mousedown keeps focus; a real blur closes */ setTimeout(() => closePalette(), 120); }}
            onKeyDown={onSearchKeyDown}
            placeholder="Search the vault…  ( / or ⌘K )"
            aria-label="Search characters, tropes, and views"
            className="h-9 border-zinc-800 bg-zinc-900/70 pl-9 text-[13px] text-zinc-200 placeholder:text-zinc-500 focus-visible:border-amber-500/50 focus-visible:ring-amber-500/30"
          />
          {paletteOpen && flat.length > 0 && (
            <div
              id="vault-palette-listbox"
              role="listbox"
              aria-label="Search suggestions"
              className="absolute left-0 right-0 top-full z-50 mt-2 max-h-[70vh] overflow-y-auto overscroll-contain rounded-lg border border-zinc-700/80 bg-zinc-900/98 shadow-2xl shadow-black/60 backdrop-blur-md"
            >
              {charHits.length > 0 && (
                <>
                  <p className="sticky top-0 z-10 bg-zinc-900/98 px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                    Characters
                  </p>
                  <ul>
                    {charHits.map((c, i) => (
                      <li
                        key={c.slug}
                        id={`vault-palette-opt-${i}`}
                        role="option"
                        aria-selected={highlight === i}
                        onMouseDown={e => { e.preventDefault(); selectSuggestion({ kind: 'character', c }); }}
                        onMouseEnter={() => setHighlight(i)}
                        className={cn(
                          'flex cursor-pointer items-center gap-2.5 px-3 py-2 text-left',
                          highlight === i ? 'bg-amber-500/10' : 'hover:bg-zinc-800/60'
                        )}
                      >
                        <span className="h-9 w-9 shrink-0 overflow-hidden rounded-md border border-zinc-700/60">
                          {c.imagePath || c.btvaImage ? (
                            <img src={c.imagePath || c.btvaImage || ''} alt="" loading="lazy" className="h-full w-full object-cover" />
                          ) : (
                            <Monogram name={c.name} franchise={c.franchise} />
                          )}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-semibold text-zinc-200">{c.name}</span>
                          <span className="block truncate text-[11px] text-zinc-500">
                            {c.shows?.[0]?.showName || c.franchise || ''}
                            {c.showCount > 1 ? ` · +${c.showCount - 1} more` : ''}
                          </span>
                        </span>
                        <span className={cn(
                          'shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide',
                          (TIER_META[c.tier] || TIER_META.guest).badge
                        )}>
                          {(TIER_META[c.tier] || TIER_META.guest).label}
                        </span>
                        {highlight === i && <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-amber-400/80" aria-hidden />}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {tropeHits.length > 0 && (
                <>
                  <p className="sticky top-0 z-10 bg-zinc-900/98 px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                    Tropes
                  </p>
                  <ul>
                    {tropeHits.map((t, j) => {
                      const idx = charHits.length + j;
                      return (
                        <li
                          key={t.key}
                          id={`vault-palette-opt-${idx}`}
                          role="option"
                          aria-selected={highlight === idx}
                          onMouseDown={e => { e.preventDefault(); selectSuggestion({ kind: 'trope', t }); }}
                          onMouseEnter={() => setHighlight(idx)}
                          className={cn(
                            'flex cursor-pointer items-center gap-2.5 px-3 py-2 text-left',
                            highlight === idx ? 'bg-amber-500/10' : 'hover:bg-zinc-800/60'
                          )}
                        >
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-violet-500/30 bg-violet-500/10">
                            <Sparkles className="h-4 w-4 text-violet-300" aria-hidden />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-semibold text-zinc-200">{t.title}</span>
                            <span className="block truncate text-[11px] text-zinc-500">{t.usage.toLocaleString()} vault carriers</span>
                          </span>
                          {highlight === idx && <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-amber-400/80" aria-hidden />}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
              {viewHits.length > 0 && (
                <>
                  <p className="sticky top-0 z-10 bg-zinc-900/98 px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                    Go to
                  </p>
                  <ul>
                    {viewHits.map((v, k) => {
                      const idx = charHits.length + tropeHits.length + k;
                      const Icon = v.icon;
                      return (
                        <li
                          key={v.view}
                          id={`vault-palette-opt-${idx}`}
                          role="option"
                          aria-selected={highlight === idx}
                          onMouseDown={e => { e.preventDefault(); selectSuggestion({ kind: 'view', v }); }}
                          onMouseEnter={() => setHighlight(idx)}
                          className={cn(
                            'flex cursor-pointer items-center gap-2.5 px-3 py-2 text-left',
                            highlight === idx ? 'bg-amber-500/10' : 'hover:bg-zinc-800/60'
                          )}
                        >
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-zinc-700/60 bg-zinc-800/80">
                            <Icon className="h-4 w-4 text-zinc-300" aria-hidden />
                          </span>
                          <span className="min-w-0 flex-1 text-[13px] font-semibold text-zinc-200">{v.label}</span>
                          {highlight === idx && <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-amber-400/80" aria-hidden />}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>
          )}
        </div>

        {/* actions */}
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={surprise}
            aria-label="Surprise me with a random character"
            className="h-9 border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 hover:text-amber-200"
          >
            {/* icon-only under sm — the feature stays reachable on phones
                where the full label would not fit the header row */}
            <Dices className="h-4 w-4 sm:hidden" aria-hidden />
            <span className="hidden sm:inline">Surprise me</span>
          </Button>
          <Button
            size="sm"
            onClick={() => setCastingOpen(!castingOpen)}
            className="relative h-9 bg-amber-500 text-zinc-950 hover:bg-amber-400"
            aria-label={`Open casting desk${castCount ? ` (${castCount} pinned)` : ''}`}
          >
            {/* icon visible under sm — without it an empty cast renders the
                button as a blank amber square on phones */}
            <Clapperboard className="h-4 w-4 sm:hidden" aria-hidden />
            <span className="hidden sm:inline">Casting Desk</span>
            {castCount > 0 && (
              <span className="ml-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-zinc-950/85 px-1 text-[11px] font-bold text-amber-300">
                {castCount}
              </span>
            )}
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="h-9 w-9 text-zinc-400 md:hidden"
            onClick={() => setFiltersOpen(!filtersOpen)}
            aria-label={filtersOpen ? 'Hide filters' : 'Show filters'}
          >
            {filtersOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </Button>
        </div>
      </div>

      {/* stats strip */}
      {stats && (
        <div className="border-t border-zinc-800/50 bg-zinc-950/60">
          <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-5 gap-y-1 px-4 py-1.5 text-[11px] text-zinc-500 sm:px-6">
            <Stat label="characters" value={stats.characters} />
            <Stat label="animated titles" value={stats.shows} />
            {typeof stats.films === 'number' && stats.films > 0 && (
              <Stat label="feature films" value={stats.films} />
            )}
            {typeof stats.extras === 'number' && stats.extras > 0 && (
              <Stat label="background extras" value={stats.extras} />
            )}
            {typeof stats.datedEpisodes === 'number' && stats.datedEpisodes > 0 && (
              <Stat label="dated episodes" value={stats.datedEpisodes} />
            )}
            <Stat label="portraits" value={stats.withImages} />
            <Stat label="backstories" value={stats.withBackstories} />
            <Stat label="multi-show legends" value={stats.multiShow} />
            {typeof stats.withBibles === 'number' && stats.characters > 0 && (
              <span
                className="hidden items-center gap-2 whitespace-nowrap lg:flex"
                title="26-field story-engine bibles written. The writers' room is working through the vault"
              >
                <span className="flex h-1.5 w-16 overflow-hidden rounded-full bg-zinc-800" aria-hidden>
                  <span
                    className="block h-full rounded-full bg-amber-500 transition-[width] duration-700"
                    style={{ width: `${Math.min(100, Math.round((stats.withBibles / stats.characters) * 100))}%` }}
                  />
                </span>
                <strong className="font-semibold tabular-nums text-zinc-300">
                  {stats.withBibles.toLocaleString()}
                </strong>{' '}
                <span className="text-zinc-500">story bibles</span>
              </span>
            )}
          </div>
        </div>
      )}
    </header>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <span className={cn('whitespace-nowrap')}>
      <strong className="font-semibold tabular-nums text-zinc-300">{value.toLocaleString()}</strong>{' '}
      <span className="text-zinc-500">{label}</span>
    </span>
  );
}
