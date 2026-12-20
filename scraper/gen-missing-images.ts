/**
 * gen-missing-images.ts — AI-generated portrait fallback (2026-11-23).
 *
 * User directive: "if you can't find an image for the specific character,
 * generate it." Characters whose portrait could not be sourced (search failed,
 * audit removed a confirmed-mismatch portrait, or never had one — mostly
 * obscure one-shot guests and the 90 background extras) get an AI-generated
 * portrait in the vault's 1990s-animated-series house style.
 *
 * MUST run AFTER the audit chain (grid-judge phase 2 + recheck-dropped):
 * generation shares the account quota with the VLM audit, and the audit is
 * the priority. Guard: grid-phase2.done sentinel exists AND the auditchain
 * daemon is gone.
 *
 * Method (per character):
 *   1. Replicate sync.ts's slug algorithm exactly (incl. -2/-3 disambiguation
 *      and the aggregate-cast-page skip) so generated files land precisely
 *      where the grid looks: public/characters/{slug}.jpg
 *   2. Build a character-specific prompt: canonical name + primary show +
 *      role type + first sentences of the hand-written backstory (named
 *      characters), or a varied generic-civilian design (extras, hashed per
 *      slug so the background pool stays visually diverse).
 *   3. zai.images.generations.create (864x1152 portrait) → sharp → jpg(88).
 *   4. Manifest entry {url:'generated', source:'generated', w, h, query} so
 *      sync reports hasImage and the provenance is auditable.
 *
 * Resume-safe: per-image checkpoint (gen-images-progress.json); 429 backoff
 * 30s→480s with 5 attempts per image; dry-window circuit breaker (3
 * consecutive all-429 give-ups → exit 1, daemon restarts later); 15s pacing.
 * Exit 0 only when the whole queue is done → the daemon stops.
 *
 * Flags: --list  print the queue (priority, name, show, prompt) and exit —
 *                no API calls, no writes. For verification/dry-runs.
 */
import { existsSync, readFileSync, writeFileSync, renameSync } from 'fs';
import path from 'path';
import ZAI from 'z-ai-web-dev-sdk';

const ROOT = process.cwd();
const MERGED = path.join(ROOT, 'scraper', 'data', 'characters-merged.json');
const BACKSTORIES = path.join(ROOT, 'scraper', 'data', 'backstories.json');
const IMAGES = path.join(ROOT, 'scraper', 'data', 'images.json');
const FIXES = path.join(ROOT, 'scraper', 'audit', 'grid', 'grid-fixes.json');
const DONE_SENTINEL = path.join(ROOT, 'scraper', 'audit', 'grid', 'grid-phase2.done');
const CHAIN_LOCK = path.join(ROOT, 'scraper', 'logs', 'auditchain.daemon.lock');
const PROGRESS = path.join(ROOT, 'scraper', 'audit', 'gen-images-progress.json');
const LOGF = path.join(ROOT, 'scraper', 'audit', 'gen-images.log');
const CHAR_DIR = path.join(ROOT, 'public', 'characters');

const SIZE = '864x1152'; // 3:4 portrait — closest supported ratio to the card's 2:3
const ts = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (line: string) => {
  const s = `${ts()} ${line}`;
  console.log(s);
  try { writeFileSync(LOGF, s + '\n', { flag: 'a' }); } catch {}
};

// ---- sync.ts slug/role replication (keep byte-identical logic!) ----
const slugify = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/--+/g, '-').substring(0, 60) || 'character';
const GENERIC_ROLE_NAMES = new Set([
  'agent', 'anchorman', 'anchorwoman', 'awards presenter', 'boy', 'cameraman',
  'captain', 'clerk', 'cop', 'curator', 'detective', 'doctor', 'driver',
  'female cop', 'female lab technician', 'female technician', 'female worker',
  'girl', 'guard', 'henchman', 'host', 'janitor', 'judge', 'kid', 'kidnapper',
  'lady', 'male anchor', 'male lab technician', 'matron', 'narrator',
  'news anchor', 'newscaster', 'nurse', 'orderly', 'pilot', 'police officer',
  'receptionist', 'reporter', 'robber', 'scientist', 'secretary',
  'security guard', 'sergeant', 'soldier', 'teacher', 'technician', 'thug',
  'waitress', 'warden', 'woman',
]);
const isAggregateCastPage = (name: string): boolean =>
  /\bcharacters$/.test(String(name || '').trim().toLowerCase());
