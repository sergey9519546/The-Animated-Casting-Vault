#!/usr/bin/env python3
"""fix-gallery-refs.py — repair the 2,871 dead gallery srcs.

Two legacy forms in wiki-images.json (and mirrored in the DB gallery column)
point at files that were never placed on disk:
  flat: /characters/gallery/<slug>-N.jpg   (disk layout: <slug>/N.jpg)
  wN:   /characters/gallery/<slug>/wN.jpg  (disk layout: <slug>/N.jpg)

Fix: rewrite both to the on-disk subdir form WHEN the target exists;
drop the entry otherwise (an onError placeholder for a file that will never
exist is dishonest — the look-count labels must reflect real art only).
Idempotent: already-correct srcs are left untouched.
"""
import json, os, re, sqlite3, sys

ROOT = '/home/z/my-project'
WIKI = os.path.join(ROOT, 'scraper/data/wiki-images.json')
GAL = os.path.join(ROOT, 'public/characters/gallery')
DB = os.path.join(ROOT, 'db/custom.db')

FLAT = re.compile(r'^/characters/gallery/([a-z0-9-]+)-(\d+)\.jpg$')
WN = re.compile(r'^/characters/gallery/([a-z0-9-]+)/w(\d+)\.jpg$')

def target_for(src: str):
    """Return the corrected src if a rewrite is needed and the target exists,
    'DROP' if the src is dead and unfixable, or None if already fine."""
    m = FLAT.match(src) or WN.match(src)
    if not m:
        return None  # not a legacy gallery ref (external URL or other path)
    slug, n = m.group(1), m.group(2)
    cand = f'/characters/gallery/{slug}/{n}.jpg'
    if os.path.exists(os.path.join(ROOT, 'public', cand.lstrip('/'))):
        return cand
    # unfixable — file never placed on disk in any form
    return 'DROP' if src.startswith('/characters/gallery/') else None

stats = {'rewritten': 0, 'dropped': 0, 'kept': 0, 'external': 0}

# ---- 1. wiki-images.json (the boot-sync source of truth) ----
wiki = json.load(open(WIKI))
for slug, rec in wiki.items():
    imgs = rec.get('images')
    if not isinstance(imgs, list):
        continue
    out = []
    for w in imgs:
        if not isinstance(w, dict) or not isinstance(w.get('src'), str):
            continue
        t = target_for(w['src'])
        if t is None:
            stats['external' if w['src'].startswith('http') else 'kept'] += 1
            out.append(w)
        elif t == 'DROP':
            stats['dropped'] += 1
        else:
            w['src'] = t
            stats['rewritten'] += 1
            out.append(w)
    rec['images'] = out
json.dump(wiki, open(WIKI, 'w'), separators=(',', ':'))
print('wiki-images.json:', stats)

# ---- 2. DB gallery column (the running app's data) ----
db_stats = {'rewritten': 0, 'dropped': 0, 'rows': 0}
con = sqlite3.connect(DB)
cur = con.cursor()
cur.execute('SELECT slug, gallery FROM Character WHERE gallery IS NOT NULL AND gallery != \'[]\'')
for slug, raw in cur.fetchall():
    try:
        gal = json.loads(raw)
    except Exception:
        continue
    if not isinstance(gal, list) or not gal:
        continue
    out, changed = [], False
    for g in gal:
        if not isinstance(g, dict) or not isinstance(g.get('src'), str):
            out.append(g); continue
        t = target_for(g['src'])
        if t is None:
            out.append(g)
        elif t == 'DROP':
            changed = True; db_stats['dropped'] += 1
        else:
            g['src'] = t; changed = True; db_stats['rewritten'] += 1
            out.append(g)
    if changed:
        cur.execute('UPDATE Character SET gallery=? WHERE slug=?', (json.dumps(out), slug))
        db_stats['rows'] += 1
con.commit()

# ---- 3. verify: zero dead refs remain ----
dead = 0
cur.execute('SELECT gallery FROM Character WHERE gallery IS NOT NULL AND gallery != \'[]\'')
for (raw,) in cur.fetchall():
    for g in json.loads(raw):
        src = g.get('src', '')
        if src.startswith('/characters/') and not os.path.exists(os.path.join(ROOT, 'public', src.lstrip('/'))):
            dead += 1
con.close()
print('DB:', db_stats)
print('remaining dead local refs:', dead)
sys.exit(0 if dead == 0 else 1)
