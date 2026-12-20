#!/usr/bin/env python3
"""
Purge contaminated character images.

Root cause: the fallback Bing image-search step (wiki-images pipeline) grabbed
product/stock/vehicle/news photos for some characters — e.g. Terry McGinnis got
Yamaha Lexi scooter ads, Amanda Waller got satellite photos of Earth, Batgirl
got a QR code, Big Barda got a Mercedes.

Tier-A hosts can NEVER hold correct animation character art (marketplaces,
stock photos/vectors, vehicle sites, actor fan-casting, blog hotlinks) → purge.
Tier-B hosts are social/press sites that MIGHT be right → keep, flag for the
VLM visual audit. Trusted hosts (tvtropes/dcanimated/btva/wikia/comicvine/
tvmaze/wixmp/animecharactersdatabase) → keep.

Files touched:
  - scraper/data/wiki-images.json   (remove Tier-A entries)
  - scraper/data/gallery.json       (remove Tier-A entries — sync.ts pulls
                                     its wiki entries into the DB gallery)
  - public/characters/**            (delete Tier-A files)
  - public/characters/{slug}.jpg    (mains whose hash matches a purged file:
                                     promote a trusted local image or delete
                                     so the UI falls back to btvaImage)

Run: python3 scraper/purge-bad-images.py [--apply]
"""
import json, hashlib, os, shutil, sys
from datetime import datetime
from urllib.parse import urlparse
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WIKI_FILE = os.path.join(ROOT, 'scraper', 'data', 'wiki-images.json')
GALLERY_FILE = os.path.join(ROOT, 'scraper', 'data', 'gallery.json')
REPORT_FILE = os.path.join(ROOT, 'scraper', 'audit', 'image-purge-report.json')
DRY_RUN = '--apply' not in sys.argv

TIER_A_HOSTS = (
    'oto.com', 'astraotoshop.com', 'fasterwheeler.com',          # vehicles
    'amazon.com', 'ebayimg.com', 'ebay.com',                      # marketplaces
    'vecteezy.com', 'dreamstime.com', 'istockphoto.com',          # stock art
    'shutterstock.com', 'alamy.com', '123rf.com',
    'mycast.io',                                                  # actor fan-casting
    's3.amazonaws.com',                                           # random buckets
    'photobucket.com', 'fotolia.com', 'depositphotos.com',
    'pixabay.com', 'hdnux.com', 'comunidadism.es',               # stock/news photos
    'fullworks-production', 'freevector-images',                  # vector stock
    'blogspot.com',                                               # blog hotlinks (camera photos, logos)
    '1stdibscdn.com',                                             # art marketplace (aerial photography prints)
)
TIER_B_HOSTS = (
    'pinimg.com', 'ytimg.com', 'redd.it', 'reddit.com',
    'cbrimages.com', 'srcdn.com', 'colliderimages.com',
    'choicefineart.com',
    'wallpapers.com', 'wallpapercave.com', 'wordpress.com',
)
TRUSTED_HOSTS = (
    'tvtropes.org', 'dcanimated.com', 'behindthevoiceactors.com',
    'wikia.nocookie.net', 'comicvine.gamespot.com', 'tvmaze.com',
    'wixmp.com', 'animecharactersdatabase.com', 'wikitide.net',
)

def host_of(url):
    return (urlparse(url).netloc or '').lower() if url else ''

def md5(path):
    try:
        with open(path, 'rb') as f:
            return hashlib.md5(f.read()).hexdigest()
    except Exception:
        return None

def public_fp(src):
    return os.path.join(ROOT, 'public', src.lstrip('/'))

def dims(path):
    try:
        with Image.open(path) as im:
            return im.size
    except Exception:
        return (0, 0)

