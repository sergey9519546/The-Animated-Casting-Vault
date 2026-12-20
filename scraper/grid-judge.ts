/**
 * grid-judge.ts — visual audit of the character grid, screenshot by
 * screenshot (v1, 2026-11-18).
 *
 * Input:  scraper/audit/grid/g-000..064.jpg (1600x2000 viewport sweeps of
 *         the library grid, stride 1850px) + posmap.json (per-card name,
 *         slug-from-img-src, absolute x/y from the live DOM).
 * Method: one createVision call per screenshot. The prompt lists the
 *         expected cards in row-major order (photo cards only — monogram
 *         cards have nothing to mismatch). VLM returns a JSON verdict per
 *         card: match | mismatch | unsure. Mismatch/unsure cards are queued
 *         to grid-flags.json for a focused single-card recheck (crop from
 *         the original PNG) before any image is deleted.
 * Quota:  429-prone shared window. Exponential backoff 30s→15min, reset on
 *         success, 20s pacing between calls. Atomic checkpoint after every
 *         shot (grid-verdicts.json) — resume-safe, exits 0 when all 65 are
 *         judged so the daemon stops restarting.
 */
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync, rmSync } from 'fs';
import path from 'path';
import ZAI from 'z-ai-web-dev-sdk';

const ROOT = process.cwd();
const GDIR = path.join(ROOT, 'scraper', 'audit', 'grid');
const JDIR = path.join(GDIR, 'jpg');
const POSMAP = path.join(GDIR, 'posmap.json');
const VERDICTS = path.join(GDIR, 'grid-verdicts.json');
const FLAGS = path.join(GDIR, 'grid-flags.json');
const LOGF = path.join(GDIR, 'judge.log');

const STRIDE = 1850;
const VW = 1600, VH = 2000, CARD_H = 381, MIN_VISIBLE = 150;
// shot count is derived from the captured jpgs — a re-capture (grid
// composition changes, e.g. the 2026-11-21 junk-extra purge shrank the
// grid from 65 to ~62 sweeps) must never leave SHOTS pointing at jpgs
// that no longer exist: a MISSING shot never gets a verdict and the pass
// can never complete. Reads the dir fresh at process start.
const SHOTS = (() => {
  try { return readdirSync(JDIR).filter(f => /^g-\d+\.jpg$/.test(f)).length; }
  catch { return 65; }
})();

const ts = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (line: string) => { try { writeFileSync(LOGF, `${ts()} ${line}\n`, { flag: 'a' }); } catch {} };

interface Card { label: string; src: string; y: number; x: number }
interface Verdict { i: number; name: string; slug: string; v: string; why?: string }

const pos: { n: number; cards: Card[] } = JSON.parse(readFileSync(POSMAP, 'utf-8'));
let verdicts: Record<string, Verdict[]> = {};
if (existsSync(VERDICTS)) { try { verdicts = JSON.parse(readFileSync(VERDICTS, 'utf-8')); } catch {} }
let flags: Record<string, { name: string; slug: string; shot: number; why?: string }> = {};
if (existsSync(FLAGS)) { try { flags = JSON.parse(readFileSync(FLAGS, 'utf-8')); } catch {} }

const save = () => {
  writeFileSync(VERDICTS + '.tmp', JSON.stringify(verdicts, null, 1));
  renameSync(VERDICTS + '.tmp', VERDICTS);
  writeFileSync(FLAGS + '.tmp', JSON.stringify(flags, null, 1));
  renameSync(FLAGS + '.tmp', FLAGS);
};

function visibleCards(shot: number): Card[] {
  const off = shot * STRIDE;
  const vis = pos.cards.filter((c) => {
    if (!c.src.startsWith('/characters/')) return false; // monogram — nothing to verify
    const top = Math.max(c.y, off);
    const bottom = Math.min(c.y + CARD_H, off + VH);
    return bottom - top >= MIN_VISIBLE;
  });
  vis.sort((a, b) => (a.y - b.y) || (a.x - b.x));
  return vis;
}

const slugOf = (src: string) => path.basename(src).replace(/\.jpg$/, '');

