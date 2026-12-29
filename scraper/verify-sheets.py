#!/usr/bin/env python3
"""Build batched verification sheets for flagged portraits (8 per sheet,
320px cells with name labels) so the second pass fits in one quota window."""
import json, os, glob
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMG_DIR = os.path.join(ROOT, 'public', 'characters')
OUT = os.path.join(ROOT, 'scraper', 'audit')

# pending queue = flagged cells + dup-group members, minus already-judged
flagged = {}
for f in glob.glob(os.path.join(OUT, 'result-*.json')):
    for x in json.load(open(f)).get('flagged', []):
        if x.get('slug'): flagged[x['slug']] = x.get('name', x['slug'])
dup = json.load(open(os.path.join(OUT, 'dup-resolved.json')))
for s in dup.get('vlm_queue', []):
    flagged.setdefault(s, s)
verdicts = {}
vp = os.path.join(OUT, 'verdicts.json')
if os.path.exists(vp): verdicts = json.load(open(vp))
pending = [s for s in flagged if s not in verdicts and os.path.exists(os.path.join(IMG_DIR, f'{s}.jpg'))]
pending.sort()
print(f'pending verification: {len(pending)}')

try:
    FONT = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 15)
except Exception:
    FONT = ImageFont.load_default()
BG, BORDER, LABEL_BG, TXT = (24,24,27), (63,63,70), (39,39,42), (228,228,231)
CW, CH, IMG_H, COLS, PER = 340, 400, 360, 4, 8

sheets = []
for si in range(0, len(pending), PER):
    chunk = pending[si:si+PER]
    rows = (len(chunk)+COLS-1)//COLS
    W = COLS*(CW+6)+6; H = rows*(CH+6)+6
    sheet = Image.new('RGB', (W,H), BG)
    d = ImageDraw.Draw(sheet)
    cells = []
    for ci, slug in enumerate(chunk):
        col, row = ci % COLS, ci // COLS
        x, y = 6+col*(CW+6), 6+row*(CH+6)
        n = ci+1
        try:
            im = Image.open(os.path.join(IMG_DIR, f'{slug}.jpg')).convert('RGB')
            r = max(CW/im.width, IMG_H/im.height)
            im = im.resize((round(im.width*r), round(im.height*r)), Image.LANCZOS)
            l = (im.width-CW)//2; t = (im.height-IMG_H)//2
            im = im.crop((l,t,l+CW,t+IMG_H))
        except Exception:
            im = Image.new('RGB', (CW,IMG_H), (127,29,29))
        sheet.paste(im,(x,y))
        d.rectangle([x-1,y-1,x+CW,y+CH], outline=BORDER)
        d.rectangle([x,y+IMG_H,x+CW,y+CH], fill=LABEL_BG)
        label = f"{n}.{flagged.get(slug,slug)}"
        if len(label) > 40: label = label[:39]+'~'
        d.text((x+5,y+IMG_H+7), label, fill=TXT, font=FONT)
        cells.append({'n':n,'slug':slug,'name':flagged.get(slug,slug)})
    fn = f'V{si//PER+1:02d}.jpg'
    sheet.save(os.path.join(OUT,fn), quality=85)
    sheets.append({'sheet':f'V{si//PER+1:02d}','file':fn,'cells':cells})
json.dump(sheets, open(os.path.join(OUT,'verify-index.json'),'w'), indent=1)
print(f'{len(sheets)} verify sheets built')
