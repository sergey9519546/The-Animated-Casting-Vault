# Request: recover the stuck session's data volume (The Animated Casting Vault)

To Z.ai support (user: please attach whatever account verification you need when submitting).

> **UPDATE 2 — Dec 18, root cause found; fastest fix needs no support:** the stall was diagnosed: the steward job's (id 573950) message targeted GitHub owner `sergey9546` — an account that has never existed (the real account/repo owner is `sergey9519546`). Its workflow-gate call returned 404 on every 10-minute run, so the steward took the "WAITING — workflow not on main" branch and never packed, uploaded or pushed anything. Full evidence and expected sequence: `root-cause-update-2026-12-18.md`.
>
> **UPDATE 3 — Dec 18, ~03:25 UTC (state change):** the cron registry now shows job 573950's message reading `sergey9519546` in all three spots — either the owner already applied the fix via the scheduled-tasks UI, or the earlier wrong-string evidence came from a garbled listing/summary (the string `sergey9546` demonstrably 404s either way). The job text is therefore correct now. Submit this ticket ONLY if the steward still fails with the corrected text: its replies in the stuck session's chat remain "VAULT INGEST WAITING" or "github ingest deferred", or no "Ingest vault data" Actions run and no `vault backup: payload manifest` / `ingest payload` commits appear on main within a few hours.

## Summary

A session is stuck in `session_failed` state. That session's sandbox volume contains the complete project the user built ("DC Character Scraping & Index Creation"): the casting database of about 1,891 characters / 436 episodes, the SQLite DB, portrait art, all source code and scraped research data. The volume is STILL ALIVE — a cron job routed into that session executed successfully as recently as Dec 17, 20:23 America/Los_Angeles (tenth consecutive success). Only a one-time restart or a host-side extraction is needed; nothing has to be rebuilt.

## Key identifiers

| Item | Value |
| --- | --- |
| Stuck session (UI name) | "DC Character Scraping & Index Creation" |
| Stuck session chat_id | `f372e713-c8ef-4c30-93c6-8057d8365ea2` |
| Stuck session internal session_id | `web-90a0bc77-4ebb-4e10-924e-b1a0a78655b7` |
| Healthy receiving session chat_id | `37e4f598-6e1a-4135-99d1-5dc83bc62e35` |
| User zai_user_id | `d410de79-e958-4bff-a5e7-8bcd0af2d052` |
| GitHub repo | `sergey9519546/The-Animated-Casting-Vault` (public, main) |
| Data location | stuck session volume `/home/z/my-project` (Next.js app + `db/custom.db`, 7 tables + `scraper/data/` + `public/characters/` + `src/` + `prisma/`) |

## What we ask you to do — any ONE of these

> **Status update (Dec 18, ~01:00 UTC):** the owner re-enabled job 573950 from the scheduled-tasks UI at ~00:36 UTC. As of Dec 18 (later) the stall cause was identified as the wrong owner string inside that job's message (see UPDATE 2/3 above and `root-cause-update-2026-12-18.md`); the job text now reads correctly — submit only if delivery still fails.

1. Fix scheduled job id **573950** ("Vault completion steward") from your side if its message still contains the never-existent owner `sergey9546` anywhere — every occurrence must read `sergey9519546`. The ingest workflow is already installed and byte-verified on the repository's main branch, so the entire automated recovery completes on its own once this job's calls target the right owner; or
2. Restart/repair the stuck session `f372e713-…` so the user can open it again and continue (the init failure is platform-side; a UI reload does not clear it); or
3. Host-side extract the stuck session's `/home/z/my-project` and deliver the files (`db/custom.db`, `scraper/data/`, `public/characters/`, `src/`, `prisma/`) to the owner — e.g. attached to the healthy session `37e4f598-…` above.

## Evidence the volume is alive and the data is intact

- Job "Vault DB backup" (id **568264**, cron `0 23 4 * * ?` America/Los_Angeles, routed to the stuck chat_id): 10 successful runs, latest Dec 17 20:23 LA, execution stage: succeeded — the stuck session's agent turns and sandbox both still function. Each run wrote a timestamped SQLite snapshot (`custom-YYYYMMDD-HHMMSS.db`, integrity-checked) into that session's `db/backups/` — from `custom-20261209-063808.db` (integrity ok) through the latest, which carries the final full dataset. Note: this job was disabled by API on Dec 18 06:56 UTC ("Disabled by API"); it can be re-enabled only from your side or by the owner in the scheduled-tasks UI.
- The healthy receiving session's workspace was exhaustively searched on Dec 18 (entire filesystem, its PolarFS persistence volume, and its OSS sync mount): NO database backups exist anywhere in it. Session volumes are isolated per session; the only copy of `db/custom.db` and its backup series is inside the stuck session's volume — which is precisely why host-side extraction (or restarting that session) is requested.
- Job "Vault completion steward" (id **573950**, every 10 min, run_count 329 as of Dec 18 ~03:25 UTC) is enabled and executing; its runs report "succeeded" at the job level. Earlier listings/summaries carried the wrong GitHub owner string `sergey9546` (that account has never existed and 404s); as of Dec 18 ~03:25 UTC the job's message reads `sergey9519546` correctly in all three spots (see UPDATE 3).
- The ingest workflow `.github/workflows/ingest-vault-data.yml` was installed on `main` by the repository owner on Dec 17 (commit `566c84f`) and is byte-identical to the staged copy; the file transport was verified end to end from a healthy sandbox on Dec 17 (upload, signed-link extraction, SHA-256-identical roundtrip: PASS).

## Already-staged recovery infrastructure (no support work needed, for reference)

- GitHub backup repo `sergey9519546/The-Animated-Casting-Vault` (main) carries the code shell, SHA-256 shard manifests, the installed ingest workflow and the restore tool `tools/reassemble-data.py`.
- A watcher job (v3, id 578628) in the healthy session restores and verifies the dataset automatically once it lands on `main`, and reports in the healthy chat.
- The only missing link was the steward job's wrong owner string — hence this ticket (fallback).
