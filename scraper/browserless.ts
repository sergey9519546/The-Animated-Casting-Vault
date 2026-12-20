/**
 * Browserless.io client — quota-free browser rendering for scrapers.
 *
 * Replaces the ZAI page_reader transport (which shares a hard 429 quota
 * with chat/images) for JS-heavy pages like TVTropes. Token comes from
 * BROWSERLESS_TOKEN (kept in .env.local, gitignored — never in source).
 *
 * Endpoint: production-sfo.browserless.io, shared cloud, REST /content.
 * Concurrency 1 + polite pacing; 429 → exponential backoff, matching the
 * account's rate/concurrency limits.
 *
 * Undo: rm scraper/browserless.ts .env.local (nothing else depends on it
 * except the scrapers that import it).
 */
import { existsSync } from 'fs';
import { mkdir, readFile, writeFile } from 'fs/promises';
import path from 'path';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'scraper', 'raw', 'bl');
const ENDPOINT = 'https://production-sfo.browserless.io/content';
const CONCURRENCY_COOLDOWN_MS = 20000;
const MAX_BACKOFF_MS = 300000;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export function blToken(): string {
  const t = process.env.BROWSERLESS_TOKEN;
  if (!t) throw new Error('BROWSERLESS_TOKEN not set (add it to .env.local)');
  return t;
}

export function blCachePath(url: string): string {
  const name = url
    .replace(/^https?:\/\//, '')
    .replace(/[^A-Za-z0-9]/g, '_')
    .slice(0, 150);
  return path.join(RAW_DIR, name + '.html');
}

/**
 * Fetch fully-rendered HTML through Browserless /content.
 * - Disk-cached in scraper/raw/bl/ (resumable, zero re-cost).
 * - 429/concurrency → exponential backoff up to 5 min.
 * - Returns html string; throws after `tries` failures.
 */
export async function blContent(url: string, opts: { tries?: number; waitForTimeout?: number } = {}): Promise<string> {
  const { tries = 8, waitForTimeout = 3000 } = opts;
  const cp = blCachePath(url);
  if (existsSync(cp)) {
    const html = await readFile(cp, 'utf-8');
    if (html.length > 3000) return html;
  }
  await mkdir(RAW_DIR, { recursive: true });
  const token = blToken();
  let lastErr = '';
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(`${ENDPOINT}?token=${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, waitForTimeout }),
        signal: AbortSignal.timeout(90000),
      });
      if (res.status === 429) {
        lastErr = '429 rate/concurrency';
        await sleep(Math.min(CONCURRENCY_COOLDOWN_MS * (i + 1), MAX_BACKOFF_MS));
        continue;
      }
      if (!res.ok) {
        lastErr = `HTTP ${res.status}`;
        await sleep(5000 * (i + 1));
        continue;
      }
      const html = await res.text();
      if (html.length < 3000) {
        // challenge/short page — retry once more before giving up
        lastErr = `too short: ${html.length}`;
        await sleep(8000);
        continue;
      }
      await writeFile(cp, html);
      return html;
    } catch (e: any) {
      lastErr = e?.message?.substring(0, 140) || 'unknown';
      await sleep(5000 * (i + 1));
    }
  }
  throw new Error(`blContent FAILED (${url}): ${lastErr}`);
}

/** Small helper: run promises with concurrency 1 and fixed pacing. */
export async function paced<T>(items: T[], paceMs: number, fn: (item: T) => Promise<void>): Promise<void> {
  for (const item of items) {
    await fn(item);
    await sleep(paceMs);
  }
}
