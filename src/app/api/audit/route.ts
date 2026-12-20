import { NextResponse } from 'next/server';
import { existsSync, readFileSync, readdirSync } from 'fs';
import path from 'path';

export const dynamic = 'force-dynamic';

/**
 * GET /api/audit — portrait audit v6 progress.
 * progress.pending = reject-verdict portraits still on disk (0 once applied).
 * progress.stillOnDisk = live jpg count under public/characters.
 */
export async function GET() {
  const ROOT = process.cwd();
  const AUD = path.join(ROOT, 'scraper', 'audit');

  let verdicts: Record<string, any> = {};
  const vp = path.join(AUD, 'verdicts.json');
  if (existsSync(vp)) {
    try { verdicts = JSON.parse(readFileSync(vp, 'utf-8')); } catch { verdicts = {}; }
  }

  const judged = Object.keys(verdicts).length;
  const rejectSlugs = Object.entries(verdicts)
    .filter(([, v]: any) => v?.verdict === 'reject')
    .map(([s]) => s);

  const pubDir = path.join(ROOT, 'public', 'characters');
  const disk = existsSync(pubDir) ? readdirSync(pubDir).filter((f) => f.endsWith('.jpg')) : [];
  const diskSet = new Set(disk.map((f) => f.slice(0, -4)));

  let flagComplete = false;
  const fl = path.join(AUD, 'flag.log');
  if (existsSync(fl)) {
    try { flagComplete = readFileSync(fl, 'utf-8').includes('FLAG COMPLETE'); } catch { /* ignore */ }
  }

  const applied = existsSync(path.join(AUD, 'apply-report.json'));
  let applyReport: any = null;
  if (applied) {
    try { applyReport = JSON.parse(readFileSync(path.join(AUD, 'apply-report.json'), 'utf-8')); } catch { applyReport = null; }
  }

  const pending = rejectSlugs.filter((s) => diskSet.has(s)).length;
  const phase = applied ? 'complete' : flagComplete ? 'ready-to-apply' : 'flagging';

  return NextResponse.json({
    progress: {
      expected: Math.max(judged, disk.length),
      judged,
      accepted: judged - rejectSlugs.length,
      rejects: rejectSlugs.length,
      pending,
      stillOnDisk: disk.length,
      flagComplete,
      applied,
      phase,
    },
    applyReport,
  });
}
