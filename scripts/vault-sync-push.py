#!/usr/bin/env python3
"""vault-sync-push.py — move the whole GitHub backup ledger in one shot,
machine to machine, instead of base64 through agent output.

Why this exists: the MCP push transport carries file content inline through
agent context (~250KB per batch), subagent sessions have no GitHub tool, and
the scheduler allows ~3 agent runs a day — 300+MB of payload would never drain
that way. This tool packs every pending ledger path into tar.gz parts, uploads
them to a short-lived public file host (tmpfiles.org: 100MB per file,
auto-deleted within 60 minutes; the payload is the public repo's own data),
resolves the file-page URLs and writes .vault-data-version. The repo workflow
.github/workflows/ingest-vault-data.yml runs on a push of that file: it
re-extracts fresh signed links from each page, downloads + SHA-256-verifies
the parts, unpacks them over the checkout and commits — the repository pulls
its own data.

  pack    [--max-mb 70]  copy pending+claimed ledger paths into .vault-sync/stage
                        (a frozen snapshot: shard payloads are rewritten
                        in place by build-shards.py, staging prevents torn
                        reads), tar them into .vault-sync/partNN.tar.gz
                        + .vault-sync/manifest.json (sha256 + exact path lists)
  upload [--workers 4]  upload parts in parallel, HEAD-verify each through a
                        fresh signed link, keep resume state in
                        .vault-sync/uploads.json, then write .vault-data-version
                        with the rotation-proof file-page URLs
  poll    [--max-min 15] wait until main's HEAD is a github-actions commit
  confirm                 after that commit landed: mark every packed path as
                          pushed in the ledger (same lock + format as
                          push-ledger.py)

Never runs build-shards.py or push-ledger.py init; never touches the dev
server; .env* and friends are not in the ledger, so they never get packed.
"""
import argparse
import concurrent.futures
import glob
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SYNC = os.path.join(ROOT, ".vault-sync")
STAGE = os.path.join(SYNC, "stage")
MANIFEST = os.path.join(SYNC, "manifest.json")
STATE = os.path.join(SYNC, "uploads.json")
VERSION = os.path.join(ROOT, ".vault-data-version")
UPLOAD_API = "https://tmpfiles.org/api/v1/upload"
REPO = "sergey9519546/The-Animated-Casting-Vault"
LINK_RE = re.compile(r"https://tmpfiles\.org/dl/[0-9]+\.[0-9A-Za-z]+/[^\"' ]+")


