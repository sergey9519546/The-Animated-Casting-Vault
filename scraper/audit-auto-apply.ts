/**
 * audit-auto-apply.ts — portrait audit v6 watcher (rebuilt 2026-11-15).
 * Polls until flag.log contains 'FLAG COMPLETE', then:
 *   1. runs scraper/audit/apply.py (idempotent)
 *   2. POSTs {"job":"sync"} to the local pipeline API
 *   3. removes scraper/data/PAUSE_IMAGES (re-enables the image worker)
 *   4. logs 'AUTO-APPLY WATCHER COMPLETE' (stdout → auto-apply-run.log,
 *      plus scraper/audit/auto-apply.log) and exits 0.
 * Launched by the watchdogs with:
 *   setsid nohup bun scraper/audit-auto-apply.ts >> scraper/audit/auto-apply-run.log
 */
import { existsSync, readFileSync, appendFileSync, unlinkSync } from 'fs';
import path from 'path';

const ROOT = process.cwd();
const AUD = path.join(ROOT, 'scraper', 'audit');
const LOG = path.join(AUD, 'flag.log');
const REPORT = path.join(AUD, 'apply-report.json');
const PAUSE = path.join(ROOT, 'scraper', 'data', 'PAUSE_IMAGES');
const APPLY_LOG = path.join(AUD, 'auto-apply.log');

const ts = () => new Date().toISOString();
const logW = (line: string) => { console.log(line); appendFileSync(APPLY_LOG, `${ts()} ${line}\n`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CHECK_MS = 20_000;

async function postSync(): Promise<boolean> {
  try {
    const res = await fetch('http://localhost:3000/api/admin/pipeline', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ job: 'sync' }),
    });
    const body = await res.text();
    logW(`sync POST -> ${res.status} ${body.slice(0, 200)}`);
    return res.ok;
  } catch (e: any) {
    logW(`sync POST failed: ${e?.message ?? e}`);
    return false;
  }
}

async function main() {
  logW('WATCHER START (portrait audit v6.1)');
  for (;;) {
    let flagDone = false;
    try {
      if (existsSync(LOG)) {
        const txt = readFileSync(LOG, 'utf-8');
        // v6.1: only a FLAG COMPLETE that comes AFTER the latest FLAG START
        // counts — an append-only flag.log across restarts must never let a
        // stale completion from an earlier run trigger a premature apply.
        const lastStart = txt.lastIndexOf('FLAG START');
        const lastComplete = txt.lastIndexOf('FLAG COMPLETE');
        flagDone = lastComplete >= 0 && lastComplete > lastStart;
      }
    } catch { /* retry next cycle */ }

    const reportExists = existsSync(REPORT);

    if (flagDone && !reportExists) {
      logW('flag complete → running apply.py');
      try {
        const r = Bun.spawnSync(['python3', path.join(AUD, 'apply.py')]);
        const out = r.stdout.toString().trim();
        const err = r.stderr.toString().trim();
        if (out) logW(out);
        if (err) logW(`apply.py stderr: ${err.slice(0, 300)}`);
      } catch (e: any) {
        logW(`apply.py spawn failed: ${e?.message ?? e}`);
      }
    }

    if (existsSync(REPORT)) {
      // post-apply: sync DB, unpause image worker, emit completion markers
      let syncOk = false;
      for (let i = 0; i < 3 && !syncOk; i++) {
        syncOk = await postSync();
        if (!syncOk) await sleep(10_000);
      }
      try {
        if (existsSync(PAUSE)) { unlinkSync(PAUSE); logW('removed PAUSE_IMAGES (image worker re-enabled)'); }
      } catch (e: any) { logW(`PAUSE_IMAGES remove failed: ${e?.message ?? e}`); }
      logW('AUTO-APPLY WATCHER COMPLETE');
      process.exit(0);
    }

    await sleep(CHECK_MS);
  }
}

main().catch((e: any) => {
  logW(`WATCHER FATAL: ${e?.stack || e}`);
  process.exit(1);
});
