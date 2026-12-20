#!/usr/bin/env python3
"""
episodes-recap.py — scrape TVTropes Recap pages for every episode of the
vault's shows, to power the episode-level Stories browser.

Phase 1 (index): fetch each show's Recap index page, collect episode
subpage links (family-filtered). Episode recap pages follow:
   btas:   Recap/BatmanTheAnimatedSeriesE<n>[E<n>]Title   (no season prefix)
   tnba:   Recap/TheNewBatmanAdventuresE<n>[E<n>]Title    (linked from BTAS index)
   beyond: Recap/BatmanBeyondS<n>E<n>Title
   stas:   Recap/SupermanTheAnimatedSeriesS<n>E<n>Title
   jl/jlu: Recap/JusticeLeagueS<n>E<n>Title   (JLU = seasons 3-5, same index)
   batman2004: Recap/TheBatmanS<n>E<n>Title
   spiderman:  Recap/SpiderManTheAnimatedSeriesS<n>E<n>Title
Phase 2 (episodes): fetch every episode recap page, cache raw HTML to
scraper/raw/tvtropes-recap/pages/ for offline parsing (episodes-parse.py).

Output:
  scraper/data/episodes/recap-index.json   {showKey: [page, ...]}
  scraper/raw/tvtropes-recap/pages/*.html  cached episode pages

Run:  python3 scraper/episodes-recap.py           (resumable, idempotent)
"""
import json
import re
import sys
import time
from pathlib import Path

import cloudscraper
from bs4 import BeautifulSoup

ROOT = Path('/home/z/my-project')
OUT_DIR = ROOT / 'scraper' / 'data' / 'episodes'
RAW = ROOT / 'scraper' / 'raw' / 'tvtropes-recap'
PAGES = RAW / 'pages'
INDEX_HTML = RAW / 'index'
PAGES.mkdir(parents=True, exist_ok=True)
INDEX_HTML.mkdir(parents=True, exist_ok=True)
OUT_DIR.mkdir(parents=True, exist_ok=True)

# vault showKey -> (recap index page, family prefix regex).
# TNBA episode pages are linked from the BTAS index (TVTropes folds the show);
# JLU pages (JusticeLeagueUnlimitedS<n>E<n>) are linked from the JL index.
SHOWS = {
    # [Ee]: TVTropes has one BTAS page with a lowercase episode marker
    # ("BatmanTheAnimatedSeriese19ProphecyOfDoom") — case-flexible so the
    # index discovery doesn't silently drop it again.
    # TheAdventuresOf...: the 20 second-wave BTAS episodes (vault s2e6–s4e5,
    # absolute E66–E85) live under a separate "The Adventures of Batman &
    # Robin" page family — same show, different title card.
    'btas': ('Recap/BatmanTheAnimatedSeries', r'^(BatmanTheAnimatedSeries[Ee]\d|TheAdventuresOfBatmanAndRobinE\d)'),
    'tnba': ('Recap/BatmanTheAnimatedSeries', r'^TheNewBatmanAdventuresE\d'),
    'beyond': ('Recap/BatmanBeyond', r'^BatmanBeyondS\d+E\d'),
    'stas': ('Recap/SupermanTheAnimatedSeries', r'^SupermanTheAnimatedSeriesS\d+E\d'),
    'jl': ('Recap/JusticeLeague', r'^JusticeLeagueS\d+E\d'),
    'jlu': ('Recap/JusticeLeague', r'^JusticeLeagueUnlimitedS\d+E\d'),
    'batman2004': ('Recap/TheBatman', r'^TheBatmanS\d+E\d'),
    'spiderman': ('Recap/SpiderManTheAnimatedSeries', r'^SpiderManTheAnimatedSeriesS\d+E\d'),
}
FOLDED = {}

BASE = 'https://tvtropes.org/pmwiki/pmwiki.php/'
UA_SLEEP = 1.1


def log(msg):
    print(msg, flush=True)


def fetch(scraper, url, tries=4):
    for attempt in range(tries):
        try:
            r = scraper.get(url, timeout=30)
            if r.status_code == 200 and len(r.text) > 20000:
                return r.text
            if r.status_code == 404:
                return None
            log(f'  http {r.status_code} on {url} (attempt {attempt + 1})')
        except Exception as e:
            log(f'  err {str(e)[:70]} on {url} (attempt {attempt + 1})')
        time.sleep(3 + attempt * 5)
    return None


def page_key(page):
    """Recap/SomePage -> somepage"""
    return page.split('/', 1)[1].replace('/', '_')


def article_links(html):
    """Recap subpage links, whole-document (BTAS index keeps its episode list
    outside #main-article, so scoping to the article loses episodes)."""
    soup = BeautifulSoup(html, 'html.parser')
    links = set()
    for a in soup.select('a[href]'):
        m = re.match(r'/?pmwiki/pmwiki\.php/(Recap/[^\'"?#]+)', a['href'])
        if m:
            links.add(m.group(1))
    return links


def main():
    scraper = cloudscraper.create_scraper()

    # ---------------- phase 1: index pages ----------------
    index_out = {}
    idx_file = OUT_DIR / 'recap-index.json'
    if idx_file.exists():
        index_out = json.loads(idx_file.read_text())

    for show, (page, fam_re) in SHOWS.items():
        if show in index_out and index_out[show]:
            continue
        cache = INDEX_HTML / f'{page_key(page)}.html'
        html = None
        if cache.exists() and cache.stat().st_size > 20000:
            html = cache.read_text(encoding='utf-8', errors='ignore')
            log(f'[{show}] index cached: {page}')
        else:
            log(f'[{show}] fetching index {page} ...')
            html = fetch(scraper, BASE + page)
            if html:
                cache.write_text(html, encoding='utf-8')
            time.sleep(UA_SLEEP)
        if not html:
            log(f'[{show}] index FAILED')
            continue
        fam = sorted(l for l in article_links(html)
                     if re.match(fam_re, l.split('/', 1)[1]))
        index_out[show] = fam
        log(f'[{show}] {page} → {len(fam)} episode pages')
        idx_file.write_text(json.dumps(index_out, indent=1))

    # folded shows share their parent's scrape list
    for child, parent in FOLDED.items():
        index_out[child] = list(index_out.get(parent, []))
    idx_file.write_text(json.dumps(index_out, indent=1))

    total_unique = len({p for v in index_out.values() for p in v})
    log(f'index complete: {total_unique} unique episode pages')

    # ---------------- phase 2: episode pages ----------------
    done = 0
    skipped = 0
    failed = []
    all_links = sorted({p for v in index_out.values() for p in v})
    for i, page in enumerate(all_links):
        dest = PAGES / f'{page_key(page)}.html'
        if dest.exists() and dest.stat().st_size > 20000:
            skipped += 1
            continue
        html = fetch(scraper, BASE + page)
        if html:
            dest.write_text(html, encoding='utf-8')
            done += 1
        else:
            failed.append(page)
        if i % 20 == 0:
            log(f'  episode pages: {i}/{len(all_links)} (new {done}, cached {skipped}, failed {len(failed)})')
        time.sleep(UA_SLEEP)

    log(f'EPISODES DONE: new={done} cached={skipped} failed={len(failed)}')
    if failed:
        (OUT_DIR / 'recap-failed.json').write_text(json.dumps(failed, indent=1))
        log('failures written to scraper/data/episodes/recap-failed.json')
        sys.exit(1)


if __name__ == '__main__':
    main()
