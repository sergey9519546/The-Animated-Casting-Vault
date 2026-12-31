'use client';

import { useEffect, useState } from 'react';
import {
  Scale, TrendingUp, TrendingDown, Users, Dna, Clapperboard, Loader2,
  Sigma, BookOpen, ChevronRight, Landmark,
} from 'lucide-react';
import { useLibrary } from '@/store/library';
import { cn } from '@/lib/utils';
import { Monogram } from './monogram';
import { FetchError } from './fetch-error';
import { SHOW_META, type LedgerCharLite, type LedgerDuo, type LedgerMagnet, type LedgerTrope } from '@/lib/types';

/**
 * The Ledger — the vault's accounting office. All seven other views let you
 * browse what the canon IS; this one reads what the canon SCORED. Every
 * episode carries an IMDb rating and a linked cast sheet, so the numbers are
 * deterministic — computed from the archive itself, never generated, never
 * voted on by us. Four boards: rating magnets, proven duos, trope × quality,
 * and the counterweights at the quiet end of the curve.
 */

/** 44px portrait with monogram fallback — same chain as the fan boards. */
function Portrait({ c, size = 'h-11 w-11' }: { c: LedgerCharLite; size?: string }) {
  const [broken, setBroken] = useState(false);
  const src = broken ? null : (c.imagePath || c.btvaImage || null);
  return (
    <div className={cn('shrink-0 overflow-hidden rounded-md border border-zinc-800 bg-zinc-900', size)}>
      {src ? (
        <img src={src} alt="" loading="lazy" onError={() => setBroken(true)} className="h-full w-full object-cover object-top" />
      ) : (
        <Monogram name={c.name} franchise={c.franchise} />
      )}
    </div>
  );
}

function rankTone(rank: number): string {
  if (rank === 1) return 'text-amber-300';
  if (rank === 2) return 'text-zinc-300';
  if (rank === 3) return 'text-amber-600';
  return 'text-zinc-500';
}

function BoardHeader({
  icon: Icon, kicker, title, note,
}: {
  icon: typeof Users; kicker: string; title: string; note: string;
}) {
  return (
    <div className="mb-3">
      <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-amber-400/80">
        <Icon className="h-3 w-3" aria-hidden /> {kicker}
      </p>
      <h2 className="mt-1 font-serif text-lg font-semibold text-zinc-100">{title}</h2>
      <p className="mt-0.5 max-w-2xl text-[12px] leading-relaxed text-zinc-500">{note}</p>
    </div>
  );
}

function DeltaBadge({ delta }: { delta: number }) {
  const positive = delta >= 0;
  return (
    <span
      className={cn(
        'flex shrink-0 items-center gap-0.5 rounded-sm border px-1.5 py-px text-[11px] font-bold tabular-nums',
        positive
          ? 'border-amber-400/40 bg-amber-500/15 text-amber-300'
          : 'border-zinc-600/60 bg-zinc-800/60 text-zinc-400',
      )}
      title={positive
        ? 'avg rating of this character\'s linked episodes vs their shows\' baseline'
        : 'below their shows\' baseline'}
    >
      {positive ? <TrendingUp className="h-3 w-3" aria-hidden /> : <TrendingDown className="h-3 w-3" aria-hidden />}
      {positive ? '+' : ''}{delta.toFixed(2)}
    </span>
  );
}

/** One magnet / counterweight row — opens the character page on click. */
function MagnetRow({ m, rank, negative }: { m: LedgerMagnet; rank: number; negative?: boolean }) {
  const openCharacterPage = useLibrary(s => s.openCharacterPage);
  const showLine = m.shows.length > 0 ? ` on ${m.shows[0]}` : '';
  return (
    <button
      type="button"
      onClick={() => openCharacterPage(m.slug)}
      aria-label={`Open ${m.name}: ${m.eps} linked episodes average ${m.avg.toFixed(1)} versus a ${m.base.toFixed(1)} show baseline`}
      className="group flex w-full items-center gap-2.5 rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-2.5 text-left transition-colors hover:border-amber-500/30 hover:bg-zinc-900/80"
    >
      <span className={cn('w-6 shrink-0 text-center font-serif text-sm font-bold tabular-nums', negative ? 'text-zinc-600' : rankTone(rank))}>
        {rank}
      </span>
      <Portrait c={m} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-semibold leading-tight text-zinc-100 group-hover:text-amber-200">
          {m.name}
        </span>
        <span className="mt-0.5 block truncate text-[10.5px] leading-tight text-zinc-500">
          {m.eps} linked episodes · avg {m.avg.toFixed(1)} vs {m.base.toFixed(1)} base{showLine}
        </span>
      </span>
      <DeltaBadge delta={m.delta} />
    </button>
  );
}

