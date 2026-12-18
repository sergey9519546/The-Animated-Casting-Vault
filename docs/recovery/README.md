The Animated Casting Vault — recovery files

- `vault-recovery-playbook.md` — verified status + the automated pipeline (the owner's one manual step — re-enabling the steward — is DONE as of Dec 18)
- `vault-recovery-support-ticket.md` — fallback ticket for Z.ai support: restart the stuck session, or host-side extract its my-project volume (db/custom.db, scraper/data/, public/characters/, src/, prisma/) and deliver to the healthy session, or re-enable job 573950

The workflow `.github/workflows/ingest-vault-data.yml` is already installed on main (owner did this on Dec 17) and is byte-identical to `tools/ingest-workflow.yml`.
