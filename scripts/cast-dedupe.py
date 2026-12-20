#!/usr/bin/env python3
"""
cast-dedupe.py — one cast row per character per story.

THE PROBLEM
  cast-relink.py reconnects name-variant cast entries to vault slugs
  ("Det. Harvey Bullock" AND "Detective Bullock" in one episode; "Superman /
  Clark Kent" AND "Young Superman"). Semantically right — same vault character
  — but it leaves some episodes with the SAME slug twice in one cast list.
  Symptoms: React duplicate-key warnings in the Stories cast rows, the same
  dossier linked twice, and co-occurrence/filmography consumers having to
  defensively dedupe. A cast list should carry each character once.

THE PASS
  For every episode cast list (template + final + DB), merge entries that
  share a non-empty slug: keep the FIRST occurrence (billing order — it is the
  richer entry in every current case) and absorb from the duplicates:
    focus   := kept.focus OR dup.focus      (a focus credit on any variant counts)
    role    := kept.role    OR dup.role      (first non-empty wins)
    roleType:= kept.roleType OR dup.roleType
    want    := kept.want    OR dup.want
  Display-only entries (no slug) are never merged — repeats there are
  legitimately different performances.

  Dual-writes exactly like every other cast mutation in this house:
    episodes-template.json (the file the dev sync prefers for cast)
    episodes-final.json   (the boot-sync fallback, slug + canonical name)
    db/custom.db          (Episode.characters, so the running server sees it)
  then the caller triggers the admin sync so the Episode table + caches
  rebuild from the now-clean files.

Usage:
  python3 scripts/cast-dedupe.py --dry    # report only
  python3 scripts/cast-dedupe.py          # write everything
"""
import json
import sqlite3
import sys

ROOT = '/home/z/my-project'
TPL = f'{ROOT}/scraper/data/episodes/episodes-template.json'
FIN = f'{ROOT}/scraper/data/episodes/episodes-final.json'
DB = f'{ROOT}/db/custom.db'


def merge_cast(cast):
    """Merge same-slug entries; returns (merged_list, merge_count)."""
    seen = {}
    out = []
    merges = []
    for c in cast:
        slug = c.get('slug')
        if not slug:
            out.append(c)  # display-only names never merge
            continue
        if slug not in seen:
            seen[slug] = len(out)
            out.append(dict(c))  # copy — never mutate the author's object
        else:
            kept = out[seen[slug]]
            donor_name = c.get('name')
            if c.get('focus') and not kept.get('focus'):
                kept['focus'] = True
            for f in ('role', 'roleType', 'want'):
                if not kept.get(f) and c.get(f):
                    kept[f] = c[f]
            merges.append((slug, donor_name, kept.get('name')))
    return out, merges


def main():
    dry = '--dry' in sys.argv

    tpl = json.load(open(TPL))
    fin = json.load(open(FIN))
    fin_eps = fin['episodes']

    all_merges = []
    changed_ids = set()

    for ep in tpl:
        merged, m = merge_cast(ep.get('characters', []))
        if m:
            ep['characters'] = merged
            changed_ids.add(ep['id'])
            all_merges.extend((ep['id'], *x) for x in m)
    for ep in fin_eps:
        merged, m = merge_cast(ep.get('characters', []))
        if m:
            ep['characters'] = merged
            changed_ids.add(ep['id'])

    print(f'episodes with same-slug cast merges: {len(changed_ids)}')
    for eid, slug, gone, kept in all_merges:
        print(f'  {eid}: "{gone}" merged into "{kept}" ({slug})')

    if dry:
        print('(dry run — nothing written)')
        return

    json.dump(tpl, open(TPL, 'w'), indent=1, ensure_ascii=False)
    json.dump(fin, open(FIN, 'w'), indent=1, ensure_ascii=False)

    db = sqlite3.connect(DB)
    n_db = 0
    for (eid, raw) in db.execute('select id, characters from Episode'):
        cast = json.loads(raw or '[]')
        merged, m = merge_cast(cast)
        if m:
            db.execute('update Episode set characters = ? where id = ?',
                       (json.dumps(merged), eid))
            n_db += 1
    db.commit()
    db.close()
    print(f'db rows updated: {n_db}')
    print('files written: episodes-template.json, episodes-final.json')
    print('next: curl -s -X POST localhost:3000/api/admin/pipeline '
          "-H 'content-type: application/json' -d '{\"job\":\"sync\"}'")


if __name__ == '__main__':
    main()
