'use client';

/**
 * LibraryApp — recovery console edition.
 *
 * The full vault UI (character grid, dossiers, casting drawer, story browser,
 * trope codex, constellation, chemistry check, development room) lived in the
 * stranded session's src/components/library and was never pushed to GitHub.
 * Until the payloads are recovered, this console renders the live DB state,
 * the recovery inventory, and the character ledger as it exists right now —
 * so the moment data lands, it shows through.
 */

import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  Clapperboard,
  Database,
  Image as ImageIcon,
  Loader2,
  Search,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';

type Stats = {
  characters: number;
  withImage: number;
  episodes: number;
  tropes: number;
  projects: number;
  lastMutation: string | null;
  recovery: {
    dataTargets: number;
    dataShards: number;
    avatarShards: number;
    appSourcePending: boolean;
  };
};

type CharacterLite = {
  slug: string;
  name: string;
  franchise: string;
  tier: string;
  alignment: string;
  roleType: string | null;
  imagePath: string | null;
  btvaImage: string | null;
  hasImage: boolean;
  fanScore: number;
  showCount: number;
};

const PAGE_SIZE = 60;

function StatCard({
  icon: Icon,
  label,
  value,
  hint,
}: {
  icon: typeof Database;
  label: string;
  value: number | string;
  hint?: string;
}) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-900/60 px-4 py-3">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-amber-500/30 bg-amber-500/10">
        <Icon className="h-4 w-4 text-amber-400" aria-hidden />
      </div>
      <div className="min-w-0">
        <p className="text-xl font-semibold tabular-nums text-zinc-100">{value}</p>
        <p className="truncate text-[11px] uppercase tracking-[0.14em] text-zinc-500">
          {label}
        </p>
        {hint ? <p className="truncate text-[11px] text-zinc-600">{hint}</p> : null}
      </div>
    </div>
  );
}