/** One duo member chip — portrait + name, opens the character page. */
function DuoMember({ c }: { c: LedgerCharLite }) {
  const openCharacterPage = useLibrary(s => s.openCharacterPage);
  return (
    <button
      type="button"
      onClick={() => openCharacterPage(c.slug)}
      aria-label={`Open ${c.name}'s profile`}
      className="group flex min-w-0 items-center gap-2 text-left"
    >
      <Portrait c={c} size="h-9 w-9" />
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-semibold leading-tight text-zinc-100 group-hover:text-amber-200">
          {c.name}
        </span>
        <span className="block text-[10px] uppercase tracking-wide text-zinc-600">
          {c.tier === 'main' ? 'lead' : c.tier}
        </span>
      </span>
    </button>
  );
}

/** One proven-duo card — both members clickable, best shared episode deep-links
 *  into Stories via the server-side (show, episode id) join. */
function DuoCard({ d, rank }: { d: LedgerDuo; rank: number }) {
  const openStoryEpisode = useLibrary(s => s.openStoryEpisode);
  return (
    <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-3 transition-colors hover:border-amber-500/25">
      <div className="flex items-center gap-2">
        <span className={cn('w-6 shrink-0 text-center font-serif text-sm font-bold tabular-nums', rankTone(rank))}>
          {rank}
        </span>
        <DuoMember c={d.a} />
        <span aria-hidden className="px-0.5 text-[13px] font-semibold text-zinc-600">×</span>
        <DuoMember c={d.b} />
      </div>
      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-zinc-800/70 pt-2">
        <span className="text-[11px] tabular-nums text-zinc-400">
          {d.shared} shared episodes · avg <span className="font-bold text-amber-300">{d.avg.toFixed(1)}</span>
        </span>
        {d.best && (
          <button
            type="button"
            onClick={() => openStoryEpisode(d.best!.show, d.best!.epId)}
            aria-label={`Open their best shared episode, ${d.best.title}, rated ${d.best.rating.toFixed(1)} on IMDb`}
            className="flex min-w-0 items-center gap-1 rounded-sm border border-zinc-700/70 bg-zinc-800/50 px-1.5 py-px text-[10.5px] font-medium text-zinc-300 transition-colors hover:border-amber-400/50 hover:text-amber-300"
          >
            <Clapperboard className="h-2.5 w-2.5 shrink-0" aria-hidden />
            <span className="truncate">“{d.best.title}” · {d.best.rating.toFixed(1)}</span>
          </button>
        )}
      </div>
    </div>
  );
}

/** One trope × quality row — the trope opens its Codex entry, the example
 *  episode deep-links into Stories. */
