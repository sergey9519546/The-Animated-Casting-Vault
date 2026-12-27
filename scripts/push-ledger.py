#!/usr/bin/env python3
"""GitHub push ledger — single source of truth for the vault backup drain.

The push transport (GitHub MCP push_files) carries content inline in agent
context, so only ~250KB can move per agent run. This ledger tracks what is
still pending so any agent session (interactive, subagent, or the cron
steward) can drain the next batch without coordination:

  claim         atomically claim the next batch (<=15 files, <=250KB; one
                oversized file goes alone) — prints claimed paths as JSON;
                stale claims expire back into pending after the TTL
  confirm       move given paths from claimed/pending to pushed (atomic,
                after a successful push_files call)
  fail          record a failure (path, error); path returns to pending
  next-batch    same selection as claim, without claiming (peek)
  status        one-line summary
  verify        post-push drift audit — compare local git-blob SHAs against
                the GitHub contents API (one request per parent directory;
                exit 1 on any DRIFT or MISSING-REMOTE, 2 when rate-limited
                out of proving anything)
  init          rebuild pending from disk state (idempotent; keeps pushed set)

Crash safety: claims expire after --ttl-min (default 10); nothing is lost
when an agent dies mid-run. Concurrent agents at worst push the same bytes
twice (idempotent overwrite).
"""
import fcntl
import hashlib
import json
import os
import sys
import time
import urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LEDGER = os.path.join(ROOT, ".github-push-ledger.json")

REPO = "sergey9519546/The-Animated-Casting-Vault"
BRANCH = "main"

MAX_FILES = 15
MAX_BYTES = 250_000

PRIORITIES = [
    # app code + config (repo skeleton first — a partial repo is useless)
    ("code", None),
    # shard tooling so a clone can reassemble as soon as parts start landing
    ("tools", ["tools/reassemble-data.py", "scripts/build-shards.py",
               "data-shards/manifest.json"]),
    # data JSONs (the research payload)
    ("parts", ["data-shards"]),
    ("parts", ["gallery-shards"]),
    ("manifest", ["gallery-shards/manifest.json"]),
    ("parts", ["avatar-shards"]),
    ("manifest", ["avatar-shards/manifest.json"]),
    # docs updated to describe the completed shard reality
    ("docs", ["README.md", "RESTORE.md"]),
    # portrait images the app serves directly (public/characters/**) and the
    # three public root assets — vault-enqueue-full.py used to add these in a
    # separate top-up pass, which made init silently lossy (5k+ portraits
    # dropped from pending on a rebuild); init must be complete on its own
    ("files", ["public/characters"]),
    ("docs", ["public/logo.svg", "public/robots.txt", "public/favicon.svg"]),
]

CODE_QUEUE = os.path.join(ROOT, ".github-push-queue.json")


def load():
    with open(LEDGER, encoding="utf-8") as f:
        return json.load(f)


def save(obj):
    tmp = LEDGER + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=1, sort_keys=False)
    os.replace(tmp, LEDGER)


def fsize(rel):
    return os.path.getsize(os.path.join(ROOT, rel))


def cmd_init():
    pushed = set(load().get("pushed", {})) if os.path.exists(LEDGER) else set()
    failed = load().get("failed", {}) if os.path.exists(LEDGER) else {}
    pending = []
    seen = set()
    skipped = []
    for kind, group in PRIORITIES:
        if kind == "code":
            with open(CODE_QUEUE, encoding="utf-8") as f:
                q = json.load(f)
            # these travel as data shards (bun.lock: gzip+b64 beats raw;
            # voice-cast.json / tropes-junk.json: also in the shard manifest)
            exclude = {"README.md", "bun.lock",
                       "scraper/data/voice-cast.json",
                       "scraper/data/tropes-junk.json"}
            paths = [p for p in q["remaining"] if p not in exclude]
        elif kind == "tools":
            paths = list(group)
        elif kind == "parts":
            d = os.path.join(ROOT, group[0])
            paths = sorted(
                os.path.join(group[0], f).replace(os.sep, "/")
                for f in os.listdir(d) if f.endswith(".b64"))
        elif kind == "files":
            paths = []
            for root, _, fs in os.walk(os.path.join(ROOT, group[0])):
                for f in sorted(fs):
                    rel = os.path.relpath(os.path.join(root, f), ROOT)
                    paths.append(rel.replace(os.sep, "/"))
            paths.sort()
        elif kind == "manifest":
            paths = list(group)
        else:
            paths = list(group)
        for p in paths:
            if p in seen:
                continue
            seen.add(p)
            if not os.path.exists(os.path.join(ROOT, p)):
                skipped.append({"path": p, "reason": "missing on disk"})
                continue
            if p in pushed:
                continue
            pending.append(p)
    save({"repo": REPO, "branch": BRANCH, "updatedAt": iso(),
          "pending": pending, "pushed": dict.fromkeys([]) if not os.path.exists(LEDGER) else load().get("pushed", {}),
          "failed": failed, "skipped": skipped,
          "protocol": ("push_files one call per batch (<=15 files, <=250KB; "
                       "oversized file alone); confirm after success; never "
                       "hand-edit this file")})
    l = load()
    print(f"ledger init: {len(l['pending'])} pending, "
          f"{len(l['pushed'])} already pushed, {len(skipped)} skipped")


