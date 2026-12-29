/**
 * Portrait visual-audit runner (image audit v5).
 *
 * Feeds the labeled contact sheets (scraper/audit/*.jpg, built by
 * scraper/audit-sheets.py) to the vision model in large batches and records
 * which cells are junk. One result file per sheet (result-<sheet>.json) makes
 * the run resumable. Exponential backoff on 429 — quota saturation is the
 * norm, not the exception.
 *
 * Run: bun scraper/audit-run.ts
 */
import { existsSync } from 'fs';
import { readFile, writeFile, appendFile } from 'fs/promises';
import path from 'path';

const ROOT = process.cwd();
const AUDIT_DIR = path.join(ROOT, 'scraper', 'audit');
const LOG = path.join(AUDIT_DIR, 'audit-run.log');

const PROMPT_A = `This is a labeled contact sheet of character portraits from a library of DC/Marvel 1990s-2000s 2D-animated TV series characters (Batman/Superman/Spider-Man/Justice League shows). Each numbered cell label shows "N.Character Name".

For EACH cell, judge whether the image is a GOOD portrait or JUNK.
GOOD = clean character artwork where the labeled character is the clear main subject (2D animation still or official 2D show art; a clean comic-style character portrait is acceptable if it matches the label).

Flag a cell as JUNK with a category:
- "stock": stock vector/clip-art/stock photo, visible watermark
- "merch": toy, action figure, statue, product or merchandise photo, packaging
- "person": real-world photo of a person (actor, model, fan), cosplay
- "logo": logo/emblem/symbol, title card, text-dominated poster or banner
- "comic-panel": comic panel or cover dominated by speech bubbles/panels/text
- "collage": collage/montage, or group shot where the labeled character is not the clear main subject
- "wrong": clearly depicts a DIFFERENT character than the label
- "other": anything else unusable as a character portrait (garbled, empty, screenshot of UI)

Reply ONLY with a JSON array of flagged cells, e.g. [{"n":7,"cat":"merch","why":"toy photo"},{"n":31,"cat":"wrong","why":"shows Superman"}]. Use the cell number n. If no cells are junk, reply [].`;

const PROMPT_B = `This is a labeled contact sheet of small official cast thumbnails (130px, from voice-actor database pages) for DC/Marvel 1990s-2000s 2D-animated TV series characters. Each numbered cell label shows "N.Character Name". These thumbnails are genuine animation stills — do NOT judge art style.

Flag ONLY cells with identity/usability problems:
- "wrong": the thumbnail clearly depicts a different character than the label says (e.g. label says "Robin" but the image shows Batman)
- "multi": multiple characters shown equally — cannot tell who is the subject
- "bad": unreadable, silhouette/placeholder, mostly empty frame

Reply ONLY with a JSON array of flagged cells, e.g. [{"n":12,"cat":"wrong","why":"image is Batman"}]. Use the cell number n. If none, reply [].`;

async function log(msg: string) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  await appendFile(LOG, line + '\n').catch(() => {});
}

function parseFlags(text: string): { n: number; cat: string; why: string }[] {
  const s = text.indexOf('[');
  const e = text.lastIndexOf(']');
  if (s < 0 || e <= s) return [];
  try {
    const arr = JSON.parse(text.substring(s, e + 1));
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((x: any) => x && typeof x.n === 'number' && typeof x.cat === 'string')
      .map((x: any) => ({ n: x.n, cat: String(x.cat).slice(0, 20), why: String(x.why || '').slice(0, 80) }));
  } catch {
    return [];
  }
}

async function main() {
  const index = JSON.parse(await readFile(path.join(AUDIT_DIR, 'index.json'), 'utf-8'));
  const sheets: { sheet: string; file: string; cells: { n: number; slug: string; name: string }[] }[] = index.sheets;
  sheets.sort((a, b) => a.sheet.localeCompare(b.sheet));

  const { default: ZAI } = await import('z-ai-web-dev-sdk');
  const zai = await ZAI.create();

  let done = 0;
  let backoffMs = 60_000;
  for (const sh of sheets) {
    const resultFile = path.join(AUDIT_DIR, `result-${sh.sheet}.json`);
    if (existsSync(resultFile)) { done++; continue; }

    const imgB64 = Buffer.from(await readFile(path.join(AUDIT_DIR, sh.file))).toString('base64');
    const prompt = sh.sheet.startsWith('A') ? PROMPT_A : PROMPT_B;
    let handled = false;
    while (!handled) {
      try {
        const resp = await zai.chat.completions.createVision({
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imgB64}` } },
            ],
          }],
          thinking: { type: 'disabled' },
        });
        const text = resp?.choices?.[0]?.message?.content || '';
        const flags = parseFlags(text);
        const valid = flags.filter(f => f.n >= 1 && f.n <= sh.cells.length);
        await writeFile(resultFile, JSON.stringify({
          sheet: sh.sheet,
          flagged: valid.map(f => ({
            ...f,
            slug: sh.cells[f.n - 1]?.slug,
            name: sh.cells[f.n - 1]?.name,
          })),
          rawLen: text.length,
        }, null, 1));
        await log(`${sh.sheet}: ${valid.length} flagged of ${sh.cells.length} (${done + 1}/${sheets.length} sheets)`);
        done++;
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
          await log(`${sh.sheet}: ERROR ${msg.slice(0, 200)} — retry in 15s`);
          await new Promise(r => setTimeout(r, 15_000));
        }
      }
    }
  }
  await log(`ALL SHEETS COMPLETE: ${done}/${sheets.length}`);
}

main().catch(async e => { await log(`FATAL: ${e?.message || e}`); process.exit(1); });
