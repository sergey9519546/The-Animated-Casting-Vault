/**
 * CHARDATA-1 — fill every character's missing personality / proDescription.
 *
 * Why: the completeness audit showed 373 characters (20%) with no
 * personality line and 322 (17%) with no casting description. Those fields
 * power the casting drawer, the matcher, and the character-chat profile
 * text ("Backstory coming soon" placeholders). Every one of these characters
 * DOES have a full 26-field story bible, so the missing text is generated
 * grounded in that canon — never invented out of thin air.
 *
 * Writes (both, always — see the airdate lesson: DB-only writes get wiped
 * by the boot sync that rebuilds Character rows from backstories.json):
 *   1. scraper/data/backstories.json — merged in place, ONLY the missing
 *      fields are added (never overwrite curated/researched text), with
 *      SLUG_FALLBACKS resolution so a -2 slug never shadows its rich
 *      fallback entry.
 *   2. db/custom.db — direct UPDATE so the running server sees the change
 *      after the next sync/restart without waiting for a full pipeline run.
 *
 * Resumable: scripts/personality-fill.progress.json records every applied
 * slug; re-running skips them. Invalid LLM output gets one retry with a
 * stricter instruction, then the slug is recorded as failed (never faked).
 *
 * Usage: bun scripts/personality-fill.mjs [--dry]
 */
