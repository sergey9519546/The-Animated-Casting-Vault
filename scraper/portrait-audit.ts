/**
 * portrait-audit.ts — VLM audit of mains promoted by charimages.py.
 *
 * Context: charimages.py (TVTropes folder + TVmaze exact-name crawl) promotes
 * the first downloadable image of a portrait-less character straight to
 * public/characters/{slug}.jpg with NO visual verification. The provenance is
 * character-scoped (folder label == character name), but the pick can still
 * be wrong style (comic cover, live-action photo, logo) or off-character on
 * shared folder images. This script verifies every promoted main and reverts
 * confirmed mismatches to the monogram state (delete file + re-sync).
 *
 * Targets: public/characters/{slug}.jpg with mtime >= RUN_EPOCH (the
 * charimages run start, 2026-11-19T15:51:36Z) for slugs the DB knows.
 *
 * Method:
 *   phase 1 — batched 6-up judging at 420px: match / mismatch / unsure.
 *   phase 2 — focused 760px recheck of every flag (max 3 passes, then keep
 *             as unsure — conservative). Confirmed mismatch → delete main +
 *             any gallery/w*.jpg copies for that slug, record in fixes.json.
 *   finish  — POST /api/admin/pipeline {job:sync} so hasImage/imagePath
 *             drop for reverted characters.
 *
 * Coordination: refuses to judge while charimages.log is fresh (<3 min) —
 * exits 1 so a watchdog daemon retries later. Backoff 30s→15min on 429.
 * Resume-safe: verdicts keyed per slug; exit 0 only when every target is
 * judged AND every flag rechecked.
 *
 * Run: bun run scraper/portrait-audit.ts
 */
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, unlinkSync, readdirSync, statSync } from 'fs';
import path from 'path';
import ZAI from 'z-ai-web-dev-sdk';
import { db } from '@/lib/db';

const ROOT = process.cwd();
const CHAR_DIR = path.join(ROOT, 'public', 'characters');
const GAL_DIR = path.join(ROOT, 'public', 'characters', 'gallery');
const CHARIMAGES_LOG = path.join(ROOT, 'scraper', 'logs', 'charimages.log');
const ADIR = path.join(ROOT, 'scraper', 'audit', 'portraits');
const VERDICTS = path.join(ADIR, 'verdicts.json');
const FLAGS = path.join(ADIR, 'flags.json');
const FIXES = path.join(ADIR, 'fixes.json');
const LOGF = path.join(ADIR, 'audit.log');

// charimages.py run that started the promotions under audit (2026-11-19T15:51:36Z)
const RUN_EPOCH_MS = 1795103496 * 1000;
const BATCH = 6;
const THUMB = 420;
const RECHECK = 760;
const MAX_RECHECK_TRIES = 3;

const ts = () => new Date().toISOString();
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const log = (line: string) => { try { writeFileSync(LOGF, `${ts()} ${line}\n`, { flag: 'a' }); } catch {} };

interface Target { slug: string; name: string; file: string }
type V = 'match' | 'mismatch' | 'unsure';
interface Verdict { slug: string; v: V; why?: string }
interface Flag extends Verdict { recheck?: V; recheckWhy?: string; tries?: number }

let verdicts: Record<string, Verdict> = {};
let flags: Record<string, Flag> = {};
let fixes: Array<{ slug: string; verdict: string; reason: string }> = [];
if (existsSync(VERDICTS)) { try { verdicts = JSON.parse(readFileSync(VERDICTS, 'utf-8')); } catch {} }
if (existsSync(FLAGS)) { try { flags = JSON.parse(readFileSync(FLAGS, 'utf-8')); } catch {} }
if (existsSync(FIXES)) { try { fixes = JSON.parse(readFileSync(FIXES, 'utf-8')); } catch {} }

const save = () => {
  mkdirSync(ADIR, { recursive: true });
  writeFileSync(VERDICTS + '.tmp', JSON.stringify(verdicts, null, 1)); renameSync(VERDICTS + '.tmp', VERDICTS);
  writeFileSync(FLAGS + '.tmp', JSON.stringify(flags, null, 1)); renameSync(FLAGS + '.tmp', FLAGS);
  writeFileSync(FIXES + '.tmp', JSON.stringify(fixes, null, 1)); renameSync(FIXES + '.tmp', FIXES);
};

