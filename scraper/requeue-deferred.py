#!/usr/bin/env python3
"""
requeue-deferred.py — re-queue auto-deferred grid flags for a real VLM recheck.

Background: on 2026-12-07 the z-ai VLM quota had been dry for days and 328
flagged grid cards were auto-deferred (verdict 'unsure', via 'quota-deferral')
so phase 2 could complete honestly and unblock bible generation. The portraits
were KEPT (no deletions). When quota allows, requeue a slice of them:

    python3 scraper/requeue-deferred.py --limit 20          # requeue 20
    python3 scraper/requeue-deferred.py --slug batman-terry-mcginnis
    python3 scraper/requeue-deferred.py --list             # show deferred

Requeueing REMOVES the deferral entry from grid-fixes.json, so the next
grid-judge pass puts those cards back in its batch queue (4 per VLM call).
Safe to run while the auditchain daemon is alive; the change is picked up on
its next pass. Atomic write; a .bak-requeue backup is kept alongside.
"""
import argparse
import json
import os
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIXES = os.path.join(ROOT, "scraper", "audit", "grid", "grid-fixes.json")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0, help="requeue the first N deferred slugs")
    ap.add_argument("--slug", action="append", default=[], help="requeue a specific slug (repeatable)")
    ap.add_argument("--list", action="store_true", help="list deferred slugs and exit")
    args = ap.parse_args()

    with open(FIXES) as fh:
        fixes = json.load(fh)

    deferred = [f for f in fixes if f.get("via") == "quota-deferral"]
    if args.list:
        for f in deferred:
            print(f["slug"], "—", f.get("name", ""))
        print(f"{len(deferred)} deferred")
        return 0

    if args.slug:
        targets = set(args.slug)
    elif args.limit > 0:
        targets = {f["slug"] for f in deferred[: args.limit]}
    else:
        print("nothing to do: pass --limit N, --slug S, or --list", file=sys.stderr)
        return 2

    kept, removed = [], 0
    for f in fixes:
        if f.get("via") == "quota-deferral" and f.get("slug") in targets:
            removed += 1
            continue
        kept.append(f)

    if removed == 0:
        print("no matching deferral entries found", file=sys.stderr)
        return 1

    shutil.copyfile(FIXES, FIXES + ".bak-requeue")
    tmp = FIXES + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(kept, fh, indent=1)
    os.rename(tmp, FIXES)
    print(f"requeued {removed} slug(s); {len(kept)} entries remain — next grid-judge pass will recheck them")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
