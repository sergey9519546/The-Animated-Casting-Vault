# Root cause found — wrong GitHub owner string in the cron payloads (2026-12-18)

## TL;DR

The repository is `sergey9519546/The-Animated-Casting-Vault` (public; account `sergey9519546`, SERGEY AVETISYAN). The owner string `sergey9546` — found throughout the automation payloads and the incident summaries — **never existed as a GitHub account** (profile page 404, user search 0 hits). Every `owner=sergey9546` API call therefore returns 404, and the steward's STEP 3 workflow gate failed on every run, answering "VAULT INGEST WAITING: .github/workflows/ingest-vault-data.yml is not on main yet" — while the workflow file HAS been installed on main since Dec 17 (commit `566c84f`, byte-verified). Under those conditions the steward never packs, uploads or pushes anything.

## Evidence (all checked 2026-12-18 from the healthy session)

- `get_me` → login `sergey9519546` (profile https://github.com/sergey9519546).
- API calls with owner `sergey9546` → 404 on repo/commits/branches/file contents; identical calls with owner `sergey9519546` succeed and show commits `971f4c8` / `5ab5c68` / `8b7ab6e` / `566c84f` / `d11757d` on main (11 commits total, repo public).
- Web: https://github.com/sergey9546 is a 404 page; GitHub user search `sergey9546 in:login` → 0 results. The old string never resolved.
- `.github/workflows/ingest-vault-data.yml` is present on main (the exact file the steward's gate asks for).
- `.vault-data-version` on main was still the stale `2026-12-13T03:49:56Z` manifest at the time of diagnosis — no fresh manifest was ever pushed by the steward.
- Cron registry: steward 573950 ENABLED, firing every 10 min on schedule, job-level "succeeded" — consistent with a fast no-op reply, not with a 20-30 minute pack/upload run.

## The fix

1. **The user action (~30 s):** in the Z.ai scheduled-tasks UI, open the "Vault completion steward" job (id 573950) and make sure every `sergey9546` in its message reads `sergey9519546` — 3 occurrences. Done: the registry verified correct at ~03:21 UTC (owner applied it via the UI; the cron API cannot edit jobs).
2. **Done from the healthy session (Dec 18):** the old watcher 578547 (wrong repo URL, never ran) was deleted and replaced by **watcher v3 (id 578628)** — corrected repo URL, idempotent `git remote set-url` hardening, expiry reminder Dec 28; recovery docs on main updated.
3. **Expected sequence once the steward's text is correct:** gate passes → pack/upload of ~7,590 paths (20-30 min) → fresh `.vault-data-version` push → Actions ingest commit on main → watcher v3 restores, boots and verifies in the healthy session → the five requested paths exported to the owner.

## Post-fix verification (Dec 18, 03:24-03:55 UTC): STILL NO DELIVERY — escalation required

With the corrected payload text confirmed live in the registry, runs 330/331/332/333 fired at 03:24:29, 03:34:29, 03:44:29, 03:54:29 UTC. Every one completed in well under 10 minutes (each next slot fired on schedule; a real pack/upload takes 20-30 min and would block a slot — the 7200 s job timeout permits it). Between 03:26:20 and 03:54:48 UTC, main received zero commits: no manifest push, no `vault backup: ingest payload` commit, no "Ingest vault data" Actions run.

Conclusion: the stuck session's agent turns execute, but its GitHub tool bridge (or that sandbox's path to GitHub) is broken platform-side. All owner-side fixes are exhausted. The remaining actions are platform-side, in this order:

1. The user tries the top-right RESTART control inside the stuck session (a session restart, not a page reload — the reload is already known not to clear the init failure).
2. If that fails or does not render: send `vault-recovery-support-ticket.md` to Z.ai support — restart the stuck session so the steward completes the bridge, or host-side extract its `/home/z/my-project` and attach `db/custom.db`, `scraper/data/`, `public/characters/`, `src/`, `prisma/` to the healthy session `37e4f598-…`.

Watcher v3 (578628) remains armed: if anything lands on main later (e.g. the bridge heals on its own), it auto-restores and reports in the healthy chat. The healthy session's clone is kept clean and fetch-ready for that moment.
