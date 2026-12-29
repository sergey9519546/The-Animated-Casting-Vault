#!/bin/bash
# Portrait audit chain daemon (image audit v5).
# Waits for the 18+ sheet results from audit-run.ts, starts the verify pass,
# applies verdicts, re-syncs the DB, un-pauses the image worker and kicks it
# off. Idempotent; logs to scraper/audit/chain.log; exits when done.
cd /home/z/my-project
LOG=scraper/audit/chain.log
log() { echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] $1" >> "$LOG"; }

NEEDED=$(python3 -c "import json; print(len(json.load(open('scraper/audit/index.json'))['sheets']))" 2>/dev/null || echo 18)

while true; do
  n=$(ls scraper/audit/result-*.json 2>/dev/null | wc -l)
  if [ "$n" -lt "$NEEDED" ]; then sleep 30; continue; fi
  log "all $NEEDED sheets done"

  if ! grep -q 'BATCH VERIFY COMPLETE' scraper/audit/audit-verify.log 2>/dev/null; then
    if ! pgrep -f audit-verify2.ts >/dev/null; then
      log "starting audit-verify.ts"
      (setsid nohup bun scraper/audit-verify2.ts >> scraper/audit/verify-stdout.log 2>&1 < /dev/null &)
    fi
    sleep 60
    continue
  fi
  log "verify complete"

  if [ ! -f scraper/audit/apply-report.json ]; then
    python3 scraper/audit-apply.py >> "$LOG" 2>&1
    TOK=$(grep ADMIN_TOKEN .env | cut -d= -f2)
    curl -s -X POST -H "x-admin-token: $TOK" -H 'Content-Type: application/json' \
      -d '{"job":"sync"}' http://localhost:3000/api/admin/pipeline >> "$LOG" 2>&1
    rm -f scraper/data/PAUSE_IMAGES
    curl -s -X POST -H "x-admin-token: $TOK" -H 'Content-Type: application/json' \
      -d '{"job":"images"}' http://localhost:3000/api/admin/pipeline >> "$LOG" 2>&1
    log "applied + synced + unpaused + worker kicked"
  fi
  log "CHAIN COMPLETE"
  break
done
