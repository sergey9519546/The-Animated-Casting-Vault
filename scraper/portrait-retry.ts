/**
 * portrait-retry.ts — second-chance upgrade for the 11 mains whose first
 * image-search pass found no verified candidate.
 *
 * What changed vs main-image-upgrade.ts (the new search strategy):
 *   1. Multi-query fan-out: 2 canon-informed query variants per character
 *      (episode context, show name, comic counterpart) instead of one
 *      generic query — the first pass failed because single generic queries
 *      surfaced live-action photos and junk.
 *   2. Size pre-filter: image-search returns original_width/height — skip
 *      candidates < 300px BEFORE fetching/verifying (saves VLM quota).
 *   3. Post-fetch dimension gate via sharp (>= 220px, >= 8KB) so we never
 *      "upgrade" a 130px thumb with another 130px thumb.
 *   4. Same strict VLM acceptance gate as the original pass (2D animation /
 *      comic-style illustration + plausibly THIS character) — the gate that
 *      caught the contamination stays intact.
 *   5. Fresh checkpoint (main-upgrades-retry.json) so the old pass's
 *      terminal tries>=3 marks don't block these new attempts.
 *
 * Resume-safe, atomic checkpoint after every character, 429 cool-down,
 * dry-window (401 missing X-Token x3) → exit 1 so the daemon restarts later.
 * 2026-12-31: sustained 429 storms now trip a 6-strike circuit breaker with
 * progressive back-off (90s→360s) — same exit-1 dry-window contract — so a
 * dry quota window costs ~6 probes per pass instead of grinding the whole
 * 19-target queue (was up to 114 doomed requests per pass per chain).
 *
 * Run: bun run scraper/portrait-retry.ts
 */
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'fs';
import path from 'path';
import ZAI from 'z-ai-web-dev-sdk';

const ROOT = process.cwd();
const CHECKPOINT = path.join(ROOT, 'scraper', 'audit', 'main-upgrades-retry.json');

interface Target { slug: string; name: string; desc: string; queries: string[] }

