#!/usr/bin/env python3
"""
build-voice-cast.py — extract the voice-actor credits from the BTVA manifest
into a sync-ready artifact.

The vault was built FROM behindthevoiceactors.com, but sync deliberately
dropped the one column BTVA exists for: who voiced whom. For an animated-
casting library the voice cast is the casting record itself (Conroy, Hamill,
LaMarr ...), so this revives it as a first-class data layer.

Input : scraper/data/characters-merged.json
        (appearances[].vas[] + otherVaCount per show)
Output: scraper/data/voice-cast.json
        { vaultSlug: {
            cast: [{ name, shows: [{show, showName}], count }],
            otherCount: n          # summed "other VA" credits (stand-ins,
        } }                         #  singing voices) shown as "+N more"

Slug computation replicates src/lib/pipeline/sync.ts EXACTLY (slugify of
canonicalName + first-seen counter, aggregate cast pages skipped) so keys
match Character.slug rows 1:1. Deterministic; no network.

Run: python3 scraper/build-voice-cast.py
"""
import json
import os
import re
from collections import OrderedDict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MERGED = os.path.join(ROOT, 'scraper', 'data', 'characters-merged.json')
OUT = os.path.join(ROOT, 'scraper', 'data', 'voice-cast.json')

SHOW_ORDER = {
    'btas': 1, 'motp': 2, 'stas': 3, 'spiderman': 4, 'tnba': 5, 'subzero': 6,
    'beyond': 7, 'rotj': 7.5, 'jl': 8, 'motb': 8.5, 'batman2004': 9, 'jlu': 10,
    'bvd': 10.5, 'brainiac': 11,
}

SKIP_VA = {'', 'no voice actor', 'n/a', 'none', 'unknown', 'various'}


def slugify(name: str) -> str:
    s = re.sub(r'[^a-z0-9]+', '-', name.lower())
    s = re.sub(r'^-+|-+$', '', s)
    s = re.sub(r'--+', '-', s)
    return s[:60] or 'character'


def is_aggregate_cast_page(name: str) -> bool:
    return bool(re.search(r'\bcharacters$', str(name or '').strip().lower()))


def main():
    with open(MERGED, encoding='utf-8') as f:
        merged = json.load(f)

    slug_count = {}
    out = {}
    matched = unmatched = 0

    for c in merged:
        canonical = c.get('canonicalName') or ''
        if not canonical.strip() or is_aggregate_cast_page(canonical):
            continue
        base = slugify(canonical)
        n = slug_count.get(base, 0)
        slug_count[base] = n + 1
        slug = base if n == 0 else f'{base}-{n + 1}'

        vas = {}       # name -> {show, showName} set (ordered)
        other = 0
        for a in c.get('appearances', []):
            for v in a.get('vas', []):
                name = str(v or '').strip()
                if name.lower() in SKIP_VA:
                    continue
                entry = vas.setdefault(name, OrderedDict())
                key = a.get('show') or 'other'
                entry[key] = a.get('showName') or key
            oc = a.get('otherVaCount')
            if isinstance(oc, int) and oc > 0:
                other += oc

        if not vas:
            continue
        cast = []
        for name, shows in vas.items():
            show_list = [
                {'show': k, 'showName': nm}
                for k, nm in sorted(shows.items(), key=lambda kv: (SHOW_ORDER.get(kv[0], 99), kv[0]))
            ]
            cast.append({'name': name, 'shows': show_list, 'count': len(show_list)})
        cast.sort(key=lambda x: (-x['count'], x['name'].lower()))
        out[slug] = {'cast': cast, 'otherCount': other}
        matched += 1

    tmp = OUT + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    os.replace(tmp, OUT)

    # sanity: every key must exist as a DB row
    import sqlite3
    con = sqlite3.connect(os.path.join(ROOT, 'db', 'custom.db'))
    db_slugs = {r[0] for r in con.execute('SELECT slug FROM Character')}
    con.close()
    dead = [s for s in out if s not in db_slugs]
    total_vas = len({v['name'] for e in out.values() for v in e['cast']})
    top = sorted(
        ((s, e['cast'][0]['name'], len(e['cast'])) for s, e in out.items() if e['cast']),
        key=lambda x: -x[2],
    )[:5]
    print(f'[voice-cast] {len(out)} characters, {total_vas} distinct VAs, '
          f'other-credits total {sum(e["otherCount"] for e in out.values())}')
    print(f'[voice-cast] dead slugs (must be 0): {dead[:10]}')
    for s, name, n in top:
        print(f'[voice-cast]   {s}: {n} VAs, lead {name}')


if __name__ == '__main__':
    main()
