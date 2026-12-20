/**
 * narr-gen.ts — LLM generator for the remaining 26-field narrative bibles.
 *
 * Why: 737 named characters still lack bibles; hand-writing the remaining 53
 * batches (~769 entries) via build_fbNNN.py is a multi-day manual bottleneck.
 * This script generates each bible with the chat LLM, calibrated by a
 * hand-written gold exemplar, then enforces the EXACT merge2.py validation
 * gate before anything touches the DB. It is the "solution and workaround"
 * for the manual-batch bottleneck while preserving the quality bar.
 *
 * Pipeline position: fbatches/fb-NNN.json (queue) → chunks/fb-NNN/<slug>.json
 * (validated 26-key object, atomic write) → direct DB merge (same payload
 * string merge2.py would compute, so heal2.sh stays a no-op idempotent
 * healer).
 *
 * Quality controls:
 *   - prompt embeds the FRAMEWORK-PLAYBOOK rules + DB raw material + one
 *     hand-written gold exemplar (calibration, not template)
 *   - validation identical to merge2.py: exactly 26 keys, non-placeholder
 *     strings >= 3 chars, motifs length 3, ladder length 4
 *   - per-character retry with the validator's error fed back to the model
 *   - failures recorded to gen-failures.json for manual follow-up
 *
 * Quota: wet-window aware. 401 "missing X-Token" (dry-window signature)
 * twice in a row → exit 1 so the run-daemon watchdog restarts the pass;
 * 429 → exponential backoff 60s→9min. Resume-safe: existing valid chunks
 * are skipped, the DB merge is idempotent.
 *
 * Usage: bun run scraper/narr-gen.ts [--limit N] [--workers 2]
 *   --limit N   stop after N generated chunks (trial mode)
 *   --workers K parallel generators (default 2)
 * Exit 0 = everything pending is done; exit 1 = quota/dry window — restart me.
 */
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, readdirSync } from 'fs';
import path from 'path';
import { Database } from 'bun:sqlite';
import ZAI from 'z-ai-web-dev-sdk';

const ROOT = process.cwd();
const WORK = path.join(ROOT, 'scraper', 'data', 'narr2-work');
const FBATCHES = path.join(WORK, 'fbatches');
const CHUNKS = path.join(WORK, 'chunks');
const LOGF = path.join(WORK, 'gen.log');
const FAILF = path.join(WORK, 'gen-failures.json');
const EXEMPLAR = path.join(CHUNKS, 'fb-075', 'cash-tankenson.json');
const DB_PATH = path.join(ROOT, 'db', 'custom.db');

const KEYS = ['slug', 'logline', 'theLie', 'theWound', 'theWant', 'theNeed', 'theSkillTrap',
  'theLine', 'theVoice', 'theLook', 'theMask', 'theGhost', 'opposition', 'pressure',
  'inciting', 'escalation', 'stakes', 'cost', 'breakdown', 'theTurn', 'climax',
  'resolution', 'motifs', 'ladder', 'signatureMove', 'quotable'] as const;
const STR_KEYS = KEYS.filter(k => k !== 'motifs' && k !== 'ladder' && k !== 'slug');
const PLACEHOLDERS = new Set(['', 'tbd', 'n/a', 'na', 'todo', 'none', 'null', '-']);

const ts = () => new Date().toISOString();
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const log = (line: string) => { try { writeFileSync(LOGF, `${ts()} ${line}\n`, { flag: 'a' }); } catch {} };

// ---- args ----
const argv = process.argv.slice(2);
let LIMIT = 0, WORKERS = 2;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--limit') LIMIT = Number(argv[++i]) || 0;
  if (argv[i] === '--workers') WORKERS = Math.max(1, Number(argv[++i]) || 2);
}

