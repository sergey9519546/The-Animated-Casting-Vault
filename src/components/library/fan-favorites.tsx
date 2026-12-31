'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Flame, Trophy, Loader2, Skull, Shield, Sparkles, Ghost, Dna,
  Star, ChevronRight, Medal, Clapperboard, Search, Users,
  AlertTriangle, RotateCw, Newspaper,
} from 'lucide-react';
import { useLibrary } from '@/store/library';
import { useInfiniteScroll } from '@/hooks/use-character-suggest';
import { cn } from '@/lib/utils';
import { Monogram } from './monogram';
import { FetchError } from './fetch-error';
import type { FanEpisode, FanRow } from '@/lib/types';

/**
 * Fan Favorites view — the leaderboard of the researched fan rating system.
 * Every score is a 0–100 composite of IMDb episode quality (34%), fan buzz
 * from TVTropes audience reactions + fan-press citations (30%), character
 * depth (18%) and prominence (18%). The boards answer the three questions
 * the research set out to settle: which characters, villains and one-off
 * guests do fans love the most — and which tropes do those favorites carry.
 */

const SIGNAL_NAMES: Record<string, string> = {
  EnsembleDarkhorse: 'Ensemble Dark Horse',
  EvilIsCool: 'Evil Is Cool',
  LoveToHate: 'Love to Hate',
  MemeticBadass: 'Memetic Badass',
  MemeticMutation: 'Memetic Mutation',
  JerkassWoobie: 'Jerkass Woobie',
  TheWoobie: 'The Woobie',
  TheScrappy: 'The Scrappy',
  CreatorsPet: "Creator's Pet",
  BaseBreakingCharacter: 'Base-Breaking Character',
  BadassDecay: 'Badass Decay',
};

function prettySignal(s: string): string {
  if (SIGNAL_NAMES[s]) return SIGNAL_NAMES[s];
  return s.replace(/^neg_/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
}

/** One-line "why fans love them" evidence under each leaderboard entry. */
function evidenceOf(row: FanRow): string {
  const bits: string[] = [];
  if (row.ep?.topTitle && row.ep?.top) bits.push(`“${row.ep.topTitle}” · IMDb ${row.ep.top.toFixed(1)}`);
  else if (row.ep?.avg) bits.push(`IMDb avg ${row.ep.avg.toFixed(1)}`);
  const pos = row.signals.filter(s => !s.startsWith('neg_')).slice(0, 2).map(prettySignal);
  bits.push(...pos);
  return bits.join(' · ') || 'Vault deep cut';
}

/** 44px portrait with monogram fallback for the compact leaderboard rows. */
function Portrait({ row, size = 'h-11 w-11' }: { row: FanRow; size?: string }) {
  const [broken, setBroken] = useState(false);
  const src = broken ? null : (row.imagePath || row.btvaImage || null);
  return (
    <div className={cn('shrink-0 overflow-hidden rounded-md border border-zinc-800 bg-zinc-900', size)}>
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          onError={() => setBroken(true)}
          className="h-full w-full object-cover object-top"
        />
      ) : (
        <Monogram name={row.name} franchise={row.franchise} />
      )}
    </div>
  );
}

function scoreBadgeTone(score: number, label: string | null): string {
  if (label === 'Cult Favorite') return 'border-violet-400/40 bg-violet-500/15 text-violet-300';
  if (score >= 78) return 'border-amber-400/40 bg-amber-500/15 text-amber-300';
  if (score >= 66) return 'border-orange-400/30 bg-orange-500/10 text-orange-300';
  return 'border-zinc-600/60 bg-zinc-800/60 text-zinc-300';
}

/** One fan-favorite episode row — the story the scores anchor on. The row
 *  opens the EPISODE in Stories via the API's server-side (show, id) join;
 *  the anchor character stays one click away as the right-hand chip. */
function EpisodeRow({ ep, rank, onOpen }: { ep: FanEpisode; rank: number; onOpen: (slug: string) => void }) {
  const name = ep.name.split(' / ')[0];
  const openEpisode = () => {
    // the API pre-joins each episode to its exact (show, id) pair, so the
    // deep link fires straight into Stories. The join is built server-side
    // (the old client-side title match searched the loaded episode archive,
    // which is empty until the Stories view is visited — fresh sessions fell
    // through to the character popup). Older payloads / unjoined titles keep
    // the title match, then the anchor character, as fallbacks.
    const s = useLibrary.getState();
    if (ep.show && ep.epId) {
      s.openStoryEpisode(ep.show, ep.epId);
      return;
    }
    const hit = s.episodes.find(e => e.title === ep.title);
    if (hit) s.openStoryEpisode(hit.show, hit.id);
    else onOpen(ep.slug);
  };
  return (
    <div className="group flex w-full items-center gap-2.5 rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-2.5 transition-colors hover:border-amber-500/30 hover:bg-zinc-900/80">
      <span
        className={cn(
          'w-6 shrink-0 text-center font-serif text-sm font-bold tabular-nums',
          rank === 1 ? 'text-amber-300' : rank === 2 ? 'text-zinc-300' : rank === 3 ? 'text-amber-600' : 'text-zinc-500'
        )}
      >
        {rank}
      </span>
      <button
        type="button"
        onClick={openEpisode}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
        aria-label={`Open episode ${ep.title}, rated ${ep.rating.toFixed(1)} on IMDb, in Stories`}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-semibold leading-tight text-zinc-100 group-hover:text-amber-200">
            {ep.title}
          </span>
          <span className="mt-0.5 flex items-center gap-1 text-[10.5px] leading-tight text-zinc-500">
            <Clapperboard className="h-2.5 w-2.5 shrink-0" aria-hidden />
            <span className="truncate">fan-favorite episode</span>
            <span className="shrink-0 rounded-sm border border-zinc-700/70 bg-zinc-800/50 px-1 py-px text-[8.5px] font-bold uppercase tracking-wider text-zinc-400">
              {ep.tier === 'guest' ? 'one-off' : ep.tier}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-0.5 rounded-sm border border-amber-400/40 bg-amber-500/15 px-1.5 py-px text-[11px] font-bold tabular-nums text-amber-300">
          <Star className="h-2.5 w-2.5" aria-hidden />
          {ep.rating.toFixed(1)}
        </span>
        <ChevronRight className="h-3 w-3 shrink-0 text-zinc-600 transition-colors group-hover:text-amber-400" aria-hidden />
      </button>
      <button
        type="button"
        onClick={() => onOpen(ep.slug)}
        className="max-w-[110px] shrink-0 truncate rounded-sm border border-zinc-700/70 bg-zinc-800/50 px-1.5 py-1 text-[10px] font-medium text-zinc-400 transition-colors hover:border-amber-500/40 hover:text-amber-300"
        aria-label={`Open ${name}'s profile`}
        title={`Anchored by ${name} — open their profile`}
      >
        {name}
      </button>
    </div>
  );
}

