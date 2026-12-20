/**
 * cast-audit.ts — targeted portrait audit of the user's Casting Desk cast
 * (2026-11-24). The user's rule: better NO photo than a WRONG photo.
 *
 * Scope: every cast member whose portrait jpg exists AND who isn't already
 * terminal in the grid audit (VERIFIED match / DELETED mismatch). Includes
 * pending-recheck flags, not-flagged-but-jpg (only passed the low-res grid
 * phase-1 scan), and unsure-kept (second look at full resolution).
 *
 * Gate (same acceptance criteria as main-image-upgrade):
 *   1. is the image 2D animation/cel art (not a live-action photo, product,
 *      vehicle, diagram, poster of the wrong subject)?
 *   2. does it plausibly depict the named character?
 * Verdicts: match (keep) / mismatch (DELETE jpg + manifest entry → app falls
 * back to monogram) / unsure (keep — only confident mismatches are removed).
 *
 * Resume-safe: checkpoint scraper/audit/cast/cast-verdicts.json after every
 * verdict. 429 backoff 30s→15min per item, 15s pacing. Exit 0 when every
 * scoped cast member has a verdict.
 *
 * Run: bun run scraper/cast-audit.ts
 */
import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'fs';
import path from 'path';
import ZAI from 'z-ai-web-dev-sdk';

const ROOT = process.cwd();
const CDIR = path.join(ROOT, 'scraper', 'audit', 'cast');
const CAST = JSON.parse(readFileSync(path.join(CDIR, 'cast-list.json'), 'utf8')) as Array<{ name: string; slug: string | null }>;
const VERDICTS = path.join(CDIR, 'cast-verdicts.json');
const LOGF = path.join(CDIR, 'judge.log');
const MANIFEST = path.join(ROOT, 'scraper', 'data', 'images.json');

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const ts = () => new Date().toISOString();
const log = (line: string) => { try { writeFileSync(LOGF, `${ts()} ${line}\n`, { flag: 'a' }); } catch {} };

function loadJson<T>(p: string, fb: T): T {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return fb; }
}
function saveJson(p: string, v: unknown) {
  writeFileSync(p + '.tmp', JSON.stringify(v, null, 1));
  renameSync(p + '.tmp', p);
}