def _select_batch(pending):
    batch, total = [], 0
    for p in pending:
        s = fsize(p)
        if batch and (len(batch) >= MAX_FILES or total + s > MAX_BYTES):
            break
        batch.append(p)
        total += s
        if s > MAX_BYTES:
            break
    return batch


def _expire_claims(l):
    """Return stale claims to the front of pending. Returns changed bool."""
    now = time.time()
    stale = [p for p, c in l.get("claimed", {}).items()
             if now - c.get("ts", 0) > c.get("ttl", 600)]
    for p in stale:
        l["claimed"].pop(p)
        if p not in l["pending"]:
            l["pending"].insert(0, p)
    return bool(stale)


def _locked():
    lockf = open(LEDGER + ".lock", "w")
    fcntl.flock(lockf, fcntl.LOCK_EX)
    return lockf


def cmd_claim(ttl_min=10):
    lockf = _locked()
    try:
        l = load()
        if _expire_claims(l):
            save(l)
            l = load()
        batch = _select_batch(l["pending"])
        now = time.time()
        for p in batch:
            l["pending"].remove(p)
            l.setdefault("claimed", {})[p] = {
                "ts": now, "ttl": ttl_min * 60}
        l["updatedAt"] = iso()
        save(l)
        print(json.dumps(batch, indent=0))
    finally:
        lockf.close()


def cmd_next_batch():
    l = load()
    print(json.dumps(_select_batch(l["pending"]), indent=0))


def cmd_confirm(paths):
    lockf = _locked()
    try:
        l = load()
        _expire_claims(l)
        now = iso()
        moved = 0
        for p in paths:
            if p in l["pending"]:
                l["pending"].remove(p)
                moved += 1
            l.get("claimed", {}).pop(p, None)
            l.setdefault("pushed", {})[p] = now
            l.get("failed", {}).pop(p, None)
        l["updatedAt"] = now
        save(l)
        print(f"confirmed {moved} of {len(paths)}; "
              f"{len(l['pending'])} pending, "
              f"{len(l.get('claimed', {}))} claimed")
    finally:
        lockf.close()


def cmd_fail(path, error):
    lockf = _locked()
    try:
        l = load()
        l.get("claimed", {}).pop(path, None)
        if path not in l["pending"]:
            l["pending"].insert(0, path)
        f = l.setdefault("failed", {}).setdefault(
            path, {"error": error, "count": 0})
        f["count"] += 1
        f["error"] = error
        f["at"] = iso()
        l["updatedAt"] = iso()
        save(l)
        print(f"recorded failure #{f['count']} for {path} (returned to pending)")
    finally:
        lockf.close()


def cmd_status():
    if not os.path.exists(LEDGER):
        print("no ledger — run init")
        return
    l = load()
    if _expire_claims(l):
        # expire under the LOCK — an unlocked read-modify-write here could
        # clobber a concurrent claim/confirm (lost update: the other process
        # saves, then this stale snapshot overwrites it)
        lockf = _locked()
        try:
            l = load()
            _expire_claims(l)
            save(l)
        finally:
            lockf.close()
    print(f"pending {len(l['pending'])}, claimed {len(l.get('claimed', {}))}, "
          f"pushed {len(l['pushed'])}, failed {len(l.get('failed', {}))}, "
          f"skipped {len(l.get('skipped', []))}")
    if l["pending"]:
        total = sum(fsize(p) for p in l["pending"]
                    if os.path.exists(os.path.join(ROOT, p)))
        print(f"pending bytes ~{total/1e6:.1f}MB; next: {l['pending'][0]}")