/** Parts-bar geometry: each segment's WIDTH is its weight in the composite
 *  (34/30/18/18 — the methodology split), so the strip always reads as "how
 *  the score is built"; the part VALUE (0-100) drives the segment's opacity,
 *  so a strong episodes component glows and a penalty-dimmed buzz component
 *  (The Scrappy) nearly vanishes. Colors come from the WEIGHT_COLORS map
 *  further down (shared with the methodology bar). */
const PART_SEGMENTS: Array<{ key: 'episodes' | 'buzz' | 'depth' | 'prominence'; pct: number }> = [
  { key: 'episodes', pct: 34 },
  { key: 'buzz', pct: 30 },
  { key: 'depth', pct: 18 },
  { key: 'prominence', pct: 18 },
];

/** Compact ranked row — rank number, portrait, name, evidence, score. */
function RankRow({ row, rank, onOpen }: { row: FanRow; rank?: number; onOpen: (slug: string) => void }) {
  const name = row.name.split(' / ')[0];
  const cult = row.fanLabel === 'Cult Favorite';
  const parts = row.parts || null;
  const quote = row.quote || null;
  return (
    <button
      type="button"
      onClick={() => onOpen(row.slug)}
      className={cn(
        'group flex w-full items-center gap-3 rounded-lg border p-2.5 text-left transition-colors',
        cult
          ? 'border-violet-500/20 bg-violet-500/[0.04] hover:border-violet-400/40 hover:bg-violet-500/10'
          : 'border-zinc-800/80 bg-zinc-900/40 hover:border-amber-500/30 hover:bg-zinc-900/80'
      )}
      aria-label={`Open ${row.name}, fan rating ${row.fanScore} out of 100`}
    >
      {rank !== undefined && (
        <span
          className={cn(
            'w-6 shrink-0 text-center font-serif text-sm font-bold tabular-nums',
            rank === 1 ? 'text-amber-300' : rank === 2 ? 'text-zinc-300' : rank === 3 ? 'text-amber-600' : 'text-zinc-500'
          )}
        >
          {rank}
        </span>
      )}
      <Portrait row={row} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="truncate text-[13px] font-semibold leading-tight text-zinc-100 group-hover:text-amber-200">
            {name}
          </span>
          {/* the label is never invisible anymore: phones get a compact color
              dot (violet = Cult Favorite, amber/orange = score band, zinc =
              the rest), sm+ keeps the full text badge alongside it */}
          {row.fanLabel && (
            <span className="flex shrink-0 items-center gap-1" title={row.fanLabel}>
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  cult
                    ? 'bg-violet-400'
                    : row.fanScore >= 78
                      ? 'bg-amber-400'
                      : row.fanScore >= 66
                        ? 'bg-orange-400'
                        : 'bg-zinc-500'
                )}
                aria-hidden
              />
              <span className="hidden rounded-sm border border-zinc-700/70 bg-zinc-800/50 px-1 py-px text-[8.5px] font-bold uppercase tracking-wider text-zinc-400 sm:inline">
                {row.fanLabel}
              </span>
            </span>
          )}
        </span>
        <span className="mt-0.5 block truncate text-[10.5px] leading-tight text-zinc-500">
          {row.shows.slice(0, 2).join(' · ')}
        </span>
        {/* evidence: the matched YMMV prose when the research kept one — the
            actual "why fans love them" in the fandom's own words (italic,
            two lines) — falling back to the composed signal line */}
        {quote ? (
          <span className="mt-0.5 block line-clamp-2 text-[10px] italic leading-snug text-amber-300/80">
            {quote}
          </span>
        ) : (
          <span className="mt-0.5 block truncate text-[10px] leading-tight text-amber-300/80">
            {evidenceOf(row)}
          </span>
        )}
        {/* the score's ingredients as a slim four-segment strip — one glance,
            four numbers, no extra chrome */}
        {parts && (
          <span
            className="mt-1 flex h-1 w-full overflow-hidden rounded-full bg-zinc-800/80"
            role="img"
            aria-label={`Score components out of 100: episodes ${parts.episodes}, buzz ${parts.buzz}, depth ${parts.depth}, prominence ${parts.prominence}`}
            title="episodes 34% · buzz 30% · depth 18% · prominence 18%"
          >
            {PART_SEGMENTS.map(seg => (
              <span
                key={seg.key}
                className={cn('h-full', WEIGHT_COLORS[seg.key] || WEIGHT_COLORS.__fallback)}
                style={{
                  width: `${seg.pct}%`,
                  // clamp: a handful of rows carry negative buzz penalties,
                  // which would compute a negative opacity — floor at faint
                  opacity: Math.min(1, Math.max(0.15, 0.15 + (parts[seg.key] / 100) * 0.85)),
                }}
              />
            ))}
          </span>
        )}
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        <span
          className={cn(
            'flex items-center gap-0.5 rounded-sm border px-1.5 py-px text-[11px] font-bold tabular-nums',
            scoreBadgeTone(row.fanScore, row.fanLabel)
          )}
        >
          {row.fanScore >= 78 && <Flame className="h-2.5 w-2.5" aria-hidden />}
          {row.fanScore}
        </span>
        {/* whole-ledger percentile, only for the genuinely rare (top quarter
            or better); rank 1 of 1,889 rounds to 0, rendered as "top <1%" */}
        {row.pct !== undefined && row.pct <= 25 && (
          <span className="rounded-sm border border-amber-500/30 bg-amber-500/10 px-1 text-[8.5px] font-bold tabular-nums text-amber-400/90">
            top {row.pct < 1 ? '<1' : row.pct}%
          </span>
        )}
        {/* press-cited — the fan-press corpus mentions (the research trail's
            30% buzz component has a paper trail; show it where it happened) */}
        {typeof row.articles === 'number' && row.articles > 0 && (
          <span
            title={`Cited ${row.articles}${row.articles === 1 ? ' time' : ' times'} in the fan-press corpus`}
            className="flex items-center gap-0.5 text-[9px] font-semibold tabular-nums text-zinc-500"
          >
            <Newspaper className="h-2.5 w-2.5" aria-hidden />{row.articles}
          </span>
        )}
        <ChevronRight className="h-3 w-3 text-zinc-600 transition-colors group-hover:text-amber-400" aria-hidden />
      </span>
    </button>
  );
}

