'use client';

import { AlertTriangle, RotateCcw } from 'lucide-react';

/**
 * The shared fetch-failure card — every view's data panel renders this on a
 * failed request instead of a silent blank. Message is optional (some
 * callers pass a fixed string, some the caught error text); the retry
 * button only renders when the caller can actually retry.
 */
export function FetchError({ title, message, onRetry }: {
  title: string;
  message?: string | null;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col items-center gap-3 rounded-xl border border-rose-500/25 bg-rose-500/[0.05] px-6 py-8 text-center"
    >
      <span className="flex h-10 w-10 items-center justify-center rounded-full border border-rose-500/25 bg-rose-500/10">
        <AlertTriangle className="h-5 w-5 text-rose-400" aria-hidden />
      </span>
      <div className="space-y-1">
        <p className="text-[13px] font-semibold text-zinc-100">{title}</p>
        {message && (
          <p className="mx-auto max-w-md text-[12px] leading-relaxed text-zinc-400">{message}</p>
        )}
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="flex h-9 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3.5 text-[12px] font-semibold text-zinc-200 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Try again
        </button>
      )}
    </div>
  );
}
