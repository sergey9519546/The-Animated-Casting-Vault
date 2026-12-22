// watchdog-service — keeps the character-library pipeline supervised across
// container recycles.
//
// Why this exists: the sandbox reboots 2-3x/day. Each reboot (a) kills every
// run-daemon supervisor, and (b) restores the repo from a snapshot that often
// predates the latest fixes, so the boot-time dev launcher (`.zscripts/dev.sh`)
// may execute OLD content and bring the dev server up unsupervised while all
// worker daemons stay dead. The cron watchdog only checks every ~8h, so hours
// of wet-window grind were lost per recycle.
//
// This service is launched automatically at every boot by the image-stable
// entrypoint path (start.sh -> .zscripts/dev.sh -> start_mini_services, present
// in both old and new dev.sh revisions). It waits for the boot file-topup to
// settle, then continuously ensures:
//   1. the dev server on :3000 is supervised by run-daemon (kills any
//      unsupervised holder first — their EADDRINUSE crash otherwise masks as
//      exit-0 through the `| tee` pipeline and stops the supervisor), and
//   2. all worker daemons are alive (via the idempotent boot-hook), and
//   3. :3000 actually serves (2026-12-03: a supervised-but-crashed dev server
//      used to sit at port3000=000 forever, pass after pass — now 2
//      consecutive failed passes trigger a revival), and
//   4. PAUSE_NARR is not stale (2026-12-03: if grid phase 2 is COMPLETE but a
//      sandbox restore resurrected the flag from a pre-completion snapshot,
//      narr-gen stays parked forever — the flag is now auto-removed), and
//   5. the VAULT ITSELF survived the recycle (2026-12-22: twice in one day a
//      container recycle restored the platform's template files — scaffold
//      page.tsx/layout.tsx/schema.prisma plus a package.json whose db:push
//      carried --accept-data-loss — and the boot's `bun run db:push` then
//      WIPED the vault tables in place before any vault code could run. The
//      template trio has unambiguous signatures: tiny schema, tiny homepage,
//      the accept-data-loss marker. Recovery fetches recover-manifest.json from
//      the GitHub mirror — the durable list of every clobberable/cleanable path
//      (template overlay set + files absent from the archive git) — raw-restores
//      each file, restores the DB from the newest db/backups snapshot only when
//      the live DB actually lost the Character table, regenerates the Prisma
//      client and restarts the dev server supervised.)
//
// Pure infra: shell-outs to the existing canonical commands only.

import { execSync } from "node:child_process";

const ROOT = "/home/z/my-project";
const FIRST_PASS_MS = 90_000; // let boot topup + dev.sh sequence settle
const INTERVAL_MS = 120_000;
const PORT_FAILURES_BEFORE_REVIVE = 2;
const CLOBBER_CONFIRMATIONS = 2;
const MAX_RECOVERY_ATTEMPTS = 5;
const RECOVERY_RETRY_AFTER_MS = 30 * 60_000; // attempts-cap cools down after this
const RAW_BASE =
  "https://raw.githubusercontent.com/sergey9519546/The-Animated-Casting-Vault/main";
const MANIFEST_URL =
  `${RAW_BASE}/mini-services/watchdog-service/recover-manifest.json`;
// raw REST paths need URL-encoding for curl (curl globs [..] in URLs)
function rawUrl(path: string): string {
  return `${RAW_BASE}/${path.replace(/\[/g, "%5B").replace(/\]/g, "%5D").replace(/ /g, "%20")}`;
}

let portFailures = 0;
let clobberStreak = 0;
let recoveryAttempts = 0;
let lastRecoveryAt = 0;

function log(...msg: unknown[]): void {
  console.log(new Date().toISOString(), ...msg);
}

function sh(cmd: string, timeoutMs = 60_000): string {
  try {
    return execSync(cmd, { cwd: ROOT, encoding: "utf8", timeout: timeoutMs }).trim();
  } catch {
    return "";
  }
}

function exists(file: string): boolean {
  return sh(`test -f ${file} && echo yes`) === "yes";
}

function bytesOf(file: string): number {
  const n = parseInt(sh(`wc -c < ${file}`), 10);
  return Number.isFinite(n) ? n : -1;
}

function stopDevserver(): void {
  // precise kills — never pkill 'bun run dev' broadly: that pattern also
  // matches this service's own launcher and the supervised worker itself.
  const lockPid = sh("cat scraper/logs/devserver.daemon.lock 2>/dev/null");
  if (lockPid !== "") sh(`kill -TERM ${lockPid} 2>/dev/null || true`);
  sh("pkill -f 'run-daemon.py devserver' || true");
  sh("pkill -f 'next dev -p 3000' || true");
  sh("pkill -f next-server || true");
  // wait for :3000 to actually free (avoid EADDRINUSE churn)
  for (let i = 0; i < 15; i++) {
    if (sh("ss -tln | grep ':3000 '") === "") break;
    sleepSync(2000);
  }
}