// canon-informed: show + episode context, comic counterpart, Bruce-Timm style
// descriptors for generic civilians (plausibility gate is calibrated to desc)
const TARGETS: Target[] = [
  { slug: 'bwana-beast', name: 'Bwana Beast', desc: 'Bwana Beast, a DC hero in an orange/red costume with a horned animal-mask helmet (Justice League Unlimited)', queries: [
    'Bwana Beast DC comics Justice League character',
    'Bwana Beast Justice League Unlimited animated series',
  ] },
  { slug: 'deimos', name: 'Deimos', desc: 'Deimos, a DC villain — Warlord antagonist, dark sorcerer look (Justice League Unlimited, Skartaris)', queries: [
    'Deimos DC comics Warlord villain Skartaris',
    'Deimos DC animated Justice League Unlimited villain',
  ] },
  { slug: 'dr-sylvia-lopez', name: 'Dr. Sylvia Lopez', desc: 'Dr. Sylvia Lopez, a female scientist character from Spider-Man The Animated Series (1994)', queries: [
    'Doctor Sylvia Lopez Spider-Man The Animated Series',
    'Sylvia Lopez Spider-Man 1994 cartoon scientist',
  ] },
  { slug: 'dr-tracy-simmons', name: 'Dr. Tracy Simmons', desc: 'Dr. Tracy Simmons, a female scientist from Superman The Animated Series / DC animated universe', queries: [
    'Doctor Tracy Simmons Superman The Animated Series',
    'Tracy Simmons DC animated universe scientist',
  ] },
  { slug: 'duncan', name: 'Duncan', desc: 'Duncan, a gruff middle-aged shopkeeper character from The Batman (2004) animated series', queries: [
    'The Batman 2004 animated series shopkeeper Duncan',
    'The Batman WB animated series Gotham shop owner character',
  ] },
  { slug: 'evil-star', name: 'Evil Star', desc: 'Evil Star, a DC Green Lantern villain with a starburst mask/head and blue-black costume', queries: [
    'Evil Star DC comics Green Lantern villain',
    'Evil Star DC animated Justice League villain',
  ] },
  { slug: 'factory-worker', name: 'Factory Worker', desc: 'a factory worker man in 1990s Bruce Timm Batman animated series style', queries: [
    'Batman The Animated Series factory worker man cartoon',
    'Bruce Timm style factory worker cartoon character',
  ] },
  { slug: 'geena', name: 'Geena', desc: 'Geena, a woman character from The New Batman Adventures (Batman Gotham Knights) animated series', queries: [
    'Geena The New Batman Adventures animated',
    'Geena Batman Gotham Knights cartoon woman',
  ] },
  { slug: 'cameraman', name: 'Cameraman', desc: 'a TV news cameraman with a shoulder camera in 1990s Bruce Timm Batman animated series style', queries: [
    'Batman The Animated Series news cameraman cartoon',
    'Bruce Timm style TV news cameraman cartoon',
  ] },
  { slug: 'chairman', name: 'Chairman', desc: 'a board chairman businessman in a suit in 1990s Bruce Timm Batman animated series style', queries: [
    'Batman The Animated Series board chairman businessman',
    'Bruce Timm style businessman in suit cartoon',
  ] },
  { slug: 'fox', name: 'Fox', desc: 'Fox, one of the Terrible Trio — a DC villain in a fox mask (Batman The Animated Series)', queries: [
    'Terrible Trio Batman The Animated Series Fox Vulture Shark',
    'Fox Terrible Trio DC comics villain mask',
  ] },
  // --- phase-2 confirmed-mismatch removals for notable characters (their
  // contaminated portraits were deleted; grid fell back to monogram). These
  // deserve verified replacements. ---
  { slug: 'andrea-beaumont', name: 'Andrea Beaumont', desc: 'Andrea Beaumont from Batman Mask of the Phantasm — a woman with dark hair, and the Phantasm masked figure (DC animated)', queries: [
    'Andrea Beaumont Mask of the Phantasm animated',
    'Phantasm Andrea Beaumont Batman Mask of the Phantasm',
  ] },
  { slug: 'artemis-crock', name: 'Artemis Crock', desc: 'Artemis Crock, a young female archer hero in green (DC animated, Young Justice / Justice League)', queries: [
    'Artemis Crock Young Justice animated archer',
    'Artemis DC comics archer green costume',
  ] },
  { slug: 'commissioner-gillian-loeb', name: 'Commissioner Gillian Loeb', desc: 'Commissioner Gillian B. Loeb, an older heavyset police commissioner in a suit (Batman, Gotham PD)', queries: [
    'Commissioner Gillian Loeb Batman Gotham PD',
    'Gillian Loeb DC comics police commissioner',
  ] },
  { slug: 'doctor-psycho', name: 'Doctor Psycho', desc: 'Doctor Psycho, a small bald DC villain with a big head and menacing grin (Wonder Woman antagonist)', queries: [
    'Doctor Psycho DC comics Wonder Woman villain',
    'Doctor Psycho DC animated villain',
  ] },
  { slug: 'harbinger', name: 'Harbinger', desc: 'Harbinger, a woman with long white/silver hair in a blue-white cosmic outfit (DC Crisis on Infinite Earths)', queries: [
    'Harbinger DC comics Crisis on Infinite Earths',
    'Harbinger Lyla DC animated character',
  ] },
  { slug: 'chemo', name: 'Chemo', desc: 'Chemo, a giant chemical monster — a towering humanoid of translucent green chemicals in a tank-like body (DC)', queries: [
    'Chemo DC comics chemical monster villain',
    'Chemo DC animated Justice League villain',
  ] },
  { slug: 'tobias-whale', name: 'Tobias Whale', desc: 'Tobias Whale, a large bald albino African-American crime lord in a white suit (DC, Black Lightning antagonist)', queries: [
    'Tobias Whale DC comics crime lord',
    'Tobias Whale Black Lightning villain',
  ] },
  { slug: 'will-magnus', name: 'Will Magnus', desc: 'Doctor Will Magnus, a scientist with glasses — creator of the Metal Men (DC comics/animation)', queries: [
    'Will Magnus DC comics Metal Men scientist',
    'Doctor Magnus Metal Men DC animated',
  ] },
];

