#!/usr/bin/env python3
"""
image-quality-fix.py — put the best available portrait first, low quality last.

Audit of public/characters found 1,370 of 1,562 primary portraits are
130×148 BTVA thumbnails while the gallery folders often hold the same
characters at 800×914. This script makes the vault lead with quality:

  1. SWAP  For every character whose primary file is low-res (<=200px wide)
           but whose local gallery holds a >=300px image: copy the best
           gallery image over public/characters/{slug}.jpg (the primary the
           grid, fan ledger and dialog lead with) and demote the old BTVA
           thumb to public/characters/thumbs/{slug}.jpg, appended LAST in
           the gallery. The promoted entry leaves the gallery (it IS the
           signature now) — no duplicate first look.
  2. UPSCALE  Characters with no better local art get a real interpolation
           upscale (LANCZOS 3x + unsharp mask) in place — no likeness risk,
           no API. (AI upscaling was tested but the image-edit API was
           rate-limited; interpolation preserves the character exactly.)
  3. SORT  Every gallery is re-ordered by image width descending, so
           low-quality looks always sit last in "Looks Across Shows".

Updates BOTH the DB and scraper/data/gallery.json (the sync source of
truth), so a re-sync reproduces the same result. imagePath is untouched —
sync derives it from the file path, which still exists.

Run:  python3 scraper/image-quality-fix.py
"""
import json
import shutil
import sqlite3
import sys
from pathlib import Path

from PIL import Image, ImageFilter

ROOT = Path('/home/z/my-project')
PUBLIC = ROOT / 'public'
CHARS = PUBLIC / 'characters'
THUMBS = CHARS / 'thumbs'
GALLERY_JSON = ROOT / 'scraper' / 'data' / 'gallery.json'
DB = ROOT / 'db' / 'custom.db'

LOW_RES_W = 200      # primary considered low quality at/below this width
GOOD_GAL_W = 300     # gallery image must be at least this wide to promote
DRY_RUN = '--dry' in sys.argv

# same three legacy-slug fallbacks as src/lib/pipeline/sync.ts
SLUG_FALLBACKS = {
    'luminus-2': 'luminus',
    'red-hood-2': 'red-hood',
    'spider-man-peter-parker-2': 'spider-man-peter-parker',
}

def measure(rel_or_abs: str):
    """(w, h) for a public-relative src path; None if unreadable.
    NOTE: srcs like '/characters/x.jpg' are web-root relative — always map
    them under public/, never treat the leading slash as a filesystem path."""
    if not rel_or_abs:
        return None
    fp = PUBLIC / rel_or_abs.lstrip('/')
    if not fp.exists():
        return None
    try:
        with Image.open(fp) as im:
            return im.size
    except Exception:
        return None