function TropeRow({ t, rank }: { t: LedgerTrope; rank: number }) {
  const openTrope = useLibrary(s => s.openTrope);
  const openStoryEpisode = useLibrary(s => s.openStoryEpisode);
  return (
    <div className="group flex w-full items-center gap-2.5 rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-2.5 transition-colors hover:border-amber-500/30 hover:bg-zinc-900/80">
      <span className={cn('w-6 shrink-0 text-center font-serif text-sm font-bold tabular-nums', rankTone(rank))}>
        {rank}
      </span>
      <button
        type="button"
        onClick={() => openTrope(t.key, t.title)}
        aria-label={`Open ${t.title} in the Trope Codex`}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
      >
        <Dna className="h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1 truncate text-[13px] font-semibold leading-tight text-zinc-100 group-hover:text-amber-200">
            <span className="truncate">{t.title}</span>
            <ChevronRight className="h-3 w-3 shrink-0 text-zinc-600" aria-hidden />
          </span>
          <span className="mt-0.5 block text-[10.5px] leading-tight text-zinc-500">
            {t.count} tagged episodes · avg {t.avg.toFixed(1)}
          </span>
        </span>
      </button>
      {t.example && (
        <button
          type="button"
          onClick={() => openStoryEpisode(t.example!.show, t.example!.epId)}
          aria-label={`Open a top episode carrying this trope, ${t.example.title}`}
          className="hidden min-w-0 items-center gap-1 rounded-sm border border-zinc-700/70 bg-zinc-800/50 px-1.5 py-px text-[10.5px] font-medium text-zinc-300 transition-colors hover:border-amber-400/50 hover:text-amber-300 sm:flex"
        >
          <Clapperboard className="h-2.5 w-2.5 shrink-0" aria-hidden />
          <span className="truncate max-w-40">“{t.example.title}” · {t.example.rating.toFixed(1)}</span>
        </button>
      )}
      <span
        className="flex shrink-0 items-center rounded-sm border border-emerald-400/30 bg-emerald-500/10 px-1.5 py-px text-[11px] font-bold tabular-nums text-emerald-300"
        title="avg rating of episodes carrying this trope ÷ corpus average"
      >
        ×{t.lift.toFixed(2)}
      </span>
    </div>
  );
}

