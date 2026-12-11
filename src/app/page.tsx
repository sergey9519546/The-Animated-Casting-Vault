import { Suspense } from 'react';
import { Loader2 } from 'lucide-react';
import { LibraryApp } from '@/components/library/library-app';

/** Minimal branded shell shown while useSearchParams suspends on first paint. */
function VaultFallback() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-zinc-950 text-zinc-100">
      <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-amber-500/40 bg-gradient-to-br from-amber-500/20 to-zinc-900">
        <Loader2 className="h-5 w-5 animate-spin text-amber-400" aria-hidden />
      </div>
      <p className="font-serif text-sm font-semibold tracking-wide text-zinc-300">
        The Animated <span className="text-amber-400">Casting Vault</span>
      </p>
      <p className="text-[10px] uppercase tracking-[0.18em] text-zinc-600" role="status">
        Unrolling the red carpet…
      </p>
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