// ---- schema validator (mirror of merge2.py valid()) ----
function validate(obj: any): { ok: boolean; errs: string[] } {
  const errs: string[] = [];
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return { ok: false, errs: ['not an object'] };
  const got = new Set(Object.keys(obj));
  const want = new Set<string>(KEYS);
  const missing = [...want].filter(k => !got.has(k));
  const extra = [...got].filter(k => !want.has(k));
  if (missing.length) errs.push(`missing keys: ${missing.join(',')}`);
  if (extra.length) errs.push(`extra keys: ${extra.join(',')}`);
  if (errs.length) return { ok: false, errs };
  if (typeof obj.slug !== 'string' || !obj.slug.trim()) errs.push('slug empty');
  for (const k of STR_KEYS) {
    const v = obj[k];
    if (typeof v !== 'string' || PLACEHOLDERS.has(v.trim().toLowerCase()) || v.trim().length < 3) {
      errs.push(`${k}: empty/placeholder/too short`);
    }
  }
  const m = obj.motifs;
  if (!Array.isArray(m) || m.length !== 3 || !m.every((x: any) => typeof x === 'string' && x.trim())) {
    errs.push('motifs must be array of exactly 3 non-empty strings');
  }
  const l = obj.ladder;
  if (!Array.isArray(l) || l.length !== 4 || !l.every((x: any) => typeof x === 'string' && x.trim())) {
    errs.push('ladder must be array of exactly 4 non-empty strings');
  }
  return { ok: errs.length === 0, errs };
}

// ---- DB ----
const db = new Database(DB_PATH);
db.exec('PRAGMA busy_timeout = 30000');

interface Row {
  slug: string; name: string; aliases: string | null; franchise: string | null;
  alignment: string | null; roleType: string | null; tier: string | null;
  personality: string | null; powers: string | null; backstory: string | null;
  proDescription: string | null; storyHooks: string | null; shows: string | null;
  tropes: string | null;
}
const rowStmt = db.prepare<Row, [string]>(
  `SELECT slug, name, aliases, franchise, alignment, roleType, tier, personality,
          powers, backstory, proDescription, storyHooks, shows, tropes
   FROM Character WHERE slug = ?`);
const bibleStmt = db.prepare(
  `UPDATE Character SET narrative = ?, updatedAt = datetime('now') WHERE slug = ?`);

function jlist(v: string | null, max: number): string {
  if (!v) return '(none)';
  try {
    const a = JSON.parse(v);
    if (Array.isArray(a)) return a.slice(0, max).map(String).join(' | ') || '(none)';
    return String(a);
  } catch { return v.slice(0, 300); }
}
function clip(v: string | null, n: number): string {
  if (!v) return '(none)';
  return v.length > n ? v.slice(0, n) + '…' : v;
}

// ---- pending scan ----
interface Task { slug: string; name: string; batch: string; chunkPath: string }
function chunkValid(p: string): boolean {
  try { return validate(JSON.parse(readFileSync(p, 'utf-8'))).ok; } catch { return false; }
}
function scan(): Task[] {
  const hasBible = new Set<string>();
  for (const r of db.query<{ slug: string; narrative: string | null }>(
    `SELECT slug, narrative FROM Character WHERE narrative IS NOT NULL AND TRIM(narrative) != ''`).all()) {
    hasBible.add(r.slug);
  }
  const tasks: Task[] = [];
  const files = readdirSync(FBATCHES).filter(f => /^fb-\d+\.json$/.test(f)).sort();
  for (const f of files) {
    const batch = f.replace(/\.json$/, '');
    let entries: any[] = [];
    try { entries = JSON.parse(readFileSync(path.join(FBATCHES, f), 'utf-8')); } catch { continue; }
    if (!Array.isArray(entries)) continue;
    for (const e of entries) {
      const slug = e?.slug;
      if (!slug || typeof slug !== 'string') continue;
      if (hasBible.has(slug)) continue;
      const chunkPath = path.join(CHUNKS, batch, `${slug}.json`);
      if (existsSync(chunkPath) && chunkValid(chunkPath)) continue; // resume-safe
      tasks.push({ slug, name: String(e.name || slug), batch, chunkPath });
    }
  }
  return tasks;
}

