#!/usr/bin/env python3
"""
tropes-dict.py — TVTropes Laconic dictionary scraper.

Scrapes the definition (Laconic page og:description) for every distinct
trope name referenced by vault characters, so trope chips render locally
instead of leading users onto tvtropes.org.

Input:  db/custom.db Character.tropes (raw CamelCase names, case/space
        variants included) — normalized to lowercase-alnum keys.
Output: scraper/data/tropes-dict.json
          { "<normKey>": { "title": canonical display title,
                           "laconic": one-line definition | null,
                           "url": TVTropes Main url } }
        Resume-safe: existing keys are skipped; atomic tmp+rename saves.

Transport: cloudscraper (Cloudflare bypass) — same as tropes2.py; does NOT
consume ZAI quota.

Run: python3 scraper/tropes-dict.py   (background, ORPHAN pattern)
Log: scraper/logs/tropes-dict.log, ends with "[tropes-dict] COMPLETE"
"""
import cloudscraper
import json
import os
import random
import re
import sqlite3
import sys
import time
from html import unescape

ROOT = '/home/z/my-project'
DB = os.path.join(ROOT, 'db', 'custom.db')
OUT = os.path.join(ROOT, 'scraper', 'data', 'tropes-dict.json')
LOG = os.path.join(ROOT, 'scraper', 'logs', 'tropes-dict.log')
BASE = 'https://tvtropes.org/pmwiki/pmwiki.php/'

os.makedirs(os.path.dirname(LOG), exist_ok=True)

def log(line):
    with open(LOG, 'a') as f:
        f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())} {line}\n")

def norm(t):
    return re.sub(r'[^a-z0-9]', '', t.lower())

# ---- collect distinct trope keys from the DB ----
db = sqlite3.connect(DB)
raw_names = {}
for (t,) in db.execute("SELECT tropes FROM Character WHERE tropes IS NOT NULL AND tropes != '[]'"):
    for name in json.loads(t):
        k = norm(name)
        if k and k not in raw_names:
            # prefer the no-space CamelCase variant for URLs
            raw_names[k] = re.sub(r'[^A-Za-z0-9]', '', name)
db.close()

# ---- resume ----
dict_data = {}
if os.path.exists(OUT):
    try:
        dict_data = json.load(open(OUT))
    except Exception:
        dict_data = {}

todo = [k for k in raw_names if k not in dict_data]
log(f"[tropes-dict] START distinct={len(raw_names)} already={len(dict_data)} todo={len(todo)}")

scraper = cloudscraper.create_scraper(browser={'browser': 'chrome', 'platform': 'linux', 'desktop': True})

OG_TITLE = re.compile(r'<meta property="og:title" content="([^"]*)"')
OG_DESC = re.compile(r'<meta property="og:description" content="([^"]*)"')

def fetch_meta(url):
    """Return (canonical_title, description) from og: meta tags, or None."""
    try:
        r = scraper.get(url, timeout=25)
    except Exception as e:
        return ('error', str(e)[:80])
    if r.status_code == 404:
        return None
    if r.status_code != 200:
        return ('error', f'HTTP {r.status_code}')
    t = OG_TITLE.search(r.text)
    d = OG_DESC.search(r.text)
    if not t:
        return None
    title = unescape(t.group(1)).replace(' - TV Tropes', '').strip()
    desc = unescape(d.group(1)).strip() if d else None
    return (title, desc)

def save():
    tmp = OUT + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(dict_data, f, indent=0)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, OUT)

done = 0
errors = 0
started = time.time()
for i, key in enumerate(todo):
    raw = raw_names[key]
    # 1) Laconic page — the definition itself
    res = fetch_meta(BASE + 'Laconic/' + raw)
    laconic = None
    title = None
    if isinstance(res, tuple) and res and res[0] not in (None, 'error'):
        title, laconic = res
    elif res is None or (isinstance(res, tuple) and res[0] == 'error'):
        # 2) fallback: Main page — og:description is the trope's opening line
        main = fetch_meta(BASE + 'Main/' + raw)
        if isinstance(main, tuple) and main and main[0] not in (None, 'error'):
            title = main[0]
            # strip to first sentence-ish chunk for chip-popover use
            d = main[1] or ''
            d = re.split(r'(?<=[.!?])\s', d)[0]
            laconic = d[:220] or None
    if title is None:
        # both fetches failed transiently — leave for a later pass (not in dict)
        errors += 1
        if errors % 25 == 0:
            log(f"[tropes-dict] note: {errors} fetch errors so far (last: {raw})")
        time.sleep(2.5)
        continue
    dict_data[key] = {
        'title': title,
        'laconic': laconic,
        'url': BASE + 'Main/' + raw,
    }
    done += 1
    if done % 25 == 0:
        save()
        rate = done / max(1, time.time() - started)
        eta = (len(todo) - done) / max(0.05, rate) / 60
        log(f"[tropes-dict] progress {i+1}/{len(todo)} saved={done} errors={errors} eta={eta:.0f}min")
    time.sleep(random.uniform(1.1, 1.9))

save()
log(f"[tropes-dict] COMPLETE saved={len(dict_data)} this-run={done} errors={errors}")
print(f"[tropes-dict] COMPLETE saved={len(dict_data)} this-run={done} errors={errors}")
