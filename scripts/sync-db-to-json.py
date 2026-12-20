#!/usr/bin/env python3
"""CHARDATA-1 steward: reconcile backstories.json from db/custom.db.

The boot sync rebuilds Character rows from backstories.json, so any
personality/proDescription that lives only in the DB would be wiped at the
next devserver restart. This merges DB values INTO the JSON for entries where
the JSON lacks them (never overwrites existing JSON text), using the same
SLUG_FALLBACKS resolution as scripts/personality-fill.mjs and
src/lib/pipeline/sync.ts. Atomic-ish write: tmp + rename.
"""
import json
import os
import sqlite3

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.path.join(ROOT, 'db', 'custom.db')
BS_PATH = os.path.join(ROOT, 'scraper', 'data', 'backstories.json')

# must agree with personality-fill.mjs / sync.ts
SLUG_FALLBACKS = {
    'luminus-2': 'luminus',
    'red-hood-2': 'red-hood',
    'spider-man-peter-parker-2': 'spider-man-peter-parker',
}


def write_target_key(slug, backstories):
    fb = SLUG_FALLBACKS.get(slug)
    if fb and fb in backstories:
        return fb
    return slug


def main():
    db = sqlite3.connect(DB_PATH)
    with open(BS_PATH, 'r', encoding='utf-8') as f:
        bs = json.load(f)

    set_p = set_d = created = 0
    rows = db.execute(
        'select slug, personality, proDescription from Character '
        "where (personality is not null and personality != '') "
        "   or (proDescription is not null and proDescription != '')"
    ).fetchall()
    for slug, per, pro in rows:
        key = write_target_key(slug, bs)
        if key not in bs:
            continue  # sync.ts creates these entries itself; do not invent
        entry = bs[key]
        if per and not entry.get('personality'):
            entry['personality'] = per
            set_p += 1
        if pro and not entry.get('proDescription'):
            entry['proDescription'] = pro
            set_d += 1

    tmp = BS_PATH + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(bs, f, indent=1)
    os.replace(tmp, BS_PATH)
    print(f'reconcile ok: personality merged {set_p}, proDescription merged {set_d}')

    # verify
    with open(BS_PATH, 'r', encoding='utf-8') as f:
        bs2 = json.load(f)
    gap_p = gap_d = 0
    for slug, per, pro in rows:
        key = write_target_key(slug, bs2)
        e = bs2.get(key) if key else None
        if not e:
            continue
        if per and not e.get('personality'):
            gap_p += 1
        if pro and not e.get('proDescription'):
            gap_d += 1
    print(f'post-check gaps: personality {gap_p}, proDescription {gap_d}')


if __name__ == '__main__':
    main()
