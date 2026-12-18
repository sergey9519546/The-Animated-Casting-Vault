# The Animated Casting Vault — recovery playbook

> **UPDATE 2026-12-18 (later) — supersedes the stall theory in this playbook.** The real reason nothing lands on `main` was found: the steward payload's GitHub owner string `sergey9546` never existed (the account is `sergey9519546`; repo `sergey9519546/The-Animated-Casting-Vault`). The steward's workflow gate 404s on every 10-minute run, so it answers "VAULT INGEST WAITING: workflow not on main" and never uploads — while the workflow has actually been installed since Dec 17. The earlier "stuck session cannot complete GitHub calls" diagnosis is retired. Fix: edit job 573950's message in the scheduled-tasks UI, replacing `sergey9546` → `sergey9519546` (3 occurrences). Full evidence: `root-cause-update-2026-12-18.md`. The old watcher 578547 was deleted and replaced by v3 (id 578628, corrected URL + `git remote set-url` hardening).

Last re-verified: 2026-12-18 (UTC). Full retrospective: see the incident-audit document in the healthy session's `download/` folder.

## Current status

| Item | State |
| --- | --- |
| Data location | ONLY in the stuck session "DC Character Scraping & Index Creation" (chat `f372e713-c8ef-4c30-93c6-8057d8365ea2`) volume |
| DB backups | NOT in the healthy workspace — the whole filesystem, the PolarFS persistence volume (`/tmp/my-project`) and the OSS sync mount (`/home/sync`) were searched. Ten nightly snapshots live inside the stuck volume, all integrity ok, from `custom-20261209-063808.db` to the latest (Dec 17 20:23 LA) which carries the final dataset |
| GitHub `main` | app shell (batches + recovery-shell completion commits 8b7ab6e/5ab5c68), shard manifest (29 targets / 219 shards listed, contents never pushed), staged workflow copy, **installed ingest workflow** (commit `566c84f`, Dec 17 23:14 UTC, byte-identical to the staged copy), Dec 13 payload manifest (expired links) |
| Cron jobs | Steward **573950 ENABLED** (owner re-enabled Dec 18 00:36 UTC; every 10 min; run_count 329 as of Dec 18 later; its message text still carries the wrong owner `sergey9546` — the owner must edit it, see the UPDATE banner); DB backup **568264 DISABLED** (Dec 18 06:56 UTC, "Disabled by API", after 10/10 successful runs); watcher **v3 578628 ACTIVE** (every 8 h, expires Dec 28 07:00 UTC; replaces 578547 which had the wrong repo URL) |
| Transport pre-flight | PASS Dec 17 — `bash scripts/tmpfiles-preflight.sh` |
| Healthy sandbox | clean clone, dev server 200 on :3000, `db/custom.db` = empty schema shell (0 rows) — not the vault yet |
| GitHub MCP writes to `.github/workflows/` | 403 (owner-only) — no longer needed: the owner installed the workflow |
| GitHub Actions | ENABLED; run #1 (manual dispatch, Dec 17) failed as expected against the dead Dec-13 links — harmless |

## The ONE remaining step — the 30-second text fix (Dec 18, later)

In the Z.ai scheduled-tasks UI, edit **"Vault completion steward" (id 573950)** and replace every `sergey9546` in its message with `sergey9519546` — 3 occurrences (STEP 3 header, WORKFLOW GATE call, `push_files` call). The cron API cannot edit jobs, and a job recreated from the healthy session would route to the healthy chat instead of the stuck one — so the UI edit is the only way. Everything else is automatic from there.

Verification (owner, optional): after the edit, watch GitHub → **Actions** for a run named "Ingest vault data" within about 15 minutes of a steward run.

## If the pipeline still stalls after the edit

Send `vault-recovery-support-ticket.md` to Z.ai support: fix job 573950 from their side, restart the stuck session, or extract its `my-project` volume host-side and deliver the files to the healthy session.

## What happens automatically once the steward's text is corrected

1. The steward (running inside the still-alive stuck volume) passes the workflow gate, packs the ~7,590 pending paths, uploads them to tmpfiles.org and pushes a fresh `.vault-data-version`; the installed workflow downloads the parts, verifies SHA-256 and commits `vault backup: ingest payload - N paths` to `main`.
2. Watcher v3 (healthy chat) detects the ingest commit — or, if GitHub Actions fails, downloads the fresh parts directly using the same verified transport — resets the clone, runs `python3 tools/reassemble-data.py`, boots the app, checks the row counts and reports loudly, then deletes itself.
3. From then on the repo is the permanent backup: `git pull && bun install && python3 tools/reassemble-data.py && bun run dev` (see `RESTORE.md`).
4. The account's cron limit is ~3 executions/day, so detection may lag up to 8 hours behind the ingest commit. That is normal; do not re-create the job.

## What is already safe on this branch

- Full repo shell (prisma 7-table schema, next.config, tailwind, README/RESTORE, `tools/reassemble-data.py`, manifests).
- Boot modules (`scraper/boot-hook.sh`, `src/lib/db.ts`, `src/lib/pipeline/autosync.ts`, `/api/stats`, `/api/characters`, recovery console `src/components/library/library-app.tsx`) — a fresh clone boots with `bun install && bun run dev`.
- Transport pre-flight `scripts/tmpfiles-preflight.sh` (PASS).
