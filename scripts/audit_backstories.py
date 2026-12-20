#!/usr/bin/env python3
"""Backstory quality scan: placeholders, markdown leakage, sanity stats."""
import json, sqlite3, re

db = sqlite3.connect('/home/z/my-project/db/custom.db')
rows = db.execute("SELECT slug, name, backstory, proDescription, storyHooks, alignment, roleType, personality FROM Character WHERE backstory IS NOT NULL AND backstory != ''").fetchall()
print(f"profiles with backstory: {len(rows)}")

bad = {
    'placeholder': [], 'markdown': [], 'too_short': [], 'wrong_self': [], 'bad_align': [], 'no_hooks': [],
}
lens = []
for slug, name, bs, pro, hooks, align, role, pers in rows:
    text = (bs or '') + ' ' + (pro or '')
    low = text.lower()
    if re.search(r'\b(tbd|todo|placeholder|xxx|\[\]|lorem ipsum)\b', low): bad['placeholder'].append((slug, 'text'))
    if re.search(r'(\*\*|^#{1,3} |\|---)', bs or ''): bad['markdown'].append((slug, 'md in backstory'))
    if len(bs or '') < 60: bad['too_short'].append((slug, len(bs or '')))
    if align not in ('hero', 'villain', 'antihero', 'neutral', 'unknown'): bad['bad_align'].append((slug, align))
    hs = json.loads(hooks or '[]')
    if not hs: bad['no_hooks'].append((slug, 0))
    lens.append(len(bs or ''))

for k, v in bad.items():
    if v: print(f"{k}: {len(v)} -> {v[:6]}")
lens.sort()
print(f"backstory length min={lens[0]} p50={lens[len(lens)//2]} p90={lens[int(len(lens)*0.9)]} max={lens[-1]}")

# alignment sanity spot-check for iconic characters
checks = {
    'joker': 'villain', 'batman-bruce-wayne': 'hero', 'lex-luthor': 'villain',
    'alfred-pennyworth': 'hero', 'harley-quinn-harleen-quinzel': 'antihero',
    'wonder-woman-diana': 'hero', 'two-face-harvey-dent': 'villain',
}
wrong = 0
for slug, expected in checks.items():
    r = db.execute("SELECT alignment FROM Character WHERE slug=?", (slug,)).fetchone()
    if r and r[0] and r[0] != 'unknown' and r[0] != expected:
        print(f"ALIGNMENT MISMATCH: {slug} = {r[0]}, expected {expected}")
        wrong += 1
print(f"iconic alignment check: {len(checks)-wrong}/{len(checks)} as expected")

# empty-but-claimed: characters with neither backstory nor hasImage are expected mid-pipeline
total = db.execute("SELECT COUNT(*) FROM Character").fetchone()[0]
none_bs = db.execute("SELECT COUNT(*) FROM Character WHERE backstory IS NULL OR backstory=''").fetchone()[0]
print(f"total={total}, awaiting backstory={none_bs} (pipeline in progress)")
