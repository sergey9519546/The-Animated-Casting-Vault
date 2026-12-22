
## §9 — 2026-11-14 07:48 UTC: platform-reboot rollback incident (RESOLVED)

A container reboot at 07:48 rolled the project files back to a Nov 13 02:43
snapshot: Story Engine UI (story-engine.tsx, stats withNarrative, prisma
narrative schema), skip-images.json, the good images.json manifest, 83 worker
jpgs, and the DB (narratives dropped 1912→405) were all destroyed; two
post-reboot syncs then carried the damaged state forward.

Recovery source: `/tmp/my-project` — the platform's live one-way mirror
(no deletions, mtimes preserved, `.initial_snapshot.json` ledger). It held
the complete pre-incident state (DB 07:12, manifest 06:05, src 07:20).

Restore runbook (repeat verbatim if this ever happens again):
```
pkill -f "next dev"; pkill -f "bun run dev"; sleep 2
cp -p /tmp/my-project/db/custom.db db/custom.db
rsync -a /tmp/my-project/src/ src/
rsync -a /tmp/my-project/prisma/schema.prisma prisma/schema.prisma
rsync -a /tmp/my-project/scraper/data/narr2-work/ scraper/data/narr2-work/
# jpgs: for each with-url slug in /tmp images.json missing locally, copy
#   /tmp/my-project/public/characters/<slug>.jpg over
bunx prisma generate
(setsid nohup bun run dev >> dev.log 2>&1 < /dev/null &)
# then POST {"job":"sync"} and {"job":"images"} to /api/admin/pipeline
```
Never restore `custom.db.bak-pre-dedupe` (imgdedupe-work) — it predates all
narrative merges. Post-restore state: narrative 1912, hasImage 1640, worker
queue 86 (skip-listed 186 hopeless one-episode guests render placeholders).

## §10 — 2026-11-15 07:48 UTC: second platform-reboot rollback (RESOLVED)

Identical failure class to §9. The reboot rolled the tree back to a ~Nov 13
snapshot, destroying the entire Nov 14–15 session: the image-audit v5/v6
pipeline (sheets, verdicts, apply-report, junk-reasons, gallery-fix 1–3),
audit-viewer UI + /api/audit + /api/tropes routes, story-engine.tsx,
narratives.ts, btva/gallery manifests, and the post-fix3 DB (02:57 state).
The /tmp mirror again held the complete final state (last write 02:57).

Restore (08:00 UTC):
```
pkill -f "next dev"; pkill -f "bun run dev"; sleep 2
cp -p /tmp/my-project/db/custom.db db/custom.db          # FORCE copy: boot
                                                        # touches mtime, so
                                                        # rsync -u would skip
rsync -au --exclude '__pycache__' --exclude '*.pyc' \
      --exclude 'PAUSE_IMAGES' /tmp/my-project/{src,scraper,public}/ ./{src,scraper,public}/
cp -p /tmp/my-project/RECOVERY.md RECOVERY.md
bunx prisma generate; git add -A; git commit
(setsid nohup bun run dev >> dev.log 2>&1 < /dev/null &)
```

Two §10-specific traps, both from the mirror's no-deletions property:

1. FOSSIL RESURRECTION. rsync from the mirror restores files the live tree
   had deleted at any earlier time (A/B-round rejects, fix2 wrong-identity
   removals, imgdedupe-era junk, legacy *-tnba flat looks). The boot autosync
   then blessed them all: hasImage spiked 1542→1882. Fix: the authoritative
   good set is the mirror DB's imagePath (1542, post-fix3) ∪ manifest-live
   urls; delete every other public/characters/*.jpg (433 fossils), then
   POST {"job":"sync"} — reproduces the 02:57 state exactly (1542/1912).

2. WATCHER INSTA-EXIT. audit-auto-apply.ts exits immediately when
   apply-report.json exists. For the S-round the v1 report must be moved
   aside first: `mv scraper/audit/apply-report.json apply-report.v1.json`.

Also: the mirror keeps deleted files forever — never blind-restore
public/characters from it; always reconcile against the mirror DB first.

Post-restore actions: audit v6 chain relaunched (flagger + auto-apply
watcher; apply-report.v1.json parked). Never restore PAUSE_IMAGES (the
mirror still holds the fossil — the chain rm'd it in the live tree).
