# Root cause found — wrong GitHub owner string in the cron payloads (2026-12-18)

## TL;DR

The repository is `sergey9519546/The-Animated-Casting-Vault` (public; account `sergey9519546`, SERGEY AVETISYAN). The owner string `sergey9546` — used throughout the steward cron payload, the old watcher payload, and the incident summaries — **never existed as a GitHub account** (profile page 404, user search 0 hits). Every `owner=sergey9546` API call therefore returns 404, and the steward's STEP 3 workflow gate has failed on every one of its runs since the job was created on Dec 14, answering "VAULT INGEST WAITING: .github/workflows/ingest-vault-data.yml is not on main yet" — while the workflow file HAS been installed on main since Dec 17 (commit `566c84f`, byte-verified). The steward never packed, uploaded or pushed anything. The earlier "stuck session cannot complete GitHub calls" diagnosis is superseded: the calls complete fine; they target a nonexistent account.

## Evidence (all checked 2026-12-18 from the healthy session)

- `get_me` → login `sergey9519546` (profile https://github.com/sergey9519546).
- API calls with owner `sergey9546` → 404 on repo/commits/branches/file contents; identical calls with owner `sergey9519546` succeed and show commits `971f4c8` / `5ab5c68` / `8b7ab6e` / `566c84f` / `d11757d` on main (11 commits total, repo public).
- Web: https://github.com/sergey9546 is a 404 page; GitHub user search `sergey9546 in:login` → 0 results. So the old string is not a rename leftover — it never resolved.
- `.github/workflows/ingest-vault-data.yml` is present on main (the exact file the steward's gate asks for).
- `.vault-data-version` on main is still the stale `2026-12-13T03:49:56Z` manifest (5 parts, expired tmpfiles links) — no fresh manifest was ever pushed by the steward.
- Cron registry: steward 573950 ENABLED, run_count 329 (still firing every 10 min, job-level "succeeded") — consistent with a fast 404-gate reply, not with a 20-30 minute pack/upload run.

## The fix

1. **The one user action (~30 s):** in the Z.ai scheduled-tasks UI, edit the "Vault completion steward" job (id 573950) message and replace every `sergey9546` with `sergey9519546` — 3 occurrences (STEP 3 header, the WORKFLOW GATE `get_file_contents` call, the `push_files` call). This cannot be done by API from the healthy session (the cron API offers create/list/get/delete only — no update), and a job recreated from the healthy session would be routed to the healthy chat instead of the stuck session's chat, where the data volume lives. Hence the UI edit is the only way.
2. **Already done from the healthy session (Dec 18):** the old watcher 578547 (wrong repo URL, run_count 0) was deleted and recreated as **watcher v3 (id 578628)** — same logic, corrected repo URL, an added idempotent `git remote set-url` step, and an updated expiry reminder naming this fix; recovery docs on main updated (this file, ticket, README, playbook).
3. **Expected sequence after the edit:** steward passes the gate → packs and uploads the ~7,590 pending paths (a 20-30 min run) → pushes a fresh `.vault-data-version` → the installed Actions workflow "Ingest vault data" downloads, SHA-256-verifies and commits the payload to main → watcher v3 restores, boots and verifies in the healthy session and reports loudly → the five requested paths (`db/custom.db`, `scraper/data/`, `public/characters/`, `src/`, `prisma/`) can then be exported to the owner from the healthy session's `download/` directory (or by anyone via `git clone`).

## Fallback

If the UI edit is not possible, send `vault-recovery-support-ticket.md` to Z.ai support: restart the stuck session (`f372e713-…`) so its steward completes the bridge, or host-side extract its `/home/z/my-project` and attach the five paths to the healthy session (`37e4f598-…`). The ticket in this folder is updated with the same root-cause summary.
