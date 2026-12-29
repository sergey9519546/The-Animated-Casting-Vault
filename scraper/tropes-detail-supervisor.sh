#!/bin/bash
# tropes-detail-supervisor.sh — keeps the trope scraper alive across
# external SIGKILLs (sandbox reaper). Resumable: progress file + raw cache
# make restarts cheap. Exits when a DONE marker file appears.
cd /home/z/my-project || exit 1
mkdir -p scraper/logs
while true; do
  if [ -f scraper/data/TROPES_DETAIL_DONE ]; then
    echo "$(date '+%H:%M:%S') done marker present — supervisor exiting"
    break
  fi
  if [ -f scraper/data/PAUSE_TROPES_DETAIL ]; then
    sleep 60
    continue
  fi
  if pgrep -f "tropes-detail.py" > /dev/null 2>&1; then
    sleep 30
    continue
  fi
  echo "$(date '+%H:%M:%S') (re)starting tropes-detail.py"
  python3 scraper/tropes-detail.py >> scraper/logs/tropes-detail.log 2>&1
  sleep 8
done
