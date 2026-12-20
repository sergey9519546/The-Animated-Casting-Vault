'use client';

import { useState } from 'react';
import { Loader2, SearchX, Users } from 'lucide-react';
import { useLibrary } from '@/store/library';
import { CharacterCard } from './character-card';
import { FetchError } from './fetch-error';
import { Button } from '@/components/ui/button';
import { useInfiniteScroll } from '@/hooks/use-character-suggest';

export function CharacterGrid() {
  const items = useLibrary(s => s.items);
  const total = useLibrary(s => s.total);
  const loading = useLibrary(s => s.loading);
  const loadingMore = useLibrary(s => s.loadingMore);
  const pageSize = useLibrary(s => s.pageSize);
  const fetchCharacters = useLibrary(s => s.fetchCharacters);
  const castingOpen = useLibrary(s => s.castingOpen);
  const gridError = useLibrary(s => s.errors.characters);
  const [autoEnabled, setAutoEnabled] = useState(true);

  const hasMore = items.length < total;
  const sentinelRef = useInfiniteScroll(
    () => fetchCharacters({ append: true }),
    autoEnabled && hasMore && !loading && !loadingMore && !gridError,
  );

  if (loading) {
    return (
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6" aria-busy="true">
        {Array.from({ length: 18 }).map((_, i) => (
          <div key={i} className="animate-pulse overflow-hidden rounded-xl border border-zinc-800/60 bg-zinc-900/40">
            <div className="aspect-[3/4] bg-zinc-800/40" />
            <div className="h-9 bg-zinc-800/20" />
          </div>
        ))}
      </div>
    );
  }

  // a failed initial load is a network state, not "no matches" — the store
  // has been setting this flag all along; the grid now renders it honestly
  // (with a retry) instead of a misleading empty-vault message
  if (items.length === 0 && gridError) {
    return (
      <FetchError
        title="The character shelves could not be reached"
        message={gridError}
        onRetry={() => fetchCharacters()}
      />
    );
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-zinc-800 py-20 text-center">
        <SearchX className="h-10 w-10 text-zinc-600" />
        <p className="text-sm font-medium text-zinc-400">No characters match your filters</p>
        <p className="max-w-sm text-xs text-zinc-500">Try loosening the search, clearing a facet, or exploring another show.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
        {items.map(c => <CharacterCard key={c.slug} character={c} />)}
      </div>
      <div className="flex items-center justify-center gap-3 pt-2" ref={sentinelRef}>
        {loadingMore && (
          <span className="flex items-center gap-2 text-xs text-zinc-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Summoning more characters…
          </span>
        )}
        {!loadingMore && hasMore && (
          <Button
            variant="outline"
            size="sm"
            className="border-zinc-700 bg-zinc-900/60 text-zinc-300 hover:border-amber-500/50 hover:text-amber-300"
            onMouseEnter={() => setAutoEnabled(false)}
            onClick={() => fetchCharacters({ append: true })}
          >
            <Users className="mr-1.5 h-3.5 w-3.5" />
            Load more ({total - items.length} remaining)
          </Button>
        )}
        {!hasMore && total > pageSize && (
          <p className="text-xs text-zinc-600">You have reached the end of the vault — {total} characters shown</p>
        )}
      </div>
    </div>
  );
}