const isBackgroundExtra = (name: string): boolean => {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return true;
  const base = n.replace(/\s*\(\d+\)\s*$/, '').replace(/\s+\d+$/, '').trim();
  return GENERIC_ROLE_NAMES.has(base);
};

interface Row {
  slug: string; name: string; canonical: string; franchise: string; tier: string;
  roleClass: 'extra' | 'named'; showName: string; isExtra: boolean;
}

function buildRows(): Row[] {
  const merged = JSON.parse(readFileSync(MERGED, 'utf-8'));
  const slugCount = new Map<string, number>();
  const rows: Row[] = [];
  for (const c of merged) {
    const name = (c.canonicalName || '').split(' / ')[0].trim();
    if (!name) continue;
    if (isAggregateCastPage(c.canonicalName)) continue;
    const extra = isBackgroundExtra(c.canonicalName);
    const base = slugify(c.canonicalName);
    const n = slugCount.get(base) || 0;
    slugCount.set(base, n + 1);
    const slug = n === 0 ? base : `${base}-${n + 1}`;
    rows.push({
      slug, name, canonical: c.canonicalName,
      franchise: c.franchise || 'DC',
      tier: c.tier || 'guest',
      roleClass: extra ? 'extra' : 'named',
      showName: (c.appearances?.[0]?.showName) || 'Batman: The Animated Series',
      isExtra: extra,
    });
  }
  return rows;
}

// ---- prompt construction ----
const GROUP_RE = /(goons?|henchmen|henchwoman|thugs?|jokerz|gang|mob|crew|goons|guards|cops|officers|soldiers|scientists|reporters|anchors|nurses|doctors|patrons|customers|bikers|clowns|robots|drones|creatures|demons|dogs|cats|wolves|timberwolves|kids|boys|girls|men|women|people|crowd|band|trio|duo|pair|twins)$/i;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.abs(h);
}
const pick = <T,>(arr: T[], seed: number): T => arr[seed % arr.length];

const HAIR = ['short dark hair', 'slicked-back black hair', 'neat brown hair', 'receding hairline', 'grey hair', 'blond hair', 'curly auburn hair', 'bald with stubble', 'short greying hair', 'ponytail', 'shoulder-length hair', 'messy hair'];
const AGE = ['in their 30s', 'in their 40s', 'in their 50s', 'young adult', 'middle-aged', 'elderly', 'in their 20s', 'in their 30s'];
const BUILD = ['average build', 'stocky build', 'slim build', 'heavyset', 'tall and lean', 'short and stout'];
const SKIN = ['light skin', 'tan skin', 'olive skin', 'dark skin', 'brown skin', 'fair skin'];
const CLOTH = ['a neutral-toned jacket', 'a work uniform', 'a plain shirt and vest', 'overalls', 'a buttoned shirt and tie', 'a heavy coat', 'a turtleneck', 'casual street clothes'];
const EXPR = ['calm neutral expression', 'mildly worried expression', 'stern expression', 'friendly half-smile', 'tired expression', 'attentive expression'];

function firstSentences(text: string, max = 2): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const parts = clean.match(/[^.!?]+[.!?]+/g) || [clean];
  return parts.slice(0, max).join(' ').slice(0, 260);
}

function cleanName(name: string): string {
  // strip a trailing episode/film parenthetical — "Arkham Guard (Fear of
  // Victory)" → "Arkham Guard": the parenthetical is a disambiguator for the
  // vault, not part of the character's identity. Single-word/numeric
  // parentheticals ("Guard (5)", "Robin (2)") stay.
  return name.replace(/\s*\(([^)]*\s[^)]*)\)\s*$/, '').trim();
}

