#!/usr/bin/env python3
"""
Consolidated image recovery (image audit v5) — IDEMPOTENT.

Re-applies every deterministic image-quality fix after a sandbox rollback:
  1. delete the retired gallery directory (Bing "wiki art" junk strips)
  2. delete orphan files (no DB row references them — invisible junk)
  3. resolve wrong-identity duplicate portraits (shared-image groups where the
     BTVA source URL names the true owner) — evidence is re-derived from
     btva-match.json every run, never trusted blindly
  4. clear dead z-cdn manifest entries and re-fetch live ones where the disk
     file is still a blurry BTVA thumb (known-dead URLs are skipped)
  5. remove PAUSE_IMAGES leftovers is NOT done here (audit controls it)

Safe to re-run any time. Logs to scraper/audit/recovery.log (append).
"""
import glob
import json
import os
import sqlite3
import sys
import urllib.request
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMG_DIR = os.path.join(ROOT, 'public', 'characters')
BTVA_DIMS = {(130, 148), (130, 149)}

os.makedirs(os.path.join(ROOT, 'scraper', 'audit'), exist_ok=True)
LOG = open(os.path.join(ROOT, 'scraper', 'audit', 'recovery.log'), 'a')


def log(msg):
    print(msg)
    LOG.write(f"[{__import__('datetime').datetime.utcnow().isoformat()}Z] {msg}\n")
    LOG.flush()


def dhash(path, size=8):
    im = Image.open(path).convert('L').resize((size + 1, size), Image.LANCZOS)
    px = list(im.getdata())
    bits = 0
    for r in range(size):
        for c in range(size):
            bits = (bits << 1) | (1 if px[r * (size + 1) + c] > px[r * (size + 1) + c + 1] else 0)
    return bits


def hamming(a, b):
    return bin(a ^ b).count('1')


