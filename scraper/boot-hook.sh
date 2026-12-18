#!/usr/bin/env bash
# Boot hook — recovery shell edition.
# In the stranded session this script seeded db/custom.db from the
# reassembled scraper/data payloads before `next dev`. Those payloads have
# not been reassembled in this workspace yet, so this edition only reports
# the payload state and exits 0 so the dev server always boots.
if compgen -G "scraper/data/*.json" > /dev/null; then
  echo "[boot-hook] payloads present under scraper/data — run python3 tools/reassemble-data.py to materialize them"
else
  echo "[boot-hook] no data payloads yet — booting in empty-DB recovery mode"
fi
exit 0
