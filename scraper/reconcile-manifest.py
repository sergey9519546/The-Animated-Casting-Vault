#!/usr/bin/env python3
"""
reconcile-manifest.py — post-run manifest surgery for the 2026-11-14
best-image pass (run by the watchdog AFTER an 'image worker complete').

Why: 21 duplicate portraits were removed (cross-character duplicates —
each group's loser lost its file; see scraper/data/dup-removed.json) and
robin-tim-drake's z-cdn URL died. Their manifest entries are still
truthy ('recovered-from-disk' / dead URL), so the worker's next queue
build would skip them. Deleting the entries puts them back in the queue.

Safe to run any time the worker is NOT mid-run (it rewrites the manifest
from memory). Idempotent; writes a marker so the watchdog runs it once.
"""
import json, os, glob

ROOT = '/home/z/my-project'
MANIFEST = os.path.join(ROOT, 'scraper/data/images.json')
DUP_REMOVED = os.path.join(ROOT, 'scraper/data/dup-removed.json')
SKIP = os.path.join(ROOT, 'scraper/data/skip-images.json')
MARKER = os.path.join(ROOT, 'scraper/data/dup-reconciled.marker')

if os.path.exists(MARKER):
    print('already reconciled (marker present) — nothing to do')
    raise SystemExit(0)

requeue = []
if os.path.exists(DUP_REMOVED):
    requeue = json.load(open(DUP_REMOVED))
requeue.append('robin-tim-drake')  # z-cdn URL 404s; lost shared dup file

# never re-queue skip-listed (hopeless) entries
skip = set()
if os.path.exists(SKIP):
    try:
        skip = set(json.load(open(SKIP)))
    except Exception:
        pass

manifest = json.load(open(MANIFEST))
disk = set(os.path.basename(p)[:-4] for p in glob.glob(os.path.join(ROOT, 'public/characters/*.jpg')))

removed = kept_disk = skipped = 0
for slug in requeue:
    if slug in skip:
        skipped += 1
        continue
    if slug in disk:
        kept_disk += 1  # worker already found a new image for it
        continue
    if slug in manifest:
        del manifest[slug]
        removed += 1

with open(MANIFEST + '.tmp', 'w') as f:
    json.dump(manifest, f)
os.replace(MANIFEST + '.tmp', MANIFEST)
open(MARKER, 'w').write('reconciled\n')

print(f'reconcile: {removed} manifest entries removed (re-queued), '
      f'{kept_disk} already have new files, {skipped} skip-listed — marker written')
