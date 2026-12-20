/**
 * Next.js instrumentation hook — runs once per server boot (nodejs runtime).
 * Starts the sync-on-change watcher (audit v3 → O6): the DB stays aligned
 * with pipeline artifacts without anyone remembering to POST {job:'sync'}.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { startAutoSync } = await import('./lib/pipeline/autosync');
  startAutoSync();
}
