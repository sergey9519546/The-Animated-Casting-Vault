#!/usr/bin/env python3
"""Image audit: integrity checks + contact sheets for visual review."""
import json, os, re, sqlite3
from PIL import Image, ImageDraw

ROOT = '/home/z/my-project'
PUB = os.path.join(ROOT, 'public/characters')
manifest = json.load(open(os.path.join(ROOT, 'scraper/data/images.json')))
merged = json.load(open(os.path.join(ROOT, 'scraper/data/characters-merged.json')))
db = sqlite3.connect(os.path.join(ROOT, 'db/custom.db'))
cur = db.cursor()

disk = sorted(f for f in os.listdir(PUB) if f.endswith('.jpg'))
print(f"manifest={len(manifest)} disk={len(disk)}")

# 1. manifest URL reuse across characters
url_owner = {}
dup_urls = []
for slug, m in manifest.items():
    u = m.get('url')
    if u:
        if u in url_owner:
            dup_urls.append((slug, url_owner[u]))
        url_owner[u] = slug
print(f"duplicate URL picks: {len(dup_urls)}", dup_urls[:5])

# 2. disk files without manifest / manifest without disk
disk_slugs = {f[:-4] for f in disk}
man_slugs = set(manifest.keys())
print("on disk, missing from manifest:", sorted(disk_slugs - man_slugs)[:10])
print("in manifest, missing from disk:", sorted(s for s in man_slugs if s not in disk_slugs)[:10])

# 3. image dimension/aspect scan + tiny files
tiny, weird_aspect, non_image = [], [], []
for f in disk:
    p = os.path.join(PUB, f)
    size = os.path.getsize(p)
    try:
        im = Image.open(p); im.load()
        w, h = im.size
    except Exception as e:
        non_image.append((f, str(e)[:40])); continue
    if w < 240 or h < 240: tiny.append((f, w, h, size))
    ar = w / h
    if not (0.4 <= ar <= 1.6): weird_aspect.append((f, w, h))
    if size < 5000: tiny.append((f, w, h, size))
print(f"non-image files: {non_image}")
print(f"tiny (<240px or <5KB): {len(tiny)}", tiny[:8])
print(f"weird aspect: {len(weird_aspect)}", weird_aspect[:8])

# 4. DB consistency for these
rows = cur.execute("SELECT slug, hasImage, imagePath FROM Character WHERE hasImage=1").fetchall()
db_slugs = {r[0] for r in rows}
print("DB hasImage but no file:", sorted(db_slugs - disk_slugs)[:10])
print("file but DB hasImage=0:", sorted(disk_slugs - db_slugs)[:10])

# 5. Contact sheets: tiles = thumb + slug label
TILE_W, TILE_H, LABEL_H = 190, 240, 26
COLS = 5
per_sheet = COLS * 4  # 5 cols x 4 rows
sheets = [disk[i:i+per_sheet] for i in range(0, len(disk), per_sheet)]
os.makedirs('/tmp/render', exist_ok=True)
for si, batch in enumerate(sheets, 1):
    rows_n = (len(batch) + COLS - 1) // COLS
    sheet = Image.new('RGB', (COLS*TILE_W, rows_n*(TILE_H+LABEL_H)), (24,24,27))
    d = ImageDraw.Draw(sheet)
    for i, f in enumerate(batch):
        r, c = divmod(i, COLS)
        x, y = c*TILE_W, r*(TILE_H+LABEL_H)
        try:
            im = Image.open(os.path.join(PUB, f)).convert('RGB')
            im.thumbnail((TILE_W-8, TILE_H-8))
            sheet.paste(im, (x+4, y+4))
        except Exception:
            d.rectangle([x+4,y+4,x+TILE_W-4,y+TILE_H-4], fill=(80,0,0))
        label = f[:-4][:28]
        d.text((x+6, y+TILE_H+4), label, fill=(255,220,120))
    out = f'/tmp/render/sheet-{si}.jpg'
    sheet.save(out, quality=82)
    print('sheet', out, len(batch), 'tiles')
