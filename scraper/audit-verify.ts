/**
 * Portrait audit — second-pass verifier (image audit v5).
 *
 * Contact-sheet flags are cheap but error-prone (small thumbs). Every flagged
 * slug plus the no-evidence duplicate-group members gets ONE full-size vision
 * check with the strict identity gate. Writes scraper/audit/verdicts.json
 * (resume-safe). Run after audit-run.ts has produced result-*.json files.
 *
 * Run: bun scraper/audit-verify.ts
 */
import { existsSync } from 'fs';
import { readFile, writeFile, appendFile } from 'fs/promises';
import path from 'path';

const ROOT = process.cwd();
const AUDIT_DIR = path.join(ROOT, 'scraper', 'audit');
const IMG_DIR = path.join(ROOT, 'public', 'characters');
const VERDICTS = path.join(AUDIT_DIR, 'verdicts.json');
const LOG = path.join(AUDIT_DIR, 'audit-verify.log');

interface Flag { n: number; cat: string; why: string; slug: string; name: string }
interface Verdict { verdict: 'accept' | 'reject'; reason: string; from: string }

async function log(msg: string) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  await appendFile(LOG, line + '\n').catch(() => {});
}

async function main() {
  const flagged = new Map<string, { name: string; cats: string[] }>();
  const index = JSON.parse(await readFile(path.join(AUDIT_DIR, 'index.json'), 'utf-8'));
  const sheetSlugs = new Map<string, string>();
  for (const sh of index.sheets) for (const c of sh.cells) sheetSlugs.set(c.slug, c.name);
  for (const sh of index.sheets) {
    const rf = path.join(AUDIT_DIR, `result-${sh.sheet}.json`);
    if (!existsSync(rf)) continue;
    const r = JSON.parse(await readFile(rf, 'utf-8'));
    for (const f of (r.flagged || []) as Flag[]) {
      if (!f.slug) continue;
      const cur = flagged.get(f.slug) || { name: f.name || sheetSlugs.get(f.slug) || f.slug, cats: [] };
      cur.cats.push(f.cat);
      flagged.set(f.slug, cur);
    }
  }
  const dupResolved = JSON.parse(await readFile(path.join(AUDIT_DIR, 'dup-resolved.json'), 'utf-8'));
  for (const slug of dupResolved.vlm_queue || []) {
    if (!flagged.has(slug)) flagged.set(slug, { name: sheetSlugs.get(slug) || slug, cats: ['dup-group'] });
  }

  await log(`verify queue: ${flagged.size} slugs (${[...flagged.values()].flatMap(f => f.cats).length} flags)`);

  const showOf = new Map<string, string>();
  for (const slug of flagged.keys()) {
    try {
      const res = await fetch(`http://localhost:3000/api/characters/${slug}`);
      if (res.ok) {
        const data = await res.json();
        const shows: { showName: string }[] = data.character?.shows || [];
        showOf.set(slug, shows.map(s => s.showName).slice(0, 3).join(' / ') || 'DC/Marvel animated series');
      } else showOf.set(slug, 'DC/Marvel animated series');
    } catch { showOf.set(slug, 'DC/Marvel animated series'); }
  }

  const verdicts: Record<string, Verdict> = existsSync(VERDICTS)
    ? JSON.parse(await readFile(VERDICTS, 'utf-8')) : {};

  const { default: ZAI } = await import('z-ai-web-dev-sdk');
  const zai = await ZAI.create();

  let backoffMs = 60_000;
  const queue = [...flagged.keys()].filter(s => !verdicts[s]);
  for (const slug of queue) {
    const name = flagged.get(slug)!.name;
    const show = showOf.get(slug) || 'DC/Marvel animated series';
    const file = path.join(IMG_DIR, `${slug}.jpg`);
    if (!existsSync(file)) { verdicts[slug] = { verdict: 'reject', reason: 'file missing', from: 'pre-check' }; continue; }
    const b64 = Buffer.from(await readFile(file)).toString('base64');
    const prompt = `This image is used as the portrait of "${name}", a character from "${show}" — 1990s-2000s 2D animated TV series. Judge strictly whether it is a GOOD portrait for that character.\n` +
      `ACCEPT if: clean 2D animation or official 2D show art (a clean comic-style character portrait is also acceptable) where "${name}" is clearly the main subject.\n` +
      `REJECT if ANY: stock vector/clip-art/stock photo or watermark; toy/figure/statue/merchandise/product photo; real-world person photo or cosplay; logo/emblem/text-dominated poster; comic panel dominated by speech bubbles; collage or group shot where "${name}" is not the clear subject; the main subject is clearly a DIFFERENT character than "${name}"; unreadable/garbled.\n` +
      `Reply ONLY with JSON: {"verdict":"accept"|"reject","reason":"<max 12 words>"}`;
    let handled = false;
    while (!handled) {
      try {
        const resp = await zai.chat.completions.createVision({
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } },
            ],
          }],
          thinking: { type: 'disabled' },
        });
        const text = resp?.choices?.[0]?.message?.content || '';
        const s = text.indexOf('{'), e = text.lastIndexOf('}');
        let verdict: Verdict = { verdict: 'accept', reason: 'unparsed: ' + text.slice(0, 40), from: 'vlm' };
        if (s >= 0 && e > s) {
          try {
            const j = JSON.parse(text.substring(s, e + 1));
            verdict = { verdict: j.verdict === 'reject' ? 'reject' : 'accept', reason: String(j.reason || '').slice(0, 80), from: 'vlm' };
          } catch { /* keep default */ }
        }
        verdicts[slug] = verdict;
        await writeFile(VERDICTS, JSON.stringify(verdicts, null, 1));
        await log(`${slug}: ${verdict.verdict} — ${verdict.reason} [${flagged.get(slug)!.cats.join(',')}]`);
        handled = true;
        backoffMs = 60_000;
        await new Promise(r => setTimeout(r, 1500));
      } catch (err: any) {
        const msg = String(err?.message || err);
        if (msg.includes('429') || msg.includes('Too many')) {
          await log(`${slug}: 429 — backing off ${Math.round(backoffMs / 1000)}s`);
          await new Promise(r => setTimeout(r, backoffMs));
          backoffMs = Math.min(backoffMs * 2, 10 * 60_000);
        } else {
          await log(`${slug}: ERROR ${msg.slice(0, 160)} — retry in 15s`);
          await new Promise(r => setTimeout(r, 15_000));
        }
      }
    }
  }
  const rejects = Object.entries(verdicts).filter(([, v]) => v.verdict === 'reject');
  await log(`VERIFY COMPLETE: ${Object.keys(verdicts).length} judged, ${rejects.length} rejects`);
}

main().catch(async e => { await log(`FATAL: ${e?.message || e}`); process.exit(1); });
