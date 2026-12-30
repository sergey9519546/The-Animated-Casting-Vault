#!/usr/bin/env python3
"""Whole-tree drift audit: local working tree vs GitHub main, one API call.

Fetches the remote git tree (recursive, blob SHAs) once and compares every
locally tracked file's git blob SHA against it — the same id comparison
push-ledger.py verify uses, but for all paths at once instead of per
directory (contents API caps at 1000 entries/dir and 60 req/hr).

States:
  MATCH        identical bytes on both sides
  LOCAL_ONLY   exists locally, missing on GitHub   -> candidate to push
  DRIFT        both sides, different content      -> direction judged by
               local last-commit date vs the remote ingest cutoff
  REMOTE_ONLY  on GitHub, not local               -> deleted locally / never local
  ARCHIVE      REMOTE_ONLY but allowlisted        -> tolerated remote-only archive
               (scripts/.remote-archive-allowlist.json); kept on GitHub as
               provenance, never a deletion candidate

Prints a summary grouped by top-level directory; writes the full detail to
scripts/.tree-diff.json.
"""
import hashlib
import json
import os
import subprocess
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = "sergey9519546/The-Animated-Casting-Vault"
BRANCH = "main"
REPORT = os.path.join(ROOT, "scripts", ".tree-diff.json")
ALLOWLIST = os.path.join(ROOT, "scripts", ".remote-archive-allowlist.json")
# last vault-sync ingest commit on GitHub (5644260, archive-allowlist payload).
# Keep in step with the newest vault-sync[bot] commit on main: DRIFT direction
# is judged against it, and a stale cutoff mislabels a local file as
# "local-newer" when the remote copy was actually ingested later.
REMOTE_CUTOFF = "2026-12-29T07:32:03Z"


def archive_allowlist():
    """Paths allowed to exist ONLY on GitHub main (remote-only archive).

    Decision 2026-12-29 (owner, option B): the scraper one-offs that built
    the dataset, the brain-2 design spec and tools/ingest-workflow.yml stay
    on GitHub as provenance even though container recycles dropped them from
    the local tree. They classify as ARCHIVE so no future session treats
    them as deletable orphans — a 2026-12-29 deletion round already removed
    6 scraper files from GitHub before being stopped."""
    try:
        with open(ALLOWLIST, encoding="utf-8") as f:
            return set(json.load(f)["paths"])
    except (OSError, ValueError, KeyError):
        return set()


def remote_tree():
    """Blob SHAs of GitHub main via a blob:none fetch (API is rate-limited)."""
    subprocess.run(
        ["git", "fetch", "--depth", "1", "--filter=blob:none",
         f"https://github.com/{REPO}.git", BRANCH],
        cwd=ROOT, capture_output=True, text=True, check=True)
    out = subprocess.run(["git", "ls-tree", "-r", "FETCH_HEAD"], cwd=ROOT,
                         capture_output=True, text=True, check=True).stdout
    d = {}
    for line in out.splitlines():
        meta, path = line.split("\t", 1)
        _mode, typ, sha = meta.split()
        if typ == "blob":
            d[path] = sha
    return d


def blob_sha(path):
    with open(path, "rb") as f:
        b = f.read()
    return hashlib.sha1(b"blob %d\0" % len(b) + b).hexdigest()


def local_files():
    """git-tracked files PLUS a full disk walk (minus VCS/build noise).

    git ls-files alone has a blind spot: freshly rebuilt shard parts and new
    portraits sit on disk untracked until the automation commits, and would
    be misreported as REMOTE_ONLY "orphans" (that false alarm almost caused
    a wrong deletion round on 2026-12-29). Recycled containers compound it:
    the .git can be an old snapshot while the boot topup has restored the
    CURRENT files to disk untracked — on 2026-12-29 that mismatch made 100+
    live files look like remote-only orphans. The full walk closes both.
    """
    out = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT,
                         capture_output=True, check=True).stdout
    paths = set(p.decode() for p in out.split(b"\0") if p)
    skip_dirs = {".git", "node_modules", "node_modules2", ".next", ".turbo",
                 "__pycache__", ".cache", "dist", "build", "logs"}
    for root, dirs, fs in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in skip_dirs]
        for f in fs:
            rel = os.path.relpath(os.path.join(root, f), ROOT)
            paths.add(rel.replace(os.sep, "/"))
    d = {}
    for rel in paths:
        fp = os.path.join(ROOT, rel)
        if os.path.isfile(fp):
            d[rel] = blob_sha(fp)
    return d


