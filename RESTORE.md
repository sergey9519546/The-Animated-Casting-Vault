# Restoring the full vault from this repo

This repository contains the complete application code plus every data file
needed to reconstruct the working site. Because the push transport moves
files in size-limited batches, the larger data payloads are stored as
gzip+base64 shards under `data-shards/` (source JSONs), `avatar-shards/`
(portraits) and `gallery-shards/` (per-show gallery art), each with a
SHA-256 manifest.

## Quick start

```bash
bun install
python3 tools/reassemble-data.py        # rebuilds scraper/data/*, public/characters/*
bun run dev                            # boots on :3000; the boot hook seeds db/custom.db
```

The boot hook rebuilds `db/custom.db` from `scraper/data/backstories.json`
and the sibling pipeline artifacts — including the story-bible narratives
and fan ledgers (gap-filled from `scraper/data/narratives-export.json` and
`fan-export.json`, which mirror the DB-only columns).

## What is where

| Layer | Location in repo |
| --- | --- |
| App code, API routes, UI | `src/`, `prisma/`, config files |
| Research pipeline code | `scraper/*.py`, `*.ts`, `*.sh`, `scripts/` |
| Character source data (small) | `scraper/data/*.json` pushed as-is |
| Character source data (large) | `data-shards/*.b64` (see `data-shards/manifest.json`) |
| Story-bible research work | `data-shards/narr2-work.tar.gz.*.b64` (archive) |
| Portraits — all 1,614 | `avatar-shards/*.jpg.b64` (see `avatar-shards/manifest.json`) |
| Gallery art (referenced set) | `gallery-shards/*.jpg.b64` (see `gallery-shards/manifest.json`) |
| Episodes + cast sheets | `data-shards/` (`episodes-final.json`, `cast-imdb.json`, ...) |
| SQLite DB snapshot | `data-shards/custom.db.*.b64` (consistent backup, gzip+base64) |
| Trope Atlas corpus (trope categories + research records) | sandbox-only: `upload/atlas_payload.json`, restored by `python3 scraper/atlas-import.py` |

## Honest limits (not in this repo)

- 22 portrait originals (1–6 MB studio scans, ~31 MB) were pushed as
  optimized ~350 KB re-encodes (max 800px, JPEG q82) so every character
  keeps a portrait; the untouched originals stay in the sandbox bundle
  (see `avatar-shards/manifest.json` → entries with an `note`).
- ~3,100 unreferenced gallery files on disk are orphans of the retired
  wiki-images crawl (unvetted art the vault purged); they are not part of a
  restore. Only the 376 files `gallery.json` actually references are
  sharded.
- The raw IMDb reference dumps (`scraper/data/imdb/title.episode.tsv.gz`,
  `title.ratings.tsv.gz`, 64 MB) are research inputs already distilled into
  `episodes-final.json`; they stay in the sandbox bundle.
- `db/custom.db` is both derived and shipped: `data-shards/custom.db.*.b64`
  is a consistent sqlite3-backup snapshot (taken by `scripts/build-shards.py`,
  never from the live file), and the boot hook can also rebuild it from the
  JSONs. The sandbox holds scheduled integrity-checked backups
  (`scripts/db-backup.py`).
- `*.bak-*` snapshot files and `db/backups/` snapshots are historical
  redundancy, not needed for a restore.
- The Trope Atlas corpus (`upload/atlas_payload.json` + `Trope_Atlas.html`,
  ~32 MB) lives only in the sandbox bundle — `/upload/` is gitignored, so a
  fresh clone cannot restore it from this repo. A shard-restore picks the
  atlas columns up from the DB snapshot; a JSON-only rebuild must re-run
  `python3 scraper/atlas-import.py` against the payload (idempotent,
  curation-safe) to light the codex's category lens and the per-entry
  Atlas research panels.

## Verifying integrity

`python3 tools/reassemble-data.py` verifies every file's SHA-256 against the
manifests and exits non-zero on any mismatch. For a single file:

```bash
sha256sum scraper/data/backstories.json   # compare with data-shards/manifest.json
```

## Re-sharding after changes

`scripts/build-shards.py` rebuilds the shard staging and manifests
idempotently — only changed source files get new parts. Re-run it after
data changes, then push the new/changed `.b64` parts.
