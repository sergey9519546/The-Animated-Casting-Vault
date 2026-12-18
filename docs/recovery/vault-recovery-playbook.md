# The Animated Casting Vault — recovery playbook

> **UPDATE 2026-12-18 — root cause found; supersedes the earlier stall theory.** The reason nothing landed on `main`: the automation payloads used the GitHub owner string `sergey9546`, an account that never existed (the account is `sergey9519546`; repo `sergey9519546/The-Animated-Casting-Vault`). The steward's workflow gate 404ed on every 10-minute run, so it answered "VAULT INGEST WAITING: workflow not on main" and never uploaded — while the workflow has been installed since Dec 17. The earlier "stuck session cannot complete GitHub calls" diagnosis is retired. Full evidence: `root-cause-update-2026-12-18.md`. The old watcher 578547 (wrong repo URL in its header, run_count 0) was deleted and replaced by v3 (id 578628, corrected URL + `git remote set-url` hardening).

Last re-verified: 2026-12-18 (UTC). Full retrospective: see the incident-audit document in the healthy session's `download/` folder.

## Current status

| Item | State |
| --- | --- |
| Data location | ONLY in the stuck session "DC Character Scraping & Index Creation" (chat `f372e713-c8ef-4c30-93c6-8057d8365ea2`) volume |
| DB backups | NOT in the healthy workspace — the whole filesystem, the PolarFS persistence volume (`/tmp/my-project`) and the OSS sync mount (`/home/sync`) were searched. Ten nightly snapshots live inside the stuck volume, all integrity ok, from `custom-20261209-063808.db` to the latest (Dec 17 20:23 LA) which carries the final dataset |
| GitHub `main` | app shell (batches + recovery-shell completion commits 8b7ab6e/5ab5c68), shard manifest (29 targets / 219 shards listed, contents never pushed), staged workflow copy, **installed ingest workflow** (commit `566c84f`, Dec 17 23:14 UTC, byte-identical to the staged copy), Dec 13 payload manifest (expired links), recovery docs incl. `root-cause-update-2026-12-18.md` (commit `de8839e` and later) |
| Cron jobs | Steward **573950 ENABLED** (every 10 min; run_count 329 as of Dec 18 ~03:25 UTC; its message text now reads `sergey9519546` correctly in all three spots — verified in the registry; if it ever regresses to `sergey9546`, fix it in the scheduled-tasks UI); DB backup **568264 DISABLED** (Dec 18 06:56 UTC, "Disabled by API", after 10/10 successful runs); watcher **v3 578628 ACTIVE** (every 8 h, expires Dec 28 07:00 UTC; replaces 578547 which had the wrong repo URL) |
| Transport pre-flight | PASS Dec 17 — `bash scripts/tmpfiles-preflight.sh` |
| Healthy sandbox | clean clone, dev server 200 on :3000, `db/custom.db` = empty schema shell (0 rows) — not the vault yet |
| GitHub MCP writes to `.github/workflows/` | 403 (owner-only) — no longer needed: the owner installed the workflow |
| GitHub Actions | ENABLED; run #1 (manual dispatch, Dec 17) failed as expected against the dead Dec-13 links — harmless |

## The remaining step — verify the steward's text, then watch delivery (Dec 18, ~03:25 UTC)

1. Open "Vault completion steward" (id 573950) in the Z.ai scheduled-tasks UI and confirm every occurrence of the GitHub owner reads `sergey9519546` (it does as of Dec 18 ~03:25 UTC; `sergey9546` has never existed and 404s every API call).
2. Watch GitHub → **Actions** for a run named "Ingest vault data" — expected within ~10-45 minutes of a gate-passing steward run (the pack/upload of ~7,590 paths takes 20-30 min; the steward fires every 10 min, last run 329 at ~03:14 UTC).
3. Watcher v3 (578628) will restore, verify and report in the healthy chat automatically (cron limits can delay it up to 8 h; a message to the healthy session triggers an instant check too).

If the steward's replies in the stuck session's chat still say "WAITING" or "github ingest deferred" with the corrected text → send `vault-recovery-support-ticket.md` to Z.ai support (restart the stuck session, or host-side extraction of its volume + deliver the files to the healthy session).

## What happens automatically once the steward's text is correct

1. The steward (running inside the still-alive stuck volume) passes the workflow gate, packs the ~7,590 pending paths, uploads them to tmpfiles.org and pushes a fresh `.vault-data-version`; the installed workflow downloads the parts, verifies SHA-256 and commits `vault backup: ingest payload - N paths` to `main`.
2. Watcher v3 (healthy chat) detects the ingest commit — or, if GitHub Actions fails, downloads the fresh parts directly using the same verified transport — resets the clone, runs `python3 tools/reassemble-data.py`, boots the app, checks the row counts and reports loudly, then deletes itself.
3. From then on the repo is the permanent backup: `git pull && bun install && python3 tools/reassemble-data.py && bun run dev` (see `RESTORE.md`).
4. The account's cron limit is ~3 executions/day, so detection may lag up to 8 hours behind the ingest commit. That is normal; do not re-create the job.

## What is already safe on this branch

- Full repo shell (prisma 7-table schema, next.config, tailwind, README/RESTORE, `tools/reassemble-data.py`, manifests).
- Boot modules (`scraper/boot-hook.sh`, `src/lib/db.ts`, `src/lib/pipeline/autosync.ts`, `/api/stats`, `/api/characters`, recovery console `src/components/library/library-app.tsx`) — a fresh clone boots with `bun install && bun run dev`.
- Transport pre-flight `scripts/tmpfiles-preflight.sh` (PASS).
