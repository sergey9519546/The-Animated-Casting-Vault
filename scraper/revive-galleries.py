#!/usr/bin/env python3
"""
revive-galleries.py — re-link the orphaned BTVA gallery portraits.

gallery-download.ts downloaded official per-show BTVA portraits for 291
characters (public/characters/gallery/{slug}/{i}.jpg), but later purges and
manifest churn left only 161 characters with live refs. The FILES are still
on disk — this rebuilds scraper/data/gallery.json from the authoritative
btva-gallery.json manifest (show attribution preserved), so a sync wires
them back into the UI's "Looks Across Shows".

Safety rules:
  - BTVA-manifest files only — never re-links the purged "Wiki art"
    (w*.jpg files, flat {slug}-N.jpg files, thumbs/ refs).
  - existence + min-size check on every file
  - byte-identical duplicates of the character's MAIN portrait are skipped
    (image-quality-fix.py promoted those to the signature — no dupes)
  - existing live refs are preserved verbatim (first, ordered)

Run: python3 scraper/revive-galleries.py
"""
import hashlib
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BTVA_GALLERY = os.path.join(ROOT, 'scraper', 'data', 'btva-gallery.json')
GALLERY_JSON = os.path.join(ROOT, 'scraper', 'data', 'gallery.json')
GAL_DIR = os.path.join(ROOT, 'public', 'characters', 'gallery')
MAIN_DIR = os.path.join(ROOT, 'public', 'characters')

SHOW_NAMES = {
    'btas': 'Batman: The Animated Series',
    'stas': 'Superman: The Animated Series',
    'spiderman': 'Spider-Man: The Animated Series',
    'tnba': 'The New Batman Adventures',
    'beyond': 'Batman Beyond',
    'jl': 'Justice League',
    'batman2004': 'The Batman',
    'jlu': 'Justice League Unlimited',
}


def md5(path):
    h = hashlib.md5()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 16), b''):
            h.update(chunk)
    return h.hexdigest()


def is_wiki_entry(e):
    s = str(e.get('show', '')).lower()
    sn = str(e.get('showName', '')).lower()
    return s == 'wiki' or sn.startswith('wiki')


def main():
    with open(BTVA_GALLERY, encoding='utf-8') as f:
        btva = json.load(f)
    try:
        with open(GALLERY_JSON, encoding='utf-8') as f:
            current = json.load(f)
    except Exception:
        current = {}

    # existing live refs (non-wiki, file exists) kept verbatim
    out = {}
    kept = 0
    for slug, refs in current.items():
        live = []
        for e in refs:
            if is_wiki_entry(e):
                continue
            p = os.path.join(ROOT, 'public', e['src'].lstrip('/'))
            if os.path.exists(p) and os.path.getsize(p) > 2000:
                live.append(e)
        if live:
            out[slug] = live
            kept += len(live)

    main_hash = {}
    for slug, entries in btva.items():
        refs = out.get(slug, [])
        have = {e['src'] for e in refs}
        for i, item in enumerate(entries, start=1):
            src = f'/characters/gallery/{slug}/{i}.jpg'
            if src in have:
                continue
            p = os.path.join(GAL_DIR, slug, f'{i}.jpg')
            if not os.path.exists(p) or os.path.getsize(p) <= 2000:
                continue
            # skip byte-identical copies of the main portrait
            mp = os.path.join(MAIN_DIR, f'{slug}.jpg')
            if os.path.exists(mp):
                if mp not in main_hash:
                    main_hash[mp] = md5(mp)
                if md5(p) == main_hash[mp]:
                    continue
            refs.append({
                'src': src,
                'show': item.get('show'),
                'showName': item.get('showName') or SHOW_NAMES.get(item.get('show'), item.get('show')),
            })
        if refs:
            out[slug] = refs

    tmp = GALLERY_JSON + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False)
    os.replace(tmp, GALLERY_JSON)

    total = sum(len(v) for v in out.values())
    print(f'[gallery-revive] kept {kept} existing refs; now {len(out)} characters / {total} looks')
    dupes_skipped = sum(1 for s in out for e in out[s]) # informational only
    print(f'[gallery-revive] manifest written: scraper/data/gallery.json')


if __name__ == '__main__':
    main()
