/**
 * Image worker launcher — spawns the imgupgrade daemon (the portrait
 * upgrade pipeline: main-image-upgrade.ts + portrait-retry.ts behind
 * scraper/run-daemon.py, which supervises + auto-restarts it) and mirrors
 * its lifecycle into the pipeline state board.
 */
import { spawn } from 'child_process';
import { getPipelineState, getJob, jobLog } from './state';

export async function startImageWorker(): Promise<{ started: boolean; message: string }> {
  const s = getPipelineState();
  const job = getJob('images');
  if (s.activeWorker === 'images' && job.running) {
    return { started: false, message: 'image worker already running' };
  }
  job.running = true;
  job.startedAt = new Date().toISOString();
  job.finishedAt = null;
  s.activeWorker = 'images';
  try {
    const child = spawn(
      'python3',
      ['scraper/run-daemon.py', 'imgupgrade', 'sh', '-c',
        'bun run scraper/main-image-upgrade.ts && bun run scraper/portrait-retry.ts'],
      { cwd: process.cwd(), detached: true, stdio: 'ignore' },
    );
    child.unref();
    jobLog(job, 'image daemon launched (main-image-upgrade + portrait-retry)');
    return { started: true, message: 'image worker daemon launched' };
  } catch (e) {
    job.running = false;
    s.activeWorker = null;
    jobLog(job, `launch failed: ${e instanceof Error ? e.message : String(e)}`);
    return { started: false, message: 'image worker could not be launched' };
  }
}