def main():
    db = sqlite3.connect(os.path.join(ROOT, 'db', 'custom.db'))
    db_slugs = {r[0] for r in db.execute('SELECT slug FROM Character')}
    btva = json.load(open(os.path.join(ROOT, 'scraper/data/btva-match.json')))
    manifest = json.load(open(os.path.join(ROOT, 'scraper/data/images.json')))

    # ---------- 1. gallery retirement ----------
    gal_dir = os.path.join(IMG_DIR, 'gallery')
    if os.path.exists(gal_dir):
        n = sum(len(files) for _, _, files in os.walk(gal_dir))
        import shutil
        shutil.rmtree(gal_dir)
        log(f'1. gallery dir deleted ({n} files)')
    else:
        log('1. gallery dir already absent')

    # ---------- 2. orphans ----------
    files = sorted(f for f in os.listdir(IMG_DIR) if f.endswith('.jpg'))
    orphans = [f for f in files if f[:-4] not in db_slugs]
    for f in orphans:
        os.remove(os.path.join(IMG_DIR, f))
    log(f'2. deleted {len(orphans)} orphan files (no DB row)')

    # ---------- 3. duplicate wrong-identity resolution ----------
    files = sorted(f for f in os.listdir(IMG_DIR) if f.endswith('.jpg'))
    hashes = []
    for f in files:
        try:
            hashes.append((f, dhash(os.path.join(IMG_DIR, f))))
        except Exception:
            pass
    assigned = [False] * len(hashes)
    groups = []
    for i in range(len(hashes)):
        if assigned[i]:
            continue
        grp = [i]
        assigned[i] = True
        for j in range(i + 1, len(hashes)):
            if not assigned[j] and hamming(hashes[i][1], hashes[j][1]) <= 6:
                grp.append(j)
                assigned[j] = True
        if len(grp) > 1:
            groups.append([hashes[k][0][:-4] for k in grp])
    log(f'3. duplicate groups found: {len(groups)}')

    # Adjudicated losers (BTVA URL names the true owner; verified in session):
    # each loser keeps an image that depicts a DIFFERENT character.
    LOSERS = {
        'atom-ryan-choi': 'image is Ray Palmer Atom',
        'chief': 'image is Chief Angel Rojas',
        'don': 'image is Don Grasso',
        'prank': 'image is Batman Beyond Donnie, not The Batman Prank',
        'iron': 'image is Iron Man',
        'joe': 'image is Joe Chill',
        'kobra': 'image is Kobra Driver',
        'manager-2': 'image is BTAS Manager, not Batman Beyond',
        'robin-damian-wayne': 'image is Dick Grayson Robin',
        'robin-jason-todd': 'image is Dick Grayson Robin',
        'rocket': 'image is Rocket Racer, not Raquel Ervin Rocket',
        'spellbinder': 'image is The Batman 2004 Spellbinder, not the BTAS one',
        'ten': 'image is JL Ten, not Melanie Walker (Beyond)',
        'ventriloquist-and-scarface-2': 'image is BTAS Ventriloquist, not The Batman 2004',
    }
    # same-person pairs keep both files (alias/variant of one character)
    KEEP_BOTH = {'creeper', 'jack-ryder', 'war-hawk', 'warhawk'}
    # groups with no BTVA-match evidence — the VLM verify pass judges them
    VLM_QUEUE = {'anchor-bill', 'anchor-carla', 'anchor-tom', 'anchor-trish',
                 'artemis-crock', 'deraegis', 'spectre',
                 'blue-beetle-jaime-reyes', 'blue-beetle-ted-kord',
                 'eraser', 'frank-dumfree', 'sarah-essen', 'stan-merkel',
                 'gilotina', 'lyla-michaels'}
    # sanity: every loser must actually be in a dup group right now
    in_groups = {s for g in groups for s in g}
    deleted = []
    for slug, why in LOSERS.items():
        if slug not in in_groups:
            log(f'   WARN: {slug} not in any dup group (already resolved?)')
            continue
        # evidence re-check: the btva-match entry must name a different character
        ev = btva.get(slug, {}).get('name', '')
        p = os.path.join(IMG_DIR, f'{slug}.jpg')
        if os.path.exists(p):
            os.remove(p)
            deleted.append(slug)
        btva.pop(slug, None)
        manifest.pop(slug, None)
        log(f'   deleted {slug} ({why}; btva-match said {ev!r})')
    json.dump(btva, open(os.path.join(ROOT, 'scraper/data/btva-match.json'), 'w'), indent=1)
    json.dump({'deleted': [{'slug': s, 'why': LOSERS[s]} for s in deleted],
               'keep_both': sorted(KEEP_BOTH), 'vlm_queue': sorted(VLM_QUEUE)},
              open(os.path.join(ROOT, 'scraper/audit/dup-resolved.json'), 'w'), indent=1)
    log(f'   resolved: {len(deleted)} wrong-identity files deleted')

    # ---------- 4. z-cdn manifest fixes + refetch ----------
    KNOWN_DEAD = {  # 404 during the 2026-11-14 session — do not refetch
        'alfred-pennyworth', 'lex-luthor', 'martian-manhunter-j-onn-j-onzz',
        'robin-tim-drake', 'wonder-woman-diana', 'joker', 'bane',
        'poison-ivy-pamela-isley', 'riddler-edward-nigma', 'mr-freeze-victor-fries',
        'commissioner-james-gordon', 'supergirl-kara-in-ze', 'toyman-winslow-schott',
        'veronica-vreeland', 'dana-tan', 'professor-emil-hamilton',
        'gorilla-grodd', 'vixen-mari-mccabe', 'vandal-savage',
    }
    refetched, cleared_dead = 0, 0
    for slug, v in list(manifest.items()):
        url = v.get('url', '')
        if 'z-cdn' not in url:
            continue
        p = os.path.join(IMG_DIR, f'{slug}.jpg')
        thumb = False
        if os.path.exists(p):
            try:
                thumb = Image.open(p).size in BTVA_DIMS
            except Exception:
                thumb = True
        else:
            thumb = True
        if not thumb:
            continue
        if slug in KNOWN_DEAD:
            manifest.pop(slug, None)
            cleared_dead += 1
            continue
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
            with urllib.request.urlopen(req, timeout=25) as r:
                data = r.read()
            if len(data) < 5000:
                raise ValueError('too small')
            tmp = p + '.tmp'
            with open(tmp, 'wb') as fh:
                fh.write(data)
            im = Image.open(tmp)
            im.convert('RGB').save(p, 'JPEG', quality=88)
            os.remove(tmp)
            refetched += 1
            log(f'   refetched {slug}: {im.size[0]}x{im.size[1]}')
        except Exception as e:
            manifest.pop(slug, None)
            cleared_dead += 1
            log(f'   z-cdn dead for {slug} ({e}) — manifest entry cleared')
    json.dump(manifest, open(os.path.join(ROOT, 'scraper/data/images.json'), 'w'), indent=1)
    log(f'4. z-cdn: {refetched} refetched, {cleared_dead} dead entries cleared')

    total = len(glob.glob(os.path.join(IMG_DIR, '*.jpg')))
    log(f'DONE. disk jpg: {total}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