function buildPrompt(cards: Card[]): string {
  const list = cards.map((c, i) => `${i}. ${c.label}`).join('\n');
  return `This is a screenshot of a character-card grid from a DC/Marvel animated-series character library. Each card = one portrait image + the character's name printed on the card's bottom name-plate. The cards appear in this exact row-major order (top-to-bottom, left-to-right):

${list}

TASK: For EVERY numbered card above, look at its portrait and decide whether the image really depicts the named character:
- "match" — the portrait plausibly IS that character (correct hero/villain/creature/civilian design from DC/Marvel animation, or a generic person for generic minor roles like cops, guards, thugs).
- "mismatch" — the portrait clearly is NOT that character: a different named character, a logo, an object, a building, food, a live-action photo, merchandise, a screenshot of text, etc.
- "unsure" — genuinely cannot tell (too dark, too small, ambiguous silhouette, obscure character).

Judge each card independently by its number. Reply with ONLY a JSON array, one object per card, nothing else:
[{"i":0,"v":"match"},{"i":1,"v":"mismatch","why":"shows a product photo of a guitar, not a person"},...]`;
}

function parseAnswer(text: string, cards: Card[]): Verdict[] | null {
  let t = (text || '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) t = fence[1].trim();
  const start = t.indexOf('[');
  const end = t.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) return null;
  let arr: any;
  try { arr = JSON.parse(t.slice(start, end + 1)); } catch { return null; }
  if (!Array.isArray(arr)) return null;
  const out: Verdict[] = [];
  const seen = new Set<number>();
  for (const o of arr) {
    const i = Number(o?.i);
    if (!Number.isInteger(i) || i < 0 || i >= cards.length || seen.has(i)) continue;
    seen.add(i);
    const v = String(o?.v || '').toLowerCase();
    if (!['match', 'mismatch', 'unsure'].includes(v)) continue;
    out.push({ i, name: cards[i].label, slug: slugOf(cards[i].src), v, why: o?.why ? String(o.why).slice(0, 200) : undefined });
  }
  return seen.size === cards.length ? out : null; // every card must be judged
}

