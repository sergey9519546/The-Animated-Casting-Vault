# Root cause found — wrong GitHub owner string in the cron payloads (2026-12-18)

## TL;DR

The repository is `sergey9519546/The-Animated-Casting-Vault` (public; account `sergey9519546`, SERGEY AVETISYAN). The owner string `sergey9546` — found throughout the automation payloads and the incident summaries — **never existed as a GitHub account** (profile page 404, user search 0 hits). Every `owner=sergey9546` API call therefore returns 404, and the steward's STEP 3 workflow gate failed on every run, answering "VAULT INGEST WAITING: .github/workflows/ingest-vault-data.yml is not on main yet" — while the workflow file HAS been installed on main since Dec 17 (commit `566c84f`, byte-verified). Under those conditions the steward never packs, uploads or pushes anything. The earlier "stuck session cannot complete GitHub calls" diagnosis is superseded: the calls complete fine when addressed to the right owner.

## Evidence (all checked 2026-12-18 from the healthy session)

- `get_me` → login `sergey9519546` (profile https://github.com/sergey9519546).
- API calls with owner `sergey9546` → 404 on repo/commits/branches/file contents; identical calls with owner `sergey9519546` succeed and show commits `971f4c8` / `5ab5c68` / `8b7ab6e` / `566c84f` / `d11757d` on main (11 commits total, repo public).
- Web: https://github.com/sergey9546 is a 404 page; GitHub user search `sergey9546 in:login` → 0 results. The old string never resolved.
- `.github/workflows/ingest-vault-data.yml` is present on main (the exact file the steward's gate asks for).
- `.vault-data-version` on main was still the stale `2026-12-13T03:49:56Z` manifest at the time of diagnosis (5 parts, expired tmpfiles links) — no fresh manifest was ever pushed by the steward.
- Cron registry: steward 573950 ENABLED, run_count 329 (firing every 10 min, job-level "succeeded") — consistent with a fast 404-gate reply, not with a 20-30 minute pack/upload run.

## The fix

1. **The user action (~30 s):** in the Z.ai scheduled-tasks UI, open the "Vault completion steward" job (id 573950) and make sure every `sergey9546` in its message reads `sergey9519546` — 3 occurrences (STEP 3 header, the WORKFLOW GATE `get_file_contents` call, the `push_files` call). This cannot be done by API from the healthy session (the cron API offers create/list/get/delete only — no update), and a job recreated from the healthy session would be routed to the healthy chat instead of the stuck session's chat, where the data volume lives. Hence the UI is the only place to fix it.
2. **Already done from the healthy session (Dec 18):** the old watcher 578547 (wrong repo URL in its header, run_count 0 — never fired) was deleted and replaced by **watcher v3 (id 578628)** — same logic, corrected repo URL, an added idempotent `git remote set-url` step, and an updated expiry reminder naming this fix; recovery docs on main updated (this file, ticket, README, playbook).
3. **Expected sequence once the steward's text is correct:** steward passes the gate → packs and uploads the ~7,590 pending paths (a 20-30 min run) → pushes a fresh `.vault-data-version` → the installed Actions workflow "Ingest vault data" downloads, SHA-256-verifies and commits the payload to main → watcher v3 restores, boots and verifies in the healthy session and reports loudly → the five requested paths (`db/custom.db`, `scraper/data/`, `public/characters/`, `src/`, `prisma/`) can then be exported to the owner from the healthy session's `download/` directory (or by anyone via `git clone`).

## Verification update (Dec 18, ~03:25 UTC)

The cron registry now shows the steward job 573950's message reading `sergey9519546` in all three spots. Most likely the owner applied exactly this fix from the scheduled-tasks UI while this diagnosis was being made (the same edit cannot be made via the cron API); alternatively an earlier garbled listing displayed the wrong string. Either way the job text is now CORRECT, and the workflow gate (the file IS on main, blob `83568dc2…`) will pass.

What to watch next:

- Steward runs every 10 min (last: run 329 at ~03:14 UTC). A gate-passing run packs/uploads for 20-30 min, then pushes the manifest; the "Ingest vault data" Actions run follows; expect the first `vault backup: ingest payload - N paths` commit on main within roughly 10-45 minutes of this update if the bridge is healthy end to end.
- Watcher v3 (578628, healthy chat, every 8 h) restores and verifies automatically; the account's cron limit can delay its detection up to 8 h. For faster confirmation, watch GitHub → Actions.
- If the steward's runs in the stuck session's chat still reply "VAULT INGEST WAITING" or "github ingest deferred (no GitHub MCP this session)" despite the corrected text, the remaining blocker is the stuck session's own GitHub tooling/transport — at that point use `vault-recovery-support-ticket.md` (restart the stuck session, or host-side extraction of its volume, attaching `db/custom.db`, `scraper/data/`, `public/characters/`, `src/`, `prisma/` to the healthy session `37e4f598-…`).

Also: the old watcher 578547 was created (Dec 18) with the same wrong URL in its header and never ran (run_count 0) — it was deleted and replaced by v3/578628 with the correct URL, so that latent bug never had a chance to bite.

## Fallback

If the corrected steward still cannot deliver: send `vault-recovery-support-ticket.md` to Z.ai support: restart the stuck session (`f372e713-…`) so its steward completes the bridge, or host-side extract its `/home/z/my-project` and attach the five paths to the healthy session (`37e4f598-…`). The ticket in this folder is updated with the same root-cause summary and verification update.
