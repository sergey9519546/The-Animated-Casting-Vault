/**
 * gallery-judge.ts — visual audit of Tier-B gallery images (v1, 2026-11-19).
 *
 * Context: the wiki-art gallery pipeline fell back to generic image search
 * for some characters, pulling in product/stock/vehicle photos (Tier-A, purged
 * by purge-bad-images.py) and social/wallpaper/press images (Tier-B, kept but
 * unverified: Pinterest, YouTube thumbnails, wallpapers, CBR/ScreenRant/
 * Collider press images). This script VLM-verifies every Tier-B gallery image
 * and removes confirmed mismatches.
 *
 * Method:
 *   phase 1 — pending images (un-judged), sorted by src, chunked 6 per
 *             createVision call. VLM returns a JSON verdict per image.
 *   phase 2 — every mismatch/unsure gets a focused single-image recheck at
 *             higher resolution with character context. Confirmed mismatch →
 *             delete file + drop from wiki-images.json AND gallery.json.
 *   finish  — if anything was removed, POST /api/admin/pipeline {job:sync}
 *             so DB galleries drop the entries.
 *
 * Resume-safety: verdicts are keyed per image src (NOT per batch index), so
 * phase-2 file removals can never shift checkpoint alignment. Backoff
 * 30s→15min on 429, 20s pacing between calls. Exit 0 only when every image
 * is judged AND every flag rechecked, so the daemon chain stops.
 *
 * Run: bun run scraper/gallery-judge.ts
 */
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, unlinkSync } from 'fs';
import path from 'path';
import ZAI from 'z-ai-web-dev-sdk';
import { db } from '@/lib/db';

const ROOT = process.cwd();
const WIKI_FILE = path.join(ROOT, 'scraper', 'data', 'wiki-images.json');
const GALLERY_FILE = path.join(ROOT, 'scraper', 'data', 'gallery.json');
const GDIR = path.join(ROOT, 'scraper', 'audit', 'gallery');
const VERDICTS = path.join(GDIR, 'verdicts.json');
const FLAGS = path.join(GDIR, 'flags.json');
const FIXES = path.join(GDIR, 'fixes.json');
const LOGF = path.join(GDIR, 'judge.log');

const TIER_B_HOSTS = [
  'pinimg.com', 'ytimg.com', 'redd.it', 'reddit.com',
  'cbrimages.com', 'srcdn.com', 'colliderimages.com',
  'choicefineart.com', 'wallpapers.com', 'wallpapercave.com', 'wordpress.com',
];
const BATCH = 6;
const THUMB = 420;      // phase-1 judge size
const RECHECK = 760;    // phase-2 judge size
const MAX_RECHECK_TRIES = 3; // full-pass gives-ups before keeping as unsure

const ts = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (line: string) => { try { writeFileSync(LOGF, `${ts()} ${line}\n`, { flag: 'a' }); } catch {} };

interface Item { slug: string; name: string; show: string; src: string; srcUrl: string }
interface Verdict { slug: string; src: string; v: 'match' | 'mismatch' | 'unsure'; why?: string }
interface Flag extends Verdict { recheck?: string; recheckWhy?: string; tries?: number }

// wiki-images.json is RETIRED (purged-wiki-art rename by scraper/purge-wiki-art.py):
// its unvetted "Wiki art" picks were removed from the vault. The Tier-B
// audit is therefore moot — load an empty index and exit 0 cleanly so the
// auditchain daemon (grid-judge && gallery-judge) completes instead of
// crash-looping on a missing file.
const wiki: Record<string, { images: Array<{ src: string; srcUrl?: string }> }> = existsSync(WIKI_FILE)
  ? JSON.parse(readFileSync(WIKI_FILE, 'utf-8'))
  : {}
const gallery: Record<string, Array<{ src: string; show?: string; showName?: string }>> = JSON.parse(readFileSync(GALLERY_FILE, 'utf-8'));

let verdicts: Record<string, Verdict> = {};   // src -> verdict (phase 1)
let flags: Record<string, Flag> = {};         // src -> flag + recheck (phase 2)
let fixes: Array<{ slug: string; src: string; verdict: string; reason: string }> = [];
if (existsSync(VERDICTS)) { try { verdicts = JSON.parse(readFileSync(VERDICTS, 'utf-8')); } catch {} }
if (existsSync(FLAGS)) { try { flags = JSON.parse(readFileSync(FLAGS, 'utf-8')); } catch {} }
if (existsSync(FIXES)) { try { fixes = JSON.parse(readFileSync(FIXES, 'utf-8')); } catch {} }

const save = () => {
  mkdirSync(GDIR, { recursive: true });
  writeFileSync(VERDICTS + '.tmp', JSON.stringify(verdicts, null, 1)); renameSync(VERDICTS + '.tmp', VERDICTS);
  writeFileSync(FLAGS + '.tmp', JSON.stringify(flags, null, 1)); renameSync(FLAGS + '.tmp', FLAGS);
  writeFileSync(FIXES + '.tmp', JSON.stringify(fixes, null, 1)); renameSync(FIXES + '.tmp', FIXES);
};

