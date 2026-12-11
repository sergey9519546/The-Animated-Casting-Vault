# Restoring the full vault from this repo

This repository contains the complete application code plus every data file
needed to reconstruct the working site. Because the push transport moves
files in size-limited batches, the larger data payloads are stored as
gzip+base64 shards under `data-shards/` (and portraits under
`avatar-shards/`), each with a SHA-256 manifest.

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
| Portraits (1,573 of 1,595) | `avatar-shards/*.jpg.b64` (see `avatar-shards/manifest.json`) |
| Episodes + cast sheets | `data-shards/` (`episodes-final.json`, `cast-imdb.json`, ...) |

## Honest limits (not in this repo)

- 22 portrait files larger than 400 KB (31 MB — oversized originals such as
  `music-meister.jpg` at 5.7 MB) live only in the sandbox bundle; see
  `avatar-shards/manifest.json` → `bundleOnly`.
- The raw IMDb reference dumps (`scraper/data/imdb/title.episode.tsv.gz`,
  `title.ratings.tsv.gz`, 64 MB) are research inputs already distilled into
  `episodes-final.json`; they stay in the sandbox bundle.
- `db/custom.db` itself is derived: it rebuilds from the JSONs via the boot
  hook. The sandbox holds scheduled integrity-checked backups
  (`scripts/db-backup.py`).
- `*.bak-*` snapshot files and `db/backups/` snapshots are historical
  redundancy, not needed for a restore.

## Verifying integrity

`python3 tools/reassemble-data.py` verifies every file's SHA-256 against the
manifests and exits non-zero on any mismatch. For a single file:

```bash
sha256sum scraper/data/backstories.json   # compare with data-shards/manifest.json
```