def last_commit_map():
    """path -> ISO date of the newest local commit touching it (one git log)."""
    m = {}
    r = subprocess.run(["git", "log", "--name-only", "--format=@%cI"],
                       cwd=ROOT, capture_output=True, text=True, check=True)
    cur = None
    for line in r.stdout.splitlines():
        if line.startswith("@"):
            cur = line[1:]
        elif line.strip() and cur:
            m.setdefault(line.strip(), cur)
    return m


def main():
    remote = remote_tree()
    local = local_files()
    lcm = last_commit_map()
    archive = archive_allowlist()

    counts = {"MATCH": 0, "LOCAL_ONLY": 0, "DRIFT": 0, "REMOTE_ONLY": 0,
              "ARCHIVE": 0}
    by_dir = {}
    rows = []
    for p in sorted(set(remote) | set(local)):
        lr, rr = local.get(p), remote.get(p)
        top = p.split("/", 1)[0] if "/" in p else "(root)"
        if lr and rr:
            state = "MATCH" if lr == rr else "DRIFT"
        elif lr:
            state = "LOCAL_ONLY"
        else:
            state = "ARCHIVE" if p in archive else "REMOTE_ONLY"
        counts[state] += 1
        d = by_dir.setdefault(top, {"MATCH": 0, "LOCAL_ONLY": 0, "DRIFT": 0,
                                    "REMOTE_ONLY": 0, "ARCHIVE": 0})
        d[state] += 1
        if state != "MATCH":
            row = {"path": p, "state": state, "bytes": os.path.getsize(os.path.join(ROOT, p)) if lr else None}
            if lr:
                row["local_commit"] = lcm.get(p)
                # direction vs the last remote ingest
                row["direction"] = ("local-newer" if (lcm.get(p) or "") > REMOTE_CUTOFF
                                    else "remote-newer-or-ambiguous")
            rows.append(row)

    with open(REPORT, "w", encoding="utf-8") as f:
        json.dump({"repo": REPO, "branch": BRANCH,
                   "remote_cutoff": REMOTE_CUTOFF,
                   "counts": counts, "rows": rows}, f, indent=1)

    print(f"tree diff vs {REPO}@{BRANCH}")
    for k, v in counts.items():
        print(f"  {k:12} {v}")
    print("\nper top-level directory (non-match only):")
    for top in sorted(by_dir):
        d = by_dir[top]
        nm = d["LOCAL_ONLY"] + d["DRIFT"] + d["REMOTE_ONLY"] + d["ARCHIVE"]
        if nm:
            print(f"  {top:28} local_only={d['LOCAL_ONLY']:<5} "
                  f"drift={d['DRIFT']:<5} remote_only={d['REMOTE_ONLY']:<5} "
                  f"archive={d['ARCHIVE']:<5}")
    code = [r for r in rows if not r["path"].endswith(".b64")
            and not r["path"].startswith(("public/", "avatar-shards/",
                                          "gallery-shards/", "data-shards/"))]
    print(f"\nnon-shard/non-image differences: {len(code)}")
    for r in code:
        extra = ""
        if r["state"] == "ARCHIVE":
            extra = "  [archive-allowed]"
        elif r["state"] != "REMOTE_ONLY":
            extra = f"  [{r.get('direction')}, local commit {r.get('local_commit', '?')[:16]}]"
        print(f"  {r['state']:12} {r['path']}{extra}")


if __name__ == "__main__":
    main()
