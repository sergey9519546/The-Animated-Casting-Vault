'use client';

import { useEffect, useRef, useState } from 'react';
import type { CharacterSummary } from '@/lib/types';

/**
 * Debounced character-suggest fetch — one hook where four near-identical
 * fetch/debounce/sequence-guard blocks used to live (constellation
 * pathfinder A + B, chemistry check; the header palette keeps its own
 * combined character+trope fetch).
 *
 * Seq-guarded: a stale response (typing continued mid-flight) never
 * clobbers the newer suggestion list. Best-effort by contract — a failed
 * fetch leaves the previous list alone.
 */
export function useCharacterSuggest(
  text: string,
  opts: {
    limit?: number;
    /** gate the whole fetch (dialog closed, pick already made) */
    enabled?: boolean;
    /** an empty query still fetches (chemistry's "start here" shelf) */
    allowEmpty?: boolean;
    /** drop one slug from the list (the anchor itself) */
    exclude?: string | null;
    debounceMs?: number;
  } = {},
): CharacterSummary[] {
  const { limit = 6, enabled = true, allowEmpty = false, exclude = null, debounceMs = 280 } = opts;
  const [sugs, setSugs] = useState<CharacterSummary[]>([]);
  const seq = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    const q = text.trim();
    const s = ++seq.current;
    const t = setTimeout(async () => {
      if (!q && !allowEmpty) {
        if (s === seq.current) setSugs([]);
        return;
      }
      try {
        const res = await fetch(`/api/characters?q=${encodeURIComponent(q)}&pageSize=${limit}&fields=summary`);
        if (!res.ok) return;
        const d = await res.json();
        if (s !== seq.current) return;
        let rows = (d.characters || []) as CharacterSummary[];
        if (exclude) rows = rows.filter(c => c.slug !== exclude);
        setSugs(rows.slice(0, limit));
      } catch { /* suggestions are best-effort */ }
    }, debounceMs);
    return () => clearTimeout(t);
  }, [text, limit, enabled, allowEmpty, exclude, debounceMs]);

  return sugs;
}

/**
 * Shared infinite-scroll sentinel — the same IntersectionObserver discipline
 * the grid, trope codex, voice-cast roster and fan explorer each used to
 * implement by hand. Attach the returned ref to the "Load more" row.
 *
 * `enabled` must be false while a load is in flight, when the list is
 * exhausted, or while auto-loading is parked behind an explicit retry
 * (error state) — the observer disconnects and re-arms on every enabled
 * change. A short re-fire lock covers the async window between firing the
 * loader and the busy flag landing in state.
 */
export function useInfiniteScroll(onReachEnd: () => void, enabled: boolean) {
  const ref = useRef<HTMLDivElement | null>(null);
  const cb = useRef(onReachEnd);
  useEffect(() => {
    // keep the latest loader without re-arming the observer on every render
    cb.current = onReachEnd;
  }, [onReachEnd]);
  const lockUntil = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting) && Date.now() >= lockUntil.current) {
        lockUntil.current = Date.now() + 800;
        cb.current();
      }
    }, { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, [enabled]);

  return ref;
}
