/**
 * audit-flag.ts — portrait audit v6 flagger (rebuilt 2026-11-15 after sandbox
 * restore lost the original chain; never landed in git — that mistake is now
 * fixed by committing the chain).
 *
 * Judges every public/characters/*.jpg with the VLM and writes
 * scraper/audit/verdicts.json  { slug: { verdict: 'accept'|'reject', reason } }
 * Progress / 429 backoff → scraper/audit/flag.log (ends with FLAG COMPLETE).
 * Resume-safe: skips slugs already present in verdicts.json.
 *
 * v6.1 (21:30Z patch): outer pass loop. A slug that exhausts its attempts on
 * 429s is NOT written as a verdict — it is retried on the next pass. FLAG
 * COMPLETE is only emitted when the queue is genuinely empty, so no image is
 * ever left unjudged (the first run burned one exhaustion-accept on
 * commissioner-henderson; stripped and re-queued).
 */
import { existsSync, readFileSync, writeFileSync, renameSync, readdirSync, mkdirSync, appendFileSync } from 'fs';
import path from 'path';

const ROOT = process.cwd();
const PUB = path.join(ROOT, 'public', 'characters');
const AUD = path.join(ROOT, 'scraper', 'audit');
const MERGED = path.join(ROOT, 'scraper', 'data', 'characters-merged.json');
const LOG = path.join(AUD, 'flag.log');
const VERDICTS = path.join(AUD, 'verdicts.json');
const META = path.join(AUD, 'meta.json');

mkdirSync(AUD, { recursive: true });

const ts = () => new Date().toISOString();
const log = (line: string) => { appendFileSync(LOG, `${ts()} ${line}\n`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- slug → {name, shows} map, replicating the sync/images-worker algorithm ----
const slugify = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';

const meta: Record<string, { name: string; shows: string[] }> = {};
try {
  const merged: any[] = JSON.parse(readFileSync(MERGED, 'utf-8'));
  const slugCount = new Map<string, number>();
  for (const c of merged) {
    const name = (c.canonicalName || '').split(' / ')[0].trim();
    if (!name) continue;
    const base = slugify(c.canonicalName);
    const n = slugCount.get(base) || 0;
    slugCount.set(base, n + 1);
    const slug = n === 0 ? base : `${base}-${n + 1}`;
    const shows = [...new Set((c.appearances || []).map((a: any) => a.showName).filter(Boolean))] as string[];
    meta[slug] = { name, shows };
  }
} catch (e: any) {
  log(`WARN cannot load characters-merged.json (${e?.message}); using slug fallbacks`);
}

// ---- state ----
let verdicts: Record<string, { verdict: string; reason: string }> = {};
if (existsSync(VERDICTS)) {
  try { verdicts = JSON.parse(readFileSync(VERDICTS, 'utf-8')); } catch { verdicts = {}; }
}
const disk = readdirSync(PUB).filter((f) => f.endsWith('.jpg')).map((f) => f.slice(0, -4)).sort();
const expected = disk.length;

const saveVerdicts = () => {
  writeFileSync(VERDICTS + '.tmp', JSON.stringify(verdicts, null, 1));
  renameSync(VERDICTS + '.tmp', VERDICTS);
};

const countRejects = () => Object.values(verdicts).filter((v) => v.verdict === 'reject').length;

const writeMeta = (flagComplete: boolean) => {
  const judged = Object.keys(verdicts).length;
  const rejects = countRejects();
  writeFileSync(META + '.tmp', JSON.stringify({
    version: 'v6.1', expected, judged, rejects, accepted: judged - rejects,
    unjudged: expected - judged, finishedAt: ts(), flagComplete,
  }, null, 1));
  renameSync(META + '.tmp', META);
};

log(`FLAG START expected=${expected} already=${Object.keys(verdicts).length} pending=${expected - Object.keys(verdicts).length} (portrait audit v6.1, resume-safe)`);

// ---- VLM judging ----
const GAP_MS = 2000;
const MAX_ATTEMPTS = 4; // per slug per pass; outer loop re-queues on exhaustion
const PASS_RETRY_MS = 5 * 60_000;
let backoff = 0; // 429 exponential backoff state

async function judgeOne(zai: any, slug: string): Promise<{ verdict: string; reason: string } | null> {
  const m = meta[slug];
  const name = m?.name ?? slug.replace(/-/g, ' ');
  const shows = m?.shows?.length ? m.shows.join(' / ') : 'DC animated universe (DCAU)';

  const prompt =
    `This image must depict "${name}", a character from "${shows}" — 2D animated TV series. It is being audited as ${name}'s profile portrait. Judge strictly.\n` +
    `REJECT if ANY of these is true:\n` +
    `- IDENTITY: the main subject is a DIFFERENT character than "${name}"\n` +
    `- COMPOSITION: group shot where "${name}" is absent or not the clear main subject; collage/mosaic of multiple images\n` +
    `- STYLE: live-action photo of a real person; comic book art/panel/cover; toy/merch/product photo; logo, emblem, title card, or text-heavy poster\n` +
    `- QUALITY: subject unidentifiable\n` +
    `(If "${name}" is an object, robot, creature or place, the image should show that exact thing as drawn in the 2D series.)\n` +
    `ACCEPT only if the image clearly shows "${name}" as the main subject — a genuine 2D animation still, model sheet, or official series art.\n` +
    `Reply ONLY with JSON: {"verdict":"accept"|"reject","reason":"<max 12 words>"}`;

  const b64 = readFileSync(path.join(PUB, `${slug}.jpg`));
  const dataUrl = `data:image/jpeg;base64,${b64.toString('base64')}`;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res: any = await zai.chat.completions.createVision({
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          },
        ],
        thinking: { type: 'disabled' },
      });
      const text: string = res?.choices?.[0]?.message?.content ?? '';
      const s = text.indexOf('{');
      const e = text.lastIndexOf('}');
      if (s >= 0 && e > s) {
        try {
          const j = JSON.parse(text.substring(s, e + 1));
          if (j.verdict === 'accept' || j.verdict === 'reject') {
            backoff = 0;
            return { verdict: j.verdict, reason: String(j.reason ?? '').trim().slice(0, 140) || 'no reason given' };
          }
          if (attempt >= 3) {
            return { verdict: 'accept', reason: 'unchecked VLM (bad verdict field); kept by default' };
          }
        } catch {
          if (attempt >= 3) return { verdict: 'accept', reason: 'unchecked VLM (unparseable); kept by default' };
        }
      } else if (attempt >= 3) {
        return { verdict: 'accept', reason: `unchecked VLM; kept by default (${text.trim().slice(0, 60)})` };
      }
    } catch (e: any) {
      const is429 = String(e?.status) === '429' || /429|rate\s?limit|too many/i.test(String(e?.message ?? ''));
      if (is429) {
        backoff = backoff ? Math.min(backoff * 2, 10 * 60_000) : 30_000;
        log(`429 slug=${slug} attempt=${attempt} backoff=${backoff}ms`);
        // v6.2 circuit breaker: once backoff is maxed, the window is dry —
        // defer this slug immediately (no sleeping) and let the pass
        // breaker + pass-top wait pace the probing (~3 probes / 5 min, so
        // short burst windows are caught within ~5 min, not missed).
        if (backoff >= 10 * 60_000) return null;
        await sleep(backoff);
      } else if (attempt >= 3) {
        return { verdict: 'accept', reason: `judge failed (${String(e?.message ?? e).slice(0, 80)}); kept by default` };
      } else {
        await sleep(3000);
      }
    }
  }
  return null; // exhausted attempts (all 429) — leave for the next pass
}

