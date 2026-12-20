/**
 * recheck-dropped.ts — one-off safety net for cards the grid phase-2 recheck
 * silently dropped in a 429 storm (5 failed attempts → flag abandoned, image
 * left in place, no entry in grid-fixes.json).
 *
 * MUST run AFTER the auditchain daemon has exited (grid-fixes.json is only
 * written at the end of phase 2; running earlier would race the chain).
 *
 * Method: identical to grid-judge phase 2 — crop the flagged card from the
 * original sweep PNG (posmap absolute coords → shot-local), one vision call,
 * remove confirmed mismatches (jpg + manifest entry), append every verdict
 * to grid-fixes.json with via:'dropped-recheck', then ask the dev server to
 * re-sync hasImage flags.
 */
import { existsSync, readFileSync, writeFileSync, renameSync, statSync, unlinkSync, readdirSync } from 'fs';
import path from 'path';
import ZAI from 'z-ai-web-dev-sdk';

const ROOT = process.cwd();
const GDIR = path.join(ROOT, 'scraper', 'audit', 'grid');
const FLAGS = path.join(GDIR, 'grid-flags.json');
const FIXES = path.join(GDIR, 'grid-fixes.json');
const POSMAP = path.join(GDIR, 'posmap.json');
const LOGF = path.join(GDIR, 'recheck-dropped.log');

const STRIDE = 1850, VH = 2000, CARD_H = 381, VW = 1600;
const NSHOTS = (() => { try { return readdirSync(GDIR).filter(f => /^g-\d+\.png$/.test(f)).length; } catch { return 64; } })();
// same epoch as grid-judge phase 2 — flags whose main was replaced after the
// 2026-11-22 11:51:31Z capture refer to the OLD image and must not be judged
const CAPTURE_EPOCH = 1_795_348_291;

const ts = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (line: string) => {
  const s = `${ts()} ${line}`;
  console.log(s);
  try { writeFileSync(LOGF, s + '\n', { flag: 'a' }); } catch {}
};

interface Card { label: string; src: string; y: number; x: number }
interface Flag { name: string; slug: string; shot: number; why?: string }

