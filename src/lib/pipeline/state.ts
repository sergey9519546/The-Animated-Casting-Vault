/**
 * Pipeline state — module-global singleton that survives across requests
 * within the dev server process (dies on hot reload; jobs are resume-safe).
 */
export interface JobStatus {
  name: string;
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  processed: number;
  ok: number;
  failed: number;
  total: number;
  lastMessage: string;
  lastLogAt: string | null;
}

export interface PipelineState {
  jobs: Record<string, JobStatus>;
  activeWorker: 'images' | 'backstories' | 'narratives' | null;
}

declare global {
   
  var __pipelineState: PipelineState | undefined;
}

function newJob(name: string): JobStatus {
  return {
    name, running: false, startedAt: null, finishedAt: null,
    processed: 0, ok: 0, failed: 0, total: 0,
    lastMessage: 'not started', lastLogAt: null,
  };
}

export function getPipelineState(): PipelineState {
  if (!globalThis.__pipelineState) {
    globalThis.__pipelineState = { jobs: {}, activeWorker: null };
  }
  return globalThis.__pipelineState;
}

export function getJob(name: string): JobStatus {
  const s = getPipelineState();
  if (!s.jobs[name]) s.jobs[name] = newJob(name);
  return s.jobs[name];
}

export function jobLog(job: JobStatus, message: string, counts?: { processed?: number; ok?: number; failed?: number; total?: number }) {
  job.lastMessage = message.substring(0, 300);
  job.lastLogAt = new Date().toISOString();
  if (counts) {
    if (counts.processed !== undefined) job.processed = counts.processed;
    if (counts.ok !== undefined) job.ok = counts.ok;
    if (counts.failed !== undefined) job.failed = counts.failed;
    if (counts.total !== undefined) job.total = counts.total;
  }
}