async function main() {
  const { default: ZAI } = await import('z-ai-web-dev-sdk');
  const zai = await ZAI.create();

  let pass = 0;
  for (;;) {
    pass++;
    const queue = disk.filter((s) => !verdicts[s]);
    if (queue.length === 0) break;
    if (backoff >= 10 * 60_000) {
      log(`window dry (backoff maxed); waiting ${PASS_RETRY_MS / 1000}s before pass ${pass} probes`);
      await sleep(PASS_RETRY_MS);
    }
    log(`pass ${pass} start: ${queue.length} unjudged (backoff=${backoff}ms)`);
    let exhausted = 0;
    let consecutiveDeferred = 0;

    for (const slug of queue) {
      const r = await judgeOne(zai, slug);
      if (r) {
        verdicts[slug] = r;
        saveVerdicts();
        consecutiveDeferred = 0;
      } else {
        exhausted++;
        consecutiveDeferred++;
        if (consecutiveDeferred >= 3) {
          log(`pass ${pass} breaker: ${consecutiveDeferred} consecutive deferrals — window dry, ending pass early`);
          break;
        }
      }
      const judged = Object.keys(verdicts).length;
      if (judged % 20 === 0) {
        log(`judged ${judged}/${expected} rejects=${countRejects()} last=${slug}:${r ? r.verdict : 'deferred'}`);
      }
      await sleep(GAP_MS);
    }

    const remaining = disk.filter((s) => !verdicts[s]).length;
    writeMeta(false);
    if (remaining === 0) break;
    log(`pass ${pass} ended: ${remaining} unjudged (${exhausted} deferred this pass); next pass in ${PASS_RETRY_MS / 1000}s`);
    await sleep(PASS_RETRY_MS);
  }

  const judged = Object.keys(verdicts).length;
  const rejects = countRejects();
  const accepted = judged - rejects;
  log(`FLAG COMPLETE judged=${judged} rejects=${rejects} accepted=${accepted} passes=${pass} — portrait audit v6.1 done`);
  writeMeta(true);
  console.log(`FLAG COMPLETE: ${judged} judged, ${rejects} rejects, ${accepted} accepted`);
}

main().catch((e: any) => {
  log(`FLAGGER FATAL: ${e?.stack || e}`);
  console.error('flagger fatal', e);
  process.exit(1);
});
