#!/bin/bash
# grid-capture.sh — full-grid screenshot sweep of the character library.
#
# Replicates the original capture geometry (1600x2000 viewport, 1850px
# stride) but covers the COMPLETE current grid — all 1,889 cards including
# the 90 background extras (the 2026-11-21 capture predated the extras
# restoration and only covered 1,799 named cards).
#
# Steps: open / -> load every card via the infinite-scroll sentinel ->
# force-load all lazy images -> dump posmap.json (per-card label/src/x/y) ->
# sweep the page in 1850px strides, one viewport screenshot per stride ->
# convert PNGs to the jpgs the judge reads.
#
# No VLM quota is used by the capture itself — it can run in a dry window.
set -u
ROOT=/home/z/my-project
GDIR="$ROOT/scraper/audit/grid"
LOG="$ROOT/scraper/logs/grid-capture.log"
VW=1600; VH=2000; STRIDE=1850
TARGET=${1:-1889}

log() { echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') $*" >> "$LOG"; echo "$*"; }

command -v agent-browser >/dev/null 2>&1 || { log "FATAL agent-browser not installed"; exit 1; }

# fresh capture namespace: archive nothing here (backups handled outside),
# but make sure the jpg dir will be rebuilt from scratch later
log "=== grid capture start (target $TARGET cards) ==="

agent-browser set viewport $VW $VH >> "$LOG" 2>&1 || { log "FATAL viewport"; exit 1; }
agent-browser open http://localhost:3000/ >> "$LOG" 2>&1 || { log "FATAL open"; exit 1; }
sleep 4

# wait for the first page of cards
for i in $(seq 1 20); do
  n=$(agent-browser eval 'document.querySelectorAll("[aria-label^=\"Open \"]").length' 2>/dev/null | tr -dc '0-9')
  [ "${n:-0}" -gt 0 ] && break
  sleep 2
done
log "initial cards: ${n:-0}"

# load every card: scroll to bottom, let the sentinel fetch the next page
stable=0; last=0
for round in $(seq 1 60); do
  agent-browser eval 'window.scrollTo(0, document.body.scrollHeight)' >/dev/null 2>&1
  sleep 2
  n=$(agent-browser eval 'document.querySelectorAll("[aria-label^=\"Open \"]").length' 2>/dev/null | tr -dc '0-9')
  n=${n:-0}
  endtext=$(agent-browser eval 'document.body.innerText.includes("reached the end of the vault")' 2>/dev/null | tail -c 2)
  log "round $round: cards=$n end=$endtext"
  if [ "$n" -ge "$TARGET" ] || [ "$endtext" = "ue" ]; then break; fi
  if [ "$n" = "$last" ]; then stable=$((stable+1)); else stable=0; fi
  last=$n
  [ $stable -ge 6 ] && { log "WARNING: count stuck at $n"; break; }
done

# force-load every lazy image, then wait for decode/monogram-swap settle
agent-browser eval 'document.querySelectorAll("img[loading=\"lazy\"]").forEach(i => i.loading = "eager"); "eagered"' >/dev/null 2>&1
for i in $(seq 1 45); do
  pend=$(agent-browser eval '[...document.images].filter(i => !i.complete).length' 2>/dev/null | tr -dc '0-9')
  pend=${pend:-0}
  [ "$pend" = "0" ] && break
  sleep 2
done
sleep 2
log "images settled (pending=$pend) — cards=$(agent-browser eval 'document.querySelectorAll("[aria-label^=\"Open \"]").length' 2>/dev/null | tr -dc '0-9')"

# dump the posmap (absolute coords work at any scroll offset)
agent-browser eval "$(cat "$ROOT/scraper/grid-posmap.js")" > "$GDIR/posmap.json" 2>>"$LOG"
node -e '
const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
if (!p || !Array.isArray(p.cards) || !p.cards.length) { console.error("BAD POSMAP"); process.exit(1); }
console.log("posmap ok: n=" + p.n + " cards=" + p.cards.length + " maxY=" + Math.max(...p.cards.map(c => c.y)));
' "$GDIR/posmap.json" >> "$LOG" 2>&1 || { log "FATAL posmap validation"; exit 1; }

# sweeps from the posmap geometry
SWEEPS=$(node -e '
const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
const maxY = Math.max(...p.cards.map(c => c.y));
console.log(Math.floor(maxY / 1850) + 1);
' "$GDIR/posmap.json")
log "sweeping $SWEEPS shots (stride $STRIDE)"

# the sweep: scroll to stride top, settle, screenshot the viewport
for ((i = 0; i < SWEEPS; i++)); do
  off=$((i * STRIDE))
  agent-browser eval "window.scrollTo(0, $off)" >/dev/null 2>&1
  sleep 0.5
  shot=$(printf 'g-%03d.png' "$i")
  agent-browser screenshot "$GDIR/$shot" >> "$LOG" 2>&1 || log "ERROR screenshot $shot"
  if (( i % 8 == 0 )); then log "  sweep $i/$((SWEEPS-1)) done"; fi
done
log "sweep complete: $SWEEPS shots"

# convert to the jpgs the judge consumes
cd "$ROOT" && bun run scraper/grid-png2jpg.ts >> "$LOG" 2>&1 || { log "FATAL png2jpg"; exit 1; }
log "=== grid capture DONE: $(ls "$GDIR" | grep -c '^g-[0-9]*\.png$') pngs, $(ls "$GDIR/jpg" | grep -c '^g-[0-9]*\.jpg$') jpgs ==="
