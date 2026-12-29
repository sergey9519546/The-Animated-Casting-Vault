'use client';

import { useEffect, useRef } from 'react';
import { X, Download, BrainCircuit } from 'lucide-react';
import { useLibrary } from '@/store/library';
import { Button } from '@/components/ui/button';
import { BrainView } from './brain-view';

/**
 * The Brain overlay — the backend knowledge graph opened as a TOOL on top
 * of whatever view is active, never a destination of its own. The brain is
 * served by /api/brain (graph, paths, notes, scores) and reachable from
 * every surface: the header launcher, every BrainPanel's "Open in Brain",
 * and the ?brain=<nodeId> deep link. Closing it returns to exactly the
 * page you launched it from.
 */
export function BrainOverlay() {
  const brainOpen = useLibrary(s => s.brainOpen);
  const closeBrain = useLibrary(s => s.closeBrain);
  const pageSlug = useLibrary(s => s.pageSlug);
  // the character page the overlay was launched FROM — a graph node click
  // that navigates to a DIFFERENT page must close the overlay (so the
  // destination is visible), but opening the overlay while already on a
  // character page must NOT instantly close it
  const slugAtOpen = useRef<string | null>(null);

  useEffect(() => {
    if (brainOpen) slugAtOpen.current = pageSlug;
  }, [brainOpen]);

  useEffect(() => {
    if (brainOpen && pageSlug && pageSlug !== slugAtOpen.current) closeBrain();
  }, [brainOpen, pageSlug, closeBrain]);

  // Escape closes; the graph owns every other key
  useEffect(() => {
    if (!brainOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeBrain();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [brainOpen, closeBrain]);

  // lock body scroll while the overlay is up
  useEffect(() => {
    if (!brainOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [brainOpen]);

  if (!brainOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="The Brain — the vault knowledge graph"
      className="fixed inset-0 z-50 flex flex-col bg-zinc-950/95 backdrop-blur-sm"
    >
      {/* slim actions-only bar — BrainView renders its own title,
          description and toolbar; repeating them here would double the
          chrome above the graph */}
      <div className="flex items-center justify-end gap-2 border-b border-zinc-800 bg-zinc-950 px-4 py-2 sm:px-6">
        <span className="mr-auto hidden items-center gap-2 text-[11px] text-zinc-500 sm:flex">
          <BrainCircuit className="h-3.5 w-3.5 shrink-0 text-violet-400" aria-hidden />
          the graph behind every profile, trope and story — close to return to where you launched it
        </span>
        <Button
          asChild
          size="sm"
          variant="outline"
          className="h-8 border-zinc-700 bg-zinc-900 text-xs text-zinc-300 hover:border-amber-500/50 hover:text-amber-300"
        >
          <a href="/api/brain?mode=vault" download="animated-casting-vault-brain.zip">
            <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Obsidian vault
          </a>
        </Button>
        <Button
          size="icon"
          variant="outline"
          onClick={closeBrain}
          aria-label="Close the Brain"
          className="h-8 w-8 border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-500"
        >
          <X className="h-4 w-4" aria-hidden />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <BrainView />
      </div>
    </div>
  );
}