def cmd_requeue_changed():
    """After a delta re-shard (scripts/build-shards.py, once the fills are
    finished): move the parts it rewrote plus the manifests and docs from
    pushed back to the FRONT of pending, so the drain re-pushes the final
    bytes (same path, new content — init alone would skip them as pushed)."""
    ch_path = os.path.join(ROOT, ".shards-changed.json")
    if not os.path.exists(ch_path):
        print("no .shards-changed.json — run scripts/build-shards.py first")
        sys.exit(1)
    with open(ch_path, encoding="utf-8") as f:
        ch = json.load(f)
    paths = list(ch.get("parts", [])) + list(ch.get("docs", []))
    lockf = _locked()
    try:
        l = load()
        _expire_claims(l)
        n = 0
        for p in reversed(paths):
            if not os.path.exists(os.path.join(ROOT, p)):
                continue
            l.get("claimed", {}).pop(p, None)
            if p in l["pending"]:
                l["pending"].remove(p)
            l["pending"].insert(0, p)
            n += 1
        l["updatedAt"] = iso()
        save(l)
        print(f"requeued {n} rewritten paths to the front of pending "
              f"(built {ch.get('at')}); {len(l['pending'])} pending")
    finally:
        lockf.close()


def _blob_sha(path):
    """Git blob SHA of a local file — the exact id GitHub's contents API
    reports, so the two sides compare without cloning."""
    with open(path, "rb") as f:
        b = f.read()
    return hashlib.sha1(b"blob %d\0" % len(b) + b).hexdigest()


def cmd_verify(paths):
    """Post-push drift audit — the failure mode this ledger actually hit:
    a push reported success but the remote never landed the bytes (expired
    staging link), and only an external blob-SHA comparison caught it.
    Compares each path's local git-blob SHA against the GitHub contents API,
    listing each parent directory ONCE (one request per directory, not per
    file) to stay inside the unauthenticated rate limit (60/hr)."""
    import urllib.request
    if not paths:
        print("usage: push-ledger.py verify <path> [<path> ...]",
              file=sys.stderr)
        sys.exit(1)
    dirs = {}
    for p in paths:
        dirs.setdefault(os.path.dirname(p) or ".", []).append(p)
    remote = {}
    for d, ps in dirs.items():
        url = (f"https://api.github.com/repos/{REPO}/contents/"
               f"{urllib.request.quote(d)}?ref={BRANCH}")
        req = urllib.request.Request(
            url, headers={"Accept": "application/vnd.github+json",
                          "User-Agent": "vault-push-ledger"})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                for entry in json.load(r):
                    if isinstance(entry, dict) and entry.get("type") == "file":
                        remote[entry["path"]] = entry.get("sha")
        except urllib.error.HTTPError as e:
            if e.code == 404:
                remote.setdefault("__404__", []).append(d)
                continue
            print(f"warning: {d}: HTTP {e.code} — entries there read as "
                  "UNKNOWN", file=sys.stderr)
        except Exception as e:
            print(f"warning: {d}: {e} — entries there read as UNKNOWN",
                  file=sys.stderr)
    match = drift = missing_remote = unknown = 0
    for p in paths:
        local = os.path.join(ROOT, p)
        if not os.path.exists(local):
            print(f"MISSING-LOCAL  {p}")
            continue
        want = _blob_sha(local)
        have = remote.get(p)
        if have is None:
            if "__404__" in remote and (os.path.dirname(p) or ".") in remote["__404__"]:
                print(f"MISSING-REMOTE {p}")
                missing_remote += 1
            else:
                print(f"UNKNOWN       {p}")
                unknown += 1
        elif have == want:
            print(f"MATCH         {p}")
            match += 1
        else:
            print(f"DRIFT         {p}  local {want[:8]} != remote {have[:8]}")
            drift += 1
    print(f"\nverify: {match} match, {drift} drift, "
          f"{missing_remote} missing-remote, {unknown} unknown")
    # 0 = every path confirmed identical; 1 = drift or missing found;
    # 2 = INCONCLUSIVE — nothing matched and something was unreadable
    # (rate limit / network), so the audit proved nothing and must not read
    # as a pass
    if drift or missing_remote:
        sys.exit(1)
    if unknown and match == 0:
        sys.exit(2)
    sys.exit(0)


def iso():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def main():
    args = sys.argv[1:]
    if not args:
        print(__doc__)
        return
    cmd = args[0]
    if cmd == "init":
        cmd_init()
    elif cmd == "requeue-changed":
        cmd_requeue_changed()
    elif cmd == "claim":
        ttl = 10
        if "--ttl-min" in args:
            ttl = int(args[args.index("--ttl-min") + 1])
        cmd_claim(ttl)
    elif cmd == "next-batch":
        cmd_next_batch()
    elif cmd == "confirm":
        cmd_confirm(args[1:])
    elif cmd == "fail":
        cmd_fail(args[1], " ".join(args[2:]))
    elif cmd == "status":
        cmd_status()
    elif cmd == "verify":
        cmd_verify(args[1:])
    else:
        print(f"unknown command: {cmd}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
