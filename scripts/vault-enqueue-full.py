#!/usr/bin/env python3
"""One-shot top-up of the GitHub push ledger before the big tar ingest:

1. requeue every 'failed' entry (subagent-era failures: no GitHub transport)
   back to the front of pending — the current bytes on disk get shipped;
2. enqueue public/characters/** (the avatar images the backup must include)
   plus public/logo.svg / robots.txt when not already pending/pushed.

Uses the same lock + format as scripts/push-ledger.py.
"""
import importlib.util
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location(
    "push_ledger", os.path.join(ROOT, "scripts", "push-ledger.py"))
pl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pl)

lockf = pl._locked()
try:
    l = pl.load()
    pend = l.get("pending", [])
    pendset = set(pend)
    pushed = l.get("pushed", {}) or {}
    failed = l.get("failed", {}) or {}

    # 1. failed -> front of pending (current disk bytes ship this round)
    rq = [p for p in failed if os.path.exists(os.path.join(ROOT, p))]
    for p in rq:
        if p not in pendset:
            pend.insert(0, p)
            pendset.add(p)
        failed.pop(p, None)

    # 2. public assets: the character avatar images + two tiny root assets
    added, addedb = 0, 0
    targets = [os.path.join(ROOT, "public", "characters")]
    extras = [os.path.join(ROOT, "public", "logo.svg"),
              os.path.join(ROOT, "public", "robots.txt")]
    for base in targets:
        for root, _, fs in os.walk(base):
            for f in sorted(fs):
                ap = os.path.join(root, f)
                if not os.path.isfile(ap):
                    continue
                rel = os.path.relpath(ap, ROOT)
                if rel in pendset or rel in pushed:
                    continue
                pend.append(rel)
                pendset.add(rel)
                added += 1
                addedb += os.path.getsize(ap)
    for ap in extras:
        if os.path.isfile(ap):
            rel = os.path.relpath(ap, ROOT)
            if rel not in pendset and rel not in pushed:
                pend.append(rel)
                pendset.add(rel)
                added += 1
                addedb += os.path.getsize(ap)

    l["pending"] = pend
    l["updatedAt"] = pl.iso()
    pl.save(l)
    totb = sum(os.path.getsize(os.path.join(ROOT, p)) for p in pend
               if os.path.exists(os.path.join(ROOT, p)))
    print(f"requeued failed: {len(rq)}; enqueued public assets: {added} "
          f"({addedb/1e6:.1f}MB); pending total: {len(pend)} ({totb/1e6:.1f}MB)")
finally:
    lockf.close()
