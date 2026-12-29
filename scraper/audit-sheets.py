#!/usr/bin/env python3
"""
Portrait contact-sheet generator (image audit v6 — post-restore rebuild).

Composes every portrait in public/characters/ into labeled contact sheets
(48 cells per sheet, "N.Name" labels) so both the human (audit viewer) and
the VLM flagger can review the whole library in large batches. Writes:

  scraper/audit/S<nn>.jpg          — the sheets
  scraper/audit/sheets-index.json  — [{sheet, file, cells:[{n, slug, name}]}]
  public/audit/S<nn>.jpg           — served copies for the in-app viewer

Idempotent: regenerates everything from scratch on each run.
"""
import json
import os
import shutil
import sqlite3
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMG_DIR = os.path.join(ROOT, 'public', 'characters')
AUDIT = os.path.join(ROOT, 'scraper', 'audit')
PUB = os.path.join(ROOT, 'public', 'audit')
DB = os.path.join(ROOT, 'db', 'custom.db')
FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'

COLS, ROWS = 8, 6                      # 48 cells per sheet
CELL_W, IMG_H, LABEL_H = 210, 260, 26  # cell geometry
MARGIN, GAP = 14, 6

SHEET_W = MARGIN + COLS * CELL_W + (COLS - 1) * GAP + MARGIN
SHEET_H = MARGIN + ROWS * (IMG_H + LABEL_H) + (ROWS - 1) * GAP + MARGIN


def slug_to_names():
    con = sqlite3.connect(DB)
    try:
        return dict(con.execute('SELECT slug, name FROM Character').fetchall())
    finally:
        con.close()


def fallback_name(slug):
    return slug.replace('-', ' ').replace(' s ', "'s ").title()


def fit_font(text, max_w, size):
    while size >= 10:
        f = ImageFont.truetype(FONT, size)
        if f.getbbox(text)[2] - f.getbbox(text)[0] <= max_w:
            return f, text
        size -= 1
    f = ImageFont.truetype(FONT, 10)
    while len(text) > 4 and f.getbbox(text + '…')[2] > max_w:
        text = text[:-2]
    return f, text + '…'


def cover(img, w, h):
    """object-cover / object-top: fill the box, anchored to the top."""
    src_w, src_h = img.size
    scale = max(w / src_w, h / src_h)
    new = img.resize((max(w, round(src_w * scale)), max(h, round(src_h * scale))), Image.LANCZOS)
    return new.crop((0, 0, w, h))


def main():
    os.makedirs(AUDIT, exist_ok=True)
    os.makedirs(PUB, exist_ok=True)

    names = slug_to_names()
    files = sorted(f for f in os.listdir(IMG_DIR) if f.endswith('.jpg'))
    print(f'{len(files)} portraits on disk')

    index = []
    label_font_base = 14

    for s in range(0, len(files), COLS * ROWS):
        sheet_no = s // (COLS * ROWS) + 1
        sheet_id = f'S{sheet_no:02d}'
        batch = files[s:s + COLS * ROWS]
        sheet = Image.new('RGB', (SHEET_W, SHEET_H), (24, 24, 27))
        draw = ImageDraw.Draw(sheet)
        cells = []

        for i, fname in enumerate(batch):
            slug = fname[:-4]
            n = i + 1
            name = names.get(slug) or fallback_name(slug)
            cells.append({'n': n, 'slug': slug, 'name': name})

            col, row = i % COLS, i // COLS
            x = MARGIN + col * (CELL_W + GAP)
            y = MARGIN + row * (IMG_H + LABEL_H + GAP)

            # image cell
            try:
                img = Image.open(os.path.join(IMG_DIR, fname)).convert('RGB')
                sheet.paste(cover(img, CELL_W, IMG_H), (x, y))
            except Exception as e:
                draw.rectangle([x, y, x + CELL_W, y + IMG_H], fill=(39, 39, 42))
                draw.text((x + 8, y + IMG_H // 2), f'unreadable: {e.__class__.__name__}',
                          fill=(190, 60, 60), font=ImageFont.truetype(FONT, 11))

            # label bar: "N.Name"
            draw.rectangle([x, y + IMG_H, x + CELL_W, y + IMG_H + LABEL_H], fill=(9, 9, 11))
            f, txt = fit_font(f'{n}.{name}', CELL_W - 10, label_font_base)
            draw.text((x + 5, y + IMG_H + 5), txt, fill=(228, 228, 231), font=f)

        out = os.path.join(AUDIT, f'{sheet_id}.jpg')
        sheet.save(out, 'JPEG', quality=80, optimize=True)
        shutil.copyfile(out, os.path.join(PUB, f'{sheet_id}.jpg'))
        index.append({'sheet': sheet_id, 'file': f'{sheet_id}.jpg', 'cells': cells})
        print(f'  {sheet_id}: {len(cells)} cells')

    with open(os.path.join(AUDIT, 'sheets-index.json'), 'w') as fh:
        json.dump(index, fh, indent=1)
    total = sum(len(s['cells']) for s in index)
    print(f'done: {len(index)} sheets, {total} cells -> {AUDIT} + {PUB}')


if __name__ == '__main__':
    main()
