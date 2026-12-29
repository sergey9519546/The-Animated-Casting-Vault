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
                 LOCAL_ONLY  -> include if in the sync categories AND the
                                local copy postdates the last remote ingest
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
               Resurrection guard (2026-12-29): recycled containers can hold
               files that were deliberately deleted from GitHub (the 2026-12-29
               audit removed 7 dead views, 4 api routes, brain-sim and 6
               scraper one-offs). LOCAL_ONLY rows only qualify when local-newer,
               DELETED_KEEP_OFF paths never qualify, and stale local
               ledgers/manifests are held back.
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
# Paths deliberately deleted from GitHub main (2026-12-29 dead-code sweep).
# Never re-queue them, whatever a recycled container's tree or git history
# claims — pushing them back would undo the audit.
DELETED_KEEP_OFF = {
    "src/components/library/tonight-picks.tsx",
    "src/components/library/constellation.tsx",
    "src/components/library/constellation-pathfinder.tsx",
    "src/components/library/constellation-shared.tsx",
    "src/components/library/fan-favorites.tsx",
    "src/components/library/ledger.tsx",
    "src/components/library/marathon-drawer.tsx",
    "src/components/library/brain-sim.ts",
    "src/app/api/constellation/route.ts",
    "src/app/api/fan-favorites/route.ts",
    "src/app/api/ledger/route.ts",
    "src/app/api/picks/route.ts",
    "scraper/bl-download-exact.ts",
    "scraper/bl-download-six.ts",
    "scraper/bl-portraits.ts",
    "scraper/browserless.ts",
    "scraper/btva-download.ts",
    "scraper/btva-faces.ts",
}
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
    guarded = []
    for r in diff_rows():
        p = r["path"]
        if p in NEVER or p.startswith(".github/") or not in_categories(p):
            continue
        if p in DELETED_KEEP_OFF:
            guarded.append(p)
            continue
        if r["state"] == "LOCAL_ONLY":
            # stale-container guard: LOCAL_ONLY means "new here" only when the
            # local copy postdates the last remote ingest; an older LOCAL_ONLY
            # row is a deliberate GitHub deletion (or a recycled snapshot) and
            # pushing it back would resurrect dead code
            if r.get("direction") == "local-newer":
                sel.append(p)
            else:
                guarded.append(p)
        elif r["state"] == "DRIFT" and r.get("direction") == "local-newer":
            sel.append(p)
    # manifests/ledger travel every cycle, but only when the local copy is at
    # least as new as the last remote ingest — a recycled container's stale
    # ledger (smaller pushed map) must never clobber the live one on GitHub
    rowmap = {r["path"]: r for r in diff_rows()}

    def remote_fresh(p):
        r = rowmap.get(p)
        return r is None or r.get("direction") == "local-newer"

    sel += [p for p in MANIFESTS | FIXED
            if os.path.exists(os.path.join(ROOT, p)) and p not in sel
            and remote_fresh(p)]
    sel = [p for p in sel if os.path.exists(os.path.join(ROOT, p))]

    if guarded:
        print(f"resurrection guard: held back {len(guarded)} path(s):")
        for p in guarded:
            print(f"  {p}")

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
