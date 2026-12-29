#!/usr/bin/env python3
"""Prepare the push ledger's pending list for a full delta sync.

Two subcommands, run in this order (see scripts/push-ledger.py for the lock
and format both reuse):

  preconfirm   Mark every code-queue "remaining" path that ALREADY matches
               GitHub byte-exact (per scripts/.tree-diff.json) as pushed.
               True by definition — the tree diff proved the remote blob SHA
               equals the local one — and keeps the tar pack lean.

  extras       Prepend to pending every changed path the scope-based init
               would miss (init only adds never-pushed paths; anything in
               "pushed" with new bytes, or outside its priorities, is
               invisible to it). Selection rules, from scripts/.tree-diff.json:
                 LOCAL_ONLY  -> include if in the sync categories
                                (no remote bytes exist, nothing to regress)
                 DRIFT       -> include only if local-newer
               Categories: src/**, mini-services/**, the root configs, the
               scripts/ tooling + status files, new scraper/*.ts|py|mjs|js|sh
               tool scripts, the 3 re-shot portraits, the two rewritten shard
               manifests, the ledger itself, .shards-changed.json, and a fixed
               list of small never-sharded scraper/data state files.
               Never included: .env (secrets stay off GitHub), .github/**
               (pack drops them anyway), raw scraper/data copies of files
               that travel as data-shards, upload/, public/audit/, tests/,
               examples/, sandbox/automation scratch.
"""
import importlib.util
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIFF = os.path.join(ROOT, "scripts", ".tree-diff.json")
QUEUE = os.path.join(ROOT, ".github-push-queue.json")

ROOT_ADD = {".gitignore", "package.json", "eslint.config.mjs",
            "prisma/schema.prisma", "tailwind.config.ts", "tsconfig.json"}
SCRIPT_ADD = {"scripts/import-missing-tropes.ts",
              "scripts/personality-fill.progress.json",
              "scripts/github-tree-diff.py",
              "scripts/analyze-treediff.py",
              "scripts/sync-requeue-extras.py",
              "scripts/.tree-diff.json",
              "scripts/.remote-archive-allowlist.json"}
PORTRAIT_DRIFTS = {"public/characters/bwana-beast.jpg",
                   "public/characters/tobias-whale.jpg",
                   "public/characters/will-magnus.jpg"}
MANIFESTS = {"data-shards/manifest.json", "avatar-shards/manifest.json"}
FIXED = {".github-push-ledger.json", ".shards-changed.json"}
# small state/research files that build-shards.py does NOT shard
DATA_ADD = {
    "scraper/data/fan-research/articles-discovered.json",
    "scraper/data/fan-research/fan-buzz.json",
    "scraper/data/fan-research/searches.json",
    "scraper/data/fan-research/ymmv.json",
    "scraper/data/btas-conn-progress.json",
    "scraper/data/btas-conn-progress.json.new",
    "scraper/data/btas-integrate-progress.json",
    "scraper/data/btas-wiki-integration.json",
    "scraper/data/btva-upgrade-progress.json",
    "scraper/data/PAUSE_IMAGES",
}
NEVER = {".env"}
TOOL_EXT = (".ts", ".tsx", ".py", ".mjs", ".js", ".sh")


def ledger_module():
    spec = importlib.util.spec_from_file_location(
        "push_ledger", os.path.join(ROOT, "scripts", "push-ledger.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def diff_rows():
    with open(DIFF, encoding="utf-8") as f:
        return json.load(f)["rows"]


def cmd_preconfirm():
    with open(QUEUE, encoding="utf-8") as f:
        rem = json.load(f).get("remaining", [])
    match = {r["path"] for r in diff_rows() if r["state"] == "MATCH"}
    live = [p for p in rem if p in match and os.path.exists(os.path.join(ROOT, p))]
    if not live:
        print("nothing to preconfirm")
        return
    r = os.system(f'python3 scripts/push-ledger.py confirm {" ".join(live)}')
    if r != 0:
        sys.exit(r)


def in_categories(p):
    if p.startswith("src/") or p.startswith("mini-services/"):
        return True
    if p in ROOT_ADD or p in SCRIPT_ADD or p in PORTRAIT_DRIFTS:
        return True
    if p in MANIFESTS or p in FIXED or p in DATA_ADD:
        return True
    if p.startswith("scraper/") and not p.startswith("scraper/data/") \
            and p.endswith(TOOL_EXT):
        return True
    return False


def cmd_extras():
    sel = []
    for r in diff_rows():
        p = r["path"]
        if p in NEVER or p.startswith(".github/") or not in_categories(p):
            continue
        if r["state"] == "LOCAL_ONLY":
            sel.append(p)
        elif r["state"] == "DRIFT" and r.get("direction") == "local-newer":
            sel.append(p)
    # manifest rewrites happen after the tree diff was taken — add regardless
    sel += [p for p in MANIFESTS | FIXED
            if os.path.exists(os.path.join(ROOT, p)) and p not in sel]
    sel = [p for p in sel if os.path.exists(os.path.join(ROOT, p))]

    pl = ledger_module()
    lockf = pl._locked()
    try:
        l = pl.load()
        pl._expire_claims(l)
        have = set(l["pending"]) | set(l.get("claimed", {}))
        n = 0
        for p in reversed(sel):
            if p in have:
                continue
            l["pending"].insert(0, p)
            have.add(p)
            n += 1
        l["updatedAt"] = pl.iso()
        pl.save(l)
        print(f"extras: added {n} paths "
              f"({len(sel)} selected, {len(sel) - n} already pending); "
              f"pending now {len(l['pending'])}")
    finally:
        lockf.close()


if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] not in ("preconfirm", "extras"):
        print(__doc__)
        sys.exit(1)
    {"preconfirm": cmd_preconfirm, "extras": cmd_extras}[sys.argv[1]]()
