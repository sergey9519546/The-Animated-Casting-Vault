The Animated Casting Vault — recovery files

> **Status Dec 18 (~04:00 UTC):** the wrong-owner-string root cause was found and fixed (`root-cause-update-2026-12-18.md`), but the post-fix watch (runs 330-333, 03:24-03:55 UTC) proved the stuck session's GitHub bridge STILL delivers nothing. Remaining actions are platform-side: (1) user tries the top-right RESTART control inside the stuck session; (2) if that fails, send `vault-recovery-support-ticket.md` to Z.ai support (restart the session or host-side extract its volume). Watcher v3 (578628) is armed in the healthy session and will auto-restore anything that lands on main.

- `vault-recovery-support-ticket.md` — the escalation ticket (restart the stuck session, or host-side extract its volume and attach db/custom.db, scraper/data/, public/characters/, src/, prisma/ to the healthy session)
- `root-cause-update-2026-12-18.md` — full root-cause diagnosis + the post-fix verification that forced the escalation
- `vault-recovery-playbook.md` — status, pipeline description, fallbacks

The workflow `.github/workflows/ingest-vault-data.yml` is installed on main (owner did this on Dec 17) and is byte-identical to `tools/ingest-workflow.yml`.
