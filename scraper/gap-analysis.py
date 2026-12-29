#!/usr/bin/env python3
"""
gap-analysis.py — offline audit of the trope coverage gap.

Re-parses every cached TVTropes Characters page (scraper/raw/tvtropes/) into
folder entries using the same logic as tropes2.py, then fuzzy-matches folder
labels against the DB characters that currently have NO tropes, with a lower
threshold, to answer: how much of the gap is recoverable from cache alone?

Read-only — writes nothing.
"""
import json
import re
import sqlite3
import html as htmllib
from difflib import SequenceMatcher
from pathlib import Path

ROOT = Path('/home/z/my-project')
RAW = ROOT / 'scraper' / 'raw' / 'tvtropes'
MERGED = ROOT / 'scraper' / 'data' / 'characters-merged.json'
DB = ROOT / 'db' / 'custom.db'

FOLDER_RE = re.compile(
    r'<div class="folderlabel"[^>]*>([\s\S]*?)</div>\s*(?:<p>\s*)?<div[^>]*class="folder[" ][^>]*>([\s\S]*?)(?=<div class="folderlabel"|<div class="pagecontent end">|$)',
    re.I,
)
ARTICLE_RE = re.compile(r'<article id="main-article">([\s\S]*?)</article>', re.I)
TROPE_RE = re.compile(r"/pmwiki/pmwiki\.php/(?:Main|UsefulNotes|Trivia|Analysis)/([A-Za-z0-9]+)")


def strip_tags(s):
    return re.sub(r'<[^>]+>', ' ', s)


def parse_page(name, html_text):
    clean = re.sub(r'<script[\s\S]*?</script>', ' ', html_text)
    clean = re.sub(r'<!--[\s\S]*?-->', ' ', clean)
    segs = []
    for m in FOLDER_RE.finditer(clean):
        label = htmllib.unescape(strip_tags(m.group(1))).replace('\xa0', ' ').strip()
        label = re.sub(r'\s+', ' ', label)
        segs.append((label, m.group(2)))
    if not segs:
        art = ARTICLE_RE.search(clean)
        segs = [('', art.group(1) if art else clean)]
    out = []
    for label, body in segs:
        if label.startswith('open/close') or not label:
            continue
        tropes, seen = [], set()
        for m in TROPE_RE.finditer(body):
            t = m.group(1)
            if t.lower() in ('tropes', 'tropeindex', 'homepage'):
                continue
            if t not in seen:
                seen.add(t)
                tropes.append(t)
            if len(tropes) >= 50:
                break
        if tropes:
            out.append({'name': label, 'page': name, 'tropes': tropes})
    return out


def norm(s):
    s = s.lower()
    s = re.sub(r'\b(the|a|an)\b', ' ', s)
    s = re.sub(r'[^a-z0-9]', '', s)
    return s


def main():
    # 1. parse all cached pages
    folders = []
    pages = sorted(RAW.glob('*.html'))
    for p in pages:
        if p.stat().st_size < 15000:
            continue
        text = p.read_text(encoding='utf-8', errors='ignore')
        if '<!--404-->' in text[:200]:
            continue
        folders.extend(parse_page(p.stem, text))
    print(f"cached pages parsed: {len(pages)} | character folders with tropes: {len(folders)}")

    # 2. DB characters without tropes
    db = sqlite3.connect(DB)
    no_trope = [(slug, name) for slug, name, src in
                db.execute('SELECT slug, name, tropeSource FROM Character') if not src]
    db.close()
    print(f"DB characters without tropes: {len(no_trope)}")

    # build normalized label index from folders
    label_index = {}
    for f in folders:
        for part in re.split(r'[/()]', f['name']):
            part = part.strip()
            if len(part) >= 3:
                label_index.setdefault(norm(part), []).append(f['name'])
        label_index.setdefault(norm(f['name']), []).append(f['name'])

    # 3. fuzzy match each no-trope character to folder labels
    recovered = []   # (slug, name, label, score, trope_count)
    for slug, name in no_trope:
        best = None
        best_score = 0.0
        for part in re.split(r'[/()]', name):
            pn = norm(part)
            if not pn:
                continue
            # exact normalized hit
            if pn in label_index:
                best = (label_index[pn][0], 1.0)
                best_score = 1.0
                break
            for ln, labels in label_index.items():
                if pn in ln or ln in pn:
                    score = 0.95
                else:
                    score = SequenceMatcher(None, pn, ln).ratio()
                if score > best_score:
                    best_score = score
                    best = (labels[0], score)
        if best and best_score >= 0.75:
            label = best[0]
            folder = next(f for f in folders if f['name'] == label)
            recovered.append((slug, name, label, round(best_score, 3), len(folder['tropes'])))

    print(f"\nrecoverable from cache (score>=0.75): {len(recovered)} of {len(no_trope)}")
    hi = [r for r in recovered if r[3] >= 0.95]
    mid = [r for r in recovered if 0.86 <= r[3] < 0.95]
    low = [r for r in recovered if r[3] < 0.86]
    print(f"  exact/near-exact (>=0.95): {len(hi)}")
    print(f"  strong (0.86-0.95): {len(mid)}")
    print(f"  weak (0.75-0.86, needs review): {len(low)}")
    print("\nsample exact recoveries:")
    for r in hi[:15]:
        print(f"  {r[1]:38s} <- folder '{r[2][:40]}' ({r[4]} tropes)")
    print("\nsample weak (likely false matches):")
    for r in low[:8]:
        print(f"  {r[1]:38s} <- folder '{r[2][:40]}' score={r[3]}")

    # 4. which no-trope chars have NO folder at all — need new crawl targets
    unmatched = [n for n in no_trope if n[0] not in {r[0] for r in recovered}]
    print(f"\nno cached folder at all: {len(unmatched)}")
    from collections import Counter
    # what shows do they belong to?
    merged = json.load(open(MERGED))
    slugify = lambda s: re.sub(r'[^a-z0-9]+', '-', s.lower()).strip('-')[:60] or 'character'
    merged_by_slug = {}
    for c in merged:
        merged_by_slug[slugify(c.get('canonicalName', ''))] = c
    show_count = Counter()
    for slug, name in unmatched:
        c = merged_by_slug.get(slug)
        if c:
            for ap in c.get('appearances') or []:
                show_count[ap.get('show')] += 1
                break
    print("unmatched by primary show:", dict(show_count.most_common()))


if __name__ == '__main__':
    main()