function reviveDevserver(reason: string): void {
  log(`devserver ${reason} — reviving`);
  stopDevserver();
  log(sh("python3 scraper/run-daemon.py devserver bun run dev 2>&1"));
}

/** Count Characters in the live DB via bun:sqlite; -1 when unreadable
 *  (missing table / broken file / bun failure). */
function liveCharacterCount(): number {
  const out = sh(
    `bun -e "import {Database} from 'bun:sqlite'; ` +
      `const db = new Database('db/custom.db', {readonly: true}); ` +
      `try { const r = db.query('SELECT COUNT(*) AS n FROM Character').get(); console.log(r.n) } ` +
      `catch { console.log(-1) }"`,
    30_000
  );
  const n = parseInt(out.split("\n").pop() || "", 10);
  return Number.isFinite(n) ? n : -1;
}

/** The template overlay has unambiguous signatures: the scaffold
 *  schema.prisma is ~800 bytes (vault: 5527), the scaffold homepage is ~600
 *  bytes (vault: 1004), and the template package.json's db:push carries
 *  --accept-data-loss (the vault one does not). Any one of the three means
 *  the recycle clobbered the run set — and the boot's db:push has almost
 *  certainly wiped the vault tables with it. */
function vaultClobbered(): { clobbered: boolean; why: string[] } {
  const why: string[] = [];
  const schemaBytes = bytesOf("prisma/schema.prisma");
  const pageBytes = bytesOf("src/app/page.tsx");
  const lossy = sh("grep -c -- '--accept-data-loss' package.json || true");
  if (schemaBytes === -1 || schemaBytes < 2000) why.push(`schema=${schemaBytes}B`);
  if (pageBytes === -1 || pageBytes < 800) why.push(`page=${pageBytes}B`);
  if (lossy !== "" && lossy !== "0") why.push("accept-data-loss");
  return { clobbered: why.length > 0, why };
}

function recoverFromRecycle(why: string[]): void {
  recoveryAttempts += 1;
  lastRecoveryAt = Date.now();
  log(
    `RECYCLE RECOVERY attempt ${recoveryAttempts}/${MAX_RECOVERY_ATTEMPTS} — ` +
      `template signature: ${why.join(", ")}`
  );

  // 1) stop whatever dev server is running (it is serving template code)
  stopDevserver();

  // 2) fetch the recovery manifest (the durable list of every clobberable or
  //    cleanable path) and raw-restore each file
  if (sh(`curl -fsSL --max-time 60 ${MANIFEST_URL} -o /tmp/vault-recover-manifest.json && echo ok`) !== "ok") {
    log("recovery aborted: manifest fetch failed (origin unreachable?) — will retry on a later pass");
    return;
  }
  const paths = sh("jq -r '.paths[]' /tmp/vault-recover-manifest.json")
    .split("\n")
    .filter(Boolean);
  if (paths.length < 50) {
    log(`recovery aborted: manifest looks wrong (${paths.length} paths) — will retry on a later pass`);
    return;
  }
  let restored = 0;
  const failed: string[] = [];
  for (const f of paths) {
    if (sh(`curl -fsSL --max-time 60 ${rawUrl(f)} -o '${f}' && echo ok`) === "ok") restored += 1;
    else failed.push(f);
  }
  log(`manifest restore: ${restored}/${paths.length} files`);
  if (failed.length > 0) {
    log(
      `recovery incomplete: ${failed.length} file(s) failed ` +
        `(${failed.slice(0, 5).join(", ")}${failed.length > 5 ? "…" : ""}) — will retry on a later pass`
    );
    return;
  }

  // 3) DB: only restore when the live DB actually lost the vault table —
  //    never overwrite good data. bun:sqlite read fails (-1/0 rows) when the
  //    boot's accept-data-loss push dropped the Character table.
  const chars = liveCharacterCount();
  if (chars >= 1800) {
    log(`DB untouched (live Character count ${chars}) — boot did not wipe it`);
  } else {
    const backup = sh("ls -t db/backups/custom-*.db 2>/dev/null | head -1");
    const backupBytes = backup === "" ? -1 : bytesOf(backup);
    if (backup !== "" && backupBytes > 40_000_000) {
      sh(`cp ${backup} db/custom.db`);
      log(`DB restored from ${backup} (${backupBytes} bytes; live count was ${chars})`);
    } else {
      log(
        `no qualifying local backup (best=${backup || "none"}, ${backupBytes} bytes) — ` +
          `fetching 42MB db from the origin mirror`
      );
      if (sh(`curl -fsSL --max-time 600 ${RAW_BASE}/db/custom.db -o db/custom.db && echo ok`, 620_000) === "ok") {
        log(`DB restored from origin mirror (${bytesOf("db/custom.db")} bytes)`);
      } else {
        log("recovery aborted: DB could not be restored — will retry on a later pass");
        return;
      }
    }
  }

  // 4) deps + Prisma client per the restored manifest/schema
  sh("bun install >/dev/null 2>&1 || true", 180_000);
  sh("bunx prisma generate >/dev/null 2>&1 || true", 120_000);

  // 5) bring the dev server back supervised (vault dev chain: boot-hook then
  //    next dev; the daemon contract keeps it alive)
  sh("python3 scraper/run-daemon.py devserver bun run dev >/dev/null 2>&1 || true");
  log("recovery sequence complete — dev server restarting supervised; next pass verifies");
}