async function main() {
  mkdirSync(GDIR, { recursive: true });
  // fresh process = fresh pass: clear the phase-2 completion sentinel so a
  // crash mid-pass can never leave a stale "done" marker behind
  try { (await import('fs')).unlinkSync(path.join(GDIR, 'grid-phase2.done')); } catch {}
  const zai = await ZAI.create();
  let judgedShots = 0;
  let consecutiveFails = 0;

  for (let shot = 0; shot < SHOTS; shot++) {
    const key = `g-${String(shot).padStart(3, '0')}`;
    if (verdicts[key]?.length) { judgedShots++; continue; }

    // fresh backoff per shot: a dry window burns this shot's ~6 attempts in
    // minutes (not the 15-min cap carried over from the previous shot), so
    // the pass exits after 2 failures and the daemon's 15s restart retries
    // the whole window on a much tighter cadence
    let backoff = 30_000;

    const cards = visibleCards(shot);
    if (cards.length === 0) { verdicts[key] = []; save(); judgedShots++; continue; }

    const jpg = path.join(JDIR, `${key}.jpg`);
    if (!existsSync(jpg)) { log(`MISSING ${jpg}`); continue; }
    const b64 = readFileSync(jpg).toString('base64');

    let done = false;
    for (let attempt = 1; attempt <= 6 && !done; attempt++) {
      try {
        const res = await zai.chat.completions.createVision({
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: buildPrompt(cards) },
              { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } },
            ],
          }],
          thinking: { type: 'disabled' },
        });
        const text = res.choices[0]?.message?.content || '';
        const parsed = parseAnswer(text, cards);
        if (!parsed) {
          log(`${key} attempt ${attempt}: UNPARSED (${text.slice(0, 120).replace(/\n/g, ' ')})`);
          await sleep(20_000);
          continue;
        }
        verdicts[key] = parsed;
        let mm = 0, un = 0;
        for (const v of parsed) {
          if (v.v !== 'match') {
            flags[v.slug] = { name: v.name, slug: v.slug, shot, why: v.why };
            if (v.v === 'mismatch') mm++; else un++;
          }
        }
        save();
        judgedShots++;
        consecutiveFails = 0;
        log(`${key}: ${parsed.length} cards — ${mm} mismatch, ${un} unsure`);
        backoff = 30_000;
        done = true;
        await sleep(20_000); // pacing — be kind to the shared quota window
      } catch (e: any) {
        const msg = String(e?.message || e);
        const is429 = msg.includes('429') || /too many/i.test(msg);
        log(`${key} attempt ${attempt}: ERROR ${msg.slice(0, 160)}`);
        if (!is429 && attempt >= 3) break; // non-quota errors: 3 tries then move on
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 60_000); // dry-window poll: pass exits + daemon restarts ≈ every 11 min
      }
    }
    if (!done) {
      log(`${key}: GAVE UP after retries`);
      consecutiveFails++;
      // dry quota window: don't burn all 65 shots against it — exit and let
      // the daemon restart the pass once the window has had time to drain
      if (consecutiveFails >= 2) {
        log(`dry window: ${consecutiveFails} shots failed back-to-back — restarting pass later`);
        break;
      }
    }
  }

  const totalFlags = Object.keys(flags).length;
  log(`DONE judged=${judgedShots}/${SHOTS} shots, ${totalFlags} flagged cards → grid-flags.json`);
  console.log(`grid-judge: ${judgedShots}/${SHOTS} shots judged, ${totalFlags} flagged`);

  // ---- phase 2: focused recheck + fix (only when every shot is judged) ----
  if (judgedShots === SHOTS && totalFlags > 0) {
    log(`PHASE 2: focused recheck of ${totalFlags} flagged cards`);
    const sharp = (await import('sharp')).default;
    const manifestPath = path.join(ROOT, 'scraper', 'data', 'images.json');
    let manifest: Record<string, any> = {};
    if (existsSync(manifestPath)) { try { manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')); } catch {} }
    const fixesPath = path.join(GDIR, 'grid-fixes.json');
    const DONE_SENTINEL = path.join(GDIR, 'grid-phase2.done');
    const staleFlagSlugs = new Set<string>();
    const { statSync } = await import('fs');
    // STALE-FLAG GUARD: the screenshots were captured 2026-11-18; the Tier-A
    // purge + main promotions happened AFTER. A flag whose main file changed
    // since capture refers to the OLD image — the current file is already a
    // different (trusted-source) image, so cropping the old screenshot would
    // "confirm" a mismatch that no longer exists and delete a correct main.
    const CAPTURE_EPOCH = 1_795_348_291; // 2026-11-22T11:51:31Z — just after the full-grid re-capture (g-063.png), which now covers all 1,889 cards incl. the 90 extras

    // RESUME-SAFE CHECKPOINTING (2026-11-23): a mid-pass interruption (sandbox
    // restore, crash) previously restarted phase 2 from flag #1 and burned
    // every verdict since — restore-3 alone lost 244. Verdicts are now
    // appended to grid-fixes.json after EVERY flag; a restarted pass skips
    // flags that already hold one. Pre-existing entries are staleness-filtered:
    //  - mismatch verdict but jpg back on disk → deletion was rolled back → re-judge
    //  - kept/unsure verdict but jpg missing or replaced after capture → re-judge
    const fixes: Array<{ slug: string; name: string; verdict: string; reason: string; via?: string }> = [];
    if (existsSync(fixesPath)) {
      try {
        const prev: Array<{ slug: string; name: string; verdict: string; reason: string; via?: string }> = JSON.parse(readFileSync(fixesPath, 'utf-8'));
        const latest = new Map<string, { slug: string; name: string; verdict: string; reason: string; via?: string }>();
        for (const f of prev) latest.set(f.slug, f); // last entry per slug wins
        let stale = 0;
        for (const f of latest.values()) {
          const jp = path.join(ROOT, 'public', 'characters', `${f.slug}.jpg`);
          if (f.verdict === 'mismatch') {
            if (existsSync(jp)) { stale++; continue; } // rolled-back deletion — must re-judge
          } else {
            if (!existsSync(jp)) { stale++; continue; } // kept but jpg gone — stale
            try { if (statSync(jp).mtimeMs / 1000 > CAPTURE_EPOCH) { stale++; continue; } } catch { stale++; continue; }
          }
          fixes.push(f);
        }
        if (prev.length) log(`RESUME: ${fixes.length} prior verdicts kept, ${stale} stale entries dropped (rollback/replacement signature)`);
      } catch { /* fresh start */ }
    }
    const fixedSlugs = new Set(fixes.map(f => f.slug));
    const saveFixes = () => {
      try {
        writeFileSync(fixesPath + '.tmp', JSON.stringify(fixes, null, 1));
        renameSync(fixesPath + '.tmp', fixesPath);
      } catch { /* keep going */ }
    };
    const saveManifest = () => {
      try {
        writeFileSync(manifestPath + '.tmp', JSON.stringify(manifest, null, 1));
        renameSync(manifestPath + '.tmp', manifestPath);
      } catch { /* keep going */ }
    };

    // DRY-WINDOW GUARDS (2026-11-23): the daemon only restarts on non-zero
    // exit, and grid-judge exits 0 whenever phase 1 is fully checkpointed —
    // so a pass that walks flags against a dry quota window (5 attempts, all
    // 429, no verdict) used to reach "PHASE 2 DONE", write the sentinel, exit
    // 0 and kill the daemon with those flags never rechecked. Now: abort the
    // walk after 3 consecutive all-429 flags, and refuse to write the sentinel
    // while any flag still lacks a verdict.
    let noVerdict = 0; // flags walked without a verdict — must not complete the pass
    let dryStreak = 0; // consecutive all-429 batch chunks
    let dryAbort = false;
    // BATCH-4 MODE (2026-12-03): the quota window stayed dry for 12+ hours
    // with ~341 flagged cards still pending — at one VLM call per card the
    // recheck could never fit in a wet window. Pass 1 below is fully offline
    // (filters + crops, no quota); pass 2 judges FOUR cards per VLM call.
    const batchQueue: Array<{ flag: { name: string; slug: string; shot: number; why?: string }; jpgPath: string; cropBuf: Buffer }> = [];
    for (const flag of Object.values(flags)) {
      if (fixedSlugs.has(flag.slug)) continue; // resume: verdict already checkpointed
      const jpgPath = path.join(ROOT, 'public', 'characters', `${flag.slug}.jpg`);
      if (!existsSync(jpgPath)) {
        // already removed (this or an earlier pass). CRASH-HEAL (2026-11-23):
        // a mid-pass crash previously left the manifest entry behind — sync
        // then reported hasImage=true from the stale URL and the grid showed
        // a broken card. Prune the entry here so every pass is self-healing.
        if (flag.slug in manifest) { delete manifest[flag.slug]; log(`MANIFEST-PRUNE ${flag.slug}: jpg gone, stale manifest entry removed`); }
        staleFlagSlugs.add(flag.slug); continue;
      } // already removed/fixed
      try {
        const mtime = statSync(jpgPath).mtimeMs / 1000;
        if (mtime > CAPTURE_EPOCH) {
          staleFlagSlugs.add(flag.slug);
          log(`SKIP-STALE ${flag.slug}: main replaced after screenshot capture — flag refers to the old image`);
          continue;
        }
      } catch { /* keep flag */ }
      // locate the card in the posmap (absolute coords → shot-local crop)
      const card = pos.cards.find(c => c.src === `/characters/${flag.slug}.jpg` && c.y >= flag.shot * STRIDE - CARD_H && c.y < flag.shot * STRIDE + VH);
      if (!card) continue;
      // EDGE-CARD FIX (2026-11-23): cards clipped at their shot's bottom/right
      // edge made sharp extract() throw ("bad extract area") — the flag was
      // then silently skipped EVERY pass (15 such cards: scarecrow, phantasm,
      // shakira, …). Pick the sweep where the card is MOST visible and clamp
      // the crop box to the 1600x2000 frame.
      let useShot = flag.shot, bestVis = -1;
      for (let s = 0; s < SHOTS; s++) {
        if (!existsSync(path.join(GDIR, `g-${String(s).padStart(3, '0')}.png`))) continue;
        const vt = Math.max(card.y, s * STRIDE), vb = Math.min(card.y + CARD_H, s * STRIDE + VH);
        if (vb - vt > bestVis) { bestVis = vb - vt; useShot = s; }
      }
      const usePng = path.join(GDIR, `g-${String(useShot).padStart(3, '0')}.png`);
      const uTop = Math.max(0, card.y - useShot * STRIDE);
      const cLeft = Math.max(0, Math.min(card.x - 8, VW - 265));
      const cTop = Math.max(0, Math.min(uTop - 8, VH - 397));
      try {
        const cropBuf = await sharp(usePng)
          .extract({ left: cLeft, top: cTop, width: Math.min(265, VW - cLeft), height: Math.min(397, VH - cTop) })
          .jpeg({ quality: 90 })
          .toBuffer();
        batchQueue.push({ flag, jpgPath, cropBuf });
      } catch (e: any) {
        log(`crop-fail ${flag.slug}: ${e?.message}`);
        noVerdict++; // crop failure = no verdict; block completion so the bug stays visible
      }
    }

    // ---- pass 2: batched VLM recheck, 4 cards per call ---------------------
    // PER-CHUNK BACKOFF RESET (inherited from the per-flag fix, 2026-11-23):
    // a dry window burns only THIS chunk's 30s→900s budget, then the next
    // chunk polls again within seconds of the window refilling.
    const BATCH = 4;
    log(`BATCH MODE: ${batchQueue.length} flagged cards to recheck, ${BATCH} per VLM call`);
    for (let ci = 0; ci < batchQueue.length && !dryAbort; ci += BATCH) {
      const chunk = batchQueue.slice(ci, ci + BATCH);
      const chunkSlugs = chunk.map(it => it.flag.slug).join(',');
      const got = new Map<number, { verdict: string; reason: string }>(); // 1-based image idx → verdict
      let chunkAll429 = true; // false as soon as any API call gets through
      let cbackoff = 30_000;
      const promptLines = chunk.map((it, j) =>
        `Image ${j + 1} — the name-plate says "${it.flag.name}"; preliminary flag: "${it.flag.why || 'possible mismatch'}".`).join('\n');
      for (let attempt = 1; attempt <= 5 && got.size < chunk.length; attempt++) {
        try {
          const content: Array<Record<string, unknown>> = [
            { type: 'text', text: `These are ${chunk.length} cards from a DC/Marvel animation character library, shown in order.\n${promptLines}\nFor EACH image, decide: does the portrait really depict the character on its name-plate?\nReply ONLY a JSON array with exactly ${chunk.length} entries in order: [{"idx":1,"verdict":"match","reason":"..."},{"idx":2,"verdict":"mismatch","reason":"..."},...] where each verdict is "match", "mismatch", or "unsure".` },
          ];
          for (const it of chunk) content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${it.cropBuf.toString('base64')}` } });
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
                if (Number.isInteger(idx) && idx >= 1 && idx <= chunk.length && ['match', 'mismatch', 'unsure'].includes(j.verdict) && !got.has(idx)) {
                  got.set(idx, { verdict: j.verdict, reason: String(j.reason || '').slice(0, 200) });
                }
              }
            } catch { /* retry */ }
          }
          if (got.size < chunk.length) { log(`batch [${chunkSlugs}] attempt ${attempt}: partial parse ${got.size}/${chunk.length}`); await sleep(15_000); }
          chunkAll429 = false; // a call got through — the window is wet
          cbackoff = 30_000;
        } catch (e: any) {
          const msg = String(e?.message || e);
          log(`batch [${chunkSlugs}] attempt ${attempt}: ERROR ${msg.slice(0, 120)}`);
          await sleep(cbackoff);
          cbackoff = Math.min(cbackoff * 2, 900_000);
        }
      }
      for (let j = 0; j < chunk.length; j++) {
        const { flag, jpgPath } = chunk[j];
        const verdict = got.get(j + 1);
        if (!verdict) continue;
        fixes.push({ slug: flag.slug, name: flag.name, verdict: verdict.verdict, reason: verdict.reason, via: 'grid-pass' });
        saveFixes(); // checkpoint after EVERY verdict — survive interruption
        if (verdict.verdict === 'mismatch') {
          // confirmed wrong image: remove it (grid falls back to monogram)
          try {
            const { unlinkSync } = await import('fs');
            unlinkSync(jpgPath);
            if (flag.slug in manifest) { delete manifest[flag.slug]; }
            saveManifest(); // persist per deletion: no stale-entry window
            log(`FIXED ${flag.slug} (${flag.name}): removed mismatched portrait — ${verdict.reason}`);
          } catch (e: any) {
            log(`FIX-ERROR ${flag.slug}: ${e?.message}`);
          }
        } else {
          log(`recheck ${flag.slug}: ${verdict.verdict} — kept (${verdict.reason.slice(0, 80)})`);
        }
      }
      if (got.size < chunk.length) {
        const holes = chunk.filter((it, j) => !got.has(j + 1));
        if (chunkAll429) {
          // pure quota burn: no verdicts at all — chunk stays pending, retried when wet
          noVerdict += holes.length;
          dryStreak++;
          if (dryStreak >= 3) {
            log(`dry window: 3 chunks all-429 back-to-back — aborting pass early for daemon restart`);
            dryAbort = true;
          }
        } else {
          // wet window but unparseable entries: record unsure so the pass can
          // still complete (otherwise a stubborn card would loop forever)
          for (const it of holes) {
            fixes.push({ slug: it.flag.slug, name: it.flag.name, verdict: 'unsure', reason: 'no parseable verdict in 5 attempts (non-quota)', via: 'grid-pass' });
            saveFixes();
            log(`recheck ${it.flag.slug}: recorded unsure (unparseable / non-quota errors) — kept`);
          }
          dryStreak = 0;
        }
      } else {
        dryStreak = 0;
      }
      await sleep(15_000);
    }

    saveManifest();
    saveFixes();
    // ask the dev server to re-sync hasImage flags (deletions persist per-flag
    // above; this keeps the DB honest even on an incomplete pass)
    try {
      const r = await fetch('http://localhost:3000/api/admin/pipeline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ job: 'sync' }),
      });
      const j = await r.json();
      log(`re-sync after pass: ${j.message || r.status}`);
    } catch (e: any) {
      log(`re-sync failed (dev server down?): ${e?.message}`);
    }
    if (noVerdict > 0) {
      log(`PHASE 2 INCOMPLETE: ${noVerdict} flag(s) without a verdict (quota dry window) — done-sentinel NOT written, exiting 1 for daemon restart`);
      process.exit(1);
    }
    const confirmed = fixes.filter(f => f.verdict === 'mismatch').length;
    log(`PHASE 2 DONE: ${fixes.length} rechecked (incl. resumed), ${confirmed} confirmed mismatches removed → grid-fixes.json`);
    try { writeFileSync(DONE_SENTINEL, `${new Date().toISOString()} flags=${totalFlags} fixes=${fixes.length} confirmed=${confirmed}`); } catch {}
    // Quota arbitration release (2026-12-03, revised same day): the direct
    // PAUSE_NARR removal here used to fire on grid completion alone, letting
    // bible generation race cast-audit + portrait-retry for the rest of the
    // window. The gatekeeper daemon (scraper/gatekeeper.sh) now lifts the
    // pause only when grid AND cast AND portrait are all complete — do nothing
    // here; it polls every 2 minutes and also survives this daemon exiting.
    log('PHASE 2 complete — PAUSE_NARR release delegated to gatekeeper (waits for cast + portrait)');
  }

  process.exit(judgedShots === SHOTS ? 0 : 1);
}

main().catch((e) => { log(`FATAL ${e}`); console.error(e); process.exit(1); });
