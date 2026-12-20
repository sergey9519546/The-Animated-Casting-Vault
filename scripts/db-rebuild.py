#!/usr/bin/env python3
"""Rebuild db/custom.db from the corrupt snapshot (row-by-row salvage),
reconstructing the lost Character rowid 1680 (Jack Haley) from the Nov-23
backup + the fb-113 narrgen chunk narrative."""
import json
import os
import sqlite3
import sys
import time

DB_DIR = "/home/z/my-project/db"
SRC = os.path.join(DB_DIR, "custom.db.bak-corrupt-20261209")
BAK = os.path.join(DB_DIR, "custom.db.bak-unslop-data")
DST = os.path.join(DB_DIR, "custom.db.new")
CHUNK = "/home/z/my-project/scraper/data/narr2-work/chunks/fb-113/jack-haley.json"
TROPES = "/home/z/my-project/scraper/data/tropes.json"
LOST_ROWID = 1680

def main():
    if os.path.exists(DST):
        os.remove(DST)
    src = sqlite3.connect(f"file:{SRC}?mode=ro", uri=True)
    dst = sqlite3.connect(DST)
    dst.execute("PRAGMA journal_mode=OFF")
    dst.execute("PRAGMA synchronous=OFF")

    # 1. schema: replay sqlite_master DDL in creation order
    ddl = src.execute(
        "SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid"
    ).fetchall()
    for typ, name, sql in ddl:
        dst.execute(sql)
    print(f"schema objects replayed: {len(ddl)}")

    # 2. build the Jack Haley replacement row
    bcon = sqlite3.connect(f"file:{BAK}?mode=ro", uri=True)
    bcols = [r[1] for r in bcon.execute("PRAGMA table_info(Character)")]
    brow = dict(zip(bcols, bcon.execute(
        "SELECT * FROM Character WHERE name='Jack Haley'").fetchone()))
    bcon.close()
    narr = json.load(open(CHUNK))
    jack = dict(brow)  # keep only columns that exist in current schema
    dcols = [r[1] for r in src.execute("PRAGMA table_info(Character)")]
    jack = {k: v for k, v in jack.items() if k in dcols}
    jack["narrative"] = json.dumps(narr, ensure_ascii=False)
    jack["updatedAt"] = int(time.time() * 1000)
    # trope marks for jack-haley, if the curated pool has any
    tropes_val = "[]"
    try:
        tp = json.load(open(TROPES))
        blob = json.dumps(tp)
        if '"jack-haley"' in blob:
            # find any per-character marks entry
            if isinstance(tp, dict):
                for k, v in tp.items():
                    if k.lower() == "jack-haley":
                        tropes_val = json.dumps(v, ensure_ascii=False)
                        break
            print("NOTE: jack-haley found in tropes.json — inspect manually")
    except Exception as e:
        print("tropes.json check skipped:", e)
    jack["tropes"] = tropes_val
    print("Jack Haley rebuilt fields:", {k: (v[:60] + "..." if isinstance(v, str) and len(v) > 60 else v) for k, v in jack.items() if k in ("id", "slug", "name", "narrative", "tropes", "voiceCast", "relationships", "updatedAt")})

    # 3. copy data table by table
    tables = [r[0] for r in src.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
    report = {}
    for t in tables:
        cols = [r[1] for r in src.execute(f'PRAGMA table_info("{t}")')]
        collist = ",".join(f'"{c}"' for c in cols)
        ph = ",".join("?" * len(cols))
        n, bad = 0, 0
        cnt = src.execute(f'SELECT count(*) FROM "{t}"').fetchone()[0]
        if t == "Character":
            # unordered walk is the only reliable read path on the shuffled
            # btree (direct rowid seeks return None); it yields exactly the
            # 1888 readable rows, missing only LOST_ROWID.
            try:
                rows = src.execute(
                    f'SELECT rowid,{collist} FROM "Character"'
                ).fetchall()
            except sqlite3.DatabaseError as e:
                print("WARN Character full walk failed:", e)
                rows = []
                bad += 1
            for row in rows:
                dst.execute(
                    f'INSERT INTO "Character"(rowid,{collist}) VALUES(?,{ph})',
                    (row[0],) + tuple(row[1:]),
                )
                n += 1
            # lost row at its original rowid
            jcols = list(jack.keys())
            jph = ",".join("?" * len(jcols))
            dst.execute(
                f'INSERT INTO "Character"(rowid,{",".join(jcols)}) VALUES({LOST_ROWID},{jph})',
                tuple(jack[k] for k in jcols),
            )
            n += 1
            report[t] = (n, bad)
        elif cnt == 0:
            report[t] = (0, 0)
        else:
            try:
                rows = src.execute(f'SELECT rowid,{collist} FROM "{t}"').fetchall()
                for r in rows:
                    dst.execute(
                        f'INSERT INTO "{t}"(rowid,{collist}) VALUES(?,{ph})',
                        (r[0],) + tuple(r[1:]),
                    )
                n = len(rows)
            except sqlite3.DatabaseError as e:
                print(f'WARN {t}: bulk read failed ({e}), falling back row-by-row')
                maxr = src.execute(f'SELECT max(rowid) FROM "{t}"').fetchone()[0]
                for rid in range(1, maxr + 1):
                    try:
                        row = src.execute(
                            f'SELECT rowid,{collist} FROM "{t}" WHERE rowid=?', (rid,)
                        ).fetchone()
                    except sqlite3.DatabaseError:
                        bad += 1
                        continue
                    if row is None:
                        continue
                    dst.execute(
                        f'INSERT INTO "{t}"(rowid,{collist}) VALUES(?,{ph})',
                        (row[0],) + tuple(row[1:]),
                    )
                    n += 1
            report[t] = (n, bad)
    print("copy report:", report)
    dst.commit()

    # 4. verify
    ic = dst.execute("PRAGMA integrity_check").fetchall()
    print("integrity_check:", ic[:3])
    checks = {}
    checks["Character"] = dst.execute("SELECT count(*) FROM Character").fetchone()[0]
    checks["named"] = dst.execute("SELECT count(*) FROM Character WHERE roleClass != 'extra'").fetchone()[0]
    checks["extras"] = dst.execute("SELECT count(*) FROM Character WHERE roleClass = 'extra'").fetchone()[0]
    checks["Episode"] = dst.execute("SELECT count(*) FROM Episode").fetchone()[0]
    checks["withBibles"] = dst.execute("SELECT count(*) FROM Character WHERE narrative LIKE '%\"logline\"%'").fetchone()[0]
    checks["portraits"] = dst.execute("SELECT count(*) FROM Character WHERE hasImage = 1").fetchone()[0]
    checks["voiceCast"] = dst.execute("SELECT count(*) FROM Character WHERE voiceCast IS NOT NULL AND voiceCast != 'null' AND voiceCast != ''").fetchone()[0]
    checks["jack"] = dst.execute("SELECT name, substr(narrative,1,40) FROM Character WHERE rowid=1680").fetchone()
    print("verify:", json.dumps(checks, ensure_ascii=False, default=str))
    src.close()
    dst.close()

if __name__ == "__main__":
    main()