import { Database } from 'bun:sqlite';
import ZAI from 'z-ai-web-dev-sdk';
import { readFileSync, writeFileSync, existsSync, renameSync, unlinkSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const DB_PATH = path.join(ROOT, 'db', 'custom.db');
const BS_PATH = path.join(ROOT, 'scraper', 'data', 'backstories.json');
const PROG_PATH = path.join(ROOT, 'scripts', 'personality-fill.progress.json');
const DRY = process.argv.includes('--dry');

const LOCK_PATH = path.join(ROOT, 'scripts', 'personality-fill.lock');

/** Single-instance guard. The boot hook starts this script under the
 * run-daemon.py supervisor (flock-arbitrated), but manual/steward relaunches
 * can still spawn a bare second instance — two writers would double-burn the
 * shared z-ai quota and race on checkpoints. Pidfile with stale-steal: a
 * recycled container leaves the file behind, and a dead pid never blocks. */
function acquireInstanceLock() {
  const tryWrite = () => {
    writeFileSync(LOCK_PATH, String(process.pid), { flag: 'wx' });
    process.on('exit', () => { try { unlinkSync(LOCK_PATH); } catch { /* not ours */ } });
  };
  try {
    tryWrite();
    return true;
  } catch {
    try {
      const pid = parseInt(readFileSync(LOCK_PATH, 'utf-8').trim(), 10);
      if (Number.isInteger(pid)) process.kill(pid, 0); // throws if dead
      console.log(`another instance (pid ${pid}) is running — exiting politely`);
      return false;
    } catch {
      // holder is dead (or pid unreadable) — steal the stale lock
      try { unlinkSync(LOCK_PATH); } catch { /* raced away */ }
      tryWrite();
      return true;
    }
  }
}

// must agree with src/lib/pipeline/sync.ts
const SLUG_FALLBACKS = {
  'luminus-2': 'luminus',
  'red-hood-2': 'red-hood',
  'spider-man-peter-parker-2': 'spider-man-peter-parker',
};

const STYLE_EXAMPLES = `Good examples of the two fields (voice-matched to the vault's existing entries):
- Joker (villain) — personality: "A giggling void of a man, theatrical, merciless, and weirdly joyful, whose punchlines have body counts."
- Harley Quinn (antihero) — personality: "Manic, devoted, and smarter than anyone gives her credit for, a psychiatrist who diagnosed her way into loving the worst man alive."
- Jimmy Olsen (hero) — personality: "Enthusiastic, loyal, and perpetually in over his head but always willing to help."
- proDescription always opens "Cast <first name> ..." and tells a writer what the character generates in a story, e.g.: "Cast Jimmy as the wide-eyed everyman who brings heart and humor to your story. His perspective offers a grounded view of superheroics, while his natural curiosity drives plot progression."`;

function loadProgress() {
  if (existsSync(PROG_PATH)) {
    try {
      const p = JSON.parse(readFileSync(PROG_PATH, 'utf-8'));
      return { done: new Set(p.done || []), failed: new Set(p.failed || []) };
    } catch { /* corrupt progress — start fresh */ }
  }
  return { done: new Set(), failed: new Set() };
}

function saveProgress(prog) {
  writeFileSync(PROG_PATH, JSON.stringify({
    done: [...prog.done],
    failed: [...prog.failed],
    at: new Date().toISOString(),
  }, null, 2));
}

/** The entry backstories.json key that sync's lookupArtifact resolves a
 *  slug to: direct hit first, else its SLUG_FALLBACKS target. For WRITING we
 *  prefer the fallback target when it exists, so a sparse -2 entry never
 *  shadows rich fallback data. */
function writeTargetKey(slug, backstories) {
  const fb = SLUG_FALLBACKS[slug];
  if (fb && backstories[fb]) return fb;
  return slug;
}

function buildPrompt(ch) {
  const bits = [
    `CHARACTER: ${ch.name}${ch.aliases.length > 1 ? ` (also known as ${ch.aliases.slice(0, 4).join(', ')})` : ''}`,
    `Alignment: ${ch.alignment}. Casting role type: ${ch.roleType || 'unspecified'}. Tier: ${ch.tier}.`,
    ch.showNames ? `Appears in: ${ch.showNames}` : '',
  ];
  const b = ch.bible || {};
  const bfield = (label, v) => (v && String(v).trim() ? `${label}: ${String(v).trim().slice(0, 320)}` : '');
  bits.push('--- STORY BIBLE (canon) ---');
  bits.push(bfield('Voice', b.theVoice));
  bits.push(bfield('Mask (public face)', b.theMask));
  bits.push(bfield('The lie they believe', b.theLie));
  bits.push(bfield('The wound', b.theWound));
  bits.push(bfield('What they want', b.theWant));
  bits.push(bfield('Signature move', b.signatureMove));
  bits.push(bfield('Opposition', b.opposition));
  if (ch.backstory) bits.push(`--- BACKSTORY (canon) ---\n${ch.backstory.slice(0, 600)}`);
  bits.push(`--- TASK ---
Write the two missing casting-library fields for this character, grounded ONLY in the canon above.
1) "personality": ONE sentence, 45-220 characters. A comma-cadenced character read (adjectives + a behavioral hook), like the examples. No markdown, no quotes around it, no preamble.
2) "proDescription": 2-3 sentences, 120-420 characters. Opens with "Cast ${ch.firstName} ..." and tells a writer what this character generates in a story (friction, plot function, tone), in the same voice as the example.
Respond with ONLY a JSON object: {"personality": "...", "proDescription": "..."}`);
  return bits.filter(Boolean).join('\n');
}

function valid(text, min, max) {
  return text && text.length >= min && text.length <= max
    && !/as an ai|language model|```|^\s*["\[]/i.test(text)
    && !/^personality\s*:/i.test(text.trim());
}

async function generate(zai, ch, attempt) {
  const prompt = buildPrompt(ch) + (attempt > 0
    ? '\n\nPREVIOUS ATTEMPT REJECTED (wrong shape/length/markdown). Output ONLY the JSON object, both strings within the character limits.'
    : '');
  const completion = await zai.chat.completions.create({
    messages: [
      { role: 'assistant', content: 'You write casting-library copy for an animation writers\' room. You follow the output contract exactly.' },
      { role: 'user', content: prompt },
    ],
    thinking: { type: 'disabled' },
  });
  const raw = completion.choices[0]?.message?.content || '';
  // tolerate a fenced or prose-wrapped JSON object
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('no JSON object in response');
  const parsed = JSON.parse(m[0]);
  const personality = String(parsed.personality || '').replace(/\s+/g, ' ').trim();
  const proDescription = String(parsed.proDescription || '').replace(/\s+/g, ' ').trim();
  const errs = [];
  if (ch.needPersonality && !valid(personality, 40, 260)) errs.push(`personality invalid ("${personality.slice(0, 80)}")`);
  if (ch.needPro && !valid(proDescription, 90, 520)) errs.push(`proDescription invalid ("${proDescription.slice(0, 80)}")`);
  if (errs.length) throw new Error(errs.join('; '));
  return { personality: ch.needPersonality ? personality : null, proDescription: ch.needPro ? proDescription : null };
}

async function main() {
  const db = new Database(DB_PATH);
  // the devserver's boot sync can hold the DB in a long write transaction for
  // minutes; without a busy timeout a single transient SQLITE_BUSY killed the
  // whole run (seen 2026-12-12: FATAL at the first per-item read)
  db.exec('PRAGMA busy_timeout = 120000');
  const rows = db.query(`
    select slug, name, aliases, alignment, roleType, tier, personality, proDescription,
           backstory, shows, narrative
    from Character
  `).all();
  const targets = [];
  for (const r of rows) {
    const needPersonality = !(r.personality && r.personality.trim());
    const needPro = !(r.proDescription && r.proDescription.trim());
    if (!needPersonality && !needPro) continue;
    targets.push({
      slug: r.slug, name: r.name,
      aliases: JSON.parse(r.aliases || '[]'),
      alignment: r.alignment, roleType: r.roleType, tier: r.tier,
      showNames: (JSON.parse(r.shows || '[]') || []).map(s => s.showName).filter(Boolean).slice(0, 5).join(', '),
      backstory: r.backstory || '',
      bible: (() => { try { return JSON.parse(r.narrative || '{}'); } catch { return {}; } })(),
      firstName: String(r.name).split(' / ')[0].split(' ')[0],
      needPersonality, needPro,
    });
  }
  console.log(`targets: ${targets.length} (${targets.filter(t => t.needPersonality).length} need personality, ${targets.filter(t => t.needPro).length} need proDescription)`);

  const prog = loadProgress();
  const queue = targets.filter(t => !prog.done.has(t.slug));
  console.log(`already applied: ${prog.done.size}, remaining: ${queue.length}`);

  const backstories = JSON.parse(readFileSync(BS_PATH, 'utf-8'));
  let zai = null;
  if (!DRY) zai = await ZAI.create();

  let applied = 0;
  let backoffMs = 0; // set on 429; cleared after a success
  const t0 = Date.now();
  // qi only advances on success or a PERMANENT failure (bad output). A
  // rate-limit miss re-tries the same item after the backoff — items are
  // never burned or mis-filed as failed by a dry quota window.
  let qi = 0;
  while (qi < queue.length) {
    const ch = queue[qi];
    if (backoffMs > 0) {
      console.log(`  (rate-limit backoff: sleeping ${(backoffMs / 1000).toFixed(0)}s, ${qi}/${queue.length} done)`);
      await new Promise(r => setTimeout(r, backoffMs));
    }
    let result = null;
    let lastErr = null;
    let rateLimited = false;
    for (let attempt = 0; attempt < 2 && !result; attempt++) {
      try {
        result = DRY
          ? { personality: ch.needPersonality ? `[dry] personality for ${ch.name}` : null, proDescription: ch.needPro ? `[dry] prodesc for ${ch.name}` : null }
          : await generate(zai, ch, attempt);
      } catch (e) {
        lastErr = e;
        const s = String(e?.message || e);
        if (/429|rate|quota|too many/i.test(s)) { rateLimited = true; break; }
      }
    }
    if (rateLimited) {
      // 45s → 90s → … capped at 5 min (quota burst windows are ~5 min); cleared on the next success
      backoffMs = backoffMs ? Math.min(backoffMs * 2, 5 * 60_000) : 45_000;
      continue; // same item, after the backoff sleep above
    }
    if (!result) {
      prog.failed.add(ch.slug);
      console.log(`FAIL ${ch.slug}: ${lastErr?.message || 'unknown'}`);
      saveProgress(prog);
      qi++;
      continue;
    }
    // gentle base pacing — the quota window allows a slow steady drip, not
    // bursts; hard backoff handles 429s, this keeps us under the radar
    backoffMs = 0;
    await new Promise(r => setTimeout(r, 6_000));

    if (!DRY) {
      // 1) backstories.json — only fill missing fields, fallback-aware
      const key = writeTargetKey(ch.slug, backstories);
      const entry = backstories[key] || (backstories[key] = { slug: key });
      if (result.personality && !entry.personality) entry.personality = result.personality;
      if (result.proDescription && !entry.proDescription) entry.proDescription = result.proDescription;
      // 2) DB — only the columns that were missing
      const cur = db.query('select personality, proDescription from Character where slug = ?').get(ch.slug);
      if (!cur) { console.log(`  skip ${ch.slug}: gone from DB?`); qi++; continue; }
      const setP = result.personality && !(cur.personality && cur.personality.trim());
      const setD = result.proDescription && !(cur.proDescription && cur.proDescription.trim());
      if (setP || setD) {
        db.run(
          `update Character set ${setP ? 'personality = ?' : ''}${setP && setD ? ', ' : ''}${setD ? 'proDescription = ?' : ''} where slug = ?`,
          [...(setP ? [result.personality] : []), ...(setD ? [result.proDescription] : []), ch.slug]
        );
      }
    }
    prog.done.add(ch.slug);
    prog.failed.delete(ch.slug);
    applied++;
    qi++;
    // dry mode is a rehearsal — it must never mutate progress state or the
    // run would believe real work was done (exactly the footgun that burned
    // a real run: a backgrounded --dry poisoned the progress file)
    if (!DRY && applied % 1 === 0) {
      // atomic-ish checkpoint: tmp + rename — EVERY item: the platform's
      // snapshot pin (Dec 11) showed whole sessions can be discarded on
      // recycle, so no batch size is safe; per-item is the floor
      writeFileSync(BS_PATH + '.tmp', JSON.stringify(backstories, null, 1));
      renameSync(BS_PATH + '.tmp', BS_PATH);
      saveProgress(prog);
      const rate = applied / ((Date.now() - t0) / 1000);
      console.log(`  progress ${applied}/${queue.length} (${rate.toFixed(1)}/s)`);
    }
  }

  if (!DRY) {
    writeFileSync(BS_PATH + '.tmp', JSON.stringify(backstories, null, 1));
    renameSync(BS_PATH + '.tmp', BS_PATH);
    saveProgress(prog);
  }
  db.close();
  console.log(`DONE: applied ${applied}, failed ${prog.failed.size}${prog.failed.size ? ' -> ' + [...prog.failed].slice(0, 10).join(', ') : ''}`);
}

if (!acquireInstanceLock()) process.exit(0); // exit 0 = nothing to do for the run-daemon supervisor
main().catch(e => { console.error('FATAL', e); process.exit(1); });
