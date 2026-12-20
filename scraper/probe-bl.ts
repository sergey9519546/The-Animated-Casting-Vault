/**
 * probe-bl.ts — bounded Browserless health probe. Prints ONLY the HTTP status
 * (never the token: it is passed to curl via a stdin config, not argv/disk).
 * Usage: bun scraper/probe-bl.ts [timeoutSec]
 */
import { spawn } from 'child_process';
import { readFileSync, mkdtempSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';

const timeoutSec = parseInt(process.argv[2] || '50', 10);
let token = process.env.BROWSERLESS_TOKEN || '';
if (!token) {
  for (const f of ['.env.local', '.env']) {
    try {
      const m = readFileSync(path.join('/home/z/my-project', f), 'utf-8').match(/^BROWSERLESS_TOKEN=(.+)$/m);
      if (m) { token = m[1].trim(); break; }
    } catch { /* */ }
  }
}
if (!token) { console.log('NO TOKEN FOUND'); process.exit(1); }

const dir = mkdtempSync(path.join(os.tmpdir(), 'blprobe-'));
const bodyFile = path.join(dir, 'body.json');
writeFileSync(bodyFile, JSON.stringify({ code: 'export default async () => 42', context: {} }));
const cfg =
  `url = "https://production-sfo.browserless.io/function?token=${token}"\n` +
  `header = "Content-Type: application/json"\n` +
  `data-binary = "@${bodyFile}"\n` +
  `max-time = ${timeoutSec}\n` +
  `silent\nshow-error\n`;

const t0 = Date.now();
const p = spawn('curl', ['-X', 'POST', '-K', '-', '-w', '%{http_code}'], { stdio: ['pipe', 'pipe', 'pipe'] });
let out = '', err = '';
p.stdout.on('data', (d) => { out += d; });
p.stderr.on('data', (d) => { err += d; });
p.on('close', (code) => {
  const ms = Date.now() - t0;
  const status = out.trim().slice(-3);
  const bodyHead = out.trim().slice(0, -3).slice(0, 60);
  console.log(`HTTP ${status || '000'} in ${ms}ms curlExit=${code} ${err.trim().slice(0, 60)} body=${bodyHead}`);
});
p.stdin.end(cfg);
