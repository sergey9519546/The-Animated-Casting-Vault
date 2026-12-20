'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Dialog, DialogContent, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { VisuallyHidden } from '@radix-ui/react-visually-hidden';
import {
  FlaskConical, Search, Zap, Swords, Minus, Plus, RotateCcw, ArrowLeftRight,
} from 'lucide-react';
import { Input } from '@/components/ui/input';
import { useLibrary } from '@/store/library';
import { Monogram } from './monogram';
import { FetchError } from './fetch-error';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { ALIGNMENT_META, type CharacterSummary } from '@/lib/types';
import { ARCHETYPE_GROUPS } from '@/lib/archetype';
import { useCharacterSuggest } from '@/hooks/use-character-suggest';
import type { ChemistryMember, ChemistryResponse, ChemistrySignal } from '@/app/api/chemistry/route';

/** Debounced partner search — same cadence as the header search. */
const DEBOUNCE_MS = 300;
const SUGGEST_LIMIT = 8;

const shortName = (n?: string | null) => String(n || '').split(' / ')[0];

/** Pair portrait — same chain as everywhere else: local file → BTVA
 *  hotlink → monogram (a broken img must never leave an empty dark box). */
function PairPortrait({ src, fallback, name, franchise }: {
  src: string | null; fallback: string | null; name: string; franchise?: string | null;
}) {
  const [broken, setBroken] = useState(false);
  const [fbBroken, setFbBroken] = useState(false);
  const useSrc = !src || broken ? (fallback && !fbBroken ? fallback : null) : src;
  if (!useSrc) return <Monogram name={name} franchise={franchise} />;
  return (
    <img
      src={useSrc}
      alt={name}
      loading="lazy"
      onError={() => (src && !broken ? setBroken(true) : setFbBroken(true))}
      className="h-full w-full object-cover object-top"
    />
  );
}

/** One half of the readout — portrait, alignment, archetype, role label. */
function MiniProfile({ m }: { m: ChemistryMember }) {
  const align = ALIGNMENT_META[m.alignment] || ALIGNMENT_META.unknown;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg border border-zinc-800 bg-zinc-900/40 p-2.5">
      <span className="h-14 w-14 shrink-0 overflow-hidden rounded-md bg-zinc-800">
        <PairPortrait src={m.imagePath} fallback={m.btvaImage} name={m.name} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-serif text-[13px] font-semibold leading-tight text-zinc-100">
          {shortName(m.name)}
        </span>
        <span className={cn('mt-0.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider', align.color)}>
          <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', align.dot)} aria-hidden /> {align.label}
        </span>
        <span className="mt-0.5 block truncate text-[10.5px] text-zinc-500">
          {ARCHETYPE_GROUPS[m.archetype] || m.archetype}
        </span>
        {m.roleType && (
          <span className="block truncate text-[10px] italic text-zinc-600" title={m.roleType}>{m.roleType}</span>
        )}
      </span>
    </div>
  );
}

/** Signal card chrome per status — spark heats amber, friction flares rose,
 *  neutral stays zinc (the app's card baseline). */
const SIGNAL_META: Record<ChemistrySignal['status'], { icon: typeof Zap; card: string; label: string }> = {
  spark: { icon: Zap, card: 'border-amber-500/30 bg-amber-500/[0.06]', label: 'text-amber-300/90' },
  friction: { icon: Swords, card: 'border-rose-500/30 bg-rose-500/[0.06]', label: 'text-rose-300/90' },
  neutral: { icon: Minus, card: 'border-zinc-800 bg-zinc-900/40', label: 'text-zinc-500' },
};

/**
 * Pair chemistry check — the exploratory companion to the desk's whole-cast
 * readout. Opened from a character page: the page's character is the anchor,
 * the writer picks any other vault character, and /api/chemistry answers with
 * five deterministic signals (shared stories, canon opposition, trope DNA,
 * role chemistry, fan gravity) plus a verdict — all BEFORE either
 * character is pinned to the desk.
 */