function LedgerSkeleton() {
  return (
    <div className="flex flex-col gap-8" role="status" aria-label="The Ledger is being computed">
      <div className="h-24 animate-pulse rounded-xl bg-zinc-900/70" />
      {[0, 1, 2, 3].map(i => (
        <div key={i}>
          <div className="mb-3 h-10 w-64 animate-pulse rounded-lg bg-zinc-900/70" />
          <div className="grid gap-3 md:grid-cols-2">
            {[0, 1, 2, 3].map(j => (
              <div key={j} className="h-16 animate-pulse rounded-lg bg-zinc-900/50" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function Ledger() {
  const ledger = useLibrary(s => s.ledger);
  const loading = useLibrary(s => s.ledgerLoading);
  const fetchLedger = useLibrary(s => s.fetchLedger);
  const error = useLibrary(s => s.errors.ledger);

  useEffect(() => { void fetchLedger(); }, [fetchLedger]);

  if (!ledger) {
    if (loading) return <LedgerSkeleton />;
    return (
      <FetchError
        title="The Ledger could not be balanced"
        message={error || 'The canon numbers are not loading right now.'}
        onRetry={() => void fetchLedger()}
      />
    );
  }

  const { methodology } = ledger;
  // 2026-12-31: unified with the formatVotes form used everywhere else
  // (voice-cast, tonight-picks, story-browser, character-page): "837.2k"
  const votesK = methodology.counts.votes >= 1000
    ? `${(methodology.counts.votes / 1000).toFixed(1)}k`
    : String(methodology.counts.votes);

  return (
    <div className="flex flex-col gap-9">
      {/* ---- the office door ---- */}
      <header>
        <div className="flex items-center gap-3.5">
          <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-amber-500/40 bg-gradient-to-br from-amber-500/20 to-zinc-900">
            <Scale className="h-5 w-5 text-amber-400" aria-hidden />
          </div>
          <div>
            <h1 className="font-serif text-2xl font-semibold tracking-tight text-zinc-50">The Ledger</h1>
            <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500">
              the vault&apos;s accounting office — what the canon scored, not what we think of it
            </p>
          </div>
        </div>
        <p className="mt-3.5 max-w-3xl text-[13px] leading-relaxed text-zinc-400">
          Every episode in the archive carries an IMDb rating and a linked cast sheet, so the canon can be
          audited like a set of books: who draws a crowd when they visit, which pairs share episodes that
          rate, and which story patterns the best episodes keep reaching for. No taste, no polling — only
          what the episodes themselves scored.
        </p>
        <div className="mt-3.5 flex flex-wrap items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400">
          <span className="rounded-sm border border-zinc-700/70 bg-zinc-800/50 px-2 py-1">{methodology.counts.rated} rated episodes</span>
          <span className="rounded-sm border border-zinc-700/70 bg-zinc-800/50 px-2 py-1">{votesK} IMDb votes</span>
          <span className="rounded-sm border border-zinc-700/70 bg-zinc-800/50 px-2 py-1">{methodology.counts.appearanceRecords} cast links</span>
          <span className="rounded-sm border border-zinc-700/70 bg-zinc-800/50 px-2 py-1">{methodology.counts.duosIndexed.toLocaleString('en-US')} duos indexed</span>
        </div>
      </header>

      {/* ---- board 1: draws a crowd ---- */}
      <section aria-labelledby="ledger-magnets">
        <BoardHeader
          icon={TrendingUp}
          kicker="Board I · Rating magnets"
          title="Draws a Crowd"
          note="Named characters whose linked episodes run furthest above the baseline of the shows they appear in. Show leads sit out — they appear in everything, so their average is the baseline itself."
        />
        <ol className="grid gap-3 md:grid-cols-2">
          {ledger.magnets.map((m, i) => (
            <li key={m.slug}><MagnetRow m={m} rank={i + 1} /></li>
          ))}
        </ol>
      </section>

      {/* ---- board 2: proven duos ---- */}
      <section aria-labelledby="ledger-duos">
        <BoardHeader
          icon={Users}
          kicker="Board II · Screen chemistry, measured"
          title="Proven Duos"
          note="Pairs with three or more shared episodes, ranked by how well those shared episodes rate. The best shared episode deep-links straight into Stories."
        />
        <ol className="grid gap-3 md:grid-cols-2">
          {ledger.duos.map((d, i) => (
            <li key={`${d.a.slug}|${d.b.slug}`}><DuoCard d={d} rank={i + 1} /></li>
          ))}
        </ol>
      </section>

      {/* ---- board 3: tropes × quality ---- */}
      <section aria-labelledby="ledger-tropes">
        <BoardHeader
          icon={Sigma}
          kicker="Board III · Story patterns that pay"
          title="What the Best Episodes Reach For"
          note="Tropes tagged on eight or more episodes, ranked by lift — how far above the corpus average episodes carrying the trope run."
        />
        <ol className="flex flex-col gap-2.5">
          {ledger.tropes.map((t, i) => (
            <li key={t.key}><TropeRow t={t} rank={i + 1} /></li>
          ))}
        </ol>
      </section>

      {/* ---- board 4: counterweights ---- */}
      {ledger.counterweights.length > 0 && (
        <section aria-labelledby="ledger-counterweights">
          <BoardHeader
            icon={TrendingDown}
            kicker="Board IV · The other side of the curve"
            title="The Quiet Side"
            note="The same measurement, the other direction — characters whose linked episodes run below their shows' baselines. Smaller samples, gentler claims; the room just runs a little quieter."
          />
          <ol className="grid gap-3 md:grid-cols-2">
            {ledger.counterweights.map((m, i) => (
              <li key={m.slug}><MagnetRow m={m} rank={i + 1} negative /></li>
            ))}
          </ol>
        </section>
      )}

      {/* ---- methodology ---- */}
      <section
        aria-labelledby="ledger-methodology"
        className="rounded-xl border border-zinc-800 bg-zinc-900/30 p-4 sm:p-5"
      >
        <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-zinc-400">
          <Landmark className="h-3 w-3" aria-hidden /> How the books are kept
        </p>
        <p className="mt-2 text-[12px] leading-relaxed text-zinc-500">{methodology.blurb}</p>
        <div className="mt-3.5 grid gap-4 sm:grid-cols-2">
          <div>
            <p className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wider text-zinc-400">
              <BookOpen className="h-3 w-3" aria-hidden /> Gates
            </p>
            <ul className="mt-1.5 flex flex-col gap-1.5">
              {methodology.gates.map(g => (
                <li key={g} className="text-[11.5px] leading-relaxed text-zinc-500">{g}</li>
              ))}
            </ul>
          </div>
          <div>
            <p className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wider text-zinc-400">
              <Clapperboard className="h-3 w-3" aria-hidden /> Sources
            </p>
            <ul className="mt-1.5 flex flex-col gap-1.5">
              {methodology.sources.map(s => (
                <li key={s} className="text-[11.5px] leading-relaxed text-zinc-500">{s}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* loading veil for a silent refetch (never blocks the boards) */}
      {loading && (
        <p className="flex items-center justify-center gap-1.5 text-[11px] text-zinc-600" role="status">
          <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> recomputing the books…
        </p>
      )}
    </div>
  );
}
