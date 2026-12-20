#!/bin/bash
# boot-hook.sh — pipeline self-healing, invoked at the start of `bun run dev`.
#
# Why: the sandbox container recycle (1) kills all worker daemons while the
# z-ai quota window is dry, so refill windows get missed, and (2) restores a
# stale .next Turbopack cache that serves module-not-found 500s. The container
# entrypoint (/start.sh, root-owned) always relaunches `sudo -u z bun run dev`
# on boot — prefixing the dev script with this hook turns every boot into a
# full pipeline revival. All steps are idempotent and never block next dev.
#
# Idempotency:
# - run-daemon.py refuses double-starts and treats stale (dead-pid) locks as
#   absent, so re-invoking on every boot/manual restart is always safe.
# - .next is purged ONLY when nothing is listening on :3000 AND no next dev
#   process is mid-boot (a live dev server owns those files; removing them
#   under it would crash it. 2026-12-03: a cold boot on a purged .next listens
#   only after >60s of Turbopack compile — a watchdog-pass purge in that
#   listener-less window used to corrupt the booting server).

ROOT=/home/z/my-project
LOG="$ROOT/scraper/logs/boothook.log"
stamp() { date -u '+%Y-%m-%dT%H:%M:%SZ'; }
log() { echo "$(stamp) $*" >> "$LOG"; }

log "boot-hook invoked (cwd=$(pwd))"

# 1) Purge stale Turbopack cache only when no dev server is listening or booting.
if ss -tln 2>/dev/null | grep -q ':3000 '; then
  log "port 3000 has a listener — skipping .next purge"
elif pgrep -f 'next dev -p 3000' >/dev/null 2>&1; then
  log "next dev booting (no listener yet) — skipping .next purge"
else
  if [ -d "$ROOT/.next" ]; then
    rm -rf "$ROOT/.next" && log "purged stale .next (no listener on :3000)" \
      || log "WARNING: .next purge failed"
  else
    log "no .next present — nothing to purge"
  fi
fi

# 2) Regenerate Prisma client — the container archive can restore a client
#    generated from an older schema; sync's createMany then dies with
#    "Unknown argument fanScore" and every autosync fails silently until the
#    client is rebuilt. Idempotent and offline-safe (~100ms).
cd "$ROOT" || { log "cannot cd $ROOT"; exit 0; }
if bunx prisma generate >> "$LOG" 2>&1; then
  log "prisma client regenerated"
else
  log "WARNING: prisma generate failed (continuing)"
fi

# 3) Revive worker daemons (idempotent; refused if already running).
# imgupgrade chain: main pass (21/21 resolved as of 2026-11-26 -> instant
# exit 0) then portrait-retry.ts second chance (checkpoint
# main-upgrades-retry.json). In a dry window portrait-retry exits 1 and the
# daemon restarts it in 15s until the window is wet; exit 0 stops the
# supervisor and future revivals no-op.
# 2026-11-28: portrait-retry.ts was lost to a container-recycle restore
# (untracked file). If it is present, run the full chain; otherwise run the
# main pass alone (instant exit 0, supervisor stops cleanly).
if [ -f "$ROOT/scraper/portrait-retry.ts" ]; then
  python3 scraper/run-daemon.py imgupgrade \
    sh -c 'bun run scraper/main-image-upgrade.ts && bun run scraper/portrait-retry.ts' >> "$LOG" 2>&1 \
    || log "imgupgrade daemon start returned non-zero"
else
  python3 scraper/run-daemon.py imgupgrade \
    bun run scraper/main-image-upgrade.ts >> "$LOG" 2>&1 \
    || log "imgupgrade daemon start returned non-zero"
fi
log "imgupgrade: $(tail -n 1 scraper/logs/imgupgrade.daemon.log 2>/dev/null)"

# 3b) CHARDATA-1 personality-fill — revived at EVERY container boot (2026-12-12).
#    The fill LLM-generates missing personality/proDescription (~184 chars left),
#    writing both db/custom.db and backstories.json (boot-sync source of truth)
#    per item. Before this hook the fill was only (re)started by steward
#    relaunches, so every container recycle + one SQLITE_BUSY crash (fixed with
#    busy_timeout in the script) idled whole quota windows. Daemon semantics:
#    flock-arbitrated (no double-start), restart-on-nonzero, exit-0 stops the
#    supervisor (queue empty => done; next boot revival no-ops in seconds).
if [ -f "$ROOT/scripts/personality-fill.mjs" ]; then
  python3 scraper/run-daemon.py chardatafill \
    bun scripts/personality-fill.mjs >> "$LOG" 2>&1 \
    || log "chardatafill daemon start returned non-zero"
  log "chardatafill: $(tail -n 1 scraper/logs/chardatafill.daemon.log 2>/dev/null)"
