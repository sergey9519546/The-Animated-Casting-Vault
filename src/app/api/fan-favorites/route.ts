import { NextRequest, NextResponse } from 'next/server';
import { tropeNormKey } from '@/lib/trope-cache';
import { db } from '@/lib/db';
import { ensureCache } from '@/lib/character-cache';
import { storiesGeneration } from '@/lib/stories-cache';
import type { FanRow } from '@/lib/types';

export const dynamic = 'force-dynamic';

// 5-min serialized-response cache (see GET) — module-scope, so it survives
// route re-renders within a server process. A sync landing mid-build must
// not pin pre-sync (or torn) boards: the build captures storiesGeneration()
// up front and refuses to pin if a sync raced it (same guard as
// /api/stories). fanBoardGen records the generation the pinned body was
// built under — a cached hit is only served while no sync has landed since.
let fanBoardCache: string | null = null;
let fanBoardAt = 0;
let fanBoardGen = -1;

/** YMMV signal keys → their TVTropes display names. The wiki prose stored in
 *  fanData.quotes opens with the trope it exemplifies ("The Woobie : …");
 *  stripping that prefix when it matches the quote's OWN signal leaves an
 *  evidence line that reads as a sentence instead of a re-labeled trope. */
const SIGNAL_LABELS: Record<string, string> = {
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

/** The best matched YMMV quote — the pipeline stores the fan-page prose
 *  behind each signal (first entry first: the one the score leaned on).
 *  Whitespace-collapsed and trope-prefix-stripped; null when the character
 *  has no matched quote (the signal-name evidence line covers those). */
function bestQuote(fd: any): string | null {
  const q = (fd.quotes || []).find((x: any) => x && typeof x.text === 'string' && x.text.trim());
  if (!q) return null;
  let text = q.text.replace(/\s+/g, ' ').trim();
  const label = SIGNAL_LABELS[q.signal];
  if (label) {
    const re = new RegExp('^' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*:\\s*', 'i');
    text = text.replace(re, '');
  }
  return text || null;
}

/** Full-ledger ranking — every scored character by fanScore desc (name asc
 *  as the stable tiebreak). Both response modes derive their boards from
 *  this one ordering so a character's rank can never disagree with itself
 *  across requests. */
function rankedOf(all: any[]): any[] {
  return [...all]
    .filter(c => (c.fanScore || 0) > 0)
    .sort((a, b) => (b.fanScore || 0) - (a.fanScore || 0) || a.name.localeCompare(b.name));
}

/** slug → { rank, pct }: rank is the 1-based position in the full ledger,
 *  pct the whole-ledger percentile rounded to a whole number (rank 1 of
 *  1,889 → 0, rendered "top <1%" client-side). Computed once per request so
 *  every row — curated boards and explorer pages alike — carries the same
 *  transparency numbers. */
function rankMapOf(byScore: any[]): Map<string, { rank: number; pct: number }> {
  const rankOf = new Map<string, { rank: number; pct: number }>();
  byScore.forEach((c, i) => {
    rankOf.set(c.slug, { rank: i + 1, pct: Math.round(((i + 1) / byScore.length) * 100) });
  });
  return rankOf;
}

/** Leaderboard row projection — a character with its researched fan rating,
 *  the evidence line (episode anchor + YMMV signals) and the transparency
 *  layer: the four-part score breakdown, the best matched quote, the
 *  fan-press citation count, and the global rank/percentile.
 *  Payload diet: tier/alignment/roleType/hasImage/roleClass and ep.src are
 *  server-side board ingredients the ledger UI never renders (its portrait
 *  chain is imagePath || btvaImage) — FanRow keeps them optional and this
 *  projection simply stops emitting them; both response modes (curated
 *  boards and explorer pages) go through this one function. */
function toRow(c: any, rankOf: Map<string, { rank: number; pct: number }>): FanRow {
  const fd = c.fanData || {};
  const signals = Object.keys(fd.signals || {});
  const r = rankOf.get(c.slug);
  return {
    slug: c.slug,
    name: c.name,
    franchise: c.franchise ?? null,
    imagePath: c.imagePath ?? null,
    btvaImage: c.btvaImage ?? null,
    fanScore: c.fanScore || 0,
    fanLabel: c.fanLabel ?? null,
    shows: (c.shows || []).slice(0, 3).map((s: any) => s.showName || s.show).filter((x: any): x is string => typeof x === 'string' && x.length > 0),
    // ep.src ("show-avg" vs a personal anchor) is pipeline bookkeeping the
    // UI never displays — projected out so the payload ships only the four
    // episode numbers the evidence line reads
    ep: fd.ep
      ? { avg: fd.ep.avg, top: fd.ep.top ?? null, topTitle: fd.ep.topTitle ?? null, n: fd.ep.n ?? null }
      : null,
    signals,
    parts: fd.parts ? { ...fd.parts } : null,
    quote: bestQuote(fd),
    articles: fd.buzz?.articles || 0,
    rank: r?.rank,
    pct: r?.pct,
  };
}

/** GET /api/fan-favorites — the fan rating leaderboard. One call assembles every
 *  board the Favorites view renders: overall top picks, the villains and heroes
 *  fans love most, one-off guest characters the fandom adopted, anti-heroes,
 *  the fan-favorite episodes the scores anchor on, and a trope analysis (which
 *  tropes the most-loved characters disproportionately carry). Methodology
 *  panel documents the research pipeline behind the score.
 *
 *  `?board=` switches to explorer mode: the FULL ranking for one board
 *  (top | villains | heroes | oneoffs | antiheroes | cult | divisive | press |
 *  darkhorse) with a show filter (`&show=key`), name search (`&q=`), offset
 *  paging — and, on the Overall board only, `&extras=1` to include the
 *  background cast (roleClass 'extra') that hides by default. The curated
 *  slices above stay fixed while the explorer digs arbitrarily deep.
 */
export async function GET(req: NextRequest) {
  try {
  const sp = req.nextUrl.searchParams;

  // ---- explorer mode: full ranking for one board ----
  const boardKey = sp.get('board');
  if (boardKey) {
    const all = await ensureCache();
    const byScore = rankedOf(all);
    const rankOf = rankMapOf(byScore);
    const predicates: Record<string, (c: any) => boolean> = {
      top: () => true,
      villains: c => c.alignment === 'villain',
      heroes: c => c.alignment === 'hero',
      oneoffs: c => c.tier === 'guest',
      antiheroes: c => c.alignment === 'antihero',
      cult: c => c.fanLabel === 'Cult Favorite',
      // the fandom's split verdicts — any penalty signal (The Scrappy,
      // Base-Breaking Character, Badass Decay…) makes the love ledger argue
      // with itself; these are the characters fans can't agree on
      divisive: c => Object.keys(c.fanData?.signals || {}).some(s => s.startsWith('neg_')),
      // fan-press cited: buzz article count > 0 (CBR/ScreenRant corpus);
      // the board sorts by citations first, score second
      press: c => (c.fanData?.buzz?.articles || 0) > 0,
      // ensemble dark horses — YMMV-signal carriers ranked beyond the top
      // 100, the beloved deep cuts the podium boards can't see
      darkhorse: c =>
        Object.keys(c.fanData?.signals || {}).length > 0 &&
        (rankOf.get(c.slug)?.rank ?? Infinity) > 100,
    };
    // unknown board keys answer 400 instead of silently rendering the
    // Overall board labeled as the typo
    const predicate = predicates[boardKey];
    if (!predicate) {
      return NextResponse.json({ error: `unknown board "${boardKey}"` }, { status: 400 });
    }
    const scored = (c: any) => (c.fanScore || 0) > 0;
    let list = [...all].filter(c => scored(c) && predicate(c));

    // lens filters first (show / franchise / alias-aware name search) — so the
    // extras count below reflects the pool the user is actually looking at,
    // not the whole board ("90 background hidden" under a Marvel lens would
    // be a lie)
    const show = sp.get('show');
    if (show && show !== 'all') list = list.filter(c => (c.shows || []).some((s: any) => s?.show === show));
    // franchise lens (DC / Marvel) — every character carries one, same filter
    // the library rail exposes
    const franchise = sp.get('franchise');
    if (franchise && franchise !== 'all') list = list.filter(c => c.franchise === franchise);
    const q = (sp.get('q') || '').toLowerCase().trim();
    // alias-aware name search — a character matches on its own name OR any
    // of its stored aliases (the merge pass folds codename/civilian splits
    // like "Batgirl / Barbara Gordon" into the aliases list). "Napier" hits
    // the standalone guest "Jack Napier" by NAME — the Joker's alias list is
    // just ["Joker"], so it does not match — while "Nightwing" and "Oracle"
    // resolve only through the alias arm (Robin and Batgirl carry them as
    // aliases their display names omit)
    if (q) list = list.filter(c =>
      String(c.name || '').toLowerCase().includes(q) ||
      (c.aliases || []).some((a: any) => String(a || '').toLowerCase().includes(q))
    );

    // background cast (roleClass 'extra' — the unnamed pool: "Woman",
    // "Guard 1"…) drops out of the Overall board by default so 90 bit parts
    // don't rank shoulder-to-shoulder with named characters; ?extras=1 opts
    // back in. Other boards keep the full set — one-offs and deep cuts ARE
    // their subject. extrasCount reports the filtered pool size either way
    // so the UI toggle can label itself truthfully.
    const extrasCount = list.filter(c => c.roleClass === 'extra').length;
    const includeExtras = sp.get('extras') === '1';
    if (boardKey === 'top' && !includeExtras) list = list.filter(c => c.roleClass !== 'extra');

    // show options derive from the visible board set (extras already removed
    // on the top board unless opted in — counts must match what renders)
    const showCounts = new Map<string, { key: string; name: string; count: number }>();
    for (const c of list) {
      const seen = new Set<string>();
      for (const s of c.shows || []) {
        if (!s?.show || seen.has(s.show)) continue;
        seen.add(s.show);
        const rec = showCounts.get(s.show);
        if (rec) rec.count += 1;
        else showCounts.set(s.show, { key: s.show, name: s.showName || s.show, count: 1 });
      }
    }
    const shows = [...showCounts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

    // the press board leads with the citation count (fan score breaks ties);
    // every other board is the standard score-first ordering
    list.sort(
      boardKey === 'press'
        ? (a, b) =>
            (b.fanData?.buzz?.articles || 0) - (a.fanData?.buzz?.articles || 0) ||
            (b.fanScore || 0) - (a.fanScore || 0) ||
            a.name.localeCompare(b.name)
        : (a, b) => (b.fanScore || 0) - (a.fanScore || 0) || a.name.localeCompare(b.name)
    );
    const offset = Math.max(0, parseInt(sp.get('offset') || '0', 10) || 0);
    const limit = Math.min(100, Math.max(10, parseInt(sp.get('limit') || '30', 10) || 30));
    return NextResponse.json({
      board: boardKey,
      total: list.length,
      rows: list.slice(offset, offset + limit).map(c => toRow(c, rankOf)),
      shows,
      extrasCount,
    });
  }

  // leaderboard assembly is a full-vault sort + several filtered passes + a
  // trope-lift stats pass — identical output until the next pipeline sync.
  // Cache the serialized response for 5 min, but only serve the pin while no
  // sync has landed since it was built (same race guard as /api/stories).
  if (fanBoardCache && fanBoardGen === storiesGeneration() && Date.now() - fanBoardAt < 300_000) {
    return new NextResponse(fanBoardCache, { headers: { 'content-type': 'application/json' } });
  }
  const buildGen = storiesGeneration();
  // trope dictionary rows for the analysis pass — read straight from the
  // table (key/title/hasDesc); the trope-cache lib is a single-title lookup
  // memo by design, so the bulk read stays local to this route
  const [all, tropeRows] = await Promise.all([
    ensureCache(),
    db.trope.findMany({ select: { key: true, title: true, hasDesc: true } }),
  ]);
  // carrier strings join the dictionary through the norm ladder, not exact
  // equality: scraper/tropes.ts stores wiki page names ("ArtEvolution"), the
  // dictionary rows carry spaced titles ("Art Evolution") — an exact-title
  // join silently dropped every camelCase carrier (raw keys on the board,
  // hasDesc false, "No codex entry yet" for entries that DO exist)
  const tropeByNorm = new Map<string, { key: string; title: string; hasDesc: boolean }>();
  for (const t of tropeRows) {
    for (const nk of [tropeNormKey(t.title), tropeNormKey(t.key)]) {
      if (!tropeByNorm.has(nk)) tropeByNorm.set(nk, t);
    }
  }
  const resolveTrope = (raw: string) => tropeByNorm.get(tropeNormKey(raw)) || null;

  const byScore = rankedOf(all);
  const rankOf = rankMapOf(byScore);

  const top = byScore.slice(0, 12).map(c => toRow(c, rankOf));
  const villains = byScore.filter(c => c.alignment === 'villain').slice(0, 10).map(c => toRow(c, rankOf));
  const heroes = byScore.filter(c => c.alignment === 'hero').slice(0, 10).map(c => toRow(c, rankOf));
  const oneOffs = byScore.filter(c => c.tier === 'guest').slice(0, 12).map(c => toRow(c, rankOf));
  const antiheroes = byScore.filter(c => c.alignment === 'antihero').slice(0, 8).map(c => toRow(c, rankOf));
  const cult = byScore.filter(c => c.fanLabel === 'Cult Favorite').slice(0, 12).map(c => toRow(c, rankOf));

  // ---- fan-favorite episodes: the stories the scores anchor on ----
  // Every character stores its best IMDb episode (fanData.ep.top/topTitle);
  // the same classic anchors several characters. Anchor choice: among the
  // characters whose wiki appearance list includes the episode, exclude the
  // show leads (they appear in everything — not distinctive) and take the
  // highest fan score; that lands the episode on its defining villain or
  // guest. Fallback: the highest-scored character whose personal best it is.
  const epNorm = (t: string) => (t || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    // "Part II" vs "Part 2" — fold roman numerals so wiki and IMDb titles meet
    .map(w => ({ i: '1', ii: '2', iii: '3', iv: '4', v: '5' }[w] ?? w))
    .join('');
  const epAnchor = new Map<string, { slug: string; name: string; fanScore: number; tier: string }>();
  for (const c of byScore) {
    if (c.tier === 'main') continue; // show leads appear in every episode
    const apps = (c as any).wikiData?.appearances || [];
    for (const a of apps) {
      const key = epNorm(a?.ep);
      if (!key) continue;
      const cur = epAnchor.get(key);
      if (!cur || (c.fanScore || 0) > cur.fanScore) {
        epAnchor.set(key, { slug: c.slug, name: c.name, fanScore: c.fanScore || 0, tier: c.tier });
      }
    }
  }
  const epByTitle = new Map<string, { title: string; rating: number; slug: string; name: string; fanScore: number; tier: string }>();
  for (const c of byScore) {
    const ep = c.fanData?.ep;
    if (!ep?.topTitle || typeof ep.top !== 'number') continue;
    const prev = epByTitle.get(ep.topTitle);
    if (!prev || (ep.top ?? 0) > prev.rating) {
      epByTitle.set(ep.topTitle, {
        title: ep.topTitle,
        rating: ep.top,
        slug: c.slug,
        name: c.name,
        fanScore: c.fanScore || 0,
        tier: c.tier,
      });
    }
  }
  // ---- server-side episode join: research title → Stories (show, id) ----
  // The fan rows know an episode by its IMDb title; the Stories deep link
  // needs the exact (show, episode id) pair — the old client-side title
  // match broke on fresh sessions (the episode archive isn't loaded until
  // the Stories view is visited) and sent clicks to the character popup
  // instead. Join on the normalized title; titles are near-unique across
  // the archive with one collision ("Meltdown" — an airing each of Batman
  // Beyond and The Batman), so when the normalized title is ambiguous,
  // prefer the airing of a show the anchor character actually appears in,
  // falling back to the higher-rated airing.
  const epRows = await db.episode.findMany({ select: { id: true, show: true, title: true, rating: true } });
  const epByNorm = new Map<string, Array<{ id: string; show: string; rating: number }>>();
  for (const r of epRows) {
    const key = epNorm(r.title);
    if (!key) continue;
    const arr = epByNorm.get(key) || [];
    arr.push({ id: r.id, show: r.show, rating: r.rating });
    epByNorm.set(key, arr);
  }
  const showsOfSlug = new Map(
    all.map(c => [c.slug, new Set((c.shows || []).map((s: any) => s?.show).filter(Boolean))])
  );
  const episodes = [...epByTitle.values()]
    .filter(e => e.rating >= 8.5)
    .sort((a, b) => b.rating - a.rating)
    .slice(0, 10)
    .map(e => {
      const anchor = epAnchor.get(epNorm(e.title));
      // canonical protagonist wins unless it scores far lower (data glitch guard)
      const merged = anchor && (anchor.tier !== 'guest' || e.tier === 'guest') ? { ...e, ...anchor } : e;
      const cands = epByNorm.get(epNorm(merged.title)) || [];
      let show: string | undefined;
      let epId: string | undefined;
      if (cands.length === 1) {
        show = cands[0].show;
        epId = cands[0].id;
      } else if (cands.length > 1) {
        const mine = showsOfSlug.get(merged.slug);
        const hit = (mine && cands.find(cd => mine.has(cd.show)))
          || [...cands].sort((a, b) => b.rating - a.rating)[0];
        show = hit.show;
        epId = hit.id;
      }
      // fanScore on episode rows was anchor-selection bookkeeping (the
      // max-score comparisons above), never rendered — EpisodeRow shows the
      // IMDb rating and the anchor chip. Projected out here so the payload
      // carries only the fields the episode list actually reads.
      return {
        title: merged.title,
        rating: merged.rating,
        slug: merged.slug,
        name: merged.name,
        tier: merged.tier,
        ...(show && epId ? { show, epId } : {}),
      };
    });

  // ---- trope analysis: which tropes do the fans' favorites carry? ----
  // Compare trope frequency among the top-100 fan favorites against the whole
  // vault: lift > 1 means the trope is overrepresented in beloved characters.
  const fanPool = byScore.slice(0, 100);
  const baseline = all.filter(c => (c.tropes || []).length > 0);
  const topCounts = new Map<string, number>();
  const allCounts = new Map<string, number>();
  for (const c of fanPool) {
    const seen = new Set<string>(c.tropes || []);
    for (const t of seen) topCounts.set(t, (topCounts.get(t) || 0) + 1);
  }
  for (const c of baseline) {
    const seen = new Set<string>(c.tropes || []);
    for (const t of seen) allCounts.set(t, (allCounts.get(t) || 0) + 1);
  }
  const tropeStats = [...topCounts.entries()]
    .filter(([, n]) => n >= 4)
    .map(([raw, n]) => {
      const baseN = allCounts.get(raw) || 1;
      const lift = (n / fanPool.length) / (baseN / baseline.length);
      const carriers = fanPool
        .filter(c => (c.tropes || []).includes(raw))
        .sort((a, b) => (b.fanScore || 0) - (a.fanScore || 0))
        .slice(0, 3)
        .map(c => c.name.split(' / ')[0]);
      const row = resolveTrope(raw);
      return {
        key: row?.key || tropeNormKey(raw),
        title: row?.title || raw.replace(/([a-z])([A-Z])/g, '$1 $2'),
        count: n,
        lift: Math.round(lift * 10) / 10,
        fans: carriers,
        hasDesc: row?.hasDesc ?? false,
      };
    })
    .sort((a, b) => b.count * b.lift - a.count * a.lift)
    .slice(0, 9);

  // ---- methodology panel: what the score is made of ----
  const withEp = all.filter(c => c.fanData?.ep?.n).length;
  const withSignals = all.filter(c => c.fanData?.signals && Object.keys(c.fanData.signals).length > 0).length;
  const withArticles = all.filter(c => (c.fanData?.buzz?.articles || 0) > 0).length;
  const labelCounts: Record<string, number> = {};
  for (const c of all) {
    const l = c.fanLabel;
    if (l) labelCounts[l] = (labelCounts[l] || 0) + 1;
  }

  const fanBoardBody = JSON.stringify({
    methodology: {
      blurb:
        'Every character carries a researched 0–100 fan rating distilled from three independent ' +
        'fan-signal sources: IMDb episode ratings for the episodes a character anchors, TVTropes ' +
        'audience-reaction pages (Ensemble Dark Horse, Evil Is Cool, Love to Hate, The Scrappy…), ' +
        'and a 91-article fan-press corpus (CBR, ScreenRant). Episode quality carries the most ' +
        'weight. The characters fans love live in the episodes fans rewatch.',
      weights: [
        { key: 'episodes', label: 'Episode quality', pct: 34, hint: 'IMDb ratings of episodes the character anchors' },
        { key: 'buzz', label: 'Fan buzz', pct: 30, hint: 'TVTropes YMMV signals + fan-press mentions' },
        { key: 'depth', label: 'Character depth', pct: 18, hint: 'Trope DNA, backstory, powers, portrait' },
        { key: 'prominence', label: 'Prominence', pct: 18, hint: 'Role tier, show span, incarnations' },
      ],
      sources: [
        'IMDb episode ratings (datasets.imdbws.com, 8 series joined)',
        'TVTropes YMMV pages, crowd-sourced audience reactions',
        '91 fan-press articles (CBR, ScreenRant rankings & polls)',
      ],
      counts: {
        scored: all.filter(c => (c.fanScore || 0) > 0).length,
        withEpisodeData: withEp,
        withFanSignals: withSignals,
        withArticleMentions: withArticles,
      },
      labelCounts,
      boosts: [
        'Cult Favorite boost: one-off guests the fandom adopted (Ensemble Dark Horse, or born in an IMDb 8.7+ episode)',
        'Villain-love boost: Evil Is Cool / Love To Hate (villains fans root for)',
        'Penalties: The Scrappy, Creator\u2019s Pet, Base-Breaking Character',
      ],
    },
    labelScale: [
      { label: 'Icon', min: 88 },
      { label: 'Fan Favorite', min: 78 },
      { label: 'Beloved', min: 66 },
      { label: 'Fan-Approved', min: 54 },
      { label: 'Solid Presence', min: 42 },
      { label: 'Deep Cut', min: 30 },
      { label: 'Bit Part', min: 0 },
    ],
    top,
    villains,
    heroes,
    oneOffs,
    antiheroes,
    cult,
    episodes,
    tropes: tropeStats,
  });
  // pin only when no sync raced the build — a pre-sync (or torn) body must
  // not be served for a full TTL; the next request rebuilds from fresh caches
  if (buildGen === storiesGeneration()) {
    fanBoardCache = fanBoardBody;
    fanBoardAt = Date.now();
    fanBoardGen = buildGen;
  }
  return new NextResponse(fanBoardBody, { headers: { 'content-type': 'application/json' } });
  } catch (e) {
    // the 503 tells the client the ledger is down; this trace tells the
    // server log WHY — cache misses, DB errors and sync races all funnel
    // here, and the old silent catch left nothing to diagnose
    console.error('[fan-favorites]', e);
    return NextResponse.json({ error: 'fan ledger unavailable' }, { status: 503 });
  }
}
