/**
 * Backstory worker launcher — spawns the long-running chardatafill daemon
 * (scripts/personality-fill.mjs behind scraper/run-daemon.py, which
 * supervises + auto-restarts it) and mirrors its lifecycle into the
 * pipeline state board.
 */
import { spawn } from 'child_process';
import { getPipelineState, getJob, jobLog } from './state';

export async function startBackstoryWorker(): Promise<{ started: boolean; message: string }> {
  const s = getPipelineState();
  const job = getJob('backstories');
  if (s.activeWorker === 'backstories' && job.running) {
    return { started: false, message: 'backstory worker already running' };
  }
  job.running = true;
  job.startedAt = new Date().toISOString();
  job.finishedAt = null;
  s.activeWorker = 'backstories';
  try {
    const child = spawn(
      'python3',
      ['scraper/run-daemon.py', 'chardatafill', 'bun', 'scripts/personality-fill.mjs'],
      { cwd: process.cwd(), detached: true, stdio: 'ignore' },
    );
    child.unref();
    jobLog(job, 'backstory daemon launched (chardatafill + personality-fill)');
    return { started: true, message: 'backstory worker daemon launched' };
  } catch (e) {
    job.running = false;
    s.activeWorker = null;
    jobLog(job, `launch failed: ${e instanceof Error ? e.message : String(e)}`);
    return { started: false, message: 'backstory worker could not be launched' };
  }
}