fi
# 2026-11-24: gallery-judge removed from the chain. Its audit domain (Tier-B
# wiki-art from wiki-images.json) was purged from the product on Nov 21:
# all 463 local files appear in 0 DB gallery srcs and 0 main portraits, so
# auditing them would burn ~463 VLM calls on invisible images while competing
# with cast-audit for the same quota pool. To re-arm: append
# '&& bun run scraper/gallery-judge.ts' below.
#
# 2026-12-09: auditchain + narrgen + castaudit + gatekeeper RETIRED.
# All four chains reached terminal state before the 2026-12-09 container
# recycle (grid audit complete 65/65; every vault character carries a full
# 26-field bible via backstories.json; cast-audit verdicts superseded by the
# empty casting desk on the rebuilt DB; PAUSE_NARR absent so the gate is
# moot). The recycle then deleted their UNTRACKED completion evidence
# (narr2-work chunks, audit checkpoints), so their "exit 0 when done"
# self-stop promises broke: auditchain re-judged on a dry quota window
# (429 burn), narrgen crash-looped every 15s, gatekeeper held forever on
# evidence that no longer exists. Retirement is the honest terminal state.
# To re-arm a chain, restore its checkpoint evidence first, not just this
# hook line.
# python3 scraper/run-daemon.py auditchain \
#   sh -c 'bun run scraper/grid-judge.ts' \
#   >> "$LOG" 2>&1 || log "auditchain daemon start returned non-zero"
# log "auditchain: $(tail -n 1 scraper/logs/auditchain.daemon.log 2>/dev/null)"

# 4) narrative-bible generator — RETIRED 2026-12-09 (see the auditchain
#    note above): every vault character carries a full 26-field bible in
#    backstories.json (the boot-sync source of truth), and the recycle
#    deleted narr2-work/, so narr-gen.ts can only crash-loop.
# python3 scraper/run-daemon.py narrgen \
#   bun run scraper/narr-gen.ts >> "$LOG" 2>&1 \
#   || log "narrgen daemon start returned non-zero"
# log "narrgen: $(tail -n 1 scraper/data/narr2-work/gen.log 2>/dev/null)"

# 5) cast-audit — RETIRED 2026-12-09 (see the auditchain note above): its
#    verdict store was untracked and lost to the recycle, and the desk is
#    empty on the rebuilt DB (nothing in scope → exit 0 → pointless revival).
# if [ -f "$ROOT/scraper/cast-audit.ts" ]; then
#   python3 scraper/run-daemon.py castaudit \
#     bun run scraper/cast-audit.ts >> "$LOG" 2>&1 \
#     || log "castaudit daemon start returned non-zero"
#   log "castaudit: $(tail -n 1 scraper/audit/cast/judge.log 2>/dev/null)"
# fi

# 6) gatekeeper — RETIRED 2026-12-09 (see the auditchain note above):
#    PAUSE_NARR is absent, so the gate it existed to lift is already open;
#    holding forever on recycled-away evidence only burns a daemon slot.
# if [ -f "$ROOT/scraper/gatekeeper.sh" ]; then
#   python3 scraper/run-daemon.py gatekeeper \
#     bash scraper/gatekeeper.sh >> "$LOG" 2>&1 \
#     || log "gatekeeper daemon start returned non-zero"
#   log "gatekeeper: $(tail -n 1 scraper/logs/gatekeeper.log 2>/dev/null)"
# fi

# 7) Delayed post-boot health probe. Twice now (2026-12-04/05 recycles) the
# app answered 200 on / but /api/stats 503'd for hours until a watchdog run
# noticed — the Prisma client next dev loaded during boot went stale while
# the container archive was still settling, so the pre-boot regen in step 2
# didn't stick. This background probe waits out the settle window, then
# re-checks: on failure it repeats the manual fix that always works
# (prisma generate + a clean devserver restart under run-daemon). One-shot
# per boot, guarded by a flag file, never fights a healthy server.
(
  sleep 240
  if curl -sf --max-time 10 http://localhost:3000/api/stats >/dev/null 2>&1; then
    log "postboot-health: /api/stats healthy — no action"
  else
    log "postboot-health: /api/stats failing — applying prisma regen + devserver restart"
    bunx prisma generate >> "$LOG" 2>&1
    pkill -f 'next dev -p 3000' 2>/dev/null
    sleep 4
    pkill -9 -f 'next dev -p 3000' 2>/dev/null
    sleep 2
    python3 scraper/run-daemon.py devserver bun run dev >> "$LOG" 2>&1 \
      || log "postboot-health: devserver restart returned non-zero"
    log "postboot-health: fix applied"
  fi
) &
disown 2>/dev/null || true

log "boot-hook done"
exit 0