/** Promotions from the charimages run: main files newer than RUN_EPOCH. */
async function buildTargets(): Promise<Target[]> {
  const nameBySlug = new Map<string, string>();
  const rows = await db.character.findMany({ select: { slug: true, name: true } });
  for (const r of rows) nameBySlug.set(r.slug, r.name);
  const targets: Target[] = [];
  for (const f of readdirSync(CHAR_DIR)) {
    if (!f.endsWith('.jpg')) continue;
    const slug = f.replace(/\.jpg$/, '');
    if (!nameBySlug.has(slug)) continue; // not a vault character
    const fp = path.join(CHAR_DIR, f);
    try {
      if (statSync(fp).mtimeMs < RUN_EPOCH_MS) continue; // pre-run main — grid audit owns it
    } catch { continue; }
    targets.push({ slug, name: nameBySlug.get(slug)!, file: fp });
  }
  targets.sort((a, b) => a.slug.localeCompare(b.slug));
  return targets;
}

async function toThumb(file: string, size: number): Promise<string | null> {
  try {
    const sharp = (await import('sharp')).default;
    const buf = await sharp(file)
      .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

function buildPrompt(items: Target[]): string {
  const list = items.map((it, i) => `${i}. ${it.name}`).join('\n');
  return `You are auditing character portraits for a DC/Marvel animated-series character library. Below are ${items.length} images, numbered 0..${items.length - 1} in the order they are attached. The expected character for each image number is:

${list}

TASK: For EVERY numbered image, decide whether it plausibly depicts its expected character:
- "match" — 2D animation cel art, screenshot, or official promo art that plausibly depicts the expected character (any costume variant counts; generic civilians are acceptable for minor civilian roles).
- "mismatch" — clearly NOT that character art: live-action photo of a real person, product, vehicle, landscape, food, merchandise, text/logo, clip-art, comic book cover of a different subject, or artwork of an obviously different real-world subject.
- "unsure" — cannot tell confidently.

Judge each image independently by its number. Reply with ONLY a JSON array, one object per image, nothing else:
[{"i":0,"v":"match"},{"i":1,"v":"mismatch","why":"live-action photo, not character art"},...]`;
}

function parseAnswer(text: string, items: Target[]): Verdict[] | null {
  let t = (text || '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) t = fence[1].trim();
  const start = t.indexOf('['), end = t.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) return null;
  let arr: any;
  try { arr = JSON.parse(t.slice(start, end + 1)); } catch { return null; }
  if (!Array.isArray(arr)) return null;
  const out: Verdict[] = [];
  const seen = new Set<number>();
  for (const o of arr) {
    const i = Number(o?.i);
    if (!Number.isInteger(i) || i < 0 || i >= items.length || seen.has(i)) continue;
    seen.add(i);
    const v = String(o?.v || '').toLowerCase();
    if (!['match', 'mismatch', 'unsure'].includes(v)) continue;
    out.push({ slug: items[i].slug, v: v as V, why: o?.why ? String(o.why).slice(0, 200) : undefined });
  }
  return seen.size === items.length ? out : null;
}

/** Revert a confirmed-mismatch main: delete portrait + gallery copies. */
function revert(slug: string): boolean {
  try {
    const main = path.join(CHAR_DIR, `${slug}.jpg`);
    if (existsSync(main)) unlinkSync(main);
    const gdir = path.join(GAL_DIR, slug);
    if (existsSync(gdir)) {
      for (const f of readdirSync(gdir)) {
        if (/^w\d+\.jpg$/.test(f)) unlinkSync(path.join(gdir, f));
      }
      try { if (readdirSync(gdir).length === 0) unlinkSync(gdir); } catch { /* not empty — keep */ }
    }
    return true;
  } catch { return false; }
}

async function main() {
  mkdirSync(ADIR, { recursive: true });

  // coordination: wait while charimages.py is still promoting
  try {
    const age = Date.now() - statSync(CHARIMAGES_LOG).mtimeMs;
    if (age < 3 * 60_000) {
      log(`charimages still active (log age ${Math.round(age / 1000)}s) — waiting`);
      console.log('portrait-audit: charimages still running — resume later');
      await db.$disconnect();
      process.exit(1);
    }
  } catch {
    log('no charimages log — proceeding with mtime targets');
  }

  const zai = await ZAI.create();
  const targets = await buildTargets();
  const pending = targets.filter(t => !verdicts[t.slug]);
  log(`START: ${targets.length} promoted mains, ${targets.length - pending.length} judged, ${pending.length} pending`);

  let consecutiveFails = 0;
  let backoff = 30_000;
  let idx = 0;

  judgeLoop:
  while (idx < pending.length) {
    const batch = pending.slice(idx, idx + BATCH);
    const imgs: Array<string | null> = [];
    for (const it of batch) imgs.push(await toThumb(it.file, THUMB));

    if (imgs.some(u => !u)) {
      for (const it of batch) verdicts[it.slug] = { slug: it.slug, v: 'unsure', why: 'unreadable file' };
      save(); idx += batch.length;
      continue;
    }

    let done = false;
    for (let attempt = 1; attempt <= 4 && !done; attempt++) {
      try {
        const res = await zai.chat.completions.createVision({
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: buildPrompt(batch) },
              ...imgs.map(u => ({ type: 'image_url' as const, image_url: { url: u as string } })),
            ],
          }],
          thinking: { type: 'disabled' },
        });
        const parsed = parseAnswer(res.choices[0]?.message?.content || '', batch);
        if (!parsed) { log(`batch@${idx} attempt ${attempt}: UNPARSED`); await sleep(20_000); continue; }
        for (const v of parsed) {
          verdicts[v.slug] = v;
          if (v.v !== 'match') flags[v.slug] = { ...v };
        }
        save();
        consecutiveFails = 0; done = true; backoff = 30_000;
        log(`batch@${idx}: ${parsed.length} mains — ${parsed.filter(v => v.v === 'mismatch').length} mismatch, ${parsed.filter(v => v.v === 'unsure').length} unsure`);
        idx += batch.length;
        await sleep(20_000); // pacing — shared quota window
      } catch (e: any) {
        const msg = String(e?.message || e);
        const is429 = msg.includes('429') || /too many/i.test(msg);
        log(`batch@${idx} attempt ${attempt}: ERROR ${msg.slice(0, 140)}`);
        if (!is429 && attempt >= 3) break;
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 900_000);
      }
    }
    if (!done) {
      consecutiveFails++;
      if (consecutiveFails >= 2) { log(`dry window at batch@${idx} — exiting pass, will resume`); break judgeLoop; }
      idx += batch.length;
    }
  }

  const stillPending = targets.filter(t => !verdicts[t.slug]).length;
  log(`PHASE1 done: ${targets.length - stillPending}/${targets.length} judged, ${Object.keys(flags).length} flagged`);
  if (stillPending > 0) {
    console.log(`portrait-audit: phase1 ${targets.length - stillPending}/${targets.length} — resume later`);
    await db.$disconnect();
    process.exit(1);
  }

  // ---- phase 2: focused recheck of flags ----
  const flagList = Object.values(flags).filter(f => !f.recheck);
  log(`PHASE 2: rechecking ${flagList.length} flagged mains`);
  let fbackoff = 30_000;
  let removed = 0;

  for (const f of flagList) {
    const target = targets.find(t => t.slug === f.slug);
    const name = target?.name || f.slug;
    const file = target?.file || path.join(CHAR_DIR, `${f.slug}.jpg`);
    const dataUrl = await toThumb(file, RECHECK);
    if (!dataUrl) {
      flags[f.slug].recheck = 'unsure'; flags[f.slug].recheckWhy = 'unreadable at recheck';
      fixes.push({ slug: f.slug, verdict: 'unsure', reason: 'unreadable at recheck' });
      save(); continue;
    }

    let verdict: { v: V; why: string } | null = null;
    for (let attempt = 1; attempt <= 5 && !verdict; attempt++) {
      try {
        const res = await zai.chat.completions.createVision({
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: `This image is the main portrait in a DC/Marvel animated-series character library, filed under the character "${name}". A batch scan flagged it as "${f.why || 'possible mismatch'}". Look carefully: is this 2D animation/comic-style character art that plausibly depicts "${name}" (any costume variant counts), or is it something else entirely (live-action photo, product, vehicle, landscape, merchandise, logo, different subject)? Reply ONLY JSON: {"v":"match","why":"..."} or {"v":"mismatch","why":"..."} or {"v":"unsure","why":"..."}` },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          }],
          thinking: { type: 'disabled' },
        });
        const t = (res.choices[0]?.message?.content || '').trim();
        const m = t.match(/\{[\s\S]*\}/);
        if (m) {
          try {
            const j = JSON.parse(m[0]);
            if (['match', 'mismatch', 'unsure'].includes(j.v)) verdict = { v: j.v, why: String(j.why || '').slice(0, 200) };
          } catch { /* retry */ }
        }
        if (!verdict) { log(`recheck ${f.slug} attempt ${attempt}: unparsed`); await sleep(15_000); }
        fbackoff = 30_000;
      } catch (e: any) {
        const msg = String(e?.message || e);
        log(`recheck ${f.slug} attempt ${attempt}: ERROR ${msg.slice(0, 120)}`);
        await sleep(fbackoff);
        fbackoff = Math.min(fbackoff * 2, 900_000);
      }
    }

    if (!verdict) {
      flags[f.slug].tries = (flags[f.slug].tries || 0) + 1;
      if (flags[f.slug].tries! >= MAX_RECHECK_TRIES) {
        flags[f.slug].recheck = 'unsure';
        flags[f.slug].recheckWhy = `recheck failed ${flags[f.slug].tries} passes — kept (conservative)`;
        fixes.push({ slug: f.slug, verdict: 'unsure', reason: flags[f.slug].recheckWhy! });
        log(`recheck ${f.slug}: giving up after ${flags[f.slug].tries} passes — kept as unsure`);
        save();
      } else {
        log(`recheck ${f.slug}: GAVE UP this pass (tries=${flags[f.slug].tries}) — resuming later`);
        console.log('portrait-audit: phase2 incomplete — resume later');
        await db.$disconnect();
        process.exit(1);
      }
      continue;
    }

    flags[f.slug].recheck = verdict.v;
    flags[f.slug].recheckWhy = verdict.why;
    fixes.push({ slug: f.slug, verdict: verdict.v, reason: verdict.why });

    if (verdict.v === 'mismatch') {
      const ok = revert(f.slug);
      if (ok) {
        removed++;
        log(`REVERTED ${f.slug}: removed main — ${verdict.why}`);
      } else {
        log(`REVERT-ERROR ${f.slug}`);
      }
    } else {
      log(`recheck ${f.slug}: ${verdict.v} — kept (${verdict.why.slice(0, 80)})`);
    }
    save();
    await sleep(15_000);
  }

  // ---- finish: re-sync DB if anything was reverted ----
  if (removed > 0) {
    try {
      const r = await fetch('http://localhost:3000/api/admin/pipeline', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ job: 'sync' }),
      });
      const j = await r.json();
      log(`re-sync after ${removed} reverts: ${j.message || r.status}`);
    } catch (e: any) {
      log(`re-sync failed (dev server down?): ${e?.message}`);
    }
  }

  const mm = fixes.filter(f => f.verdict === 'mismatch').length;
  log(`DONE: ${targets.length} promoted mains audited, ${fixes.length} rechecked, ${mm} reverted → fixes.json`);
  console.log(`portrait-audit: complete — ${targets.length} audited, ${mm} reverted`);
  await db.$disconnect();
  process.exit(0);
}

main().catch(async e => {
  log(`FATAL ${e}`);
  console.error(e);
  try { await db.$disconnect(); } catch {}
  process.exit(1);
});