function buildPrompt(row: Row, backstory: any): string {
  const style = row.franchise === 'Marvel'
    ? '1990s Marvel animated series art style (Spider-Man: The Animated Series), bold comic-book linework'
    : '1990s DC animated series art style (Bruce Timm deco-influenced design), clean cel shading';
  const base = `${style}, waist-up character portrait, facing the viewer, simple dark neutral background, high quality animation still`;
  const displayName = cleanName(row.name);

  if (row.isExtra) {
    const seed = hash(row.slug);
    const role = row.name.replace(/\s*\(\d+\)\s*$/, '').replace(/\s+\d+$/, '').trim().toLowerCase();
    return `Portrait of a ${role} — a background civilian character in a 1990s American superhero animated series. Ordinary person: ${pick(HAIR, seed)}, ${pick(AGE, seed >> 3)}, ${pick(BUILD, seed >> 5)}, ${pick(SKIN, seed >> 7)}, wearing ${pick(CLOTH, seed >> 9)}, ${pick(EXPR, seed >> 11)}. ${base}.`;
  }

  const roleType = backstory?.roleType ? ` Role: ${String(backstory.roleType).toLowerCase()}.` : '';
  const bio = backstory?.backstory ? ` ${firstSentences(backstory.backstory, 2)}` : '';
  const powers = Array.isArray(backstory?.powers) && backstory.powers.length
    ? ` Known for: ${backstory.powers.slice(0, 3).join(', ').toLowerCase()}.` : '';

  if (GROUP_RE.test(displayName)) {
    return `Group portrait of ${displayName} from ${row.showName}.${roleType}${bio}${powers} Two or three distinct characters together. ${base}.`;
  }
  return `Character portrait of ${displayName} from ${row.showName}.${roleType}${bio}${powers} The portrait must clearly depict ${displayName} in their recognizable design from the series. ${base}.`;
}