async function main() {
  // CHAIN-COMPLETE GUARD (2026-11-23): grid-fixes.json is now written
  // incrementally (verdict by verdict), so its presence no longer proves
  // completion — require the phase-2 sentinel AND a dead auditchain daemon.
  const DONE = path.join(GDIR, 'grid-phase2.done');
  const CHAIN_LOCK = path.join(ROOT, 'scraper', 'logs', 'auditchain.daemon.lock');
  const chainAlive = (() => {
    try {
      const pid = parseInt(readFileSync(CHAIN_LOCK, 'utf-8').trim(), 10);
      if (!Number.isInteger(pid)) return false;
      process.kill(pid, 0);
      return true;
    } catch { return false; }
  })();
  if (chainAlive || !existsSync(DONE)) {
    log(`ABORT: chain not complete (sentinel=${existsSync(DONE)}, chainAlive=${chainAlive}) — run after the auditchain daemon exits with phase 2 done.`);
    process.exit(1);
  }
  const flags: Record<string, Flag> = JSON.parse(readFileSync(FLAGS, 'utf-8'));
  const fixes: Array<Record<string, any>> = existsSync(FIXES) ? JSON.parse(readFileSync(FIXES, 'utf-8')) : [];
  const pos: { n: number; cards: Card[] } = JSON.parse(readFileSync(POSMAP, 'utf-8'));

  const fixedSlugs = new Set(fixes.map(f => f.slug));
  const dropped = Object.values(flags).filter(f => !fixedSlugs.has(f.slug));
  log(`flags=${Object.keys(flags).length} fixes=${fixes.length} dropped-to-recheck=${dropped.length}`);

  if (dropped.length === 0) { log('nothing to do — no dropped flags'); return; }

  const sharp = (await import('sharp')).default;
  const zai = await ZAI.create();
  const manifestPath = path.join(ROOT, 'scraper', 'data', 'images.json');
  let manifest: Record<string, any> = {};
  if (existsSync(manifestPath)) { try { manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')); } catch {} }

  let removed = 0, kept = 0, unresolved = 0, dryStreak = 0, done = 0;
  const droppedTotal = dropped.length;
  for (const flag of dropped) {
    done++;
    const jpgPath = path.join(ROOT, 'public', 'characters', `${flag.slug}.jpg`);
    if (!existsSync(jpgPath)) {
      // CRASH-HEAL (2026-11-23): jpg gone but manifest entry left behind by an
      // interrupted pass — prune it so sync never reports a broken hasImage.
      if (flag.slug in manifest) { delete manifest[flag.slug]; log(`MANIFEST-PRUNE ${flag.slug}: jpg gone, stale manifest entry removed`); }
      log(`SKIP ${flag.slug}: image already removed`);
      continue;
    }
    try {
      const mtime = statSync(jpgPath).mtimeMs / 1000;
      if (mtime > CAPTURE_EPOCH) { log(`SKIP-STALE ${flag.slug}: main replaced after capture`); continue; }
    } catch { /* keep */ }

    const card = pos.cards.find(c => c.src === `/characters/${flag.slug}.jpg` && c.y >= flag.shot * STRIDE - CARD_H && c.y < flag.shot * STRIDE + VH);
    if (!card) { log(`SKIP ${flag.slug}: not found in posmap for shot ${flag.shot}`); continue; }
    // EDGE-CARD FIX (2026-11-23): same bug as grid-judge phase 2 — cards
    // clipped at a shot's bottom/right edge made extract() throw and the flag
    // was skipped. Pick the sweep where the card is MOST visible, then clamp
    // the crop box to the 1600x2000 frame.
    let useShot = flag.shot, bestVis = -1;
    for (let s = 0; s < NSHOTS; s++) {
      if (!existsSync(path.join(GDIR, `g-${String(s).padStart(3, '0')}.png`))) continue;
      const vt = Math.max(card.y, s * STRIDE), vb = Math.min(card.y + CARD_H, s * STRIDE + VH);
      if (vb - vt > bestVis) { bestVis = vb - vt; useShot = s; }
    }
    const usePng = path.join(GDIR, `g-${String(useShot).padStart(3, '0')}.png`);
    if (!existsSync(usePng)) { log(`SKIP ${flag.slug}: sweep png missing`); continue; }
    const uTop = Math.max(0, card.y - useShot * STRIDE);
    const cLeft = Math.max(0, Math.min(card.x - 8, VW - 265));
    const cTop = Math.max(0, Math.min(uTop - 8, VH - 397));

    let verdict: { verdict: string; reason: string } | null = null;
    let quotaErrs = 0, otherErrs = 0;
    try {
      const cropBuf = await sharp(usePng)
        .extract({ left: cLeft, top: cTop, width: Math.min(265, VW - cLeft), height: Math.min(397, VH - cTop) })
        .jpeg({ quality: 90 })
        .toBuffer();
      for (let attempt = 1; attempt <= 5 && !verdict; attempt++) {
        try {
          const res = await zai.chat.completions.createVision({
            messages: [{
              role: 'user',
              content: [
                { type: 'text', text: `This is one card from a DC/Marvel animation character library. The name-plate says "${flag.name}". Look at the portrait image and decide: does the image really depict ${flag.name}? A preliminary scan flagged it as "${flag.why || 'possible mismatch'}". Reply ONLY JSON: {"verdict":"match","reason":"..."} or {"verdict":"mismatch","reason":"..."} or {"verdict":"unsure","reason":"..."}` },
                { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${cropBuf.toString('base64')}` } },
              ],
            }],
            thinking: { type: 'disabled' },
          });
          const t = (res.choices[0]?.message?.content || '').trim();
          const m = t.match(/\{[\s\S]*\}/);
          if (m) {
            try {
              const j = JSON.parse(m[0]);
              if (['match', 'mismatch', 'unsure'].includes(j.verdict)) {
                verdict = { verdict: j.verdict, reason: String(j.reason || '').slice(0, 200) };
              }
            } catch { /* retry */ }
          }
          if (!verdict) { log(`recheck ${flag.slug} attempt ${attempt}: unparsed`); await sleep(15_000); }
        } catch (e: any) {
          const msg = String(e?.message || e);
          if (/429|too many/i.test(msg)) quotaErrs++; else otherErrs++;
          log(`recheck ${flag.slug} attempt ${attempt}: ERROR ${msg.slice(0, 120)}`);
          await sleep(60_000);
        }
      }
    } catch (e: any) {
      log(`crop-fail ${flag.slug}: ${e?.message}`);
    }

    if (verdict) {
      fixes.push({ slug: flag.slug, name: flag.name, verdict: verdict.verdict, reason: verdict.reason, via: 'dropped-recheck' });
      if (verdict.verdict === 'mismatch') {
        try {
          unlinkSync(jpgPath);
          if (flag.slug in manifest) delete manifest[flag.slug];
          log(`FIXED ${flag.slug} (${flag.name}): removed mismatched portrait — ${verdict.reason}`);
          removed++;
        } catch (e: any) { log(`FIX-ERROR ${flag.slug}: ${e?.message}`); }
      } else {
        log(`recheck ${flag.slug}: ${verdict.verdict} — kept (${verdict.reason.slice(0, 80)})`);
        kept++;
      }
    } else {
      log(`GAVE UP ${flag.slug}: no verdict after 5 attempts — left in place, needs manual eyes`);
      unresolved++;
      // DRY-WINDOW CIRCUIT BREAKER (2026-11-23): every attempt on recent
      // flags was a 429 — the quota window is shut. Grinding the rest of the
      // queue against it just burns hours; stop and let a later run (wet
      // window) pick up the remainder.
      if (quotaErrs > 0 && otherErrs === 0) {
        dryStreak++;
        if (dryStreak >= 3) {
          log(`DRY WINDOW: 3 flags in a row all-429 — deferring the remaining ${droppedTotal - done} flags to a later run`);
          break;
        }
      } else {
        dryStreak = 0;
      }
    }
    if (verdict) dryStreak = 0;
    await sleep(15_000);
  }

  try {
    writeFileSync(manifestPath + '.tmp', JSON.stringify(manifest, null, 1));
    renameSync(manifestPath + '.tmp', manifestPath);
  } catch { /* keep going */ }
  writeFileSync(FIXES + '.tmp', JSON.stringify(fixes, null, 1));
  renameSync(FIXES + '.tmp', FIXES);
  log(`DONE: ${removed} removed, ${kept} kept, ${unresolved} unresolved`);

  try {
    const r = await fetch('http://localhost:3000/api/admin/pipeline', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ job: 'sync' }),
    });
    const j = await r.json();
    log(`sync POST -> ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
  } catch (e: any) { log(`sync POST failed: ${e?.message}`); }
}

main().catch(e => { log(`FATAL ${e?.stack || e}`); process.exit(1); });