/** Podium card for the overall top 3. */
function PodiumCard({ row, place, onOpen }: { row: FanRow; place: 1 | 2 | 3; onOpen: (slug: string) => void }) {
  const [broken, setBroken] = useState(false);
  const src = broken ? null : (row.imagePath || row.btvaImage || null);
  const name = row.name.split(' / ')[0];
  const tone =
    place === 1
      ? { medal: 'text-amber-300', ring: 'border-amber-500/50' }
      : place === 2
        ? { medal: 'text-zinc-300', ring: 'border-zinc-400/40' }
        : { medal: 'text-amber-700', ring: 'border-amber-800/50' };
  return (
    <button
      type="button"
      onClick={() => onOpen(row.slug)}
      className={cn(
        'group flex flex-col overflow-hidden rounded-xl border bg-zinc-900/50 text-left',
        tone.ring, place === 1 ? 'sm:order-2' : place === 2 ? 'sm:order-1' : 'sm:order-3'
      )}
      aria-label={`Open ${row.name}, fan rating ${row.fanScore} out of 100, rank ${place} overall`}
    >
      <div className="relative h-28 w-full overflow-hidden bg-zinc-800/60 sm:h-32">
        {src ? (
          <img
            src={src}
            alt=""
            onError={() => setBroken(true)}
            className="h-full w-full object-cover object-top"
          />
        ) : (
          <Monogram name={row.name} franchise={row.franchise} />
        )}
        <div aria-hidden className="absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-zinc-950/90 to-transparent" />
        <span className={cn('absolute left-2 top-2 flex items-center gap-1 rounded-md bg-zinc-950/70 px-1.5 py-0.5 text-[10px] font-bold', tone.medal)}>
          {place === 1 ? <Trophy className="h-3 w-3" aria-hidden /> : <Medal className="h-3 w-3" aria-hidden />}
          #{place}
        </span>
        <span
          className={cn(
            'absolute right-2 top-2 flex items-center gap-0.5 rounded-sm border px-1.5 py-px text-[12px] font-bold tabular-nums backdrop-blur-sm',
            scoreBadgeTone(row.fanScore, row.fanLabel)
          )}
        >
          <Flame className="h-3 w-3" aria-hidden />
          {row.fanScore}
        </span>
      </div>
      <div className="p-3">
        <p className="truncate text-[14px] font-bold leading-tight text-zinc-50 group-hover:text-amber-200">{name}</p>
        <p className="mt-0.5 truncate text-[10.5px] text-zinc-500">
          {row.shows[0]}
        </p>
        <p className="mt-1.5 line-clamp-2 text-[10.5px] leading-snug text-amber-400/70">{evidenceOf(row)}</p>
        {row.fanLabel && (
          <span className="mt-2 inline-block rounded-sm border border-zinc-700/70 bg-zinc-800/60 px-1.5 py-px text-[8.5px] font-bold uppercase tracking-wider text-zinc-300">
            {row.fanLabel}
          </span>
        )}
      </div>
    </button>
  );
}

/** Explorer boards — every lens the ledger scores through. Keys mirror the
 *  board predicates in /api/fan-favorites explorer mode. The `hint` tooltip
 *  is a TEMPLATE over the board's live size: until a board has loaded once,
 *  `seed` supplies the researched snapshot count (25 divisive, 344
 *  press-cited, 45 dark horses) as the pre-load fallback; the first
 *  unfiltered load of each board records the API's real total and the
 *  tooltip quotes data from then on — syncs drift board sizes, and the
 *  pills stay lean with the counts one hover away. */
const EXPLORER_BOARDS: Array<{ key: string; label: string; seed?: number; hint?: (n: number) => string }> = [
  { key: 'top', label: 'Overall' },
  { key: 'villains', label: 'Villains' },
  { key: 'heroes', label: 'Heroes' },
  { key: 'oneoffs', label: 'One-off guests' },
  { key: 'antiheroes', label: 'Anti-heroes' },
  { key: 'cult', label: 'Cult favorites' },
  { key: 'divisive', label: 'Divisive', seed: 25, hint: n => `${n} characters the fandom is split on — The Scrappy, Base-Breaking Character, Badass Decay` },
  { key: 'press', label: 'Fan press', seed: 344, hint: n => `${n} characters cited by the fan-press corpus — most articles first` },
  { key: 'darkhorse', label: 'Dark horses', seed: 45, hint: n => `${n} ensemble dark horses ranked beyond the top 100 — the YMMV picks the podium hides` },
];

/** The full-ledger explorer — every scored character through one board lens,
 *  filtered by show or name, ranked to the bottom of the ledger. The curated
 *  slices elsewhere on the page stay fixed; this one digs arbitrarily deep
 *  (30 rows at a time via the board API). The lens itself (board / show /
 *  franchise / query) is store-owned — it survives view switches and arrives
 *  pre-hydrated from ?fb/?fs/?ff/?fq deep links, which library-app.tsx
 *  round-trips while the favorites view is open. */