async function main() {
  // existing grid-audit verdicts — skip terminal ones
  const gridFixes = loadJson<Array<{ slug: string; verdict: string }>>('scraper/audit/grid/grid-fixes.json', []);
  const terminal = new Set(gridFixes.filter(f => f.verdict === 'match' || f.verdict === 'mismatch').map(f => f.slug));
  // prior cast-audit verdicts (resume)
  const verdicts = loadJson<Record<string, { verdict: string; reason: string }>>(VERDICTS, {});

  const targets = CAST.filter(c => {
    if (!c.slug) return false;
    const jpg = path.join(ROOT, 'public', 'characters', `${c.slug}.jpg`);
    if (!existsSync(jpg)) return false;            // no photo = nothing to audit
    if (c.slug in verdicts) return false;          // already judged by us
    if (terminal.has(c.slug)) return false;        // grid audit settled it
    return true;
  });

  const total = targets.length;
  log(`cast-audit start: ${total} portraits in scope (${CAST.length} cast members; skipping no-photo, already-judged, grid-terminal)`);
  console.log(`cast-audit: ${total} portraits in scope`);

  if (total === 0) { log('CAST AUDIT DONE: nothing in scope'); console.log('CAST AUDIT DONE: nothing in scope'); return; }

  const zai = await ZAI.create();
  let manifest = loadJson<Record<string, unknown>>(MANIFEST, {});
  let backoff = 30_000;

  // BATCH-3 MODE (2026-12-03): the quota window stayed dry for 12+ hours and
  // the remaining 28 cast portraits could not afford one VLM call each —
  // three portraits are now judged per call (images numbered in order; the
  // model returns a JSON array, one verdict per idx). Same defer-on-quota
  // semantics: no verdict → next pass; never delete blind.
  const BATCH = 3;
  for (let ci = 0; ci < targets.length; ci += BATCH) {
    const chunk = targets.slice(ci, ci + BATCH);
    const live: Array<{ c: { name: string; slug: string }; jpg: string }> = [];
    for (const c of chunk) {
      const jpg = path.join(ROOT, 'public', 'characters', `${c.slug}.jpg`);
      if (!existsSync(jpg)) { // someone else (grid phase 2) removed it meanwhile
        verdicts[c.slug!] = { verdict: 'gone', reason: 'jpg removed by grid phase 2 while cast-audit was queued' };
        saveJson(VERDICTS, verdicts); log(`skip ${c.slug}: jpg already gone`);
        continue;
      }
      live.push({ c: c as { name: string; slug: string }, jpg });
    }
    if (!live.length) continue;
    const chunkSlugs = live.map(it => it.c.slug).join(',');
    const got = new Map<number, { verdict: string; reason: string }>(); // 1-based image idx → verdict
    for (let attempt = 1; attempt <= 5 && got.size < live.length; attempt++) {
      try {
        const lines = live.map((it, j) => `Image ${j + 1} — the character is "${it.c.name}".`).join('\n');
        const content: Array<Record<string, unknown>> = [
          { type: 'text', text: `You are auditing character-library portraits from a DC/Marvel animation universe library, shown in order.\n${lines}\nFor EACH image decide if it is a CORRECT portrait for its listed character. Requirements: (1) it must be 2D animation/cel-art style (NOT a live-action photo, product shot, vehicle, planet, diagram, or toy), and (2) it must plausibly depict the listed character (a card name-plate would show that name). If either requirement fails, it is a mismatch.\nReply ONLY a JSON array with exactly ${live.length} entries in order: [{"idx":1,"verdict":"match","reason":"..."},{"idx":2,"verdict":"mismatch","reason":"..."},...] where each verdict is "match", "mismatch", or "unsure".` },
        ];
        for (const it of live) content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${readFileSync(it.jpg).toString('base64')}` } });
        const res = await zai.chat.completions.createVision({
          messages: [{ role: 'user', content: content as any }],
          thinking: { type: 'disabled' },
        });
        const t = (res.choices[0]?.message?.content || '').trim();
        const m = t.match(/\[[\s\S]*\]/);
        if (m) {
          try {
            const arr = JSON.parse(m[0]);
            for (const j of (Array.isArray(arr) ? arr : [])) {
              const idx = Number(j?.idx);
              if (Number.isInteger(idx) && idx >= 1 && idx <= live.length && ['match', 'mismatch', 'unsure'].includes(j.verdict) && !got.has(idx)) {
                got.set(idx, { verdict: j.verdict, reason: String(j.reason || '').slice(0, 250) });
              }
            }
          } catch { /* retry */ }
        }
        if (got.size < live.length) { log(`batch [${chunkSlugs}] attempt ${attempt}: partial parse ${got.size}/${live.length}`); await sleep(15_000); }
        backoff = 30_000;
      } catch (e: any) {
        const msg = String(e?.message || e).slice(0, 120);
        log(`batch [${chunkSlugs}] attempt ${attempt}: ERROR ${msg}`);
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 900_000);
      }
    }

    for (let j = 0; j < live.length; j++) {
      const { c, jpg } = live[j];
      const verdict = got.get(j + 1);
      if (!verdict) {
        // quota burn: leave for next pass (daemon restart) — never delete blind
        log(`${c.slug}: no verdict (quota) — deferring to next pass`);
        continue;
      }

      verdicts[c.slug] = verdict;
      saveJson(VERDICTS, verdicts);
      if (verdict.verdict === 'mismatch') {
        try {
          unlinkSync(jpg);
          // re-read manifest before writing: grid phase 2 deletes entries in
          // parallel — a stale in-memory copy would resurrect them
          manifest = loadJson<Record<string, unknown>>(MANIFEST, {});
          delete manifest[c.slug];
          saveJson(MANIFEST, manifest);
          log(`FIXED ${c.slug} (${c.name}): removed wrong portrait — ${verdict.reason}`);
          console.log(`FIXED ${c.slug} (${c.name}): ${verdict.reason.slice(0, 90)}`);
        } catch (e: any) {
          log(`FIX-ERROR ${c.slug}: ${e?.message}`);
        }
      } else {
        log(`recheck ${c.slug} (${c.name}): ${verdict.verdict} — kept (${verdict.reason.slice(0, 90)})`);
        console.log(`${c.name}: ${verdict.verdict} — kept`);
      }
    }
    await sleep(15_000);
  }

  const done = Object.keys(verdicts).length;
  log(`pass complete: ${done} verdicts total`);
  const remaining = CAST.filter(c => c.slug && existsSync(path.join(ROOT, 'public', 'characters', `${c.slug}.jpg`)) && !(c.slug in verdicts) && !terminal.has(c.slug)).length;
  if (remaining === 0) {
    log('CAST AUDIT DONE: every scoped cast portrait judged');
    console.log('CAST AUDIT DONE');
  } else {
    log(`CAST AUDIT INCOMPLETE: ${remaining} still without verdict (quota) — exit 1 for daemon restart`);
    console.log(`CAST AUDIT INCOMPLETE: ${remaining} deferred`);
    process.exit(1);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