// ---- main ----
async function main() {
  const listOnly = process.argv.includes('--list');

  if (!listOnly) {
    // AUDIT-FIRST GUARD: generation shares the account quota with the VLM
    // audit — never compete with it.
    const chainAlive = (() => {
      try {
        const pid = parseInt(readFileSync(CHAIN_LOCK, 'utf-8').trim(), 10);
        if (!Number.isInteger(pid)) return false;
        process.kill(pid, 0);
        return true;
      } catch { return false; }
    })();
    if (chainAlive || !existsSync(DONE_SENTINEL)) {
      log(`ABORT: audit chain not complete (sentinel=${existsSync(DONE_SENTINEL)}, chainAlive=${chainAlive}) — generate only after the audit finishes.`);
      process.exit(1);
    }
  }

  const rows = buildRows();
  const backstories = existsSync(BACKSTORIES) ? JSON.parse(readFileSync(BACKSTORIES, 'utf-8')) : {};
  let manifest: Record<string, any> = {};
  if (existsSync(IMAGES)) { try { manifest = JSON.parse(readFileSync(IMAGES, 'utf-8')); } catch {} }
  const fixes: Array<{ slug?: string; verdict?: string }> = existsSync(FIXES) ? JSON.parse(readFileSync(FIXES, 'utf-8')) : [];
  const auditRemoved = new Set(fixes.filter(f => f.verdict === 'mismatch' && f.slug).map(f => f.slug!));
  const progress: Record<string, { status: string; attempts?: number; prompt?: string; w?: number; h?: number; err?: string }> =
    existsSync(PROGRESS) ? JSON.parse(readFileSync(PROGRESS, 'utf-8')) : {};
  const MAX_ATTEMPTS = 3; // permanent failures (policy rejects, bad outputs) must not loop forever

  // queue: imageless + not done
  const TIER_ORDER: Record<string, number> = { main: 0, recurring: 1, guest: 2, extra: 3 };
  const queue = rows
    .filter(r => !existsSync(path.join(CHAR_DIR, `${r.slug}.jpg`)))
    .filter(r => {
      const p = progress[r.slug];
      if (!p) return true;
      if (p.status === 'done') return false;
      return (p.attempts || 0) < MAX_ATTEMPTS; // retry failed ones, capped
    })
    .sort((a, b) => {
      const pa = auditRemoved.has(a.slug) ? -1 : (a.roleClass === 'named' ? (TIER_ORDER[a.tier] ?? 2) : 10);
      const pb = auditRemoved.has(b.slug) ? -1 : (b.roleClass === 'named' ? (TIER_ORDER[b.tier] ?? 2) : 10);
      return pa - pb;
    });

  log(`queue: ${queue.length} imageless characters (${rows.filter(r => auditRemoved.has(r.slug)).length ? 'incl. audit-removed' : 'none audit-removed'}; done-so-far=${Object.values(progress).filter(p => p.status === 'done').length})`);

  if (listOnly) {
    for (const r of queue.slice(0, 400)) {
      const p = auditRemoved.has(r.slug) ? 'AUDIT' : (r.roleClass === 'named' ? r.tier.toUpperCase() : 'EXTRA');
      console.log(`[${p}] ${r.slug} — ${r.name} (${r.showName})`);
      if (process.argv.includes('--prompts')) console.log(`    prompt: ${buildPrompt(r, backstories[r.slug]).slice(0, 220)}...`);
    }
    console.log(`total: ${queue.length}`);
    return;
  }
  if (queue.length === 0) { log('nothing to generate — all characters have portraits'); return; }

  const zai = await ZAI.create();
  const sharp = (await import('sharp')).default;
  let generated = 0, failed = 0, dryStreak = 0;

  for (const row of queue) {
    const outPath = path.join(CHAR_DIR, `${row.slug}.jpg`);
    if (existsSync(outPath)) continue; // raced/already present
    const prompt = buildPrompt(row, backstories[row.slug]);

    let done = false, quotaErrs = 0, otherErrs = 0, lastErr = '';
    let backoff = 30_000;
    for (let attempt = 1; attempt <= 5 && !done; attempt++) {
      try {
        const res = await zai.images.generations.create({ prompt, size: SIZE });
        const b64 = res?.data?.[0]?.base64;
        if (!b64) throw new Error('empty generation response');
        const buf = Buffer.from(b64, 'base64');
        // write via sharp: normalize to jpg in the vault's portrait format
        const img = sharp(buf).resize(864, 1152, { fit: 'cover' }).jpeg({ quality: 88 });
        await img.toFile(outPath + '.tmp');
        renameSync(outPath + '.tmp', outPath);

        manifest[row.slug] = { url: 'generated', source: 'generated', w: 864, h: 1152, query: prompt.slice(0, 220) };
        progress[row.slug] = { status: 'done', prompt: prompt.slice(0, 220), w: 864, h: 1152 };
        generated++;
        dryStreak = 0;
        log(`GEN ${row.slug} (${row.name}) — ok`);
        done = true;
      } catch (e: any) {
        const msg = String(e?.message || e);
        if (/429|too many/i.test(msg)) quotaErrs++; else otherErrs++;
        lastErr = msg;
        log(`gen ${row.slug} attempt ${attempt}: ERROR ${msg.slice(0, 120)}`);
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 480_000);
      }
    }

    if (!done) {
      const prev = progress[row.slug]?.attempts || 0;
      progress[row.slug] = { status: 'failed', attempts: prev + 1, prompt: prompt.slice(0, 220), err: lastErr.slice(0, 160) };
      failed++;
      if (prev + 1 >= MAX_ATTEMPTS) log(`PERM-FAIL ${row.slug}: ${MAX_ATTEMPTS} attempts — leaving monogram fallback`);
      if (quotaErrs > 0 && otherErrs === 0) {
        dryStreak++;
        if (dryStreak >= 3) {
          log(`DRY WINDOW: 3 characters in a row all-429 — deferring the remaining ${queue.length - generated - failed} characters to a later run`);
          break;
        }
      } else dryStreak = 0;
    }

    // checkpoint after every character
    try {
      writeFileSync(PROGRESS + '.tmp', JSON.stringify(progress, null, 1));
      renameSync(PROGRESS + '.tmp', PROGRESS);
      writeFileSync(IMAGES + '.tmp', JSON.stringify(manifest, null, 1));
      renameSync(IMAGES + '.tmp', IMAGES);
    } catch { /* keep going */ }

    await sleep(15_000); // pacing
  }

  log(`PASS DONE: ${generated} generated, ${failed} failed this run (progress file has the full state)`);
  const remaining = queue.length - generated;
  if (remaining > 0) {
    log(`${remaining} still imageless — exiting 1 so the daemon retries the remainder later`);
    process.exit(1);
  }

  // all done → ask the dev server to re-sync hasImage flags
  try {
    const r = await fetch('http://localhost:3000/api/admin/pipeline', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ job: 'sync' }),
    });
    const j = await r.json();
    log(`sync POST -> ${r.status} ${String(j.message || '').slice(0, 160)}`);
  } catch (e: any) { log(`sync POST failed: ${e?.message}`); }
  process.exit(0);
}

main().catch(e => { log(`FATAL ${e?.stack || e}`); process.exit(1); });
