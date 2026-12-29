#!/usr/bin/env python3
"""
upgrade-portraits.py — best-quality portrait resolution (quota-free).

The vault's dominant quality problem: 1369/1645 disk portraits are 130x148
BTVA thumbnails. BTVA now 403s server-side fetches, and VLM/search quota is
saturated, so upgrades use only identity-safe, quota-free sources:

  A. manifest real URLs (190, z-cdn.chatglm.cn — VLM/score-picked originals,
     all recorded >=200k px2): fetch bytes, write {slug}.jpg if bigger.
  B. BTVA-look gallery promotion: gallery.json images come from each
     character's OWN BTVA show page (scraper/btva-gallery.ts) — identity as
     reliable as the thumbs themselves. Promote the biggest look when it
     beats the current portrait.
  C. corrupt portraits (PIL-unreadable / 0x0) get moved aside.

Cross-character duplicates are resolved in a separate pass (fix-dupes).
Idempotent: safe to re-run. Writes a work log to scraper/data/portrait-upgrade.json
"""
import json, os, glob, hashlib, io, time, urllib.request, shutil
from PIL import Image

ROOT = '/home/z/my-project'
PDIR = os.path.join(ROOT, 'public', 'characters')
GDIR = os.path.join(PDIR, 'gallery')
MANIFEST = os.path.join(ROOT, 'scraper/data/images.json')
GALLERY = os.path.join(ROOT, 'scraper/data/gallery.json')
MERGED = os.path.join(ROOT, 'scraper/data/characters-merged.json')
OUT = os.path.join(ROOT, 'scraper/data/portrait-upgrade.json')
UA = {'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36'}

def slugify(name):
    s = ''.join(c if c.isalnum() else '-' for c in name.lower())
    s = s.strip('-')
    while '--' in s: s = s.replace('--', '-')
    return (s[:60] or 'character')

def dims(p):
    try:
        with Image.open(p) as im: return im.size
    except Exception:
        return (0, 0)

def read_img(data):
    """Open image bytes; returns PIL image or None."""
    try:
        im = Image.open(io.BytesIO(data))
        im.load()
        return im
    except Exception:
        return None

def md5_file(p):
    try:
        h = hashlib.md5()
        with open(p, 'rb') as f: h.update(f.read())
        return h.hexdigest()
    except Exception:
        return None

log = {'manifest_fetch': [], 'btva_look_promote': [], 'corrupt': [], 'skipped': []}

# ── stable slug map (same algorithm as sync.ts: canonicalName, dup → -2/-3) ──
merged = json.load(open(MERGED))
slug_count = {}
app_count = {}  # slug → appearances count (prominence)
for c in merged:
    name = (c.get('canonicalName') or '').split(' / ')[0].strip()
    if not name: continue
    base = slugify(c.get('canonicalName') or '')
    n = slug_count.get(base, 0)
    slug_count[base] = n + 1
    slug = base if n == 0 else f'{base}-{n+1}'
    app_count[slug] = len(c.get('appearances') or [])

# ── C: corrupt portrait scan ──
corrupt = []
for p in glob.glob(os.path.join(PDIR, '*.jpg')):
    w, h = dims(p)
    if w == 0 or h == 0:
        corrupt.append(p)
for p in corrupt:
    shutil.move(p, p + '.corrupt')
    log['corrupt'].append(os.path.basename(p))
print(f'corrupt portraits moved aside: {len(corrupt)}')

# current portrait areas
def portrait_area(slug):
    w, h = dims(os.path.join(PDIR, slug + '.jpg'))
    return w * h

before_buckets = {'good>=200k': 0, 'ok 100-200k': 0, 'small 40-100k': 0, 'thumb <40k': 0}
for p in glob.glob(os.path.join(PDIR, '*.jpg')):
    a = dims(p); a = a[0] * a[1]
    if a >= 200000: before_buckets['good>=200k'] += 1
    elif a >= 100000: before_buckets['ok 100-200k'] += 1
    elif a >= 40000: before_buckets['small 40-100k'] += 1
    else: before_buckets['thumb <40k'] += 1
print('BEFORE:', before_buckets)

# ── A: manifest real-URL fetch pass ──
manifest = json.load(open(MANIFEST))
real = {s: e for s, e in manifest.items() if str(e.get('url', '')).startswith('http')}
print(f'manifest real URLs: {len(real)}')
fetched = upgraded = failed = 0
for slug, e in sorted(real.items()):
    url = e['url']
    try:
        req = urllib.request.Request(url, headers=UA)
        data = urllib.request.urlopen(req, timeout=25).read()
        im = read_img(data)
        if im is None or len(data) < 4000:
            raise ValueError('not a usable image')
        w, h = im.size
        fetched += 1
        if w * h > portrait_area(slug):
            with open(os.path.join(PDIR, slug + '.jpg'), 'wb') as f:
                f.write(data)
            upgraded += 1
            log['manifest_fetch'].append({'slug': slug, 'w': w, 'h': h, 'url': url})
    except Exception as ex:
        failed += 1
        log['skipped'].append({'slug': slug, 'why': f'{type(ex).__name__}: {str(ex)[:80]}'})
    time.sleep(0.25)
print(f'manifest fetch: {fetched} fetched / {upgraded} upgraded disk / {failed} failed')

# ── B: BTVA-look gallery promotion ──
gallery = json.load(open(GALLERY))
promoted = 0
for slug, looks in gallery.items():
    if not isinstance(looks, list) or not looks: continue
    best = None  # (score, path)
    for look in looks:
        src = look.get('src', '')
        p = os.path.join(ROOT, 'public', src.lstrip('/'))
        if not os.path.exists(p): continue
        w, h = dims(p)
        a = w * h
        if a < 60000: continue  # don't promote near-thumbs
        aspect = w / h if h else 0
        bonus = 40 if 0.55 <= aspect <= 1.3 else 0  # portrait-slot friendly
        sc = a + bonus * 1000
        if best is None or sc > best[0]:
            best = (sc, p, w, h)
    if best is None: continue
    _, p, w, h = best
    if w * h > portrait_area(slug) * 1.15:  # meaningfully better
        shutil.copyfile(p, os.path.join(PDIR, slug + '.jpg'))
        promoted += 1
        log['btva_look_promote'].append({'slug': slug, 'w': w, 'h': h, 'from': p.split('public')[1]})
print(f'BTVA-look promotions: {promoted}')

after_buckets = {'good>=200k': 0, 'ok 100-200k': 0, 'small 40-100k': 0, 'thumb <40k': 0}
for p in glob.glob(os.path.join(PDIR, '*.jpg')):
    a = dims(p); a = a[0] * a[1]
    if a >= 200000: after_buckets['good>=200k'] += 1
    elif a >= 100000: after_buckets['ok 100-200k'] += 1
    elif a >= 40000: after_buckets['small 40-100k'] += 1
    else: after_buckets['thumb <40k'] += 1
print('AFTER:', after_buckets)

with open(OUT, 'w') as f:
    json.dump(log, f, indent=1)
print('work log →', OUT)