interface Entry { status: 'done' | 'failed'; from?: string; note?: string; passes?: number }
// Number of real (search-layer-answered) passes a failed portrait gets before
// it is treated as terminal — see the retry-cap note in the target loop.
const RETRY_CAP = 3;
interface Cand { original_url: string; original_width?: string; original_height?: string }

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function fetchImage(url: string): Promise<Buffer> {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux xname; Linux x86_64) AppleWebKit/537.36' } });
  if (!res.ok) throw new Error(`fetch ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function bigEnough(c: Cand): boolean {
  const w = parseInt(String(c.original_width || '0'), 10) || 0;
  const h = parseInt(String(c.original_height || '0'), 10) || 0;
  if (!w || !h) return true; // unknown size — let the post-fetch gate decide
  return w >= 300 && h >= 300;
}

async function verify(zai: Awaited<ReturnType<typeof ZAI.create>>, b64: string, name: string, desc: string): Promise<{ ok: boolean; why: string }> {
  const r = await zai.chat.completions.createVision({
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: `This image is a candidate portrait for "${name}" (${desc}), a character from 1990s-2000s American animated superhero series. Answer two questions as strict JSON {"animation": <true|false>, "plausible": <true|false>, "why": "<one sentence>"}: (1) "animation": is this 2D animation/cel art or a comic-style illustration — NOT a live-action photo, product shot, vehicle, landscape, or screenshot of a real thing? (2) "plausible": could this plausibly depict the character described? Be strict: answer false when unsure.` },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } },
      ] as any,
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
  const cp: Record<string, Entry> = existsSync(CHECKPOINT) ? (() => { try { return JSON.parse(readFileSync(CHECKPOINT, 'utf-8')); } catch { return {}; } })() : {};
  const zai = await ZAI.create();
  const sharp = (await import('sharp')).default;
  let installed = 0, failedN = 0, skipped = 0;
  let dryStrikes = 0;
  let consec429 = 0; // consecutive quota-429s across the whole pass

  const save = () => {
    // 2026-12-31: scraper/audit/ is untracked and vanishes on every container
    // recycle — the first save() then ENOENTs and the daemon crash-loops
    // every 15s forever. Recreate the directory before the atomic write.
    mkdirSync(path.dirname(CHECKPOINT), { recursive: true });
    writeFileSync(CHECKPOINT + '.tmp', JSON.stringify(cp, null, 1));
    renameSync(CHECKPOINT + '.tmp', CHECKPOINT);
  };

  for (const t of TARGETS) {
    const prev = cp[t.slug];
    if (prev?.status === 'done') { skipped++; continue; }
    // RETRY CAP (2026-12-04): 'failed' used to count as unresolved forever —
    // the daemon restarted the pass every 15s and every wet window re-searched
    // the same terminally-failed slugs, stealing quota from grid-judge's batch
    // recheck (which gates the whole narr-gen front). The gatekeeper already
    // treats 'failed' as terminal; align with it: a failed entry is terminal
    // after RETRY_CAP passes that actually reached the search layer.
    // Grandfather: entries saved before the passes field existed have been
    // re-attempted across 11 days of daemon passes — treat as terminal.
    if (prev?.status === 'failed' && (prev.passes ?? RETRY_CAP) >= RETRY_CAP) { skipped++; continue; }
    if (dryStrikes >= 3) break;

    const out = path.join(ROOT, 'public', 'characters', `${t.slug}.jpg`);
    const backup = out + '.pre-upgrade';
    let done = false;
    let realAttempt = false; // the search layer actually answered this pass
    const tried: string[] = [];

    for (const q of t.queries) {
      if (done || dryStrikes >= 3) break;
      let results: Cand[] = [];
      // search with retry
      for (let sAttempt = 1; sAttempt <= 3; sAttempt++) {
        try {
          const r = await zai.images.search.create({ query: q, count: 8, gl: 'us' });
          results = ((r?.results || []) as Cand[]).filter(bigEnough);
          realAttempt = true; // a successful search call = a real attempt (even at 0 results)
          consec429 = 0; // quota answered — the window is open again
          break;
        } catch (e: any) {
          const msg = String(e?.message || e);
          if (msg.includes('missing X-Token') || (msg.includes('401') && /token/i.test(msg))) {
            dryStrikes++;
            console.log(`dry-window strike ${dryStrikes}/3 (${t.slug})`);
            if (dryStrikes >= 3) break;
            await sleep(60_000);
            continue;
          }
          if (msg.includes('429')) {
            consec429++;
            console.log(`  quota strike ${consec429}/6 (${t.slug}) — backing off ${90 * Math.min(consec429, 4)}s`);
            if (consec429 >= 6) {
              console.log('quota dry (429 x6) — exiting 1 so the daemon restarts later');
              process.exit(1);
            }
            await sleep(90_000 * Math.min(consec429, 4));
            continue;
          }
          console.log(`  search error ${t.slug} (${q.slice(0, 40)}): ${msg.slice(0, 100)}`);
          await sleep(15_000);
        }
      }
      if (dryStrikes >= 3) break;

      for (const cand of results.slice(0, 8)) {
        try {
          const buf = await fetchImage(cand.original_url);
          if (buf.length < 8000) continue; // tiny
          const meta = await sharp(buf).metadata();
          if ((meta.width || 0) < 220 || (meta.height || 0) < 220) continue; // no thumb-for-thumb swaps
          const v = await verify(zai, buf.toString('base64'), t.name, t.desc);
          if (!v.ok) { console.log(`  x ${t.slug}: ${v.why.slice(0, 90)}`); continue; }
          if (!existsSync(backup) && existsSync(out)) {
            try { writeFileSync(backup, readFileSync(out)); } catch { /* keep going */ }
          }
          writeFileSync(out, buf);
          cp[t.slug] = { status: 'done', from: cand.original_url };
          save();
          installed++;
          done = true;
          console.log(`  + ${t.slug} <- ${meta.width}x${meta.height} (${q.slice(0, 40)})`);
          break;
        } catch (e: any) {
          console.log(`  cand error ${t.slug}: ${String(e?.message || e).slice(0, 90)}`);
        }
        await sleep(2000); // pacing between VLM calls
      }
      tried.push(`${q}: ${results.length} sized results`);
      await sleep(3000); // pacing between queries
    }

    // Mark 'failed' only when the pass produced a real answer — a pure-429 pass
    // (searches never got through) must not consume one of the capped retries.
    if (!done && dryStrikes < 3 && realAttempt) {
      cp[t.slug] = { status: 'failed', note: tried.join(' | ').slice(0, 250), passes: (prev?.passes ?? RETRY_CAP) + 1 };
      save();
      failedN++;
    }
  }

  // Terminal = installed, or failed after the retry cap (matches the
  // gatekeeper's port=1 test exactly). Only non-terminal targets keep the
  // daemon polling.
  const remaining = TARGETS.filter(t => {
    const e = cp[t.slug];
    return e?.status !== 'done' && !(e?.status === 'failed' && (e.passes ?? RETRY_CAP) >= RETRY_CAP);
  }).length;
  console.log(`portrait-retry: installed=${installed} failed=${failedN} skipped(terminal)=${skipped} remaining=${remaining} dry=${dryStrikes >= 3}`);

  // installed mains changed files on disk → ask the dev server to re-sync
  // hasImage flags (same idempotent job grid-judge calls end-of-pass)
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

  if (remaining === 0) {
    console.log('ALL RETRY TARGETS RESOLVED (installed, or terminally failed after the retry cap)');
    process.exit(0);
  }
  if (dryStrikes >= 3) {
    console.log('dry window — exiting 1 so the watchdog restarts later');
    process.exit(1);
  }
  // non-terminal failed targets with remaining>0: exit 1 → daemon restarts the
  // pass in 15s; terminal (capped) entries are skipped at the top of the loop.
  process.exit(1);
}

main().catch(e => { console.error(e); process.exit(1); });
