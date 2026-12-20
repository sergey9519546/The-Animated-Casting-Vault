#!/bin/bash
# watchdog-revive.sh — idempotent full revival after a container recycle.
# Infra only: revives daemons with their exact original commands, never
# touches app code. Safe to run repeatedly (run-daemon refuses double-starts).
# NOTE: kept in tracked scraper/ (not gitignored scraper/logs/) so container
# restores cannot delete it; commit any edits.
cd /home/z/my-project || exit 1
log() { echo "$(date -u '+%H:%M:%S') $*"; }

# --- devserver: must end up supervised by run-daemon and answering 200 ---
supervised=0
pgrep -f "run-daemon.py devserver" >/dev/null 2>&1 && supervised=1
port=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://localhost:3000/ 2>/dev/null)

if [ "$supervised" = "0" ]; then
  # kill any unsupervised dev holding the port (container-entrypoint launch),
  # then hand the port to the supervised daemon
  if [ "$port" = "200" ] || [ "$port" = "000" ]; then
    pkill -f "next dev -p 3000" 2>/dev/null
    pkill -f "next-server" 2>/dev/null
    pkill -f "bun run dev" 2>/dev/null
    sleep 2
    # wait for the port to actually free (avoid EADDRINUSE churn)
    for i in 1 2 3 4 5 6; do
      ss -tln 2>/dev/null | grep -q ':3000 ' || break
      sleep 2
    done
  fi
  python3 scraper/run-daemon.py devserver bun run dev
  log "devserver daemon started (was unsupervised/dead)"
  # wait for 200
  for i in $(seq 1 20); do
    c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://localhost:3000/ 2>/dev/null)
    [ "$c" = "200" ] && break
    sleep 6
  done
  log "port3000=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://localhost:3000/ 2>/dev/null)"
else
  log "devserver supervised (port=$port)"
fi

# --- worker daemons: boot-hook revival is idempotent (refuses if alive) ---
bash scraper/boot-hook.sh >/dev/null 2>&1
for n in auditchain narrgen; do
  pgrep -f "run-daemon.py $n" >/dev/null 2>&1 && log "$n: alive" || log "$n: STILL DEAD"
done