function pass(): void {
  // 0) template-clobber self-heal: if the recycle restored the platform's
  //    scaffold files, the vault is not really "serving" no matter what :3000
  //    answers — recover before any other check runs.
  const clobber = vaultClobbered();
  if (clobber.clobbered) {
    clobberStreak += 1;
    const cooledDown = Date.now() - lastRecoveryAt > RECOVERY_RETRY_AFTER_MS;
    if (cooledDown) recoveryAttempts = 0;
    if (
      clobberStreak >= CLOBBER_CONFIRMATIONS &&
      recoveryAttempts < MAX_RECOVERY_ATTEMPTS
    ) {
      clobberStreak = 0;
      recoverFromRecycle(clobber.why);
      return; // this pass is spent; the next one re-evaluates from scratch
    }
    log(
      `vault clobbered (${clobber.why.join(", ")}) — confirmation ` +
        `${clobberStreak}/${CLOBBER_CONFIRMATIONS}, recovery attempts ${recoveryAttempts}/${MAX_RECOVERY_ATTEMPTS}`
    );
    return;
  }
  if (recoveryAttempts > 0 || clobberStreak > 0) {
    log("vault clean after recovery — counters reset");
  }
  recoveryAttempts = 0;
  clobberStreak = 0;

  // 1) dev server must be supervised AND serving
  const supervised = sh("pgrep -f 'run-daemon.py devserver'") !== "";
  if (!supervised) {
    reviveDevserver("unsupervised");
  } else {
    const port = sh(
      "curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://localhost:3000/"
    );
    if (port === "" || port === "000" || port.startsWith("5")) {
      portFailures += 1;
      if (portFailures >= PORT_FAILURES_BEFORE_REVIVE) {
        portFailures = 0;
        reviveDevserver(`serving failures x${PORT_FAILURES_BEFORE_REVIVE} (port=${port})`);
      } else {
        log(`port3000 degraded (port=${port}) — pass ${portFailures}/${PORT_FAILURES_BEFORE_REVIVE}`);
      }
    } else {
      portFailures = 0;
    }
  }

  // 2) worker revival is idempotent (run-daemon refuses double-starts)
  sh("bash scraper/boot-hook.sh >/dev/null 2>&1 || true");

  // 3) stale PAUSE_NARR self-heal: grid phase 2 complete => the flag must go
  if (
    exists("scraper/audit/grid/grid-phase2.done") &&
    exists("scraper/data/PAUSE_NARR")
  ) {
    log("stale PAUSE_NARR (grid phase 2 complete) — removing flag");
    sh("rm -f scraper/data/PAUSE_NARR");
  }

  const status = ["auditchain", "narrgen", "imgupgrade", "castaudit"]
    .map((n) => `${n}=${sh(`pgrep -f 'run-daemon.py ${n}'`) !== "" ? "up" : "DOWN"}`)
    .join(" ");
  const port = sh(
    "curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://localhost:3000/"
  );
  log(`pass ok: port3000=${port} ${status}`);
}

function sleepSync(ms: number): void {
  execSync(`sleep ${ms / 1000}`);
}

log(
  `watchdog-service armed (first pass in ${FIRST_PASS_MS / 1000}s, then every ${INTERVAL_MS / 1000}s; ` +
    `recycle-recovery enabled)`
);
setTimeout(() => {
  pass();
  setInterval(pass, INTERVAL_MS);
}, FIRST_PASS_MS);
