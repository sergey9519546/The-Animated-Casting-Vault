/**
 * Sync-on-change watcher (audit v3 → O6, v4 implementation).
 *
 * Every 60s compares a cheap signature: mtimes of the pipeline artifacts
 * (merged characters, images manifest, backstories, curated profiles) plus
 * the portrait count on disk. On change — and at most once per 5 minutes —
 * runs the ~0.4s idempotent sync. This closes audit v3 → D1's residual
 * window (a crash between artifact write and manual sync) and makes the
 * stats-skew class (v3 → D4) self-healing.
 */
import { statSync, readdirSync } from 'fs';
import path from 'path';

const ROOT = process.cwd();
const ARTIFACTS = [
  'scraper/data/characters-merged.json',
  'scraper/data/images.json',
  'scraper/data/backstories.json',
  'scraper/data/curated-profiles.json',
].map((p) => path.join(ROOT, p));
const IMG_DIR = path.join(ROOT, 'public', 'characters');

const TICK_MS = 60_000;
const MIN_GAP_MS = 5 * 60_000;
const BOOT_GRACE_MS = 20_000;

let timer: ReturnType<typeof setInterval> | null = null;
let syncing = false;
let lastSig = '';
let lastSyncAt = 0;
const bootedAt = Date.now();

function signature(): string {
  const parts: string[] = [];
  for (const f of ARTIFACTS) {
    try {
      parts.push(String(Math.round(statSync(f).mtimeMs)));
    } catch {
      parts.push('-');
    }
  }
  let count = 0;
  try {
    count = readdirSync(IMG_DIR).filter((f) => f.endsWith('.jpg')).length;
  } catch { /* dir missing */ }
  parts.push(String(count));
  return parts.join('|');
}

async function tick() {
  if (syncing) return;
  if (Date.now() - bootedAt < BOOT_GRACE_MS) return;
  const sig = signature();
  if (sig === lastSig) return;
  if (Date.now() - lastSyncAt < MIN_GAP_MS) return;
  syncing = true;
  try {
    const { startSync } = await import('./sync');
    const r = await startSync();
    if (r.started) {
      lastSig = sig;
      lastSyncAt = Date.now();
    }
  } catch {
    // transient (e.g. artifact mid-write) — retried on the next tick
  } finally {
    syncing = false;
  }
}

export function startAutoSync() {
  if (timer) return;
  timer = setInterval(() => {
    void tick();
  }, TICK_MS);
  (timer as any)?.unref?.();
}
