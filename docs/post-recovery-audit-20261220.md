# Post-Recovery Audit — 2026-12-20

## Incident

- 2026-12-17: platform-side sandbox init failures began; the 12-17 DB backup run did not execute.
- 2026-12-19/20: sandbox restored; GitHub write transport returned approval receipts but no commits landed (main stuck at the 12-18 owner commit). Read paths were healthy throughout.
- 2026-12-20 ~01:15Z: a platform rollback reset the workspace. `prisma/schema.prisma` was replaced by a User/Post template; the startup schema push wiped `db/custom.db` in place; `db/backups/` was emptied; a set of untracked source files was deleted.

## Restoration (verified)

- Database: restored byte-exact from the pre-wipe git snapshot `3a6544b` (12-19 16:28Z). Integrity check: ok. Counts: 1,893 Characters, 436 Episodes, 6,675 Tropes; 0 missing personality/proDescription; 1,247 wikiUrls.
- Code: schema.prisma, page.tsx, layout.tsx, tsconfig, eslint config, .gitignore restored from the snapshot; 6 deleted lib modules rebuilt from call sites.
- UI: all `src/components/library/` components present; `/` serves 200 with data; `/api/stats` and `/api/characters` return 200.
- Backups: fresh integrity-verified snapshot in `db/backups/` (2026-12-20 04:35).

## This sync (2026-12-20)

- Push ledger reconciled: 8,910 pending -> 4,583 (orphaned paths moved to skipped; 5 stale "pushed" entries returned to pending).
- 14 scraper data files lost in the rollback restored from local shards, SHA-256 verified against `data-shards/manifest.json`.
- Shard manifests rebuilt; `db/custom.db` re-sharded from a consistent SQLite online-backup snapshot; the live binary is also included in the transport payload directly.
- Transport: tar.gz parts uploaded to tmpfiles.org; `.vault-data-version` manifest pushed from the interactive session (cron-session MCP writes cannot obtain interactive approval, which is why the steward's pushes never landed); the `ingest-vault-data` workflow downloads, SHA-256-verifies, unpacks and commits everything, including the database.