def iso():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def ledger_module():
    spec = importlib.util.spec_from_file_location(
        "push_ledger", os.path.join(ROOT, "scripts", "push-ledger.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def cmd_pack(max_mb):
    l = ledger_module().load()
    paths = sorted(set(l["pending"]) | set(l.get("claimed", {}).keys()))
    dropped = [p for p in paths if not os.path.exists(os.path.join(ROOT, p))]
    paths = [p for p in paths
             if os.path.exists(os.path.join(ROOT, p)) and not p.startswith(".github/")]

    # frozen snapshot: copy every payload file so concurrent writers (the
    # steward's build-shards pass rewrites shard payloads in place, the
    # personality-fill daemon touches JSON) can't tear a file mid-tar
    if os.path.isdir(STAGE):
        shutil.rmtree(STAGE)
    ncopy = 0
    for p in paths:
        dst = os.path.join(STAGE, p)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(os.path.join(ROOT, p), dst)
        ncopy += 1
    print(f"staged {ncopy} files into {os.path.relpath(STAGE, ROOT)}", flush=True)

    limit = max_mb * 1_000_000
    groups, cur, cur_bytes = [], [], 0
    for p in paths:
        s = os.path.getsize(os.path.join(STAGE, p))
        if cur and cur_bytes + s > limit:
            groups.append(cur)
            cur, cur_bytes = [], 0
        cur.append(p)
        cur_bytes += s
    if cur:
        groups.append(cur)
    os.makedirs(SYNC, exist_ok=True)
    for old in glob.glob(os.path.join(SYNC, "part*.tar.gz")):
        os.remove(old)
    parts = []
    for i, group in enumerate(groups, 1):
        name = f"part{i:02d}.tar.gz"
        apath = os.path.join(SYNC, name)
        # member names as arguments: tar never globs argv names, so
        # "src/app/api/characters/[slug]/route.ts" is taken literally
        subprocess.run(["tar", "-czf", apath, "-C", STAGE, "--"] + group, check=True)
        size = os.path.getsize(apath)
        parts.append({"name": name, "sha256": sha256_of(apath), "bytes": size,
                      "raw": sum(os.path.getsize(os.path.join(STAGE, p)) for p in group),
                      "count": len(group), "paths": group})
        print(f"packed {name}: {len(group)} files, {size/1e6:.1f}MB", flush=True)
    shutil.rmtree(STAGE)
    if os.path.exists(STATE):
        os.remove(STATE)
    with open(MANIFEST, "w", encoding="utf-8") as f:
        json.dump({"at": iso(), "parts": parts, "dropped_missing": dropped}, f, indent=1)
    total = sum(p["count"] for p in parts)
    print(f"pack: {len(parts)} parts, {total} paths, "
          f"{sum(p['bytes'] for p in parts)/1e6:.1f}MB; missing-on-disk skipped: {len(dropped)}")
    if dropped:
        print("  missing:", dropped[:10])


def curl(args, timeout=900):
    return subprocess.run(["curl", "-s", "-m", str(timeout)] + args,
                          capture_output=True, text=True, check=False)


def _fresh_link(page):
    html = curl([page], 60).stdout
    m = LINK_RE.search(html)
    return m.group(0) if m else None


def _upload_one(p, idx):
    """Upload one part; return a manifest entry with the rotation-proof page URL.

    The signed /dl/ link rotates to a redirect within minutes, so only the
    file-page URL is durable. Verification HEADs a freshly extracted signed
    link (status 200 + exact content-length) — the real integrity gate is the
    SHA-256 check in the ingest workflow."""
    apath = os.path.join(SYNC, p["name"])
    tmpjson = f"/tmp/vault-up-{idx}.json"
    t0 = time.time()
    err = ""
    for attempt in range(3):
        r = subprocess.run(
            ["curl", "-s", "-m", "3600", "-o", tmpjson, "-w", "%{http_code}",
             "-F", f"file=@{apath}", UPLOAD_API],
            capture_output=True, text=True, check=False)
        try:
            with open(tmpjson, encoding="utf-8") as f:
                page = json.load(f)["data"]["url"]
        except Exception as e:
            snippet = ""
            if os.path.exists(tmpjson):
                try:
                    snippet = open(tmpjson).read()[:150]
                except Exception:
                    pass
            err = f"upload http {r.stdout} parse fail {e}: {snippet}"
            time.sleep(5)
            continue
        link = _fresh_link(page)
        if not link:
            err = f"no signed link on {page}"
            time.sleep(5)
            continue
        head = curl(["-I", link], 60).stdout
        st = re.search(r"HTTP/\S+ (\d+)", head)
        ln = re.search(r"(?i)content-length: (\d+)", head)
        if st and st.group(1) == "200" and ln and int(ln.group(1)) == p["bytes"]:
            return {"page": page, "sha256": p["sha256"], "bytes": p["bytes"],
                    "count": p["count"], "secs": round(time.time() - t0)}
        err = (f"verify failed: status {st and st.group(1)} "
               f"len {ln and ln.group(1)} want {p['bytes']}")
        time.sleep(5)
    raise RuntimeError(err)


def cmd_upload(workers):
    with open(MANIFEST, encoding="utf-8") as f:
        m = json.load(f)
    state = {}
    if os.path.exists(STATE):
        with open(STATE, encoding="utf-8") as f:
            state = json.load(f)
    todo = [p for p in m["parts"] if p["name"] not in state]
    print(f"{len(todo)} of {len(m['parts'])} parts to upload "
          f"({len(state)} already in resume state)", flush=True)
    lock = threading.Lock()
    failures = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(_upload_one, p, i): p for i, p in enumerate(todo)}
        for fut in concurrent.futures.as_completed(futs):
            p = futs[fut]
            try:
                ent = fut.result()
                with lock:
                    state[p["name"]] = ent
                    with open(STATE, "w", encoding="utf-8") as f:
                        json.dump(state, f, indent=1)
                print(f"uploaded {p['name']} ({p['bytes']/1e6:.1f}MB in "
                      f"{ent['secs']}s): {ent['page']}", flush=True)
            except Exception as e:
                failures.append(p["name"])
                print(f"FAILED {p['name']}: {e}", flush=True)
    if failures:
        print(f"{len(failures)} part(s) failed: {failures}; "
              f"re-run upload to resume the missing ones", flush=True)
        sys.exit(1)
    parts = []
    for p in m["parts"]:
        s = state[p["name"]]
        parts.append({"url": s["page"], "sha256": p["sha256"],
                      "bytes": p["bytes"], "count": p["count"]})
    with open(VERSION, "w", encoding="utf-8") as f:
        json.dump({"at": iso(),
                   "source": "tmpfiles.org file page (signed /dl link rotates; "
                             "workflow re-extracts it at download time)",
                   "parts": parts}, f, indent=1)
    print(f"wrote {os.path.relpath(VERSION, ROOT)}: {len(parts)} parts, "
          f"{sum(x['count'] for x in parts)} paths — push it to trigger the ingest workflow")


def cmd_poll(max_min):
    api = f"https://api.github.com/repos/{REPO}/commits/main"
    # Only accept an ingest commit NEWER than the manifest being shipped:
    # round 2 (final delta) must not false-positive on round 1's bot commit.
    try:
        with open(VERSION, encoding="utf-8") as f:
            since = json.load(f).get("at")
    except Exception:
        since = None
    deadline = time.time() + max_min * 60
    seen = None
    while time.time() < deadline:
        head = subprocess.run(["git", "ls-remote", f"https://github.com/{REPO}.git",
                               "refs/heads/main"], capture_output=True, text=True).stdout.split()
        head = head[0] if head else None
        if head and head != seen:
            seen = head
            r = curl([api], 60)
            try:
                c = json.loads(r.stdout)
                who = (c.get("committer") or {}).get("login") or (c.get("commit") or {}).get("committer", {}).get("name")
                msg = ((c.get("commit") or {}).get("message") or "").splitlines()[0]
                when = ((c.get("commit") or {}).get("committer") or {}).get("date", "")
            except Exception:
                who, msg, when = "?", "?", ""
            print(f"{iso()} HEAD {head[:10]} by {who} {when}: {msg[:100]}", flush=True)
            if who and "github-actions" in str(who):
                if not since or when >= since:
                    print("INGESTED")
                    return
                print(f"stale ingest commit ({when} < manifest {since}); "
                      f"waiting for a newer one", flush=True)
        time.sleep(30)
    print("timeout: no github-actions commit on main yet")
    sys.exit(1)


def cmd_confirm():
    pl = ledger_module()
    with open(MANIFEST, encoding="utf-8") as f:
        m = json.load(f)
    lockf = pl._locked()
    try:
        l = pl.load()
        now = pl.iso()
        n = 0
        for part in m["parts"]:
            for p in part["paths"]:
                if p in l["pending"]:
                    l["pending"].remove(p)
                l.get("claimed", {}).pop(p, None)
                l.setdefault("pushed", {}).setdefault(p, now)
                l.get("failed", {}).pop(p, None)
                n += 1
        l["updatedAt"] = now
        pl.save(l)
        print(f"confirmed {n} packed paths; {len(l['pending'])} pending, "
              f"{len(l['pushed'])} pushed in the ledger")
    finally:
        lockf.close()


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", choices=["pack", "upload", "poll", "confirm"])
    ap.add_argument("--max-mb", type=int, default=70)
    ap.add_argument("--max-min", type=int, default=15)
    ap.add_argument("--workers", type=int, default=4)
    a = ap.parse_args()
    if a.cmd == "pack":
        cmd_pack(a.max_mb)
    elif a.cmd == "upload":
        cmd_upload(a.workers)
    elif a.cmd == "poll":
        cmd_poll(a.max_min)
    else:
        cmd_confirm()


if __name__ == "__main__":
    main()
