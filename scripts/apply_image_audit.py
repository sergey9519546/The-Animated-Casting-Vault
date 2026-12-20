#!/usr/bin/env python3
"""Apply the image-audit verdict: remove wrong portraits, prune manifest, mark requeue reasons."""
import json, os, sqlite3

ROOT = '/home/z/my-project'
PUB = os.path.join(ROOT, 'public/characters')
MANIFEST = os.path.join(ROOT, 'scraper/data/images.json')
AUDIT = os.path.join(ROOT, 'scraper/data/image-audit.json')

# Confident wrong picks: wrong character / toy-merch / poster / group shot /
# live-action / production sketch / meme — verified visually + VLM where it ran.
WRONG = [
    'agent-bennett', 'amanda-waller', 'aquagirl', 'aquaman-arthur-curry', 'atom-ray-palmer',
    'atomic-skull', 'batman-bruce-wayne', 'big-barda', 'black-mask', 'captain-atom', 'bizarro',
    'chelsea-cunningham', 'commissioner-james-gordon', 'darkseid', 'deadshot', 'dr-fate',
    'dr-leslie-thompkins', 'firefly-garfield-lynns', 'granny-goodness', 'green-lantern-hal-jordan',
    'hippolyta', 'hugo-strange', 'inza', 'isis', 'jack-ryder', 'joker', 'jonathan-kent',
    'killer-croc-waylon-jones', 'killer-frost', 'king-faraday', 'lois-lane', 'lobo', 'maven',
    'mayor-hamilton-hill', 'max-gibson', 'ra-s-al-ghul', 'red-claw', 's-t-r-i-p-e', 'shade',
    'shadow-thief', 'snapper-carr', 'solomon-grundy', 'two-face-harvey-dent', 'ubu',
    'ventriloquist-and-scarface',
]

audit = json.load(open(AUDIT)) if os.path.exists(AUDIT) else {}
manifest = json.load(open(MANIFEST))
db = sqlite3.connect(os.path.join(ROOT, 'db/custom.db'))

removed, kept = [], []
for slug in WRONG:
    p = os.path.join(PUB, f'{slug}.jpg')
    reason = audit.get(slug, {}).get('reason') or 'visual audit: wrong subject/merch/poster'
    if os.path.exists(p):
        os.remove(p)
        removed.append(slug)
    else:
        kept.append(slug)
    if slug in manifest:
        manifest[slug] = {**manifest[slug], 'requeued': reason, 'url': ''}
json.dump(manifest, open(MANIFEST, 'w'))

n = db.execute("UPDATE Character SET hasImage=0, imagePath=NULL WHERE slug IN (%s)" % ','.join('?'*len(removed)), removed)
db.commit()
print(f"removed {len(removed)} files; not-on-disk: {kept}")
print(f"DB hasImage revoked for {n.rowcount} rows; manifest now {len(manifest)} entries")