export function LibraryApp() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [statsFailed, setStatsFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<CharacterLite[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetch('/api/stats')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`stats ${r.status}`))))
      .then(setStats)
      .catch(() => setStatsFailed(true));
  }, []);

  const loadCharacters = useCallback(async (q: string, p: number) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(p),
        pageSize: String(PAGE_SIZE),
      });
      if (q) params.set('q', q);
      const res = await fetch(`/api/characters?${params.toString()}`);
      if (!res.ok) return;
      const data = await res.json();
      setItems(Array.isArray(data.items) ? data.items : []);
      setTotal(typeof data.total === 'number' ? data.total : 0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      loadCharacters(query, page);
    }, 250);
    return () => clearTimeout(t);
  }, [loadCharacters, query, page]);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <main className="min-h-screen bg-zinc-950 pb-16 text-zinc-100">
      {/* Masthead */}
      <header className="border-b border-zinc-800/80 bg-gradient-to-b from-zinc-900/80 to-zinc-950">
        <div className="mx-auto max-w-7xl px-6 py-8">
          <div className="flex items-center gap-4">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-amber-500/40 bg-gradient-to-br from-amber-500/25 to-zinc-900">
              <Sparkles className="h-5 w-5 text-amber-400" aria-hidden />
            </div>
            <div>
              <h1 className="font-serif text-2xl font-bold tracking-tight">
                The Animated <span className="text-amber-400">Casting Vault</span>
              </h1>
              <p className="text-xs uppercase tracking-[0.22em] text-zinc-500">
                Recovery console — live database state
              </p>
            </div>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-7xl space-y-8 px-6 pt-8">
        {/* Stats */}
        {statsFailed ? (
          <div className="flex items-center gap-3 rounded-lg border border-red-900/60 bg-red-950/30 px-4 py-3 text-sm text-red-300">
            <ShieldAlert className="h-4 w-4" aria-hidden />
            /api/stats failed — the database may not be reachable.
          </div>
        ) : !stats ? (
          <div className="flex items-center gap-3 px-1 py-2 text-sm text-zinc-500">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Reading the vault ledger…
          </div>
        ) : (
          <section className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            <StatCard icon={Database} label="Characters" value={stats.characters} />
            <StatCard icon={ImageIcon} label="With portraits" value={stats.withImage} />
            <StatCard icon={Clapperboard} label="Rated episodes" value={stats.episodes} />
            <StatCard icon={BookOpen} label="Tropes" value={stats.tropes} />
            <StatCard
              icon={Sparkles}
              label="Projects"
              value={stats.projects}
              hint={stats.lastMutation ? `ledger touched ${stats.lastMutation.slice(0, 10)}` : undefined}
            />
          </section>
        )}

        {/* Recovery status */}
        <section className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-5 py-4">
          <div className="flex items-center gap-2 text-amber-300">
            <ShieldAlert className="h-4 w-4" aria-hidden />
            <h2 className="text-sm font-semibold uppercase tracking-[0.16em]">
              Recovery status
            </h2>
          </div>
          <p className="mt-2 text-sm leading-relaxed text-zinc-300">
            Application shell, Prisma schema and API routes are integrated and live. The
            vault&apos;s data payloads still live only in the stranded session
            {' '}<code className="rounded bg-zinc-900 px-1.5 py-0.5 text-xs text-amber-200">chat-f372e713</code>:
          </p>
          <ul className="mt-2 space-y-1 text-sm text-zinc-400">
            <li>
              · <span className="tabular-nums text-zinc-200">{stats?.recovery.dataTargets ?? 29}</span>{' '}
              JSON payload targets (
              <span className="tabular-nums text-zinc-200">{stats?.recovery.dataShards ?? 219}</span>{' '}
              gzip+base64 shards) listed in <code className="text-xs">data-shards/manifest.json</code>
            </li>
            <li>
              · <span className="tabular-nums text-zinc-200">{stats?.recovery.avatarShards ?? 1573}</span>{' '}
              character portraits staged for avatar-shards/ (never uploaded)
            </li>
            <li>
              · full UI (<code className="text-xs">src/components/library</code>), domain logic
              (<code className="text-xs">src/lib</code>) and the scraper pipeline
              (<code className="text-xs">scraper/</code>)
            </li>
          </ul>
          <p className="mt-2 text-xs text-zinc-500">
            When the payloads are reassembled, the boot hook re-seeds db/custom.db and this
            console turns into the full vault automatically.
          </p>
        </section>

        {/* Ledger */}
        <section>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <div className="relative min-w-[220px] flex-1">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-600"
                aria-hidden
              />
              <input
                value={query}
                onChange={(e) => {
                  setPage(1);
                  setQuery(e.target.value);
                }}
                placeholder="Search the character ledger…"
                className="w-full rounded-md border border-zinc-800 bg-zinc-900/70 py-2 pl-9 pr-3 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/50 focus:outline-none"
              />
            </div>
            <p className="text-xs uppercase tracking-[0.14em] text-zinc-500">
              {loading ? 'loading…' : `${total} in ledger`}
            </p>
          </div>

          {items.length === 0 && !loading ? (
            <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-900/40 px-6 py-14 text-center">
              <Database className="mx-auto h-8 w-8 text-zinc-700" aria-hidden />
              <p className="mt-3 font-serif text-lg text-zinc-300">The ledger is empty</p>
              <p className="mx-auto mt-1 max-w-md text-sm text-zinc-500">
                The character payloads have not been reassembled into this workspace yet.
                Once they land (see recovery status above), the 1,891-character roster
                appears here without any further code changes.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
              {items.map((c) => (
                <article
                  key={c.slug}
                  className="group overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/60"
                >
                  <div className="aspect-[3/4] w-full overflow-hidden bg-gradient-to-br from-zinc-800/60 to-zinc-900">
                    {c.hasImage && c.imagePath ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={c.imagePath}
                        alt={c.name}
                        className="h-full w-full object-cover transition group-hover:scale-[1.03]"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center p-3 text-center">
                        <div>
                          <p className="font-serif text-lg text-zinc-400">{c.name}</p>
                          <p className="mt-1 text-[10px] uppercase tracking-[0.18em] text-zinc-600">
                            no portrait yet
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                  <div className="space-y-0.5 px-3 py-2">
                    <p className="truncate text-sm font-medium text-zinc-200">{c.name}</p>
                    <p className="text-[11px] text-zinc-500">
                      {c.franchise} · {c.tier}
                      {c.roleType ? ` · ${c.roleType}` : ''}
                    </p>
                  </div>
                </article>
              ))}
            </div>
          )}

          {pages > 1 && (
            <div className="mt-4 flex items-center justify-center gap-3 text-sm">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="rounded-md border border-zinc-800 px-3 py-1.5 text-zinc-300 disabled:opacity-40"
              >
                Previous
              </button>
              <span className="tabular-nums text-zinc-500">
                {page} / {pages}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(pages, p + 1))}
                disabled={page >= pages}
                className="rounded-md border border-zinc-800 px-3 py-1.5 text-zinc-300 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