// ---- prompt ----
const SCHEMA_DOC = `{
  "slug": "<the character's slug, exactly as given>",
  "logline": "one-sentence showcase-episode premise naming the character and the conflict",
  "theLie": "the false belief the character operates under (formed by the wound)",
  "theWound": "the specific canon event that created the lie",
  "theWant": "conscious external goal for the episode/arc",
  "theNeed": "the internal truth they must accept to grow",
  "theSkillTrap": "signature capability that simultaneously empowers and imprisons them",
  "theLine": "the moral line they will not cross, and what crossing it would cost",
  "theVoice": "speech pattern: diction, rhythm, tell-tale phrases",
  "theLook": "visual silhouette and signature staging/visual motif",
  "theMask": "public persona that hides the wound",
  "theGhost": "the past person/event that haunts their present choices",
  "opposition": "their canon antagonist/pressure source for this episode and how it attacks the lie",
  "pressure": "the ticking-clock squeeze that forces action this week",
  "inciting": "the event that breaks the status quo in the cold open",
  "escalation": "how the plan compounds and gets worse (mid-act-two turn)",
  "stakes": "what is lost if they fail, concrete and personal",
  "cost": "the price paid win or lose",
  "breakdown": "the moment the lie collapses (lowest point)",
  "theTurn": "the choice that proves they've changed (or doubled down)",
  "climax": "the final confrontation beat: who wins, how, at what price",
  "resolution": "the button: new status quo and the lesson left ambiguous or earned",
  "motifs": ["recurring symbol 1", "recurring symbol 2", "recurring symbol 3"],
  "ladder": ["escalation rung 1", "escalation rung 2", "escalation rung 3", "escalation rung 4"],
  "signatureMove": "the one iconic action/beat only this character does",
  "quotable": "one line of dialogue this character would actually say in this episode"
}`;

function buildPrompt(t: Task, row: Row, exemplar: string): string {
  let showNames = '(none)';
  try {
    const shows = JSON.parse(row.shows || '[]');
    if (Array.isArray(shows) && shows.length) showNames = shows.map((s: any) => s.showName || s.show).join(', ');
  } catch { /* keep default */ }
  const tropes = jlist(row.tropes, 8);
  const hooks = jlist(row.storyHooks, 3);
  return `CHARACTER: ${row.name} (slug: ${t.slug})
FRANCHISE: ${row.franchise || 'DC'} | TIER: ${row.tier || 'guest'} | ALIGNMENT: ${row.alignment || 'unspecified'} | ROLE TYPE: ${row.roleType || 'unspecified'}
APPEARS IN: ${showNames}
ALIASES: ${jlist(row.aliases, 4)}
PERSONALITY: ${clip(row.personality, 400)}
POWERS/ABILITIES: ${jlist(row.powers, 8)}
BACKSTORY (may contain errors — canon wins): ${clip(row.backstory, 500)}
WRITERS-ROOM PROFILE: ${clip(row.proDescription, 400)}
STORY HOOKS: ${hooks}
TROPES: ${tropes}

TASK: Write this character's 26-field showcase-episode bible — an episode-level dramatic bible centered on THIS character, as if the writers' room is preparing their showcase episode. The character's canon antagonist / pressure source is the "opposition".

RULES (a bible is INVALID if any are broken):
- Output ONE JSON object with EXACTLY these 26 keys: ${KEYS.join(', ')}
- "slug" must be exactly "${t.slug}"
- motifs = array of EXACTLY 3 strings; ladder = array of EXACTLY 4 strings (ascending escalation rungs, each raising the pressure)
- Every other field = non-empty string, 1-3 sentences, specific and vivid
- Punctuation: NEVER use em dashes (—) or hyphens-as-dashes ( - ). Use commas, parentheses, or a new sentence instead
- NO generic boilerplate that could apply to any character — every field must name THIS character's canon specifics: their episodes, antagonists, powers, relationships, city, gadgets, job
- The "opposition" field must name someone/something that really is this character's canon antagonist or pressure source — never an unrelated character
- If the BACKSTORY above contradicts known DC/Marvel animated canon, CANON WINS — write around it
- Henchmen, minions, and unnamed groups: frame them as group psychology with their boss or the hero as the opposition
- Obscure one-episode guests: anchor the bible to that episode's actual plot and guest cast
- Output ONLY the raw JSON object — no markdown fences, no commentary before or after

CALIBRATION EXAMPLE — this is a DIFFERENT character (a hand-written gold standard). Match its caliber, voice and level of specific detail; do NOT copy its content:
${exemplar}`;
}