function LedgerExplorer({ onOpen }: { onOpen: (slug: string) => void }) {
  // explorer lens, read from the store — it may already be hydrated from a
  // shared URL on mount, and it must outlive this component's unmount. This
  // component only reads and patches it; it never resets the store on
  // mount.
  const board = useLibrary(s => s.fanBoard);
  const show = useLibrary(s => s.fanShow);
  const franchise = useLibrary(s => s.fanFranchise);
  const query = useLibrary(s => s.fanQuery);
  // One atomic lens patch onto the FAN fields via the store's typed setter
  // (fanBoard/fanShow/fanFranchise/fanQuery — never the bare board/show/…
  // names, which collide with the character grid's own filters). The local
  // wrapper keeps call sites readable while a board switch's show+franchise+
  // query reset stays one commit.
  const setFanExplorer = useLibrary(s => s.setFanExplorer);
  const setLens = useCallback((patch: { board?: string; show?: string; franchise?: string; query?: string }) => {
    setFanExplorer({
      ...(patch.board !== undefined ? { fanBoard: patch.board } : {}),
      ...(patch.show !== undefined ? { fanShow: patch.show } : {}),
      ...(patch.franchise !== undefined ? { fanFranchise: patch.franchise } : {}),
      ...(patch.query !== undefined ? { fanQuery: patch.query } : {}),
    });
  }, [setFanExplorer]);
  // the search box's local echo — seeded from the committed query so a
  // hydrated ?fq= shows in the input; committed to the store on the 320ms
  // debounce, never per keystroke
  const [localQuery, setLocalQuery] = useState(query);
  const [rows, setRows] = useState<FanRow[]>([]);
  // mirror of `rows` for the append path — the exhaustion check needs the
  // CURRENT list at commit time, and a setState updater must stay pure (no
  // side effects, and React may re-run it)
  const rowsRef = useRef<FanRow[]>([]);
  // append-exhaustion guard — the codex learned this failure class the hard
  // way (its store-owned hasMore): `rows.length < total` LIES when an
  // append page contributes zero NEW rows (a shifted page, a server-side
  // dedupe), leaving the sentinel armed forever and "Load more (N remaining)"
  // promising rows that never come. A page that adds nothing new parks the
  // pager until the lens changes; page-0 fetches re-arm it.
  const [exhausted, setExhausted] = useState(false);
  const [total, setTotal] = useState(0);
  const [shows, setShows] = useState<Array<{ key: string; name: string; count: number }>>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // background-cast opt-in — only the Overall board honors it (the other
  // boards' subjects ARE the deep cuts); the count comes back from the API
  // so the chip label can never drift from the data
  const [extras, setExtras] = useState(false);
  const [extrasCount, setExtrasCount] = useState(0);
  // live board sizes for the pill tooltips — recorded from the API total on
  // each board's first UNFILTERED load (a deep-linked lens doesn't count);
  // until then the EXPLORER_BOARDS seeds are the fallback numbers
  const [boardTotals, setBoardTotals] = useState<Record<string, number>>({});
  // request-sequence guard — a slow earlier request must never clobber a
  // newer board/show/query (same pattern as every list view in the app)
  const seq = useRef(0);
  const busy = useRef(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // debounce the search box into the committed store query — fetches fire
  // on the commit, not the keystroke (the store patch is what both the
  // fetch effect and the ?fq= URL round-trip key on)
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => setLens({ query: localQuery }), 320);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [localQuery, setLens]);

  // external query changes (a deep link hydrating after mount) echo into
  // the input; local typing owns the field between commits — this only
  // fires when the COMMITTED query moves, and the debounce commit writes
  // back the same string the input already holds, so the echo is a no-op
  useEffect(() => { setLocalQuery(query); }, [query]);

  const fetchBoard = useCallback(async (offset: number, append: boolean) => {
    const s = ++seq.current;
    busy.current = true;
    if (append) setLoadingMore(true);
    else { setLoading(true); setError(null); }
    try {
      const p = new URLSearchParams({ board, limit: '30', offset: String(offset) });
      if (show !== 'all') p.set('show', show);
      if (franchise !== 'all') p.set('franchise', franchise);
      if (query.trim()) p.set('q', query.trim());
      // the Overall board hides the unnamed background cast unless asked
      if (board === 'top' && extras) p.set('extras', '1');
      const res = await fetch(`/api/fan-favorites?${p.toString()}`);
      if (!res.ok) throw new Error(`ledger request failed (${res.status})`);
      const data = await res.json();
      if (s !== seq.current) return;
      if (append) {
        // slug dedupe: offset pages can overlap when the underlying board
        // shifts between requests — a duplicated row would otherwise render
        // twice AND mask the exhaustion signal
        const seen = new Set(rowsRef.current.map(r => r.slug));
        const fresh = (data.rows as FanRow[]).filter(r => !seen.has(r.slug));
        if (fresh.length === 0) setExhausted(true);
        const next = [...rowsRef.current, ...fresh];
        rowsRef.current = next;
        setRows(next);
      } else {
        setExhausted(false);
        rowsRef.current = data.rows;
        setRows(data.rows);
      }
      setTotal(data.total);
      setShows(data.shows || []);
      setExtrasCount(data.extrasCount || 0);
      // first unfiltered load of a board records its true size — the pill
      // tooltips then quote live totals instead of the launch-day seeds
      if (show === 'all' && franchise === 'all' && !query.trim()) {
        setBoardTotals(prev => (board in prev ? prev : { ...prev, [board]: data.total }));
      }
      setError(null);
    } catch {
      if (s !== seq.current) return;
      setError('The ledger could not be reached. The request failed or was interrupted.');
    } finally {
      if (s === seq.current) { busy.current = false; setLoading(false); setLoadingMore(false); }
    }
  }, [board, show, franchise, query, extras]);

  // (re)fetch page 0 whenever any committed filter changes (mount included)
  useEffect(() => { fetchBoard(0, false); }, [fetchBoard]);

  const hasMore = !exhausted && rows.length < total;

  // infinite scroll — the shared sentinel hook. The Load more button stays
  // as the manual fallback and the retry path; a failed append parks the
  // auto-loader (error disables the observer) until the explicit retry
  // succeeds.
  const sentinelRef = useInfiniteScroll(
    () => fetchBoard(rows.length, true),
    hasMore && !loading && !loadingMore && !error,
  );

  return (
    <section aria-label="Explore the full ledger">
      <BoardHeader
        icon={<Users className="h-4 w-4" aria-hidden />}
        title="Explore the full ledger"
        blurb="Every scored character through one lens — switch boards, filter by show, or search a name. The boards below stay quick hits; this one digs to the bottom of the ledger."
        accent="text-amber-300"
      />

      {/* board pills */}
      <div className="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Ledger board">
        {EXPLORER_BOARDS.map(b => (
          <button
            key={b.key}
            type="button"
            aria-pressed={board === b.key}
            title={b.hint ? b.hint(boardTotals[b.key] ?? b.seed ?? 0) : undefined}
            onClick={() => {
              // one atomic patch: the new board plus the full lens reset
              // (show, franchise AND query — a committed search used to
              // survive the switch and silently shrink the next board).
              // The pending debounce is cancelled too, or it would
              // re-commit the old query right after the reset; the input
              // echo clears with it.
              if (debounceRef.current) { clearTimeout(debounceRef.current); debounceRef.current = null; }
              setLocalQuery('');
              setLens({ board: b.key, show: 'all', franchise: 'all', query: '' });
            }}
            className={cn(
              'flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
              board === b.key
                ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                : 'border-zinc-700/80 bg-zinc-900/60 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200'
            )}
          >
            {b.label}
          </button>
        ))}
        {/* Overall-only: the unnamed background cast ("Woman", "Guard 1"…)
            hides by default so 90 bit parts don't rank beside the named
            cast — one chip opts back in */}
        {board === 'top' && (
          <button
            type="button"
            aria-pressed={extras}
            onClick={() => setExtras(e => !e)}
            title="Unnamed background characters (casting class 'extra') — hidden from the Overall board by default; toggle to rank them too"
            className={cn(
              'flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
              extras
                ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                : 'border-zinc-700/80 bg-zinc-900/60 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200'
            )}
          >
            <Users className="h-3 w-3" aria-hidden />
            Include background cast{extrasCount > 0 ? ` (${extrasCount})` : ''}
          </button>
        )}
      </div>

      {/* show filter + franchise lens + name search */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="ledger-show">Filter by show</label>
        <select
          id="ledger-show"
          value={show}
          onChange={e => setLens({ show: e.target.value })}
          className="h-8 appearance-none rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 pr-7 text-[12px] text-zinc-200 focus:border-amber-500/60 focus:outline-none"
        >
          <option value="all">All shows</option>
          {shows.map(s => (
            <option key={s.key} value={s.key}>{s.name} ({s.count})</option>
          ))}
        </select>
        {/* franchise lens — the same DC / Marvel split the library rail
            exposes, applied to the ledger's boards */}
        <div
          className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/60 p-1"
          role="group"
          aria-label="Filter by franchise"
        >
          {(['all', 'DC', 'Marvel'] as const).map(f => (
            <button
              key={f}
              type="button"
              aria-pressed={franchise === f}
              onClick={() => setLens({ franchise: f })}
              className={cn(
                'rounded-md px-2.5 py-0.5 text-[11px] font-semibold transition-colors',
                franchise === f ? 'bg-amber-500/20 text-amber-300' : 'text-zinc-500 hover:text-zinc-300'
              )}
            >
              {f === 'all' ? 'DC + Marvel' : f}
            </button>
          ))}
        </div>
        <div className="relative min-w-0 flex-1 sm:max-w-[220px]">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" aria-hidden />
          <input
            type="search"
            value={localQuery}
            onChange={e => setLocalQuery(e.target.value)}
            placeholder="Search the ledger…"
            aria-label="Search the ledger by name"
            className="h-8 w-full rounded-lg border border-zinc-700 bg-zinc-900 pl-8 pr-3 text-[12px] text-zinc-200 placeholder:text-zinc-500 focus:border-amber-500/60 focus:outline-none"
          />
        </div>
        <span className="ml-auto text-[11px] tabular-nums text-zinc-500" role="status">
          {loading ? 'Searching…' : (
            <>
              {total.toLocaleString()} scored
              {board === 'press' && ' · sorted by citations'}
              {board === 'top' && !extras && extrasCount > 0 && ` · ${extrasCount.toLocaleString()} background hidden`}
            </>
          )}
        </span>
      </div>

      {/* rows */}
      {loading && rows.length === 0 ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3" aria-busy="true">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-16 animate-pulse rounded-lg border border-zinc-800/60 bg-zinc-900/40" />
          ))}
        </div>
      ) : error && rows.length === 0 ? (
        <FetchError title="The ledger didn't load" message={error} onRetry={() => fetchBoard(0, false)} />
      ) : rows.length === 0 ? (
        /* actionable emptiness (the codex's empty-state pattern): name the
           committed search when one is active, then point at every lens
           still narrowing the board — show and franchise — so the user
           knows exactly what to clear to widen the results */
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4 text-[13px] text-zinc-400">
          <p>
            No scored characters match{' '}
            {query.trim() ? (
              <>“<span className="font-medium text-zinc-200">{query.trim()}</span>” on this board</>
            ) : (
              'this filter'
            )}
            .
          </p>
          {(query.trim() || show !== 'all' || franchise !== 'all') && (
            <p className="mt-1.5 text-[11.5px] leading-snug text-zinc-500">
              {query.trim() && (
                <>Try a shorter search or a different name{show !== 'all' || franchise !== 'all' ? ', or clear ' : ''}</>
              )}
              {!query.trim() && <>Try clearing </>}
              {show !== 'all' && <>the show filter ({shows.find(s => s.key === show)?.name ?? show})</>}
              {show !== 'all' && franchise !== 'all' && <> and </>}
              {franchise !== 'all' && <>the {franchise} franchise lens</>}
              {!query.trim() && <> to see the full board</>}
              .
            </p>
          )}
        </div>
      ) : (
        <div className={cn('grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3', loading && 'opacity-60 transition-opacity')}>
          {rows.map((row, i) => (
            // content-visibility keeps a fully-dug ledger (1,500+ rows)
            // cheap: the browser skips layout/paint for offscreen cards —
            // 72px is the pre-render placeholder estimate, `auto` swaps in
            // each card's real height once it has rendered
            <div
              key={row.slug}
              style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 72px' }}
            >
              {/* the press board sorts by citations, not score — row.rank
                  (the global score rank) would scramble its order (5, 1, 4,
                  46…), so that board shows its own board position; every
                  other board is score-sorted, where the global rank reads
                  monotonically. The accumulated rows array already carries
                  the append offset, so i + 1 IS the board position. */}
              <RankRow row={row} rank={board === 'press' ? i + 1 : (row.rank ?? i + 1)} onOpen={onOpen} />
            </div>
          ))}
        </div>
      )}

      {/* infinite-scroll sentinel — observed while more pages remain */}
      {!loading && rows.length > 0 && hasMore && (
        <div ref={sentinelRef} className="h-px w-full" aria-hidden />
      )}

      {/* append failures were previously invisible (the error UI only
          rendered with zero rows) — a failed Load more now surfaces as an
          inline strip with its own retry */}
      {error && rows.length > 0 && !loading && (
        <div
          role="alert"
          className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/[0.06] px-3 py-2"
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" aria-hidden />
          <span className="min-w-0 flex-1 text-[11.5px] leading-snug text-zinc-300">
            {error}
          </span>
          <button
            type="button"
            onClick={() => { if (!busy.current) fetchBoard(rows.length, true); }}
            className="flex shrink-0 items-center gap-1 rounded-md border border-rose-500/40 bg-zinc-950/40 px-2 py-1 text-[11px] font-medium text-rose-300 transition-colors hover:border-rose-400/60 hover:text-rose-200"
          >
            <RotateCw className="h-3 w-3" aria-hidden /> Retry
          </button>
        </div>
      )}

      {/* load more — manual fallback for the infinite scroll. Hidden while
          the append-failure retry strip above is up: two simultaneous
          re-fetch affordances pointed at the same request is noise — the
          strip owns the retry until it succeeds. */}
      {!loading && !error && hasMore && (
        <div className="mt-3 flex justify-center">
          {loadingMore ? (
            <Loader2 className="h-4 w-4 animate-spin text-zinc-500" aria-hidden />
          ) : (
            <button
              type="button"
              onClick={() => { if (!busy.current) fetchBoard(rows.length, true); }}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900/60 px-3 py-1.5 text-[12px] font-medium text-zinc-300 transition-colors hover:border-amber-500/50 hover:text-amber-300"
            >
              <Users className="h-3.5 w-3.5" aria-hidden />
              Load more ({(total - rows.length).toLocaleString()} remaining)
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function BoardHeader({
  icon, title, blurb, accent,
}: { icon: React.ReactNode; title: string; blurb: string; accent: string }) {
  return (
    <div className="mb-3">
      <h3 className={cn('flex items-center gap-2 font-serif text-base font-bold leading-tight', accent)}>
        {icon}
        {title}
      </h3>
      <p className="mt-1 text-[11.5px] leading-snug text-zinc-500">{blurb}</p>
    </div>
  );
}

/** Weight-bar colors keyed by the API's weight key — a future 5th weight
 *  falls back to a neutral color instead of silently rendering uncolored. */
const WEIGHT_COLORS: Record<string, string> = {
  episodes: 'bg-amber-400',
  buzz: 'bg-rose-400',
  depth: 'bg-violet-400',
  prominence: 'bg-emerald-400',
  __fallback: 'bg-zinc-400',
};

export function FanFavorites() {
  const fanFavorites = useLibrary(s => s.fanFavorites);
  const loading = useLibrary(s => s.fanFavoritesLoading);
  const fetchFanFavorites = useLibrary(s => s.fetchFanFavorites);
  const fanFavoritesError = useLibrary(s => s.errors.fanFavorites);
  const openCharacter = useLibrary(s => s.openCharacter);
  const openTrope = useLibrary(s => s.openTrope);
  // live vault total — the denominator under every methodology share (tiles
  // render "199 of 1,889 · 11%" instead of a naked count); falls back to the
  // ledger's own scored count until the stats fetch lands
  const stats = useLibrary(s => s.stats);

  useEffect(() => {
    if (!fanFavorites && !loading && !fanFavoritesError) fetchFanFavorites();
  }, [fanFavorites, loading, fanFavoritesError, fetchFanFavorites]);

  if (loading && !fanFavorites) {
    // initial-load skeleton in the view's own shape — the heading, the two
    // methodology panels, the three podium cards, then ranked-row
    // placeholders — instead of a lone spinner (the explorer below and
    // character-grid.tsx already skeleton their loads; now the first
    // impression matches the layout that lands)
    return (
      <div className="space-y-8" role="status" aria-label="Tallying the fan ledger">
        <section aria-hidden>
          {/* heading + the two methodology panels (weights / research trail) */}
          <div className="h-7 w-52 animate-pulse rounded-md bg-zinc-800/60" />
          <div className="mt-3 h-3 w-full max-w-3xl animate-pulse rounded bg-zinc-800/40" />
          <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
            <div className="h-64 animate-pulse rounded-xl border border-zinc-800/60 bg-zinc-900/40" />
            <div className="h-64 animate-pulse rounded-xl border border-zinc-800/60 bg-zinc-900/40" />
          </div>
        </section>
        <section aria-hidden>
          {/* podium cards + the top-12 row grid */}
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="animate-pulse overflow-hidden rounded-xl border border-zinc-800/60 bg-zinc-900/40">
                <div className="h-28 w-full bg-zinc-800/40 sm:h-32" />
                <div className="space-y-2 p-3">
                  <div className="h-3.5 w-3/4 rounded bg-zinc-800/60" />
                  <div className="h-2.5 w-1/2 rounded bg-zinc-800/30" />
                </div>
              </div>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-16 animate-pulse rounded-lg border border-zinc-800/60 bg-zinc-900/40" />
            ))}
          </div>
        </section>
      </div>
    );
  }
  if (!fanFavorites) {
    if (fanFavoritesError) {
      return (
        <div className="py-10">
          <FetchError
            title="The fan ledger didn't load"
            message={fanFavoritesError}
            onRetry={() => fetchFanFavorites()}
          />
        </div>
      );
    }
    return (
      <p className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4 text-[13px] text-zinc-400">
        The fan research pipeline hasn&apos;t produced a ledger yet. Run the fan-score job.
      </p>
    );
  }

  const { methodology: meth, top, villains, heroes, oneOffs, antiheroes, cult, episodes, tropes, labelScale } = fanFavorites;
  const maxLift = Math.max(...tropes.map(t => t.lift), 2);
  const distOrder = labelScale.map(l => l.label);
  const ariaWeights = `Score weights: ${meth.weights.map(w => `${w.label.toLowerCase()} ${w.pct} percent`).join(', ')}`;
  // the shared denominator for the research-trail tiles — the full vault,
  // so each share reads as coverage, not a curated subset
  const denom = stats?.characters || meth.counts.scored;
  // data-derived leaders — the blurbs can never lie about who's #1
  const lead = (rows: FanRow[], fallback: string) =>
    rows.length > 0 ? rows[0].name.split(' / ')[0] : fallback;

  return (
    <div className="space-y-8">
      {/* ---------- heading + methodology ---------- */}
      <section aria-labelledby="fan-ledger-title">
        <h2 id="fan-ledger-title" className="font-serif text-2xl font-bold leading-tight text-zinc-50">
          The Fan Ledger
        </h2>
        <p className="mt-1.5 max-w-3xl text-[13px] leading-relaxed text-zinc-400">{meth.blurb}</p>

        <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          {/* weights */}
          <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
            <p className="mb-2.5 text-[10px] font-bold uppercase tracking-[0.15em] text-zinc-500">How the score is built</p>
            <div className="flex h-2.5 overflow-hidden rounded-full" role="img" aria-label={ariaWeights}>
              {meth.weights.map((w, i) => (
                <div
                  key={w.key}
                  style={{ width: `${w.pct}%` }}
                  className={cn('h-full', WEIGHT_COLORS[w.key] || WEIGHT_COLORS.__fallback)}
                />
              ))}
            </div>
            <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {meth.weights.map((w, i) => (
                <li key={w.key} className="flex items-start gap-2">
                  <span className={cn('mt-1 h-2 w-2 shrink-0 rounded-full', WEIGHT_COLORS[w.key] || WEIGHT_COLORS.__fallback)} aria-hidden />
                  <span className="text-[11px] leading-snug">
                    <strong className="font-semibold text-zinc-200">{w.label} {w.pct}%</strong>
                    <span className="block text-zinc-500">{w.hint}</span>
                  </span>
                </li>
              ))}
            </ul>
            <ul className="mt-3 space-y-1 border-t border-zinc-800/70 pt-3">
              {meth.boosts.map(b => (
                <li key={b} className="flex items-start gap-1.5 text-[10.5px] leading-snug text-zinc-500">
                  <Sparkles className="mt-0.5 h-2.5 w-2.5 shrink-0 text-amber-500/60" aria-hidden />
                  {b}
                </li>
              ))}
            </ul>
            {/* rating scale + live distribution — how the 1,889 scores landed */}
            <div className="mt-3 border-t border-zinc-800/70 pt-3">
              <p className="mb-2 text-[9.5px] font-bold uppercase tracking-[0.15em] text-zinc-500">The rating scale</p>
              <div className="flex flex-wrap items-center gap-1.5">
                {distOrder.map((label, i) => {
                  const min = labelScale[i].min;
                  const n = meth.labelCounts[label] || 0;
                  return (
                    <span key={label} className="flex items-center gap-1.5">
                      {i > 0 && <span className="text-[9px] text-zinc-700" aria-hidden>›</span>}
                      <span
                        title={min > 0 ? `${min}+ score` : 'below 30'}
                        className={cn(
                          'rounded-sm border px-1.5 py-px text-[9px] font-bold uppercase tracking-wider',
                          min >= 78
                            ? 'border-amber-400/40 bg-amber-500/15 text-amber-300'
                            : 'border-zinc-700 bg-zinc-800/60 text-zinc-400'
                        )}
                      >
                        {label} <span className="tabular-nums">{n.toLocaleString()}</span>
                      </span>
                    </span>
                  );
                })}
                {/* Cult Favorite lives OUTSIDE the scale — a cross-band badge
                    (one-off guests the fandom adopted, any score), so the
                    scale walk above can never contain it and the old
                    label === 'Cult Favorite' ternary was dead code. This chip
                    gives the count a visible violet home instead. */}
                {typeof meth.labelCounts['Cult Favorite'] === 'number' && meth.labelCounts['Cult Favorite'] > 0 && (
                  <span
                    title="One-off guests the fandom adopted — any score band"
                    className="rounded-sm border border-violet-400/40 bg-violet-500/15 px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-violet-300"
                  >
                    Cult Favorite <span className="tabular-nums">{meth.labelCounts['Cult Favorite'].toLocaleString()}</span>
                  </span>
                )}
              </div>
              <p className="mt-1.5 text-[9.5px] leading-snug text-zinc-400">
                Cult Favorite (the violet chip after the scale): one-off guests the fandom adopted, any score band.
              </p>
              {/* disclosure: the top band is honest about being empty — the
                  vault's best score (87) sits below the Icon threshold, and
                  the scale is unchanged rather than quietly rescaled */}
              <p className="mt-1 text-[9.5px] leading-snug text-zinc-400">
                The Icon band (88+) opens above the vault&apos;s current ceiling — the best score on the ledger is {top[0]?.fanScore ?? '—'} — so no character wears it yet.
              </p>
            </div>
          </div>

          {/* research sources + counts */}
          <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
            <p className="text-[10px] font-bold uppercase tracking-[0.15em] text-zinc-500">The research trail</p>
            <ul className="space-y-1.5">
              {meth.sources.map(s => (
                <li key={s} className="flex items-start gap-1.5 text-[11.5px] leading-snug text-zinc-400">
                  <Star className="mt-0.5 h-2.5 w-2.5 shrink-0 text-amber-500/50" aria-hidden />
                  {s}
                </li>
              ))}
            </ul>
            <dl className="mt-auto grid grid-cols-2 gap-2 border-t border-zinc-800/70 pt-3">
              {([
                ['characters scored', meth.counts.scored],
                ['IMDb-anchored', meth.counts.withEpisodeData],
                ['YMMV fan signals', meth.counts.withFanSignals],
                ['press-cited', meth.counts.withArticleMentions],
              ] as const).map(([label, n]) => (
                <div key={label} className="rounded-md border border-zinc-800/70 bg-zinc-950/40 px-2.5 py-2">
                  <dt className="text-[9.5px] uppercase tracking-wide text-zinc-500">{label}</dt>
                  <dd className="text-lg font-bold leading-tight tabular-nums text-amber-300">
                    {n.toLocaleString()}
                    <span className="ml-1 text-[9.5px] font-medium text-zinc-500">
                      of {denom.toLocaleString()} · {denom > 0 ? Math.round((n / denom) * 100) : 0}%
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
            {/* one-line disclosure: the episode component never silently
                drops characters without a personal IMDb anchor — their
                series' average stands in (fanData.ep.src "show-avg") */}
            <p className="mt-2 text-[9.5px] leading-snug text-zinc-400">
              Shares are of all {denom.toLocaleString()} vault characters. Characters without a personal IMDb episode anchor inherit their series&apos; average rating (the 34% episode component).
            </p>
          </div>
        </div>
      </section>

      {/* ---------- podium ---------- */}
      <section aria-label="Most loved overall">
        <BoardHeader
          icon={<Trophy className="h-4 w-4" aria-hidden />}
          title="Most loved overall"
          blurb="The podium plus the rest of the top twelve. Characters the fandom keeps coming back to, decades on."
          accent="text-amber-300"
        />
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-3 sm:gap-3">
          {top.slice(0, 3).map((row, i) => (
            <PodiumCard key={row.slug} row={row} place={(i + 1) as 1 | 2 | 3} onOpen={openCharacter} />
          ))}
        </div>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {top.slice(3, 12).map((row, i) => (
            <RankRow key={row.slug} row={row} rank={i + 4} onOpen={openCharacter} />
          ))}
        </div>
      </section>

      {/* ---------- full-ledger explorer ---------- */}
      <LedgerExplorer onOpen={openCharacter} />

      {/* ---------- villains / heroes ---------- */}
      <section className="grid grid-cols-1 gap-6 xl:grid-cols-2" aria-label="Villains and heroes fans love">
        <div>
          <BoardHeader
            icon={<Skull className="h-4 w-4" aria-hidden />}
            title="Villains fans love"
            blurb={`Evil Is Cool, Love to Hate — the rogues who stole their shows, led by ${lead(villains, 'the top of this board')}.`}
            accent="text-rose-400"
          />
          <div className="space-y-2">
            {villains.map((row, i) => (
              <RankRow key={row.slug} row={row} rank={i + 1} onOpen={openCharacter} />
            ))}
          </div>
        </div>
        <div>
          <BoardHeader
            icon={<Shield className="h-4 w-4" aria-hidden />}
            title="Heroes fans love"
            blurb={`The fan-pick heroes, led by ${lead(heroes, 'the top of this board')} — and the scores prove capes are optional.`}
            accent="text-emerald-400"
          />
          <div className="space-y-2">
            {heroes.map((row, i) => (
              <RankRow key={row.slug} row={row} rank={i + 1} onOpen={openCharacter} />
            ))}
          </div>
        </div>
      </section>

      {/* ---------- one-off wonders ---------- */}
      <section aria-label="One-off wonders">
        <BoardHeader
          icon={<Ghost className="h-4 w-4" aria-hidden />}
          title="One-off wonders"
          blurb={`Few episodes, forever loved — one-off guests the fandom adopted, led by ${lead(oneOffs, 'a single beloved episode')}. Cult Favorite badges mark the one-offs born in one.`}
          accent="text-violet-300"
        />
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {oneOffs.map((row, i) => (
            <RankRow key={row.slug} row={row} rank={i + 1} onOpen={openCharacter} />
          ))}
        </div>
      </section>

      {/* ---------- cult favorites ---------- */}
      {cult.length > 0 && (
        <section aria-label="Cult favorites">
          <BoardHeader
            icon={<Flame className="h-4 w-4" aria-hidden />}
            title="Cult favorites"
            blurb="Small fandoms, burning devotion. The characters whose followings never let them go, from one-episode legends to deep-cut rogues. Scored by the same ledger as every board; what sets them apart is how fiercely they're claimed."
            accent="text-violet-300"
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {cult.map((row, i) => (
              <RankRow key={row.slug} row={row} rank={i + 1} onOpen={openCharacter} />
            ))}
          </div>
        </section>
      )}

      {/* ---------- fan-favorite episodes / antiheroes ---------- */}
      <section className="grid grid-cols-1 gap-6 xl:grid-cols-2" aria-label="Fan favorite episodes and beloved antiheroes">
        <div>
          <BoardHeader
            icon={<Star className="h-4 w-4" aria-hidden />}
            title="Fan-favorite episodes"
            blurb="The stories the scores anchor on. The highest-rated episodes in the research, and the character each one defines. This is what fans actually rewatch."
            accent="text-amber-300"
          />
          <div className="space-y-2">
            {episodes.map((ep, i) => (
              <EpisodeRow key={`${ep.slug}-${ep.title}`} ep={ep} rank={i + 1} onOpen={openCharacter} />
            ))}
          </div>
        </div>
        <div>
          <BoardHeader
            icon={<Sparkles className="h-4 w-4" aria-hidden />}
            title="Anti-heroes fans love"
            blurb="Cat burglars, recovering henchmen, conspiracy theorists with a magnet board. The lovable wildcards."
            accent="text-amber-300"
          />
          <div className="space-y-2">
            {antiheroes.map((row, i) => (
              <RankRow key={row.slug} row={row} rank={i + 1} onOpen={openCharacter} />
            ))}
          </div>
        </div>
      </section>

      {/* ---------- tropes the fans love ---------- */}
      <section aria-label="Tropes the fans love">
        <BoardHeader
          icon={<Dna className="h-4 w-4" aria-hidden />}
          title="Tropes the fans love"
          blurb="Overrepresented in the top-100 fan favorites versus the whole vault (lift ×), the story DNA fans respond to. Open one to read its full codex entry."
          accent="text-violet-300"
        />
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {tropes.map(t => (
            <button
              key={t.key}
              type="button"
              onClick={() => openTrope(t.key, t.title)}
              className="group rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-3 text-left transition-colors hover:border-violet-400/40 hover:bg-violet-500/[0.06]"
              aria-label={`Open trope ${t.title} in the codex, carried by ${t.count} of the top 100 fan favorites`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-[12.5px] font-semibold text-zinc-100 group-hover:text-violet-200">{t.title}</span>
                <span className="flex shrink-0 items-center gap-1 text-[10px] font-bold tabular-nums text-violet-300">
                  {t.count}<span className="font-medium text-zinc-500">× top 100</span>
                </span>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <div className="h-1 flex-1 overflow-hidden rounded-full bg-zinc-800" role="img" aria-label={`Lift ${t.lift} times the vault average`}>
                  <div
                    className="h-full rounded-full bg-violet-500"
                    style={{ width: `${Math.min(100, (t.lift / maxLift) * 100)}%` }}
                  />
                </div>
                <span className="text-[9.5px] font-bold tabular-nums text-zinc-400">{t.lift}× lift</span>
              </div>
              <p className="mt-2 truncate text-[10px] text-zinc-500">
                {t.fans.join(' · ')}
              </p>
              {/* payload honesty: the codex-read affordance only renders for
                  tropes that actually HAVE a description — a description-less
                  trope would over-promise the read; the muted line says what
                  the card really holds (the carrier list) instead */}
              {t.hasDesc ? (
                <p className="mt-1.5 flex items-center gap-1 text-[9.5px] font-medium text-zinc-500 group-hover:text-violet-400">
                  Read in Trope Codex
                </p>
              ) : (
                <p className="mt-1.5 text-[9.5px] font-medium text-zinc-500">
                  No codex entry yet — carriers only
                </p>
              )}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
