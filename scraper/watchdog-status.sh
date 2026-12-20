#!/usr/bin/env bash
# Watchdog status: read-only liveness + progress overview for the
# character-library pipeline daemons. Safe to run any time.
cd "$(dirname "$0")/.." || exit 1

alive() {  # exit 0 = lock held by a live supervisor
  python3 - "$1" <<'PY'
import fcntl, sys
try: f = open(f"scraper/logs/{sys.argv[1]}.daemon.lock", "a+")
except FileNotFoundError: sys.exit(1)
try: fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError: sys.exit(0)  # held by live supervisor
sys.exit(1)
PY
}

for d in devserver imgupgrade auditchain narrgen castaudit gatekeeper; do
  if alive "$d"; then echo "$d: ALIVE"; else echo "$d: not-held"; fi
done

echo "--- port 3000 ---"
curl -s -o /dev/null -w "GET / => %{http_code}\n" --max-time 15 http://localhost:3000/

echo "--- stats ---"
curl -s --max-time 15 http://localhost:3000/api/stats \
  | python3 -c "import json,sys; d=json.load(sys.stdin); print('characters:',d.get('characters'),'extras:',d.get('extras'),'withBibles:',d.get('withBibles'),'withImages:',d.get('withImages'))" 2>/dev/null \
  || echo "stats: unavailable"

echo "--- grid phase 2 ---"
if [ -f scraper/audit/grid/grid-phase2.done ]; then echo "p2done: YES"; else echo "p2done: NO"; fi
python3 - <<'PY'
import json, os
try:
    flags = len(json.load(open('scraper/audit/grid/grid-flags.json')))
except Exception: flags = '?'
try:
    fixes = len(json.load(open('scraper/audit/grid/grid-fixes.json')))
except Exception: fixes = 0
print(f"fixes: {fixes}/{flags} flags")
PY

echo "--- cast ---"
python3 - <<'PY'
import json
try:
    v = json.load(open('scraper/audit/cast/cast-verdicts.json'))
    print('cast verdicts:', len(v))
except Exception:
    print('cast verdicts: n/a')
PY

echo "--- PAUSE_NARR ---"
if [ -f scraper/data/PAUSE_NARR ]; then echo "PAUSE_NARR: EXISTS (narrgen paused)"; else echo "PAUSE_NARR: absent"; fi

echo "--- last grid-judge line ---"
grep -v '^$' scraper/logs/auditchain.daemon.log 2>/dev/null | tail -1
