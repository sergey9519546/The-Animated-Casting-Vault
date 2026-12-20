#!/usr/bin/env python3
"""Safe SQLite backup for db/custom.db — born from the 2026-12-09 corruption
incident (a sandbox freeze mid-write left the btree shuffled and one row
unreachable). cp/torn-copy backups are unsafe while a writer is live; this
uses the sqlite3 online backup API, which copies a transactionally
consistent snapshot even mid-write, and verifies it before it counts.

Usage: python3 scripts/db-backup.py [--keep N] [--check]

- Writes db/backups/custom-YYYYmmdd-HHMMSS.db (integrity-checked).
- Retention: keeps the newest N (default 14) and prunes the rest.
- --check: only run PRAGMA integrity_check on the live DB (no copy);
  exits non-zero on anything other than 'ok' so callers can alert.
"""
import argparse
import datetime as dt
import os
import sqlite3
import sys

DB = "/home/z/my-project/db/custom.db"
BACKUP_DIR = "/home/z/my-project/db/backups"


def integrity(path: str) -> str:
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        return con.execute("PRAGMA integrity_check").fetchone()[0]
    finally:
        con.close()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--keep", type=int, default=14)
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()

    if args.check:
        verdict = integrity(DB)
        print(f"integrity: {verdict}")
        return 0 if verdict == "ok" else 1

    os.makedirs(BACKUP_DIR, exist_ok=True)
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    dest = os.path.join(BACKUP_DIR, f"custom-{stamp}.db")
    tmp = dest + ".tmp"

    # the online backup API — consistent snapshot even with a live writer
    src = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=30)
    out = sqlite3.connect(tmp)
    try:
        src.backup(out)
    finally:
        out.close()
        src.close()

    verdict = integrity(tmp)
    if verdict != "ok":
        os.remove(tmp)
        print(f"BACKUP FAILED: snapshot integrity: {verdict}", file=sys.stderr)
        return 1
    os.rename(tmp, dest)
    size_mb = os.path.getsize(dest) / 1e6
    print(f"backup ok: {dest} ({size_mb:.1f} MB, integrity ok)")

    # retention — newest N survive
    backups = sorted(
        f for f in os.listdir(BACKUP_DIR)
        if f.startswith("custom-") and f.endswith(".db")
    )
    for old in backups[:-args.keep] if len(backups) > args.keep else []:
        os.remove(os.path.join(BACKUP_DIR, old))
        print(f"pruned: {old}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
