#!/usr/bin/env python3
"""NAREX-1 — export DB-only data layers to scraper/data for repo backup.

The boot sync (src/lib/pipeline/sync.ts) rebuilds Character rows from the
scraper/data JSONs, but two researched layers live ONLY in the DB (they are
carried across rebuilds via existingRows):
  - narrative   the 26-field story bibles (10.4 MB, 1,889 characters)
  - fanScore/fanData  the researched fan ledger (fan-scores.json was removed
    from scraper/data after the research landed)

A repo backup without these exports cannot reconstruct full characters on a
fresh clone. This script exports both, byte-exact (narrative/fanData are
stored as their raw JSON strings; the restore side parses them back).

sync.ts is patched to gap-fill from these exports when the DB carries
nothing (existing DB values always win).

Usage: python3 scripts/export-db-only.py
"""
import json
import os
import sqlite3

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.path.join(ROOT, 'db', 'custom.db')
OUT_DIR = os.path.join(ROOT, 'scraper', 'data')


def atomic_write(path, obj):
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(obj, f)
    os.replace(tmp, path)


def main():
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row

    narratives = {}
    rows = db.execute(
        "select slug, narrative from Character "
        "where narrative is not null and narrative != ''").fetchall()
    bad = 0
    for r in rows:
        try:
            json.loads(r['narrative'])  # validate; store raw string anyway
        except Exception:
            bad += 1
        narratives[r['slug']] = r['narrative']
    atomic_write(os.path.join(OUT_DIR, 'narratives-export.json'), narratives)
    print(f'narratives-export.json: {len(narratives)} entries, '
          f'{bad} non-JSON (stored raw), '
          f'{os.path.getsize(os.path.join(OUT_DIR, "narratives-export.json"))/1e6:.1f}MB')

    fan = {}
    rows = db.execute(
        "select slug, fanScore, fanData from Character "
        "where fanScore is not null and fanScore > 0").fetchall()
    for r in rows:
        fan[r['slug']] = {
            'fanScore': r['fanScore'],
            'fanData': r['fanData'],  # raw JSON string or null
        }
    atomic_write(os.path.join(OUT_DIR, 'fan-export.json'), fan)
    print(f'fan-export.json: {len(fan)} entries, '
          f'{os.path.getsize(os.path.join(OUT_DIR, "fan-export.json"))/1e6:.2f}MB')
    db.close()


if __name__ == '__main__':
    main()