export function ChemistryCheck({ open, onOpenChange, baseSlug }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  baseSlug: string;
}) {
  const addSlugsToCast = useLibrary(s => s.addSlugsToCast);

  // anchor identity (summary fetch) — the picker shows who we're testing
  // against even before a readout exists
  const [anchor, setAnchor] = useState<CharacterSummary | null>(null);
  const [partner, setPartner] = useState<CharacterSummary | null>(null);
  const [query, setQuery] = useState('');
  // debounced partner suggestions — the shared seq-guarded hook. An empty
  // query isn't an error: the API then ranks the whole vault by tier + show
  // count, a sensible "start here" shelf of marquee characters before the
  // writer types. The roster endpoint clamps pageSize to a 12 minimum — the
  // hook trims back to the picker's shelf size after dropping the anchor.
  const sugs = useCharacterSuggest(query, {
    limit: SUGGEST_LIMIT,
    enabled: open && !partner,
    allowEmpty: true,
    exclude: baseSlug,
    debounceMs: DEBOUNCE_MS,
  });
  const [data, setData] = useState<ChemistryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  // stale-response guards (slug swaps, rapid partner changes, retries);
  // the suggest hook owns its own sequence guard internally
  const anchorSeq = useRef(0);
  const chemSeq = useRef(0);

  // a new anchor character means a whole new check — drop the old partner
  // and readout (runs on mount too, where the state is already empty, so it
  // costs nothing). The suggest hook refreshes itself: `exclude` (the new
  // anchor) is one of its effect deps.
  useEffect(() => {
    setPartner(null);
    setQuery('');
    setData(null);
    setFailed(false);
  }, [baseSlug]);

  // anchor summary — one light fetch the first time the dialog opens for
  // this character; the roster endpoint answers in the requested order
  useEffect(() => {
    if (!open || anchor?.slug === baseSlug) return;
    const seq = ++anchorSeq.current;
    (async () => {
      try {
        const res = await fetch(`/api/characters?slugs=${encodeURIComponent(baseSlug)}`);
        if (!res.ok) return;
        const d = await res.json();
        if (seq === anchorSeq.current) setAnchor((d.characters || [])[0] ?? null);
      } catch { /* anchor chip is decorative — the check works without it */ }
    })();
  }, [open, baseSlug, anchor?.slug]);

  // the readout itself — fetched once a partner is standing opposite the
  // anchor (retry bumps the token; reopening refetches, which is cheap)
  useEffect(() => {
    if (!open || !partner) return;
    const seq = ++chemSeq.current;
    setLoading(true);
    setFailed(false);
    (async () => {
      try {
        const res = await fetch(`/api/chemistry?slugs=${encodeURIComponent(baseSlug)},${encodeURIComponent(partner.slug)}`);
        const d = await res.json();
        if (seq !== chemSeq.current) return;
        if (!res.ok) throw new Error('chemistry request failed');
        setData(d as ChemistryResponse);
      } catch {
        if (seq === chemSeq.current) {
          setFailed(true);
          setData(null);
        }
      } finally {
        if (seq === chemSeq.current) setLoading(false);
      }
    })();
  }, [open, partner, baseSlug, retryToken]);

  const pickPartner = (c: CharacterSummary) => {
    setPartner(c);
    setQuery('');
  };

  const resetPartner = () => {
    setPartner(null);
    setData(null);
    setFailed(false);
  };

  // pin the proven pair in one gesture — addSlugsToCast hydrates full
  // summaries so the desk gets portraits + role labels, not bare slugs
  const addBoth = () => {
    if (!partner) return;
    void addSlugsToCast([baseSlug, partner.slug]).then(n => {
      const a = shortName(data?.pair[0]?.name ?? anchor?.name);
      const b = shortName(partner.name);
      if (n >= 2) toast.success(`${a} and ${b} pinned to your cast`);
      else if (n === 1) toast.success(`One of the pair was already on your desk — the other is pinned`);
      else toast(`${a} and ${b} are already on your desk`);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] gap-0 overflow-y-auto border-zinc-800 bg-zinc-950 p-0 text-zinc-200 sm:max-w-lg md:max-w-xl">
        <VisuallyHidden>
          <DialogTitle>Chemistry check</DialogTitle>
        </VisuallyHidden>
        <DialogDescription asChild>
          <div className="sr-only">Test how two characters mesh before pinning either to the cast.</div>
        </DialogDescription>

        {/* header — what this dialog is, in one line */}
        <div className="border-b border-zinc-800/70 px-5 py-4">
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-amber-500/90">
            <FlaskConical className="h-3.5 w-3.5" aria-hidden /> Chemistry check
          </div>
          <p className="mt-1 text-[11.5px] leading-relaxed text-zinc-500">
            Test how any two characters mesh before pinning either — shared stories, canon opposition, trope DNA.
          </p>
        </div>

        <div className="px-5 py-4">
          {/* ---- pick phase: anchor + debounced partner search ---- */}
          {!partner && (
            <div className="space-y-3">
              <div className="flex items-center gap-2.5 rounded-lg border border-zinc-800 bg-zinc-900/40 p-2.5">
                <span className="h-11 w-11 shrink-0 overflow-hidden rounded-md bg-zinc-800">
                  {anchor && (
                    <PairPortrait
                      src={anchor.imagePath}
                      fallback={anchor.btvaImage}
                      name={anchor.name}
                      franchise={anchor.franchise}
                    />
                  )}
                </span>
                <div className="min-w-0">
                  <p className="text-[9.5px] font-bold uppercase tracking-[0.18em] text-amber-500/90">Anchor</p>
                  <p className="truncate text-[13px] font-semibold text-zinc-200">
                    {anchor ? anchor.name : 'Loading…'}
                  </p>
                </div>
              </div>

              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-600" aria-hidden />
                <Input
                  type="search"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && sugs.length > 0) { e.preventDefault(); pickPartner(sugs[0]); }
                  }}
                  placeholder="Search the vault for a partner…"
                  aria-label="Search for a character to check chemistry against"
                  className="h-11 border-zinc-800 bg-zinc-900/70 pl-9 text-[13px] text-zinc-200 placeholder:text-zinc-500 focus-visible:border-amber-500/50 focus-visible:ring-amber-500/30"
                />
              </div>

              <ul role="listbox" aria-label="Partner suggestions" className="scrollbar-thin max-h-64 space-y-1 overflow-y-auto p-0.5">
                {sugs.map(c => {
                  const align = ALIGNMENT_META[c.alignment] || ALIGNMENT_META.unknown;
                  return (
                    <li key={c.slug}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={false}
                        onClick={() => pickPartner(c)}
                        aria-label={`Check chemistry with ${c.name}`}
                        className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-amber-500/[0.07]"
                      >
                        <span className="h-9 w-9 shrink-0 overflow-hidden rounded-md bg-zinc-800">
                          <PairPortrait src={c.imagePath} fallback={c.btvaImage} name={c.name} franchise={c.franchise} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12.5px] font-medium text-zinc-200">{c.name}</span>
                          <span className="flex items-center gap-1 text-[10px] text-zinc-500">
                            <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', align.dot)} aria-hidden />
                            {align.label} · {c.showCount} titles
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
                {sugs.length === 0 && query.trim() && (
                  <li className="rounded-lg border border-dashed border-zinc-800 p-3 text-center text-[12px] italic text-zinc-500">
                    Nobody in the vault matches “{query.trim()}”.
                  </li>
                )}
              </ul>
            </div>
          )}

          {/* ---- readout phase: pair, signals, verdict, actions ---- */}
          {partner && loading && (
            <div className="animate-pulse space-y-3" aria-busy="true" aria-label="Running the chemistry check">
              <div className="flex gap-2">
                <div className="h-[88px] flex-1 rounded-lg bg-zinc-800/50" />
                <div className="h-[88px] flex-1 rounded-lg bg-zinc-800/50" />
              </div>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {[0, 1, 2, 3, 4, 5].map(i => (
                  <div key={i} className="h-16 rounded-lg bg-zinc-800/40" />
                ))}
              </div>
              <div className="h-14 rounded-lg bg-zinc-800/30" />
            </div>
          )}

          {partner && !loading && failed && (
            <FetchError
              title="The chemistry check didn't load"
              message="The pair readout could not be reached. The request failed or was interrupted."
              onRetry={() => setRetryToken(t => t + 1)}
            />
          )}

          {partner && !loading && !failed && data && (
            <div className="space-y-3">
              {/* the pair — anchor left, partner right (stacked on phones) */}
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <MiniProfile m={data.pair[0]} />
                <span className="flex h-7 w-7 shrink-0 rotate-90 items-center justify-center self-center rounded-full border border-zinc-800 bg-zinc-900 text-zinc-500 sm:rotate-0" aria-hidden>
                  <ArrowLeftRight className="h-3.5 w-3.5" />
                </span>
                <MiniProfile m={data.pair[1]} />
              </div>

              {/* signals — one card each, status-tinted */}
              <div className="grid gap-1.5 sm:grid-cols-2">
                {data.signals.map(s => {
                  const meta = SIGNAL_META[s.status];
                  const Icon = meta.icon;
                  return (
                    <div key={s.key} className={cn('rounded-lg border p-2.5', meta.card)}>
                      <div className="flex items-center gap-1.5">
                        <Icon className={cn('h-3 w-3 shrink-0', meta.label)} aria-hidden />
                        <span className={cn('text-[10px] font-bold uppercase tracking-[0.14em]', meta.label)}>
                          {s.label}
                        </span>
                        <span className="sr-only"> — {s.status}</span>
                      </div>
                      <p className="mt-1 text-[11.5px] leading-relaxed text-zinc-300">{s.detail}</p>
                    </div>
                  );
                })}
              </div>

              {/* verdict — the writers'-room bottom line */}
              <blockquote className="rounded-lg border border-amber-500/20 bg-amber-500/[0.06] p-3.5 font-serif text-[13.5px] italic leading-relaxed text-zinc-100">
                “{data.verdict}”
              </blockquote>

              {/* actions — pin the pair, or run it again with someone else */}
              <div className="flex flex-col gap-2 pt-1 sm:flex-row">
                <button
                  type="button"
                  onClick={addBoth}
                  aria-label={`Add ${shortName(data.pair[0].name)} and ${shortName(data.pair[1].name)} to the casting desk`}
                  className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-amber-500 text-[12px] font-semibold text-zinc-950 transition-colors hover:bg-amber-400"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden /> Add both to the desk
                </button>
                <button
                  type="button"
                  onClick={resetPartner}
                  aria-label="Pick a different partner for the chemistry check"
                  className="flex h-10 items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 text-[12px] font-semibold text-zinc-300 transition-colors hover:border-amber-500/40 hover:text-amber-300"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Pick someone else
                </button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
