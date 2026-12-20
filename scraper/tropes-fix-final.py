#!/usr/bin/env python3
"""
tropes-fix-final.py — final data-wiring fixes for the trope pipeline.

  1. humandisguise: the TVTropes Main/HumanDisguise page carries its
     description as a LOOSE TEXT NODE (not wrapped in <p>), so
     tropes-full.py's extract_description() returned None and the dict
     entry was parked with nodesc:true. The page was re-fetched with
     cloudscraper (200, saved to /tmp/humandisguise.html) — extract the
     loose text + trailing "Contrast" paragraph and fill the dict.
  2. static-virgil-hawkins: the ONLY vault character whose tropes.json
     entry is 100% navbar index-junk (118 links, all filtered by the
     sync's junk list -> DB tropes '[]'). The cached
     raw/tvtropes/StaticShock.html page (fetched during the gap7 pass)
     has a proper folder "Static (Virgil Ovid Hawkins)" — re-extract the
     real trope list with the gap parser and replace the junk entry.
  3. stale duplicate keys 'ten-melanie-walker' and
     'wrath-william-mallory' (older combined-folder extraction, both
     characters already covered by newer per-character entries) — drop
     them so the artifact only carries live keys.

Run:  python3 scraper/tropes-fix-final.py   (offline — cache + /tmp only)
Log:  scraper/logs/tropes-fix-final.log
"""
import html as htmllib
import importlib.util
import json
import re
import time
from pathlib import Path

ROOT = Path('/home/z/my-project')
TROPES = ROOT / 'scraper' / 'data' / 'tropes.json'
DICT = ROOT / 'scraper' / 'data' / 'tropes-dict.json'
STATIC_PAGE = ROOT / 'scraper' / 'raw' / 'tvtropes' / 'StaticShock.html'
HUMAN_HTML = Path('/tmp/humandisguise.html')
LOG = ROOT / 'scraper' / 'logs' / 'tropes-fix-final.log'

# reuse the gap pass's battle-tested folder parser
spec = importlib.util.spec_from_file_location('tg', ROOT / 'scraper' / 'tropes-gap.py')
tg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tg)


def log(msg):
    stamp = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    with open(LOG, 'a') as f:
        f.write(f"{stamp} {msg}\n")
    print(f"[fix-final {time.strftime('%H:%M:%S')}] {msg}", flush=True)


def save_atomic(path, data):
    tmp = str(path) + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(data, f, indent=0)
        f.flush()
        import os
        os.fsync(f.fileno())
    import os
    os.replace(tmp, str(path))


# ---------------------------------------------------------------- load
tropes = json.load(open(TROPES))
dict_data = json.load(open(DICT))
log(f"loaded tropes.json ({len(tropes)} keys), tropes-dict.json ({len(dict_data)} keys)")

# ---------------------------------------------------------------- fix 1: humandisguise
human_html = HUMAN_HTML.read_text(encoding='utf-8', errors='replace')
# The description on this page is a LOOSE TEXT NODE directly inside
# #main-article (between the image div and the first <p>). Walk the
# article's DIRECT children: NavigableStrings are the loose prose, the
# first non-empty direct-child <p> is the trailing "Contrast ..." line.
from bs4 import BeautifulSoup, NavigableString, Comment
soup = BeautifulSoup(human_html, 'lxml')
article_el = soup.select_one('#main-article')
if article_el is None:
    raise SystemExit('could not isolate #main-article in fetched page')

loose_texts = []
contrast = ''
for child in article_el.children:
    if isinstance(child, NavigableString) and not isinstance(child, Comment):
        t = re.sub(r'\s+', ' ', str(child)).strip()
        # drop whitespace/entity leftovers ("&#010;") and comment remnants —
        # keep only real prose (multi-word sentences)
        if t and ' ' in t and len(t) > 40 and not t.startswith('&#'):
            loose_texts.append(t)
    elif getattr(child, 'name', None) == 'p' and not contrast:
        t = re.sub(r'\s+', ' ', child.get_text(' ', strip=True)).strip()
        if t:
            contrast = t
loose_text = ' '.join(loose_texts)
log(f"humandisguise loose description text: {loose_text[:120]!r}")
log(f"humandisguise contrast paragraph: {contrast[:80]!r}")

desc_parts = [p for p in (loose_text, contrast) if p]
if len(desc_parts) < 1 or not loose_text:
    raise SystemExit('extraction failed — no loose description found')
description = '\n\n'.join(desc_parts)[:2000]

entry = dict_data['humandisguise']
entry['description'] = description
entry.pop('nodesc', None)
log(f"humandisguise: description set ({len(description)} chars), nodesc flag removed")

# ---------------------------------------------------------------- fix 2: static
folders = tg.parse_page('StaticShock', STATIC_PAGE.read_text(encoding='utf-8', errors='replace'))
log(f"StaticShock.html parsed: {len(folders)} folders")
static_folder = None
for f in folders:
    names = f.get('names') or set()
    if any('virgil' in tg.norm(n) or tg.norm(n) == 'static' for n in names):
        static_folder = f
        break
if static_folder is None:
    # fall back: first folder (the page leads with the protagonist)
    if folders:
        static_folder = folders[0]
        log(f"no explicit Virgil match — using first folder {sorted(static_folder['names'])[:3]}")
if static_folder is None:
    raise SystemExit('StaticShock.html yielded no folders')

new_tropes = static_folder['tropes']
log(f"static folder tropes extracted: {len(new_tropes)} -> {new_tropes[:12]} ...")
if len(new_tropes) < 10:
    raise SystemExit('suspiciously few tropes extracted — aborting')

old = tropes.get('static-virgil-hawkins')
junk = set(json.load(open(ROOT / 'scraper' / 'data' / 'tropes-junk.json')))
normkey = lambda t: re.sub(r'[^a-z0-9]', '', t.lower())
junk_ct = sum(1 for t in new_tropes if normkey(t) in junk)
log(f"junk overlap in new list: {junk_ct}/{len(new_tropes)}")
if junk_ct == len(new_tropes):
    raise SystemExit('new list is all junk — extraction is broken, aborting')

tropes['static-virgil-hawkins'] = {
    'name': old['name'] if old else 'Static / Virgil Hawkins',
    'source': 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/StaticShock',
    'tropes': new_tropes,
}
log(f"static-virgil-hawkins: replaced {len(old['tropes']) if old else 0} junk links "
    f"with {len(new_tropes)} folder tropes (source -> StaticShock page)")

# ---------------------------------------------------------------- fix 3: stale duplicates
for stale in ('ten-melanie-walker', 'wrath-william-mallory'):
    if stale in tropes:
        del tropes[stale]
        log(f"removed stale duplicate key {stale!r}")

# ---------------------------------------------------------------- save
save_atomic(TROPES, tropes)
save_atomic(DICT, dict_data)
log(f"saved tropes.json ({len(tropes)} keys) and tropes-dict.json ({len(dict_data)} keys)")
log("DONE — re-run the pipeline sync (POST /api/admin/pipeline {\"job\":\"sync\"})")
