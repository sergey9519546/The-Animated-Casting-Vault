The Animated Casting Vault — recovery files

> **Update Dec 18 (later):** the root cause of the stall was found — see `root-cause-update-2026-12-18.md`. In short: the steward job (573950) text targeted the never-existent GitHub owner `sergey9546`; the real owner is `sergey9519546`. The old watcher 578547 was replaced by v3 (id 578628) with the corrected repo URL. The owner's one remaining step: edit job 573950's message in the scheduled-tasks UI, `sergey9546` → `sergey9519546` (3 occurrences).

- `vault-recovery-playbook.md` — verified status + the automated pipeline
- `vault-recovery-support-ticket.md` — fallback ticket for Z.ai support: fix/re-enable job 573950, or restart the stuck session, or host-side extract its my-project volume (db/custom.db, scraper/data/, public/characters/, src/, prisma/) and deliver to the healthy session
- `root-cause-update-2026-12-18.md` — root-cause diagnosis (wrong GitHub owner string) + the 30-second user fix

The workflow `.github/workflows/ingest-vault-data.yml` is already installed on main (owner did this on Dec 17) and is byte-identical to `tools/ingest-workflow.yml`.
