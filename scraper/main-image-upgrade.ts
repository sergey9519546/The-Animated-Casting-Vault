/**
 * main-image-upgrade.ts — imgupgrade worker (REBUILT 2026-11-26).
 *
 * The container recycle restored the workspace to its git-tracked state and
 * this untracked file was lost. It is restored to the documented contract
 * (see boot-hook.sh, portrait-retry.ts, watchdog notes):
 *
 * - Checkpoint scraper/audit/main-upgrades.json: {"slug": {status, from?, note?, tries?}}
 *   "done" entries carry the image-search source url in `from`.
 * - remaining = slugs neither done nor terminally failed (tries >= 3).
 *   A terminally failed slug counts as resolved (watchdog completion rule).
 * - Prints `remaining: N` every pass (the watchdog greps this line).
 * - remaining == 0 -> "ALL MAIN UPGRADE TARGETS RESOLVED", exit 0.
 *   The daemon stops supervising; future boot-hook revivals no-op instantly.
 * - remaining > 0 -> one search pass per remaining slug using the ORIGINAL
 *   strategy (single generic query, count 6), then exit 1 so the daemon
 *   restarts the pass in 15s. The improved second-chance strategy lives in
 *   portrait-retry.ts, which the daemon chain runs after this pass resolves.
 * - Installs verified replacements to public/characters/<slug>.jpg with a
 *   .pre-upgrade backup, atomic checkpoint after every character.
 * - Strict VLM acceptance gate (2D animation/comic-style + plausibly THIS
 *   character) — identical to portrait-retry.ts.
 * - 429 -> 90s cool-down; dry window (missing X-Token, 3 strikes) -> exit 1.
 * - After installs, asks the dev server to re-sync hasImage flags via
 *   /api/admin/pipeline {job:"sync"} (same idempotent job grid-judge calls).
 *
 * Run: bun run scraper/main-image-upgrade.ts
 */
import { readFileSync, writeFileSync, renameSync, existsSync } from 'fs';
import path from 'path';
import ZAI from 'z-ai-web-dev-sdk';

const ROOT = process.cwd();
const CHECKPOINT = path.join(ROOT, 'scraper', 'audit', 'main-upgrades.json');
const NAMES = path.join(ROOT, 'scraper', 'data', 'characters-with-slugs.json');
const TERMINAL_TRIES = 3;

interface Entry { status: 'done' | 'failed'; from?: string; note?: string; tries?: number }
interface Cand { original_url: string; original_width?: string; original_height?: string }

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function loadCheckpoint(): Record<string, Entry> {
  try {
    return JSON.parse(readFileSync(CHECKPOINT, 'utf-8'));
  } catch {
    return {};
  }
}

function loadNameMap(): Map<string, { name: string; show: string }> {
  const map = new Map<string, { name: string; show: string }>();
  try {
    const rows = JSON.parse(readFileSync(NAMES, 'utf-8')) as Array<{
      canonicalName: string;
      appearances?: Array<{ show?: string; showName?: string; slug?: string; section?: string }>;
    }>;
    for (const row of rows) {
      for (const app of row.appearances || []) {
        const slug = String(app.slug || '').toLowerCase();
        if (!slug || map.has(slug)) continue;
        map.set(slug, { name: row.canonicalName, show: app.showName || app.show || '' });
      }
    }
  } catch { /* name map is best-effort; slug words are the fallback */ }
  return map;
}

function targetFor(slug: string, map: Map<string, { name: string; show: string }>): { name: string; query: string } {
  const hit = map.get(slug);
  const name = hit?.name || slug.replace(/-/g, ' ');
  const show = hit?.show ? `${hit.show} ` : '';
  return { name, query: `${name} ${show}animated series character` };
}

