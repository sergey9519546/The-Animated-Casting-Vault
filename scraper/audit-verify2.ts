/**
 * Batched second-pass verifier (image audit v5) — 8 large labeled cells per
 * call so the whole pass fits in one quota window. Verdicts merge into
 * scraper/audit/verdicts.json (resume-safe). STRICT standard: only 2D
 * animation stills / official 2D show art pass (matches the live worker gate).
 */
import { existsSync } from 'fs';
import { readFile, writeFile, appendFile } from 'fs/promises';
import path from 'path';

const ROOT = process.cwd();
const AUDIT_DIR = path.join(ROOT, 'scraper', 'audit');
const IMG_DIR = path.join(ROOT, 'public', 'characters');
const VERDICTS = path.join(AUDIT_DIR, 'verdicts.json');
const LOG = path.join(AUDIT_DIR, 'audit-verify.log');

const PROMPT = `This is a labeled contact sheet of candidate portrait images for a library of DC/Marvel 1990s-2000s 2D-animated TV series characters (Batman/Superman/Spider-Man/Justice League shows). Each numbered cell label shows "N.Character Name". Judge each cell STRICTLY — the library only accepts genuine 2D-animated-series character portraits.

ACCEPT a cell only if: a clean 2D-animation still or official 2D show artwork where the labeled character is the clear main subject.

REJECT a cell if ANY of these is true:
- comic book art style (comic panel, cover, hand drawing, fan art, illustration, painted style)
- 3D/CGI render, video-game model, toy/action figure/statue, product or merchandise photo, packaging
- real-world photo of a person, cosplay
- stock vector/clip-art/stock photo, watermark
- logo, emblem, title card, text-dominated poster/banner, DVD cover
- collage/montage, or group shot where the labeled character is not the clear main subject
- the main subject is clearly a DIFFERENT character than the label
- unreadable/garbled/empty

Reply ONLY with a JSON array covering EVERY cell: [{"n":1,"verdict":"accept"|"reject","reason":"<max 10 words>"}, ...]. If none are rejected, reply [].`;

async function log(msg: string) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  await appendFile(LOG, line + '\n').catch(() => {});
}

function parseVerdicts(text: string, maxN: number): { n: number; verdict: string; reason: string }[] {
  const s = text.indexOf('[');
  const e = text.lastIndexOf(']');
  if (s < 0 || e <= s) return [];
  try {
    const arr = JSON.parse(text.substring(s, e + 1));
    if (!Array.isArray(arr)) return [];
    return arr.filter((x: any) => x && typeof x.n === 'number' && x.n >= 1 && x.n <= maxN &&
      (x.verdict === 'accept' || x.verdict === 'reject'))
      .map((x: any) => ({ n: x.n, verdict: x.verdict, reason: String(x.reason || '').slice(0, 80) }));
  } catch { return []; }
}

async function main() {
  const sheets: { sheet: string; file: string; cells: { n: number; slug: string; name: string }[] }[] =
    JSON.parse(await readFile(path.join(AUDIT_DIR, 'verify-index.json'), 'utf-8'));

  const verdicts: Record<string, { verdict: string; reason: string; from: string }> = existsSync(VERDICTS)
    ? JSON.parse(await readFile(VERDICTS, 'utf-8')) : {};

  const { default: ZAI } = await import('z-ai-web-dev-sdk');
  const zai = await ZAI.create();

  let backoffMs = 60_000;
  for (const sh of sheets) {
    const pending = sh.cells.filter(c => !verdicts[c.slug]);
    if (pending.length === 0) continue;
    const imgB64 = Buffer.from(await readFile(path.join(AUDIT_DIR, sh.file))).toString('base64');
    let handled = false;
    while (!handled) {
      try {
        const resp = await zai.chat.completions.createVision({
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: PROMPT },
              { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imgB64}` } },
            ],
          }],
          thinking: { type: 'disabled' },
        });
        const text = resp?.choices?.[0]?.message?.content || '';
        const vs = parseVerdicts(text, sh.cells.length);
        if (vs.length === 0) throw new Error(`unparseable response (len ${text.length})`);
        let acc = 0, rej = 0;
        for (const v of vs) {
          const cell = sh.cells[v.n - 1];
          if (!cell || verdicts[cell.slug]) continue;
          verdicts[cell.slug] = { verdict: v.verdict, reason: v.reason, from: `batch-${sh.sheet}` };
          if (v.verdict === 'accept') acc++; else rej++;
        }
        await writeFile(VERDICTS, JSON.stringify(verdicts, null, 1));
        await log(`${sh.sheet}: ${acc} accept / ${rej} reject (${pending.length} pending)`);
        handled = true;
        backoffMs = 60_000;
        await new Promise(r => setTimeout(r, 2000));
      } catch (err: any) {
        const msg = String(err?.message || err);
        if (msg.includes('429') || msg.includes('Too many')) {
          await log(`${sh.sheet}: 429 — backing off ${Math.round(backoffMs / 1000)}s`);
          await new Promise(r => setTimeout(r, backoffMs));
          backoffMs = Math.min(backoffMs * 2, 10 * 60_000);
        } else {
          await log(`${sh.sheet}: ERROR ${msg.slice(0, 160)} — retry in 20s`);
          await new Promise(r => setTimeout(r, 20_000));
        }
      }
    }
  }
  const all = Object.values(verdicts);
  await log(`BATCH VERIFY COMPLETE: ${all.length} judged, ${all.filter(v => v.verdict === 'reject').length} rejects`);
}

main().catch(async e => { await log(`FATAL: ${e?.message || e}`); process.exit(1); });
