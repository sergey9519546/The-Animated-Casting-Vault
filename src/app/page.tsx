import { Suspense } from 'react';
import { LibraryApp } from '@/components/library/library-app';

/** Minimal pre-hydration shell — the dark base + centered vault mark, so a
 *  blank flash never precedes the store's post-rehydrate first paint. */
function VaultFallback() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-950" aria-busy="true">
      <div className="flex flex-col items-center gap-3 text-zinc-600">
        {/* a plain amber star placeholder while the app suspends */}
        <svg viewBox="0 0 32 32" className="h-10 w-10" aria-hidden>
          <path d="M16 5l2.6 6.3 6.8.5-5.2 4.5 1.6 6.7L16 19.5l-5.8 3.5 1.6-6.7-5.2-4.5 6.8-.5z" fill="#fbbf24" fillOpacity="0.25" />
        </svg>
        <p className="text-xs font-semibold uppercase tracking-[0.2em]">Opening the vault…</p>
      </div>
    </div>
  );
}

export default function Home() {
  return (
    <Suspense fallback={<VaultFallback />}>
      <LibraryApp />
    </Suspense>
  );
}
