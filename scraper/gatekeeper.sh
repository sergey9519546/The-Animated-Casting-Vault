#!/bin/bash
# gatekeeper.sh — lifts the PAUSE_NARR quota arbitration flag only when the
# whole image-audit chain is complete, then exits (run-daemon sees exit 0).
#
# Why (2026-12-03): grid-judge used to remove PAUSE_NARR itself the moment its
# own phase 2 finished — bible generation then started racing cast-audit and
# portrait-retry for the remains of the wet window, splitting the quota three
# ways and finishing nothing. The gate is chain-wide instead:
#   1. grid    : scraper/audit/grid/grid-phase2.done sentinel exists
#   2. cast    : cast-verdicts.json covers every cast-list entry
#   3. portrait: every main-upgrades-retry.json entry is terminal
#                ('done' or 'failed' — 'failed' is terminal too: a portrait
#                the image search cannot find will never become findable)
# NOTE the flag lives at scraper/data/PAUSE_NARR (not scraper/PAUSE_NARR —
# that wrong path once made a watchdog pass believe the pause was already
# lifted). Exits 0 once the gate opens (or if the flag is already absent).
cd "$(dirname "$0")/.." || exit 1
LOG=scraper/logs/gatekeeper.log
PAUSE=scraper/data/PAUSE_NARR
say() { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $*" >> "$LOG"; }

while true; do
  if [ ! -f "$PAUSE" ]; then
    say "PAUSE_NARR already absent — gate open, exiting"
    exit 0
  fi
  grid=1; cast=1; port=1
  [ -f scraper/audit/grid/grid-phase2.done ] || grid=0
  # cast-done mirrors cast-audit's own completion test exactly: every cast
  # member that still has a jpg on disk and is not grid-terminal must hold a
  # verdict. (A raw verdict-count >= list-length comparison can never succeed:
  # no-photo and grid-terminal members never receive verdicts.)
  python3 - <<'PYEOF' || cast=0
import json, sys, os
def load(p, fb):
    try:
        return json.load(open(p))
    except Exception:
        return fb
cast = load('scraper/audit/cast/cast-list.json', [])
verdicts = load('scraper/audit/cast/cast-verdicts.json', {})
fixes = load('scraper/audit/grid/grid-fixes.json', [])
terminal = {f.get('slug') for f in fixes if f.get('verdict') in ('match', 'mismatch')}
rem = [c for c in cast
       if c.get('slug')
       and os.path.exists(f"public/characters/{c['slug']}.jpg")
       and c['slug'] not in verdicts
       and c['slug'] not in terminal]
sys.exit(1 if rem else 0)
PYEOF
  python3 - <<'PYEOF' || port=0
import json, sys
try:
    cp = json.load(open('scraper/audit/main-upgrades-retry.json'))
    sys.exit(0 if all(e.get('status') in ('done', 'failed') for e in cp.values()) else 1)
except Exception:
    sys.exit(1)
PYEOF
  if [ "$grid" = 1 ] && [ "$cast" = 1 ] && [ "$port" = 1 ]; then
    if rm -f "$PAUSE"; then
      say "GATE OPEN: grid+cast+portrait all complete — PAUSE_NARR removed, narrgen unpaused"
    else
      say "gate conditions met but rm failed — retrying"
    fi
    exit 0
  fi
  say "holding: grid=$grid cast=$cast portrait=$port"
  sleep 120
done
