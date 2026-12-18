# The Animated Casting Vault — recovery playbook

> **UPDATE 2026-12-18 ~04:00 UTC — escalation phase.** The wrong-owner-string root cause (`sergey9546` → never existed; real owner `sergey9519546`) was found and fixed in the steward job (id 573950, verified in the registry at 03:21 UTC). The post-fix watch then proved the bridge still delivers nothing: runs 330-333 (03:24:29-03:54:29 UTC) each finished in under 10 minutes with zero commits landing on main — while a genuine pack/upload takes 20-30 minutes. The stuck session's agent turns work, but its GitHub tool bridge is broken platform-side. Next actions: (1) the top-right RESTART control inside the stuck session (not a page reload); (2) if that fails, send `vault-recovery-support-ticket.md` to Z.ai support — restart the session or host-side extract its volume (`db/custom.db`, `scraper/data/`, `public/characters/`, `src/`, `prisma/`) and attach them to the healthy session. Watcher v3 (578628) stays armed and auto-restores anything that lands on main; the healthy clone is clean and fetch-ready.

Last re-verified: 2026-12-18 ~04:00 UTC. Full retrospective: the incident-audit document in the healthy session's `download/` folder.

## Current status

| Item | State |
| --- | --- |
| Data location | ONLY in the stuck session "DC Character Scraping & Index Creation" (chat `f372e713-c8ef-4c30-93c6-8057d8365ea2`) volume |
| DB backups | Ten nightly snapshots inside the stuck volume, all integrity ok, latest Dec 17 20:23 LA (final full dataset). NOT in the healthy workspace (filesystem, PolarFS `/tmp/my-project`, OSS mount `/home/sync` all searched) |
| GitHub `main` | app shell + recovery console (8b7ab6e/5ab5c68), installed ingest workflow (566c84f), stale Dec-13 manifest, recovery docs incl. root-cause write-up + escalation ticket (latest: this commit series) |
| Cron jobs | Steward **573950 ENABLED**, text CORRECT (verified 03:21 UTC), runs 330-333 observed 03:24-03:54 UTC — all fast no-ops, no delivery; watcher **v3 578628 ACTIVE** (every 8 h, next ~19:21 UTC, expires Dec 28); DB backup **568264 DISABLED** (Dec 18 06:56 UTC) |
| Healthy sandbox | clone clean (stash kept), fetch OK, dev server 200 on :3000 (recovery console shell, empty DB) |
| Verdict | Owner-side fixes exhausted; platform-side restart or host-side extraction required (see the ticket) |

## The escalation path (current)

1. User: open the stuck session and use the top-right RESTART control (session restart — stronger than the reload, which is already known not to clear the init failure).
2. If that fails or is unavailable: send `vault-recovery-support-ticket.md` to Z.ai support (restart the stuck session so its steward completes the bridge; or host-side extract its `/home/z/my-project` and attach the five paths to the healthy session `37e4f598-…`).
3. If support restarts the session: the steward's next run packs/uploads/pushes automatically (~1 hour to full recovery); watcher v3 restores, verifies and reports in the healthy chat.

## What is already safe on this branch

- Full repo shell (prisma 7-table schema, next.config, tailwind, README/RESTORE, `tools/reassemble-data.py`, manifests).
- Boot modules (`scraper/boot-hook.sh`, `src/lib/db.ts`, `src/lib/pipeline/autosync.ts`, `/api/stats`, `/api/characters`, recovery console `src/components/library/library-app.tsx`) — a fresh clone boots with `bun install && bun run dev`.
- Transport pre-flight `scripts/tmpfiles-preflight.sh` (PASS, Dec 17).
