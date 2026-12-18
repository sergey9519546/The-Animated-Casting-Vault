/**
 * Sync-on-change watcher — recovery shell edition.
 * The real pipeline watcher (audit v3 -> O6) lived in the stranded session's
 * src/lib and realigned the SQLite DB with the scraper/data artifacts on
 * every change. Until those payloads are reassembled here, this stub keeps
 * the instrumentation-hook import resolvable and completely dormant: no
 * timers, no watchers, no DB writes, no crash surface.
 */
export function startAutoSync(): void {
  // Dormant by design. The DB stays whatever the boot hook left it as.
}
