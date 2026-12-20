#!/bin/bash
# smoke-grid.sh — local-only E2E rehearsal of the character grid.
# No z-ai quota used. Verifies after the phase-2 removals:
#   1. stats bar text (1,889 / 90)
#   2. full grid loads (all cards via sentinel scroll)
#   3. zero broken images (naturalWidth 0) among rendered <img>
#   4. sampled FIXED cards (portraits removed) render monogram, not broken img
#   5. mobile viewport: cards render, no horizontal overflow
set -u
ROOT=/home/z/my-project
LOG="$ROOT/scraper/logs/smoke-grid.log"
log() { echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') $*" >> "$LOG"; echo "$*"; }

log "=== smoke-grid start ==="

agent-browser set viewport 1280 800 >> "$LOG" 2>&1 || { log "FATAL viewport"; exit 1; }
agent-browser open http://localhost:3000/ >> "$LOG" 2>&1 || { log "FATAL open"; exit 1; }
sleep 4

for i in $(seq 1 20); do
  n=$(agent-browser eval 'document.querySelectorAll("[aria-label^=\"Open \"]").length' 2>/dev/null | tr -dc '0-9')
  [ "${n:-0}" -gt 0 ] && break
  sleep 2
done
log "initial cards: ${n:-0}"

stats=$(agent-browser eval 'document.body.innerText.match(/1,?889/)?.[0] || "MISSING-1889"' 2>/dev/null | tail -1)
log "stats bar contains: $stats"

stable=0; last=0
for round in $(seq 1 60); do
  agent-browser eval 'window.scrollTo(0, document.body.scrollHeight)' >/dev/null 2>&1
  sleep 2
  n=$(agent-browser eval 'document.querySelectorAll("[aria-label^=\"Open \"]").length' 2>/dev/null | tr -dc '0-9')
  n=${n:-0}
  endtext=$(agent-browser eval 'document.body.innerText.includes("reached the end of the vault")' 2>/dev/null | tail -c 2)
  if [ "$n" -ge 1889 ] || [ "$endtext" = "ue" ]; then log "round $round: cards=$n end=$endtext — grid fully loaded"; break; fi
  if [ "$n" = "$last" ]; then stable=$((stable+1)); else stable=0; fi
  last=$n
  [ $stable -ge 6 ] && { log "WARNING: count stuck at $n"; break; }
done
TOTAL=${n:-0}
log "total cards loaded: $TOTAL"

agent-browser eval 'document.querySelectorAll("img[loading=\"lazy\"]").forEach(i => i.loading = "eager"); "ok"' >/dev/null 2>&1
sleep 3

broken=$(agent-browser eval 'JSON.stringify([...document.querySelectorAll("div[aria-label^=\"Open \"] img")].filter(i => !i.complete || i.naturalWidth === 0).map(i => i.getAttribute("src")))' 2>/dev/null | tail -1)
log "broken imgs: $broken"

monogram_sample=$(agent-browser eval 'JSON.stringify(["janitor","julie","knux","knight","kairi","kobra-one","jaguar-shaman"].map(s => { const c = [...document.querySelectorAll("div[aria-label^=\"Open \"]")].find(el => (el.getAttribute("aria-label")||"").replace(/^Open /,"").toLowerCase().includes(s.split("-")[0])); if (!c) return s + ":NOT-FOUND"; const img = c.querySelector("img"); return s + (img ? ":HAS-IMG(" + (img.getAttribute("src")||"") + ")" : ":MONOGRAM"); }))' 2>/dev/null | tail -1)
log "fixed-card render: $monogram_sample"

imgcount=$(agent-browser eval 'document.querySelectorAll("div[aria-label^=\"Open \"] img").length' 2>/dev/null | tr -dc '0-9')
log "cards with <img>: ${imgcount:-0} / $TOTAL (rest = monogram)"

# mobile check
agent-browser set viewport 390 844 >> "$LOG" 2>&1
agent-browser open http://localhost:3000/ >> "$LOG" 2>&1
sleep 4
m=$(agent-browser eval 'document.querySelectorAll("[aria-label^=\"Open \"]").length' 2>/dev/null | tr -dc '0-9')
ovf=$(agent-browser eval 'JSON.stringify({ow: document.documentElement.scrollWidth > 395, ch: document.documentElement.clientHeight})' 2>/dev/null | tail -1)
log "mobile: cards=${m:-0} overflow=$ovf"

log "=== smoke-grid done ==="
