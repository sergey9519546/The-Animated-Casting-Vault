#!/usr/bin/env python3
"""
fan-articles-discover.py — discover fan-ranking articles via site sitemaps.

CBR + ScreenRant expose monthly article sitemaps; list articles about our
shows carry slugs like batman-the-animated-series-best-villains-ranked.
We crawl the sitemap index, filter URLs by show + list markers, and save
the candidate article list for reading.

Output: scraper/data/fan-research/articles-discovered.json
Run:  python3 scraper/fan-articles-discover.py   (online; ~5-10 min)
"""
import json
import re
import time
from pathlib import Path

import cloudscraper

ROOT = Path('/home/z/my-project')
OUT = ROOT / 'scraper' / 'data' / 'fan-research' / 'articles-discovered.json'
RAW = ROOT / 'scraper' / 'raw' / 'fan-articles'
RAW.mkdir(parents=True, exist_ok=True)

SITES = ['www.cbr.com', 'screenrant.com']

# show markers (slug fragment) — series-specific articles
SHOW_MARKERS = [
    'batman-the-animated-series', 'btas',
    'new-batman-adventures', 'tnba',
    'batman-beyond',
    'superman-the-animated-series', 'stas-',
    'justice-league-unlimited', 'justice-league-animated',
    'the-batman-2004', 'the-batman-caped-crusader',
    'spider-man-the-animated-series', 'spider-man-1994',
    'dcau',
]
# list-article markers (topic)
LIST_MARKERS = [
    'ranked', 'best-', 'villain', 'character', 'episode', 'strongest',
    'most-', 'top-', 'underrated', 'overrated', 'one-off', 'one-shot',
    'forgotten', 'greatest', 'iconic', 'popular', 'beloved', 'fan-favorite',
]

scraper = cloudscraper.create_scraper()

def cache_fetch(url, timeout=30):
    """Fetch with disk cache keyed by host+path."""
    key = re.sub(r'[^a-zA-Z0-9]+', '_', url.split('://', 1)[1])[:180]
    cache = RAW / key
    if cache.exists() and cache.stat().st_size > 200:
        return cache.read_text(encoding='utf-8', errors='replace'), True
    try:
        r = scraper.get(url, timeout=timeout)
        if r.status_code == 200:
            cache.write_text(r.text)
            return r.text, False
        return None, False
    except Exception:
        return None, False

# 1) sitemap indexes -> sub-sitemap URLs
subs = []
for site in SITES:
    xml, _ = cache_fetch(f'https://{site}/sitemap.xml')
    if not xml:
        print(f'{site}: sitemap index FAILED')
        continue
    locs = re.findall(r'<loc>([^<]+)</loc>', xml)
    arts = [u for u in locs if 'articles' in u]
    subs.extend(arts)
    print(f'{site}: {len(arts)} article sitemaps')

# 2) crawl each sub-sitemap, filter slugs
found = []
t0 = time.time()
for i, sm in enumerate(subs):
    xml, cached = cache_fetch(sm)
    if not xml:
        continue
    urls = re.findall(r'<loc>(https?://[^<]+)</loc>', xml)
    for u in urls:
        slug = u.rstrip('/').rsplit('/', 1)[-1].lower()
        if len(slug) < 15:
            continue
        show_hit = next((m for m in SHOW_MARKERS if m in slug), None)
        if not show_hit:
            continue
        list_hit = next((m for m in LIST_MARKERS if m in slug), None)
        if not list_hit:
            continue
        found.append({'url': u, 'show': show_hit, 'topic': list_hit, 'slug': slug})
    if not cached:
        time.sleep(0.8)
    if (i + 1) % 20 == 0:
        el = time.time() - t0
        print(f'  {i+1}/{len(subs)} sitemaps, {len(found)} articles, {el:.0f}s')

# dedupe by slug
seen = set()
uniq = []
for a in found:
    if a['slug'] not in seen:
        seen.add(a['slug'])
        uniq.append(a)

OUT.write_text(json.dumps(uniq, indent=0))
by_show = {}
for a in uniq:
    by_show[a['show']] = by_show.get(a['show'], 0) + 1
print(f'\ndiscovered {len(uniq)} unique candidate articles -> {OUT}')
print('by show marker:', json.dumps(by_show, indent=1))
