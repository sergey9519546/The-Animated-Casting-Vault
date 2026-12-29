#!/usr/bin/env python3
"""
tropes-gap2.py — work-page discovery round for the trope gap.

The first gap pass saturated the link graph reachable from Characters/*
 pages. But TVTropes WORK pages (WesternAnimation/*) and the DCAU franchise
index link the complete set of Characters/ subpages for every show —
including pages never linked from the pages we already cached (e.g. movie
character pages like BatmanBeyondReturnOfTheJoker, extra TheBatman2004
villain pages, JL antagonist subpages).

  1. fetch the 8 vault work pages + Franchise/DCAnimatedUniverse
  2. harvest every Characters/<X> link with vault prefixes (extended:
     movie pages, DCAU movies)
  3. fetch uncached pages, parse with the tropes-gap rich folder parser,
     strict-match the still-unmatched DB characters
  4. merge into tropes.json (backup first), POST sync {job: sync}

Run:  python3 scraper/tropes-gap2.py
Log:  scraper/logs/tropes-gap2.log
"""
import cloudscraper
import importlib.util
import json
import os
import re
import sqlite3
import time
import random
from pathlib import Path

ROOT = Path('/home/z/my-project')
RAW = ROOT / 'scraper' / 'raw' / 'tvtropes'
OUT = ROOT / 'scraper' / 'data' / 'tropes.json'
DB = ROOT / 'db' / 'custom.db'
LOG = ROOT / 'scraper' / 'logs' / 'tropes-gap2.log'

# load tropes-gap.py as a module (dash in filename -> importlib)
spec = importlib.util.spec_from_file_location('tropesgap', ROOT / 'scraper' / 'tropes-gap.py')
tg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tg)

WORK_PAGES = [
    'WesternAnimation/BatmanTheAnimatedSeries',
    'WesternAnimation/SupermanTheAnimatedSeries',
    'WesternAnimation/TheNewBatmanAdventures',
    'WesternAnimation/BatmanBeyond',
    'WesternAnimation/SpiderManTheAnimatedSeries',
    'WesternAnimation/JusticeLeague',
    'WesternAnimation/JusticeLeagueUnlimited',
    'WesternAnimation/TheBatman',
    'Franchise/DCAnimatedUniverse',
]

ALLOWED = (
    'BatmanTheAnimatedSeries', 'TheNewBatmanAdventures', 'BatmanBeyond',
    'SupermanTheAnimatedSeries', 'SpiderManTheAnimatedSeries', 'JusticeLeague',
    'TheBatman', 'DCAU', 'BatmanMysteryOfTheBatwoman', 'BatmanMaskOfThePhantasm',
    'BatmanSubZero', 'WorldsFinest', 'BatmanReturnOfTheJoker',
    'JusticeLeagueVsTheFatalFive', 'JusticeLeagueCrisisOnTwoEarths',
    'SupermanBrainiacAttacks',
)


def log(msg):
    stamp = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    with open(LOG, 'a') as f:
        f.write(f"{stamp} {msg}\n")
    print(f"[gap2 {time.strftime('%H:%M:%S')}] {msg}", flush=True)


def main():
    session = cloudscraper.create_scraper(
        browser={'browser': 'chrome', 'platform': 'linux', 'desktop': True})

    def fetch_url(url, timeout=45):
        for i in range(4):
            try:
                r = session.get(url, timeout=timeout)
                if r.status_code == 200:
                    return r.text
                if r.status_code == 404:
                    return None
                log(f"  http {r.status_code} {url} (try {i+1})")
            except Exception as e:
                log(f"  err {url}: {str(e)[:80]} (try {i+1})")
            time.sleep(1.5 + 2 * i)
        return None

    # ---- 1. work pages -> discover Characters/* links
    discovered = set()
    for wp in WORK_PAGES:
        html_text = fetch_url(f'https://tvtropes.org/pmwiki/pmwiki.php/{wp}')
        if not html_text:
            log(f"work page failed: {wp}")
            continue
        links = re.findall(r'/pmwiki/pmwiki\.php/Characters/([A-Za-z0-9]+)', html_text)
        rel = {l for l in links if any(l.startswith(a) for a in ALLOWED)
               and not l.startswith('TheBatman2022')}
        discovered |= rel
        log(f"  {wp}: {len(links)} char-links, {len(rel)} vault-relevant")
        time.sleep(1.2 + random.random() * 0.8)

    # ---- 2. which are uncached?
    def cache_path(name):
        return RAW / (re.sub(r'[^A-Za-z0-9]', '_', name) + '.html')

    todo = []
    for name in sorted(discovered):
        cp = cache_path(name)
        if cp.exists():
            sz = cp.stat().st_size
            if sz > 15000 or cp.read_text(encoding='utf-8', errors='ignore').startswith('<!--404-->'):
                continue
        todo.append(name)
    log(f"discovery: {len(discovered)} relevant pages total, {len(todo)} uncached")

    # ---- 3. fetch + parse + match
    vault = tg.load_vault()
    db = sqlite3.connect(DB)
    have = {s for (s,) in db.execute('SELECT slug FROM Character WHERE tropeSource IS NOT NULL')}
    tropes = json.load(open(OUT))
    have |= {k for k in tropes if k in vault}  # gap pass 1 already recovered these
    db.close()
    need = [s for s in vault if s not in have]
    log(f"still-needing tropes: {len(need)}")

    folders = []
    for i, name in enumerate(todo):
        html_text = fetch_url(f'https://tvtropes.org/pmwiki/pmwiki.php/Characters/{name}')
        cp = cache_path(name)
        if html_text and len(html_text) > 15000:
            cp.write_text(html_text, encoding='utf-8')
            folders.extend(tg.parse_page(name, html_text))
        elif html_text is None:
            cp.write_text('<!--404-->', encoding='utf-8')
        if (i + 1) % 20 == 0:
            log(f"  fetched {i+1}/{len(todo)}")
        time.sleep(1.2 + random.random() * 0.8)
    log(f"new pages parsed: {len(folders)} folders")

    found = {}
    for f in folders:
        for slug, why in tg.match_folder(f, vault, set(need)):
            if slug not in found or len(f['tropes']) > len(found[slug]['tropes']):
                found[slug] = {'name': f['label'],
                               'source': 'https://tvtropes.org/pmwiki/pmwiki.php/Characters/' + f['page'],
                               'tropes': f['tropes']}
    log(f"recovered from new pages: {len(found)} of {len(need)}")

    # ---- 4. merge + write + sync
    for slug, entry in found.items():
        if slug not in tropes or not tropes[slug].get('tropes'):
            tropes[slug] = entry
    backup = str(OUT) + '.bak-gap2'
    os.replace(OUT, backup)
    with open(OUT, 'w') as f:
        json.dump(tropes, f, indent=1)
    db_attached = sum(1 for k in tropes if k in vault)
    log(f"wrote tropes.json: {db_attached} DB-attached entries")
    still = [s for s in need if s not in found]
    log(f"final remainder: {len(still)}")
    if still:
        log(f"  sample: {[vault[s]['parts'][0] for s in still[:25]]}")

    try:
        import urllib.request
        req = urllib.request.Request('http://localhost:3000/api/admin/pipeline',
                                     method='POST', data=b'{"job":"sync"}',
                                     headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(req, timeout=90) as r:
            log(f"sync POST -> HTTP {r.status}")
    except Exception as e:
        log(f"sync POST failed: {e} — run sync manually")

    log('[tropes-gap2] DONE')


if __name__ == '__main__':
    main()