// ---- generation ----
function parseJsonLoose(text: string): any | null {
  let t = (text || '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) t = fence[1].trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try { return JSON.parse(t.slice(start, end + 1)); } catch { return null; }
}

async function main() {
  // Quota arbitration flag (2026-12-03): while scraper/data/PAUSE_NARR exists,
  // exit 1 immediately so the supervisor retries every 15s at ~zero cost and
  // the shared z-ai quota pool is left to the image-audit chain (grid phase 2
  // + cast-audit), which is the pipeline's blocking completion criterion.
  // Remove the file to resume generation — fully resume-safe either way.
  if (existsSync(path.join(ROOT, 'scraper', 'data', 'PAUSE_NARR'))) {
    log('PAUSE_NARR present — deferring to image-audit chain (remove file to resume)');
    process.exit(1);
  }
  const tasks = scan();
  const exemplar = readFileSync(EXEMPLAR, 'utf-8').trim();
  log(`scan: ${tasks.length} pending bibles (limit=${LIMIT || 'none'}, workers=${WORKERS})`);
  console.log(`narr-gen: ${tasks.length} pending`);
  if (tasks.length === 0) { log('nothing pending — done'); process.exit(0); }

  const zai = await ZAI.create();

  // global dry-window tripwire
  let dryStrikes = 0;
  const DRY_LIMIT = 3;
  let generated = 0;
  let merged = 0;
  const failures: Record<string, string> = {};
  if (existsSync(FAILF)) { try { Object.assign(failures, JSON.parse(readFileSync(FAILF, 'utf-8'))); } catch {} }

  const worker = async (id: number, queue: Task[]) => {
    for (const t of queue) {
      if (dryStrikes >= DRY_LIMIT) return;
      if (LIMIT && generated >= LIMIT) return;

      const row = rowStmt.get(t.slug) as Row | null;
      if (!row) { log(`SKIP ${t.slug}: not in DB`); continue; }

      const prompt = buildPrompt(t, row, exemplar);
      let ok = false;
      let lastErrs: string[] = ['no attempt'];
      let quotaRetries = 0; // 429s must NOT consume content attempts

      for (let attempt = 1; attempt <= 3 && !ok;) {
        if (dryStrikes >= DRY_LIMIT) return;
        try {
          const res = await zai.chat.completions.create({
            messages: [
              {
                role: 'assistant',
                content: 'You are a veteran DCAU / Marvel-animation story editor who writes terse, vivid, canon-precise writers\'-room bibles. You always answer with a single raw JSON object and nothing else.',
              },
              {
                role: 'user',
                content: attempt === 1
                  ? prompt
                  : `${prompt}\n\nYOUR PREVIOUS ATTEMPT WAS REJECTED by the validator for these reasons: ${lastErrs.join('; ')}. Fix exactly those problems and output the corrected full JSON object only.`,
              },
            ],
            thinking: { type: 'disabled' },
          });
          const text = res.choices[0]?.message?.content || '';
          const obj = parseJsonLoose(text);
          if (!obj) {
            lastErrs = [`unparseable output (${text.slice(0, 100).replace(/\n/g, ' ')}…)`];
            log(`RETRY ${t.slug} attempt ${attempt}: unparseable`);
            await sleep(3000);
            attempt++; // content failure consumes an attempt
            continue;
          }
          if (obj.slug !== t.slug) obj.slug = t.slug; // normalize, model echo'd wrong slug
          const v = validate(obj);
          if (!v.ok) {
            lastErrs = v.errs;
            log(`RETRY ${t.slug} attempt ${attempt}: ${v.errs.join('; ').slice(0, 160)}`);
            await sleep(3000);
            attempt++; // content failure consumes an attempt
            continue;
          }
          // valid → atomic chunk write
          mkdirSync(path.dirname(t.chunkPath), { recursive: true });
          const payload = JSON.stringify(obj); // identical to merge2.py's json.dumps(ensure_ascii=False)
          writeFileSync(t.chunkPath + '.tmp', JSON.stringify(obj, null, 1));
          renameSync(t.chunkPath + '.tmp', t.chunkPath);
          // direct DB merge (idempotent payload)
          try {
            bibleStmt.run(payload, t.slug);
            merged++;
          } catch (e: any) {
            log(`DB-MERGE-DEFER ${t.slug}: ${String(e?.message || e).slice(0, 100)} (heal2.sh will catch it)`);
          }
          delete failures[t.slug];
          ok = true;
          generated++;
          log(`ok ${t.slug} (${payload.length} chars, attempt ${attempt}) [${t.batch}]`);
          await sleep(4000); // pacing — be kind to the shared quota window
        } catch (e: any) {
          const msg = String(e?.message || e);
          const dry = msg.includes('missing X-Token') || (msg.includes('401') && /token/i.test(msg));
          if (dry) {
            dryStrikes++;
            log(`DRY-WINDOW strike ${dryStrikes}/${DRY_LIMIT} (${t.slug}): ${msg.slice(0, 120)}`);
            if (dryStrikes >= DRY_LIMIT) return;
            await sleep(60_000);
            continue;
          }
          const is429 = msg.includes('429') || /too many/i.test(msg);
          if (is429) {
            quotaRetries++;
            if (quotaRetries > 6) { // this slug is starved — let the daemon's next pass retry it
              log(`QUOTA-STARVED ${t.slug}: 6 quota retries — deferring to next pass`);
              break;
            }
            const cool = Math.min(90_000 * quotaRetries, 300_000);
            log(`429 ${t.slug} (quota retry ${quotaRetries}): cooling ${cool / 1000}s`);
            await sleep(cool);
            continue; // does NOT consume a content attempt
          }
          log(`ERROR ${t.slug} attempt ${attempt}: ${msg.slice(0, 140)}`);
          await sleep(10_000);
          attempt++; // transient non-quota error consumes an attempt (bounded)
        }
      }
      if (!ok) {
        failures[t.slug] = `${t.batch}: ${lastErrs.join('; ').slice(0, 200)}`;
        log(`FAIL ${t.slug}: ${lastErrs.join('; ').slice(0, 160)}`);
        try { writeFileSync(FAILF + '.tmp', JSON.stringify(failures, null, 1)); renameSync(FAILF + '.tmp', FAILF); } catch {}
      }
    }
  };

  // split queue into WORKERS interleaved halves
  const queues: Task[][] = Array.from({ length: WORKERS }, () => []);
  tasks.forEach((t, i) => queues[i % WORKERS].push(t));
  await Promise.all(queues.map((q, i) => worker(i, q)));

  // persist failures
  try { writeFileSync(FAILF + '.tmp', JSON.stringify(failures, null, 1)); renameSync(FAILF + '.tmp', FAILF); } catch {}

  const remaining = scan().length;
  const dry = dryStrikes >= DRY_LIMIT;
  log(`pass done: generated=${generated} merged=${merged} remaining=${remaining} dryWindow=${dry}`);
  console.log(`narr-gen pass: generated=${generated} merged=${merged} remaining=${remaining} failures=${Object.keys(failures).length}${dry ? ' (dry window)' : ''}`);

  db.close();
  // exit 0 only when nothing is left; exit 1 → watchdog restarts (dry window / transient)
  process.exit(remaining === 0 ? 0 : 1);
}

main().catch(e => { log(`FATAL ${e}`); console.error(e); process.exit(1); });
