The Animated Casting Vault — recovery files

> **Update Dec 18 (~03:25 UTC):** the root cause of the stall is documented in `root-cause-update-2026-12-18.md` — the automation was targeting the never-existent GitHub owner `sergey9546` (real owner: `sergey9519546`). The steward job text now reads `sergey9519546` correctly in all three spots (verified in the cron registry; if any occurrence regresses to `sergey9546`, fix it in the scheduled-tasks UI). The old watcher 578547 (wrong URL, never ran) was replaced by v3 (id 578628). Watch GitHub → Actions for "Ingest vault data"; if runs still fail despite the corrected text, use the support ticket.

- `vault-recovery-playbook.md` — verified status + the automated pipeline
- `vault-recovery-support-ticket.md` — fallback ticket for Z.ai support: fix job 573950 if needed, or restart the stuck session, or host-side extract its my-project volume (db/custom.db, scraper/data/, public/characters/, src/, prisma/) and deliver to the healthy session
- `root-cause-update-2026-12-18.md` — root-cause diagnosis (wrong GitHub owner string) + the fix + verification update

The workflow `.github/workflows/ingest-vault-data.yml` is already installed on main (owner did this on Dec 17) and is byte-identical to `tools/ingest-workflow.yml`.
