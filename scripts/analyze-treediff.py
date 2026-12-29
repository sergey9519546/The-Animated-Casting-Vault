#!/usr/bin/env python3
"""Decision-support view of scripts/.tree-diff.json: classify every non-MATCH
row into sync-scope (must reach GitHub) vs local infra (local-only by design).
REMOTE_ONLY paths on the archive allowlist re-classify as ARCHIVE: tolerated
remote-only, keep on GitHub (2026-12-29 owner decision, option B)."""
import json
import os
from collections import Counter

ROOT = "/home/z/my-project"
REPORT = os.path.join(ROOT, "scripts", ".tree-diff.json")

# mirrors push-ledger.py PRIORITIES + vault-sync pack rules
IN_SCOPE_DIRS = ("src/", "scripts/", "tools/", "data-shards/", "gallery-shards/",
                 "avatar-shards/", "public/", "mini-services/", "docs/", ".github/")
IN_SCOPE_FILES = {"README.md", "RESTORE.md", "AGENTS.md", "package.json",
                  "components.json", "next.config.ts", "tailwind.config.ts",
                  "tsconfig.json", "eslint.config.mjs", "postcss.config.mjs",
                  "prisma/schema.prisma", ".gitignore", ".vault-data-version",
                  ".github-push-ledger.json"}


def in_scope(p):
    return any(p.startswith(d) for d in IN_SCOPE_DIRS) or p in IN_SCOPE_FILES


d = json.load(open(REPORT))
rows = d["rows"]

# re-classify allowlisted remote-only paths as ARCHIVE even in stale reports
# (the generator emits ARCHIVE directly; this covers reports generated before
# the allowlist existed)
try:
    with open(os.path.join(ROOT, "scripts", ".remote-archive-allowlist.json"),
              encoding="utf-8") as f:
        archived = set(json.load(f)["paths"])
except (OSError, ValueError, KeyError):
    archived = set()
for r in rows:
    if r["state"] == "REMOTE_ONLY" and r["path"] in archived:
        r["state"] = "ARCHIVE"
d["counts"] = dict(Counter(r["state"] for r in rows))
print("counts:", json.dumps(d["counts"]))

drift = [r for r in rows if r["state"] == "DRIFT"]
remote_only = [r for r in rows if r["state"] == "REMOTE_ONLY"]
archive = [r for r in rows if r["state"] == "ARCHIVE"]
local_only = [r for r in rows if r["state"] == "LOCAL_ONLY"]

print(f"\n== DRIFT ({len(drift)}) ==")
for r in drift:
    print(f"  {r['path']}  [{r.get('direction')}]  local_commit={r.get('local_commit')}")

print(f"\n== REMOTE_ONLY ({len(remote_only)}) ==")
for r in remote_only:
    tag = "IN-SCOPE" if in_scope(r["path"]) else "infra"
    print(f"  [{tag}] {r['path']}")

print(f"\n== ARCHIVE — tolerated remote-only, keep on GitHub ({len(archive)}) ==")
for r in archive:
    print(f"  {r['path']}")

in_scope_lo = [r for r in local_only if in_scope(r["path"])]
infra_lo = [r for r in local_only if not in_scope(r["path"])]
print(f"\n== LOCAL_ONLY in-scope ({len(in_scope_lo)}) ==")
tot = 0
for r in in_scope_lo:
    tot += r.get("bytes") or 0
    print(f"  {r['path']}  {r.get('bytes')}B  {r.get('local_commit')}")
print(f"  total bytes: {tot}")

print(f"\n== LOCAL_ONLY infra by top dir ({len(infra_lo)}) ==")
for k, v in Counter(r["path"].split("/")[0] for r in infra_lo).most_common():
    print(f"  {v:4d}  {k}")