/** Tier-B audit list: wiki-images entries hosted on Tier-B hosts, still on disk. */
async function buildItems(): Promise<Item[]> {
  const nameBySlug = new Map<string, string>();
  const rows = await db.character.findMany({ select: { slug: true, name: true } });
  for (const r of rows) nameBySlug.set(r.slug, r.name);

  const items: Item[] = [];
  for (const [slug, entry] of Object.entries(wiki)) {
    for (const im of (entry?.images || [])) {
      const srcUrl = im.srcUrl || '';
      if (!TIER_B_HOSTS.some(h => srcUrl.includes(h))) continue;
      if (!existsSync(path.join(ROOT, 'public', im.src.replace(/^\//, '')))) continue;
      let show = '';
      try {
        const g = (gallery[slug] || []).find(x => x.src === im.src);
        show = g?.showName || '';
      } catch { /* noop */ }
      items.push({ slug, name: nameBySlug.get(slug) || slug, show, src: im.src, srcUrl });
    }
  }
  items.sort((a, b) => a.src.localeCompare(b.src));
  return items;
}

async function toThumb(rel: string, size: number): Promise<string | null> {
  try {
    const sharp = (await import('sharp')).default;
    const buf = await sharp(path.join(ROOT, 'public', rel.replace(/^\//, '')))
      .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  } catch (e: any) {
    log(`thumb-fail ${rel}: ${e?.message}`);
    return null;
  }
}

function buildPrompt(items: Item[]): string {
  const list = items.map((it, i) => `${i}. ${it.name}${it.show ? ` (${it.show} context)` : ''}`).join('\n');
  return `You are auditing images for a DC/Marvel animated-series character library. Below are ${items.length} images, numbered 0..${items.length - 1} in the order they are attached. Each image belongs to a different character; the expected character for each image number is:

${list}

TASK: For EVERY numbered image, decide whether it plausibly depicts its expected character:
- "match" — correct genre and style: DC/Marvel animation cel art, comic-style art, production still, or official promo art of A CHARACTER (hero/villain/creature/civilian). Generic-looking civilians are acceptable for minor civilian roles.
- "mismatch" — clearly NOT character art: a live-action photo of a real person, a product, a vehicle, a landscape/planet, food, merchandise, text/logo, clip-art, or artwork of an obviously different real-world subject.
- "unsure" — cannot tell confidently.

Judge each image independently by its number. Reply with ONLY a JSON array, one object per image, nothing else:
[{"i":0,"v":"match"},{"i":1,"v":"mismatch","why":"live-action photo of a motorcycle, not character art"},...]`;
}

function parseAnswer(text: string, items: Item[]): Verdict[] | null {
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
    out.push({ slug: items[i].slug, src: items[i].src, v: v as any, why: o?.why ? String(o.why).slice(0, 200) : undefined });
  }
  return seen.size === items.length ? out : null;
}

async function main() {
  mkdirSync(GDIR, { recursive: true });
  const zai = await ZAI.create();

  // ---- phase 1: batched judging of pending images ----
  const items = await buildItems();
  if (items.length === 0 && Object.keys(wiki).length === 0) {
    log('MOOT: wiki-images.json retired (wiki-art purge) — nothing to audit');
    console.log('gallery-judge: moot — wiki-images.json retired by the wiki-art purge');
    await db.$disconnect();
    process.exit(0);
  }
  const pending = items.filter(it => !verdicts[it.src]);
  log(`START: ${items.length} tier-B images, ${items.length - pending.length} already judged, ${pending.length} pending`);

  let consecutiveFails = 0;
  let backoff = 30_000;
  let idx = 0;

  judgeLoop:
  while (idx < pending.length) {
    const batch = pending.slice(idx, idx + BATCH);
    const imgs: Array<string | null> = [];
    for (const it of batch) imgs.push(await toThumb(it.src, THUMB));

    if (imgs.some(u => !u)) {
      for (const it of batch) {
        verdicts[it.src] = { slug: it.slug, src: it.src, v: 'unsure', why: 'unreadable file' };
      }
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
        if (!parsed) {
          log(`batch@${idx} attempt ${attempt}: UNPARSED`);
          await sleep(20_000);
          continue;
        }
        for (const v of parsed) {
          verdicts[v.src] = v;
          if (v.v !== 'match') flags[v.src] = { ...v };
        }
        save();
        consecutiveFails = 0; done = true; backoff = 30_000;
        log(`batch@${idx}: ${parsed.length} imgs — ${parsed.filter(v => v.v === 'mismatch').length} mismatch, ${parsed.filter(v => v.v === 'unsure').length} unsure`);
        idx += batch.length;
        await sleep(20_000); // pacing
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
      idx += batch.length; // non-quota failure: skip this batch this pass, retry next pass
    }
  }

  const stillPending = items.filter(it => !verdicts[it.src]).length;
  log(`PHASE1 done: ${items.length - stillPending}/${items.length} judged, ${Object.keys(flags).length} flagged`);

  if (stillPending > 0) {
    console.log(`gallery-judge: phase1 ${items.length - stillPending}/${items.length} — resume later`);
    await db.$disconnect();
    process.exit(1);
  }

  // ---- phase 2: focused recheck of flags ----
  const flagList = Object.values(flags).filter(f => !f.recheck);
  log(`PHASE 2: rechecking ${flagList.length} flagged images`);
  let fbackoff = 30_000;
  let removed = 0;

  for (const f of flagList) {
    const item = items.find(i => i.src === f.src);
    const name = item?.name || f.slug;
    const dataUrl = await toThumb(f.src, RECHECK);
    if (!dataUrl) {
      flags[f.src].recheck = 'unsure'; flags[f.src].recheckWhy = 'unreadable at recheck';
      fixes.push({ slug: f.slug, src: f.src, verdict: 'unsure', reason: 'unreadable at recheck' });
      save(); continue;
    }

    let verdict: { v: string; why: string } | null = null;
    for (let attempt = 1; attempt <= 5 && !verdict; attempt++) {
      try {
        const res = await zai.chat.completions.createVision({
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: `This image is a gallery portrait in a DC/Marvel animated-series character library, filed under the character "${name}". A batch scan flagged it as "${f.why || 'possible mismatch'}". Look carefully: is this 2D animation/comic-style character art that plausibly fits "${name}" (any costume variant counts), or is it something else entirely (live-action photo, product, vehicle, landscape, merchandise, different real-world subject)? Reply ONLY JSON: {"v":"match","why":"..."} or {"v":"mismatch","why":"..."} or {"v":"unsure","why":"..."}` },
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
      // dry window or persistent failure: count the pass, keep after MAX_TRIES
      flags[f.src].tries = (flags[f.src].tries || 0) + 1;
      if (flags[f.src].tries! >= MAX_RECHECK_TRIES) {
        flags[f.src].recheck = 'unsure';
        flags[f.src].recheckWhy = `recheck failed ${flags[f.src].tries} passes — kept (conservative)`;
        fixes.push({ slug: f.slug, src: f.src, verdict: 'unsure', reason: flags[f.src].recheckWhy! });
        log(`recheck ${f.slug}: giving up after ${flags[f.src].tries} passes — kept as unsure`);
        save();
      } else {
        log(`recheck ${f.slug}: GAVE UP this pass (tries=${flags[f.src].tries}) — resuming later`);
        console.log('gallery-judge: phase2 incomplete — resume later');
        await db.$disconnect();
        process.exit(1);
      }
      continue;
    }

    flags[f.src].recheck = verdict.v;
    flags[f.src].recheckWhy = verdict.why;
    fixes.push({ slug: f.slug, src: f.src, verdict: verdict.v, reason: verdict.why });

    if (verdict.v === 'mismatch') {
      try {
        const fp = path.join(ROOT, 'public', f.src.replace(/^\//, ''));
        if (existsSync(fp)) unlinkSync(fp);
        for (const entry of Object.values(wiki)) {
          if (entry?.images) entry.images = entry.images.filter((im: any) => im.src !== f.src);
        }
        for (const [slug, arr] of Object.entries(gallery)) {
          if (Array.isArray(arr)) gallery[slug] = arr.filter((g: any) => g.src !== f.src);
        }
        writeFileSync(WIKI_FILE + '.tmp', JSON.stringify(wiki, null, 1)); renameSync(WIKI_FILE + '.tmp', WIKI_FILE);
        writeFileSync(GALLERY_FILE + '.tmp', JSON.stringify(gallery, null, 1)); renameSync(GALLERY_FILE + '.tmp', GALLERY_FILE);
        removed++;
        log(`FIXED ${f.slug}: removed ${f.src} — ${verdict.why}`);
      } catch (e: any) {
        log(`FIX-ERROR ${f.slug}: ${e?.message}`);
      }
    } else {
      log(`recheck ${f.slug}: ${verdict.v} — kept (${verdict.why.slice(0, 80)})`);
    }
    save();
    await sleep(15_000);
  }

  // ---- finish: re-sync DB if anything was removed ----
  if (removed > 0) {
    try {
      const r = await fetch('http://localhost:3000/api/admin/pipeline', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ job: 'sync' }),
      });
      const j = await r.json();
      log(`re-sync after gallery fixes: ${j.message || r.status}`);
    } catch (e: any) {
      log(`re-sync failed (dev server down?): ${e?.message}`);
    }
  }

  const mm = fixes.filter(f => f.verdict === 'mismatch').length;
  log(`DONE: ${fixes.length} rechecked, ${mm} removed, ${fixes.filter(f => f.verdict === 'unsure').length} unsure-kept → fixes.json`);
  console.log(`gallery-judge: complete — ${fixes.length} rechecked, ${mm} removed`);
  await db.$disconnect();
  process.exit(0);
}

main().catch(async (e) => { log(`FATAL ${e}`); console.error(e); try { await db.$disconnect(); } catch {} process.exit(1); });
