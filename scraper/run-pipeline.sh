#!/bin/bash
# scraper/run-pipeline.sh — self-healing Browserless data pipeline runner.
#
# Phase 1: fandom gap portraits (--gap-only) — the 148 missing portraits
# Phase 2: TVTropes tropes scrape (resumable, incl. user-specified pages)
#          → POST sync so tropes land in the DB the moment they're done
# Phase 3: fandom gallery extras (multi-image per character)
#          → final sync
#
# Every phase retries on crash; the scrapers themselves are resumable
# (progress JSON + raw-HTML cache). Logs: scraper/logs/pipeline.log
cd /home/z/my-project || exit 1
LOG=scraper/logs/pipeline.log
log() { echo "[pipeline $(date +%H:%M:%S)] $*" >> "$LOG"; }

ensure_server() {
  for t in 1 2 3; do
    curl -s --max-time 5 http://localhost:3000/api/stats >/dev/null 2>&1 && return 0
    setsid nohup bun run dev >> dev.log 2>&1 < /dev/null & disown
    sleep 18
  done
}

last_line_has() { tail -1 "$1" 2>/dev/null | grep -q "$2"; }

wait_for_other_tropes() {
  # cron-agent ticks also advance tropes with short bounded runs —
  # don't write the shared state file concurrently
  for t in $(seq 1 10); do
    pgrep -f "scraper/tropes.ts" >/dev/null 2>&1 || return 0
    sleep 30
  done
}

log "runner started (pid $$)"

# ---- Phase 1: gap portraits ----
for i in 1 2 3 4 5; do
  log "phase1 fandom --gap-only attempt $i"
  bun scraper/fandom-images.ts --gap-only >> scraper/logs/fandom-gap.log 2>&1
  log "phase1 exit=$?"
  if last_line_has scraper/logs/fandom-gap.log "DONE"; then log "phase1 complete"; break; fi
  sleep 90
done

# ---- Phase 2: tropes ----
for i in 1 2 3 4 5 6 7 8; do
  if grep -q "\[tropes\] DONE" scraper/data/tropes-run.log 2>/dev/null; then
    log "tropes already DONE"
    break
  fi
  wait_for_other_tropes
  log "phase2 tropes attempt $i"
  bun scraper/tropes.ts >> scraper/data/tropes-run.log 2>&1
  log "phase2 exit=$?"
  if grep -q "\[tropes\] DONE" scraper/data/tropes-run.log 2>/dev/null; then
    log "tropes DONE — syncing to DB"
    ensure_server
    curl -s -X POST http://localhost:3000/api/admin/pipeline \
      -H 'Content-Type: application/json' -d '{"job":"sync"}' >> "$LOG" 2>&1
    log "post-tropes sync done"
    break
  fi
  sleep 120
done

# ---- Phase 3: galleries ----
for i in 1 2 3 4 5; do
  log "phase3 fandom galleries attempt $i"
  bun scraper/fandom-images.ts >> scraper/logs/fandom-gallery.log 2>&1
  log "phase3 exit=$?"
  if last_line_has scraper/logs/fandom-gallery.log "DONE"; then log "phase3 complete"; break; fi
  sleep 90
done

# ---- Final sync ----
log "final sync"
ensure_server
curl -s -X POST http://localhost:3000/api/admin/pipeline \
  -H 'Content-Type: application/json' -d '{"job":"sync"}' >> "$LOG" 2>&1
log "runner complete"
