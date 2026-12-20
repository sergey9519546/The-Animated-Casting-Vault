/**
 * Proc-job launcher — spawns the one-shot research/repair scrapers the
 * admin pipeline can trigger, supervises their exit, and mirrors status
 * into the pipeline state board. Jobs without a mapped script answer
 * honestly instead of pretending to start.
 */
import { spawn, type ChildProcess } from 'child_process';
import { getJob, jobLog } from './state';

/** job key → command line (run detached from the dev server process) */
const PROC_JOBS: Record<string, string[]> = {
  tropes2: ['python3', 'scraper/tropes-gap.py'],
  wikicrawl: ['python3', 'scraper/wikiurl-fill.py'],
  charimages: ['bun', 'run', 'scraper/portrait-retry.ts'],
  wikiimages: ['bun', 'run', 'scraper/portrait-retry.ts'],
  wikicharimages: ['bun', 'run', 'scraper/portrait-retry.ts'],
};

/** live children by job key — kept only so exit events update the board */
const globalForProc = globalThis as unknown as { __procChildren: Map<string, ChildProcess> };
if (!globalForProc.__procChildren) globalForProc.__procChildren = new Map();
const children = globalForProc.__procChildren;

export function startProcJob(name: string): { started: boolean; message: string } {
  const job = getJob(name);
  const cmd = PROC_JOBS[name];
  if (!cmd) {
    jobLog(job, 'no script mapped for this job');
    return { started: false, message: `no script mapped for job "${name}"` };
  }
  if (job.running) {
    return { started: false, message: `"${name}" is already running` };
  }
  job.running = true;
  job.startedAt = new Date().toISOString();
  job.finishedAt = null;
  try {
    const [bin, ...args] = cmd;
    const child = spawn(bin, args, { cwd: process.cwd(), detached: true, stdio: 'ignore' });
    child.unref();
    children.set(name, child);
    child.on('exit', code => {
      children.delete(name);
      const j = getJob(name);
      j.running = false;
      j.finishedAt = new Date().toISOString();
      jobLog(j, `job exited with code ${code ?? 'null'}`);
    });
    jobLog(job, `${cmd.join(' ')} launched`);
    return { started: true, message: `"${name}" launched` };
  } catch (e) {
    job.running = false;
    jobLog(job, `launch failed: ${e instanceof Error ? e.message : String(e)}`);
    return { started: false, message: `"${name}" could not be launched` };
  }
}

/** Status refresh for the GET board — exit handlers already maintain each
 *  job's running flag; this is the hook for future log-file polling. */
export function pollAllProcJobs(): void {
  /* intentionally lightweight: children track themselves */
}