def upscale_in_place(fp: Path):
    """LANCZOS upscale (3x for BTVA thumbs, 2x for small) + unsharp, saved back."""
    with Image.open(fp) as im:
        w, h = im.size
        factor = 3 if w <= 150 else 2
        if w * factor > 1200:  # keep files sane
            factor = max(1, 1200 // w)
        if factor <= 1:
            return False
        up = im.resize((w * factor, h * factor), Image.LANCZOS)
        up = up.filter(ImageFilter.UnsharpMask(radius=1.6, percent=90, threshold=2))
        if up.mode not in ('RGB', 'L'):
            up = up.convert('RGB')
        up.save(fp, 'JPEG', quality=88)
    return True

def main():
    THUMBS.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    rows = conn.execute(
        "SELECT slug, imagePath, gallery FROM Character WHERE hasImage = 1"
    ).fetchall()

    gallery_data = json.loads(GALLERY_JSON.read_text())

    stats = {'swapped': 0, 'upscaled': 0, 'gallery_sorted': 0,
             'no_change': 0, 'missing_primary': 0}
    swapped_samples, upscaled_samples = [], []

    for r in rows:
        slug = r['slug']
        ip = r['imagePath'] or f'/characters/{slug}.jpg'
        primary_fp = PUBLIC / ip.lstrip('/')
        if not primary_fp.exists():
            stats['missing_primary'] += 1
            continue

        pd = measure(ip)
        if not pd:
            stats['no_change'] += 1
            continue

        try:
            gal = json.loads(r['gallery']) if r['gallery'] else []
        except Exception:
            gal = []

        # measure gallery once
        gal_measured = []
        for e in gal:
            d = measure(e.get('src', ''))
            if d:
                gal_measured.append({**e, '_w': d[0], '_h': d[1]})

        changed = False
        new_gallery = list(gal)

        if pd[0] <= LOW_RES_W:
            # candidates for promotion: local, wide enough, bigger area than primary
            cands = [g for g in gal_measured
                     if g['_w'] >= GOOD_GAL_W and g['_w'] * g['_h'] > pd[0] * pd[1] * 1.5]
            if cands:
                # prefer real show art over 'Wiki art', then largest area
                cands.sort(key=lambda g: (g.get('show') == 'wiki', -(g['_w'] * g['_h'])))
                best = cands[0]
                # 1) keep the old thumb as a public file (last look)
                thumb_rel = f'/characters/thumbs/{slug}.jpg'
                if not DRY_RUN:
                    shutil.copy2(primary_fp, THUMBS / f'{slug}.jpg')
                    # 2) promote the gallery file over the primary
                    best_fp = PUBLIC / best['src'].lstrip('/')
                    shutil.copy2(best_fp, primary_fp)
                # 3) rebuild the gallery: promoted entry out, thumb in last,
                #    everything sorted by width desc
                rest = [g for g in gal_measured if g['src'] != best['src']]
                thumb_entry = {'src': thumb_rel, 'show': 'btva', 'showName': 'BTVA portrait'}
                rest.append({**thumb_entry, '_w': pd[0], '_h': pd[1]})
                rest.sort(key=lambda g: -(g['_w'] * g['_h']))
                new_gallery = [{k: v for k, v in g.items() if not k.startswith('_')} for g in rest]
                stats['swapped'] += 1
                if len(swapped_samples) < 5:
                    swapped_samples.append(
                        f"{slug}: {pd[0]}px -> {best['_w']}px ({best.get('showName', '?')})")
                changed = True
            else:
                # no better local art — interpolate upscale in place
                if not DRY_RUN:
                    ok = upscale_in_place(primary_fp)
                else:
                    ok = True
                if ok:
                    stats['upscaled'] += 1
                    if len(upscaled_samples) < 5:
                        upscaled_samples.append(f"{slug}: {pd[0]}x{pd[1]} -> upscaled")
                    # gallery untouched by the upscale; sorting below still applies
                    gal_sorted = sorted(
                        gal_measured, key=lambda g: -(g['_w'] * g['_h']))
                    new_sorted = [{k: v for k, v in g.items() if not k.startswith('_')}
                                  for g in gal_sorted]
                    if [g['src'] for g in new_sorted] != [g['src'] for g in gal]:
                        new_gallery = new_sorted
                        stats['gallery_sorted'] += 1
                        changed = True
        else:
            # primary already quality — just order the gallery (low-res last)
            gal_sorted = sorted(gal_measured, key=lambda g: -(g['_w'] * g['_h']))
            new_sorted = [{k: v for k, v in g.items() if not k.startswith('_')}
                          for g in gal_sorted]
            if [g['src'] for g in new_sorted] != [g['src'] for g in gal]:
                new_gallery = new_sorted
                stats['gallery_sorted'] += 1
                changed = True

        if not changed:
            stats['no_change'] += 1
            continue

        if not DRY_RUN:
            # DB update
            conn.execute(
                "UPDATE Character SET gallery = ? WHERE slug = ?",
                (json.dumps(new_gallery), slug))
            # source-of-truth update (gallery.json key may be a fallback slug)
            gkey = slug if slug in gallery_data else SLUG_FALLBACKS.get(slug, slug)
            gallery_data[gkey] = new_gallery

    if not DRY_RUN:
        GALLERY_JSON.write_text(json.dumps(gallery_data, indent=1))
        conn.commit()
    conn.close()

    print(f"characters processed : {len(rows)}")
    print(f"  primary swapped   : {stats['swapped']}  (hi-res gallery art promoted)")
    print(f"  upscaled in place : {stats['upscaled']}  (LANCZOS interpolation)")
    print(f"  gallery re-sorted : {stats['gallery_sorted']}")
    print(f"  no change         : {stats['no_change']}")
    print(f"  missing primary   : {stats['missing_primary']}")
    for s in swapped_samples:
        print("   swap:", s)
    for s in upscaled_samples:
        print("   upscale:", s)
    print("DRY RUN" if DRY_RUN else "DONE — DB + gallery.json updated")

if __name__ == '__main__':
    main()