def main():
    wiki = json.load(open(WIKI_FILE))
    gallery = json.load(open(GALLERY_FILE)) if os.path.exists(GALLERY_FILE) else {}

    # ---- classify wiki-images entries by src host ----
    tier_a = {}   # src -> host
    tier_b = {}
    for slug, entry in wiki.items():
        for im in entry.get('images', []):
            src, h = im.get('src', ''), host_of(im.get('srcUrl', ''))
            if any(t in h for t in TIER_A_HOSTS):
                tier_a[src] = h
            elif any(t in h for t in TIER_B_HOSTS):
                tier_b[src] = h

    # gallery.json wiki entries have no srcUrl; their src paths mirror
    # wiki-images paths — adopt tier classification by src, then hash-match
    # any leftovers against Tier-A files.
    tier_a_files = {s for s in tier_a if os.path.exists(public_fp(s))}
    tier_a_hashes = {}
    for src in tier_a_files:
        m = md5(public_fp(src))
        if m:
            tier_a_hashes[m] = src

    extra_by_hash = set()
    for slug, items in gallery.items():
        for g in items:
            src = g.get('src', '')
            if src in tier_a or src in tier_b:
                continue
            m = md5(public_fp(src)) if os.path.exists(public_fp(src)) else None
            if m and m in tier_a_hashes:
                extra_by_hash.add(src)
    for src in extra_by_hash:
        tier_a[src] = 'hash-match'
        tier_a_hashes.pop(md5(public_fp(src)), None)

    print(f'Tier-A: {len(tier_a)} files ({len(tier_a_files)} on disk + {len(extra_by_hash)} hash-matched from gallery.json)')
    print(f'Tier-B kept but flagged for visual audit: {len(tier_b)}')

    # ---- find contaminated mains ----
    main_fix = []
    char_dir = os.path.join(ROOT, 'public', 'characters')
    for fn in sorted(os.listdir(char_dir)):
        if not fn.endswith('.jpg'):
            continue
        fp = os.path.join(char_dir, fn)
        m = md5(fp)
        if m in tier_a_hashes:
            slug = fn[:-4]
            cands = []
            def add_cand(src, prio, label):
                if src in tier_a or src in tier_b:
                    return
                if os.path.exists(public_fp(src)):
                    cands.append({'src': src, 'prio': prio, 'label': label})
            # BTVA show stills + local thumbs are trusted
            for g in (gallery.get(slug) or []):
                if g.get('show') != 'wiki':
                    add_cand(g['src'], 0, g.get('showName', ''))
            # trusted-host wiki art beats the tiny 130px thumb
            for im in (wiki.get(slug, {}).get('images') or []):
                h = host_of(im.get('srcUrl', ''))
                if any(t in h for t in TRUSTED_HOSTS):
                    add_cand(im.get('src', ''), 1, 'wiki')
            add_cand(f'/characters/thumbs/{slug}.jpg', 2, 'BTVA portrait')
            cands.sort(key=lambda c: (c['prio'], -dims(public_fp(c['src']))[0] * dims(public_fp(c['src']))[1]))
            if cands:
                main_fix.append((slug, 'promote', cands[0]['src']))
            else:
                main_fix.append((slug, 'delete', ''))

    print(f'\ncontaminated MAIN images: {len(main_fix)}')
    for slug, action, detail in main_fix:
        print(f'  {slug:44s} {action:8s} {detail}')

    if DRY_RUN:
        print('\nDRY RUN — re-run with --apply to execute')
        json.dump({'dry_run': True, 'tier_a': len(tier_a), 'tier_b': len(tier_b),
                   'main_fix': main_fix}, open(REPORT_FILE, 'w'), indent=1)
        return

    # ---- execute ----
    deleted_files = 0
    for src in tier_a:
        fp = public_fp(src)
        if os.path.exists(fp):
            os.remove(fp)
            deleted_files += 1

    for slug, entry in wiki.items():
        entry['images'] = [im for im in entry.get('images', []) if im.get('src') not in tier_a]
    json.dump(wiki, open(WIKI_FILE, 'w'), indent=1)

    for slug, items in gallery.items():
        gallery[slug] = [g for g in items if g.get('src') not in tier_a]
    json.dump(gallery, open(GALLERY_FILE, 'w'), indent=1)

    promoted, removed = [], []
    for slug, action, detail in main_fix:
        dst = os.path.join(char_dir, f'{slug}.jpg')
        if action == 'promote':
            shutil.copyfile(public_fp(detail), dst)
            promoted.append({'slug': slug, 'from': detail})
        elif os.path.exists(dst):
            os.remove(dst)
            removed.append(slug)

    json.dump({
        'applied_at': datetime.now().isoformat(),
        'tier_a_purged': len(tier_a),
        'tier_a_deleted_files': deleted_files,
        'tier_b_flagged_for_audit': sorted(tier_b.keys()),
        'mains_promoted': promoted,
        'mains_deleted': removed,
    }, open(REPORT_FILE, 'w'), indent=1)

    print(f'\nAPPLIED: deleted {deleted_files} Tier-A files; '
          f'promoted {len(promoted)} mains; removed {len(removed)} mains')
    print('NEXT: re-run pipeline sync to rebuild DB galleries')

if __name__ == '__main__':
    main()
