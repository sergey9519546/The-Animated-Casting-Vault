# The Animated Casting Vault — recovery playbook

Last re-verified: 2026-12-18 (UTC). Full retrospective: see the incident-audit document in the healthy session's `download/` folder.

## Current status

| Item | State |
| --- | --- |
| Data location | ONLY in the stuck session "DC Character Scraping & Index Creation" (chat `f372e713-c8ef-4c30-93c6-8057d8365ea2`) volume |
| DB backups | NOT in the healthy workspace — the whole filesystem, the PolarFS persistence volume (`/tmp/my-project`) and the OSS sync mount (`/home/sync`) were searched. Ten nightly snapshots live inside the stuck volume, all integrity ok, from `custom-20261209-063808.db` to the latest (Dec 17 20:23 LA) which carries the final dataset |
| GitHub `main` | app shell (batches + recovery-shell completion commits 8b7ab6e/5ab5c68), shard manifest (29 targets / 219 shards listed, contents never pushed), staged workflow copy, **installed ingest workflow** (commit `566c84f`, Dec 17 23:14 UTC, byte-identical to the staged copy), Dec 13 payload manifest (expired links) |
| Cron jobs | Steward **573950 ENABLED AGAIN** (owner re-enabled it Dec 18 00:36 UTC; runs every 10 min; 316 runs total, last run Dec 18 01:04 UTC); DB backup **568264 DISABLED** (Dec 18 06:56 UTC, "Disabled by API", after 10/10 successful runs); watcher **v2 578547 ACTIVE** (every 8 h, expires Dec 28 07:00 UTC) |
| Transport pre-flight | PASS Dec 17 — `bash scripts/tmpfiles-preflight.sh` |
| Healthy sandbox | clean clone, dev server 200 on :3000, `db/custom.db` = empty schema shell (0 rows) — not the vault yet |
| GitHub MCP writes to `.github/workflows/` | 403 (owner-only) — no longer needed: the owner installed the workflow |
| GitHub Actions | ENABLED; run #1 (manual dispatch, Dec 17) failed as expected against the dead Dec-13 links — harmless |

## The ONE remaining step — DONE (Dec 18, ~00:36 UTC)

The owner re-enabled **"Vault completion steward" (id 573950)** in the Z.ai scheduled-tasks UI (Dec 18 00:36 UTC). It is running again every 10 minutes inside the stuck session's live volume. No manual step is left.

Verification (owner, optional): open GitHub → tab **Actions** and confirm a run named "Ingest vault data" starts within about 15 minutes of a steward run. If Actions is disabled for the repository, enable it under Settings → Actions.

## If the pipeline stalls again

Send `vault-recovery-support-ticket.md` to Z.ai support: restart the stuck session, extract its `my-project` volume host-side and deliver the files to the healthy session, or re-enable job 573950 themselves.

## What happens automatically now that the steward is re-enabled

0. Status Dec 18 01:12 UTC: steward re-enabled and running; the fresh manifest push had not landed on `main` yet at that moment — the pack/upload of ~7,590 paths takes several minutes, so the first ingest commit is expected within the first few 10-minute runs. If nothing lands within a few hours, use the support-ticket fallback below.

1. The steward (running inside the still-alive stuck volume) packs the ~7,590 pending paths, uploads them to tmpfiles.org and pushes a fresh `.vault-data-version`; the installed workflow downloads the parts, verifies SHA-256 and commits `vault backup: ingest payload - N paths` to `main`.
2. Watcher v2 (healthy chat) detects the ingest commit — or, if GitHub Actions fails, downloads the fresh parts directly using the same verified transport — resets the clone, runs `python3 tools/reassemble-data.py`, boots the app, checks the row counts and reports loudly, then deletes itself.
3. From then on the repo is the permanent backup: `git pull && bun install && python3 tools/reassemble-data.py && bun run dev` (see `RESTORE.md`).
4. The account's cron limit is ~3 executions/day, so detection may lag up to 8 hours behind the ingest commit. That is normal; do not re-create the job.

## What is already safe on this branch

- Full repo shell (prisma 7-table schema, next.config, tailwind, README/RESTORE, `tools/reassemble-data.py`, manifests).
- Boot modules (`scraper/boot-hook.sh`, `src/lib/db.ts`, `src/lib/pipeline/autosync.ts`, `/api/stats`, `/api/characters`, recovery console `src/components/library/library-app.tsx`) — a fresh clone boots with `bun install && bun run dev`.
- Transport pre-flight `scripts/tmpfiles-preflight.sh` (PASS).
