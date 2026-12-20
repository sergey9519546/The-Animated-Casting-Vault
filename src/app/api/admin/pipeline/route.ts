import { NextRequest, NextResponse } from 'next/server';
import { getPipelineState } from '@/lib/pipeline/state';
import { startImageWorker } from '@/lib/pipeline/images';
import { startBackstoryWorker } from '@/lib/pipeline/backstories';
import { startSync } from '@/lib/pipeline/sync';
import { startProcJob, pollAllProcJobs } from '@/lib/pipeline/proc-jobs';

export const dynamic = 'force-dynamic';

/** Pipeline control gate. With ADMIN_TOKEN set, POSTs require the matching
 *  x-admin-token header. Unset → the control surface is CLOSED: the gateway
 *  exposes this app publicly, and a tokenless default must never let an
 *  anonymous request kill the server (restart-server) or spawn
 *  quota-burning workers. GET status stays open — it is read-only. */
function authorized(req: NextRequest): boolean {
  const token = process.env.ADMIN_TOKEN;
  if (!token) return false;
  return req.headers.get('x-admin-token') === token;
}

export async function GET() {
  pollAllProcJobs();
  const s = getPipelineState();
  return NextResponse.json({ jobs: s.jobs });
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json(
      { error: 'unauthorized — pipeline control is disabled (set ADMIN_TOKEN to enable)' },
      { status: 401 },
    );
  }
  let body: any = {};
  try { body = await req.json(); } catch { /* empty body */ }
  const job = body?.job;
  if (job === 'images') {
    const r = await startImageWorker();
    return NextResponse.json(r);
  }
  if (job === 'backstories') {
    const r = await startBackstoryWorker();
    return NextResponse.json(r);
  }
  if (job === 'sync') {
    const r = await startSync();
    return NextResponse.json(r);
  }
  if (job === 'tropes2' || job === 'wikiimages' || job === 'charimages' || job === 'fandomgap' || job === 'fandom' || job === 'lastmile' || job === 'wikicrawl' || job === 'wikicharimages') {
    const r = startProcJob(job);
    return NextResponse.json(r);
  }
  if (job === 'restart-server') {
    // last resort: kill the dev server process (supervisor/environment restarts or we re-launch)
    setTimeout(() => process.exit(13), 250);
    return NextResponse.json({ started: true, message: 'server restarting' });
  }
  return NextResponse.json({ error: 'unknown job' }, { status: 400 });
}