async function fetchImage(url: string): Promise<Buffer> {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36' } });
  if (!res.ok) throw new Error(`fetch ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function bigEnough(c: Cand): boolean {
  const w = parseInt(String(c.original_width || '0'), 10) || 0;
  const h = parseInt(String(c.original_height || '0'), 10) || 0;
  if (!w || !h) return true; // unknown size — let the post-fetch gate decide
  return w >= 300 && h >= 300;
}

async function verify(zai: Awaited<ReturnType<typeof ZAI.create>>, b64: string, name: string): Promise<{ ok: boolean; why: string }> {
  const r = await zai.chat.completions.createVision({
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: `This image is a candidate portrait for "${name}", a character from 1990s-2000s American animated superhero series. Answer two questions as strict JSON {"animation": <true|false>, "plausible": <true|false>, "why": "<one sentence>"}: (1) "animation": is this 2D animation/cel art or a comic-style illustration — NOT a live-action photo, product shot, vehicle, landscape, or screenshot of a real thing? (2) "plausible": could this plausibly depict the character described? Be strict: answer false when unsure.` },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } },
      ],
    }],
    thinking: { type: 'disabled' },
  });
  const txt = r.choices[0]?.message?.content || '';
  const m = txt.match(/\{[\s\S]*\}/);
  if (!m) return { ok: false, why: `unparseable: ${txt.slice(0, 100)}` };
  try {
    const j = JSON.parse(m[0]);
    return { ok: j.animation === true && j.plausible === true, why: j.why || '' };
  } catch {
    return { ok: false, why: `bad json: ${txt.slice(0, 100)}` };
  }
}

async function main() {
  const cp = loadCheckpoint();
  const slugs = Object.keys(cp);
  if (slugs.length === 0) {
    console.log('main-upgrades: empty checkpoint — no targets registered, exiting 0');
    process.exit(0);
  }
  const remainingList = slugs.filter(s => {
    const e = cp[s] || {};
    if (e.status === 'done') return false;
    if (e.status === 'failed' && (e.tries || 0) >= TERMINAL_TRIES) return false;
    return true;
  });
  console.log(`main-upgrades: ${slugs.length} targets, done=${slugs.filter(s => cp[s]?.status === 'done').length}, terminal-failed=${slugs.length - remainingList.length - slugs.filter(s => cp[s]?.status === 'done').length}, remaining: ${remainingList.length}`);

  if (remainingList.length === 0) {
    console.log('ALL MAIN UPGRADE TARGETS RESOLVED (installed or terminally failed)');
    process.exit(0);
  }

  const zai = await ZAI.create();
  const sharp = (await import('sharp')).default;
  const nameMap = loadNameMap();
  const save = () => {
    writeFileSync(CHECKPOINT + '.tmp', JSON.stringify(cp, null, 1));
    renameSync(CHECKPOINT + '.tmp', CHECKPOINT);
  };

  let installed = 0;
  let dryStrikes = 0;

  for (const slug of remainingList) {
    if (dryStrikes >= 3) break;
    const { name, query } = targetFor(slug, nameMap);
    const out = path.join(ROOT, 'public', 'characters', `${slug}.jpg`);
    const backup = out + '.pre-upgrade';
    let done = false;

    let results: Cand[] = [];
    for (let sAttempt = 1; sAttempt <= 3 && !done && dryStrikes < 3; sAttempt++) {
      try {
        const r = await zai.images.search.create({ query, count: 6, gl: 'us' });
        results = ((r?.results || []) as Cand[]).filter(bigEnough);
        break;
      } catch (e: any) {
        const msg = String(e?.message || e);
        if (msg.includes('missing X-Token') || (msg.includes('401') && /token/i.test(msg))) {
          dryStrikes++;
          console.log(`dry-window strike ${dryStrikes}/3 (${slug})`);
          if (dryStrikes < 3) await sleep(60_000);
          continue;
        }
        console.log(`  search error ${slug}: ${msg.slice(0, 100)}`);
        await sleep(msg.includes('429') ? 90_000 : 15_000);
      }
    }
    if (dryStrikes >= 3) break;

    for (const cand of results.slice(0, 6)) {
      try {
        const buf = await fetchImage(cand.original_url);
        if (buf.length < 8000) continue; // tiny
        const meta = await sharp(buf).metadata();
        if ((meta.width || 0) < 220 || (meta.height || 0) < 220) continue; // no thumb-for-thumb swaps
        const v = await verify(zai, buf.toString('base64'), name);
        if (!v.ok) { console.log(`  x ${slug}: ${v.why.slice(0, 90)}`); continue; }
        if (!existsSync(backup) && existsSync(out)) {
          try { writeFileSync(backup, readFileSync(out)); } catch { /* keep going */ }
        }
        writeFileSync(out, buf);
        cp[slug] = { status: 'done', from: cand.original_url };
        save();
        installed++;
        done = true;
        console.log(`  + ${slug} <- ${meta.width}x${meta.height} (${cand.original_url.slice(0, 60)})`);
        break;
      } catch (e: any) {
        console.log(`  cand error ${slug}: ${String(e?.message || e).slice(0, 90)}`);
      }
      await sleep(2000); // pacing between VLM calls
    }

    if (!done && dryStrikes < 3) {
      const prev = cp[slug] || {};
      cp[slug] = {
        status: 'failed',
        note: `no verified candidate (${results.length} results)`,
        tries: (prev.tries || 0) + 1,
      };
      save();
    }
    await sleep(3000); // pacing between slugs
  }

  const left = Object.keys(cp).filter(s => {
    const e = cp[s] || {};
    return e.status !== 'done' && !(e.status === 'failed' && (e.tries || 0) >= TERMINAL_TRIES);
  }).length;
  console.log(`main-upgrade pass: installed=${installed} remaining: ${left} dry=${dryStrikes >= 3}`);

  if (installed > 0) {
    try {
      const r = await fetch('http://localhost:3000/api/admin/pipeline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ job: 'sync' }),
      });
      const j = await r.json();
      console.log(`post-install re-sync: ${j.message || r.status}`);
    } catch (e: any) {
      console.log(`post-install re-sync failed (dev server down?): ${e?.message}`);
    }
  }

  if (dryStrikes >= 3) {
    console.log('dry window — exiting 1 so the daemon restarts later');
    process.exit(1);
  }
  // remaining > 0: exit 1 -> daemon restarts the pass in 15s; failed entries
  // gain a try and become terminal after 3 passes.
  process.exit(left === 0 ? 0 : 1);
}

main().catch(e => { console.error(e); process.exit(1); });
