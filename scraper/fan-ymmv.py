#!/usr/bin/env python3
"""
fan-ymmv.py — fetch TVTropes YMMV pages for the vault's shows and extract
fan-favorite signals (Ensemble Darkhorse, Evil Is Cool, Love to Hate, ...).

YMMV bullets render as:
  <li> <a class='twikilink' href='.../Main/EnsembleDarkhorse'>Ensemble Dark
  Horse</a>:<ul><li> <b>Character Name</b> — why fans love them ...</li>

We capture the sub-list text following each tracked YMMV link.

Output: scraper/data/fan-research/ymmv.json
  { "<showKey>": { "status", "sections": { "<Trope>": "<text>" } } }

Run:  python3 scraper/fan-ymmv.py   (online — cloudscraper; cached after)
"""
import json
import re
import time
from pathlib import Path

import cloudscraper

ROOT = Path('/home/z/my-project')
OUT = ROOT / 'scraper' / 'data' / 'fan-research' / 'ymmv.json'
RAW = ROOT / 'scraper' / 'raw' / 'tvtropes-ymmv'
RAW.mkdir(parents=True, exist_ok=True)

# showKey -> candidate TVTropes page names (first that 200s wins)
PAGES = {
    'btas': ['BatmanTheAnimatedSeries'],
    'tnba': ['TheNewBatmanAdventures'],
    'beyond': ['BatmanBeyond'],
    'stas': ['SupermanTheAnimatedSeries'],
    'jl': ['JusticeLeague'],
    'jlu': ['JusticeLeagueUnlimited'],
    'batman2004': ['TheBatman', 'TheBatman2004', 'SeriesTheBatman'],
    'spiderman': ['SpiderManTheAnimatedSeries'],
}

# YMMV trope -> (Main/ page name, polarity)
SECTIONS = {
    'EnsembleDarkhorse': ('EnsembleDarkhorse', +1),
    'EvilIsCool': ('EvilIsCool', +1),
    'LoveToHate': ('LoveToHate', +1),
    'MemeticBadass': ('MemeticBadass', +1),
    'JerkassWoobie': ('JerkassWoobie', +1),
    'TheWoobie': ('TheWoobie', +1),
    'CultClassic': ('CultClassic', +1),
    'MemeticMutation': ('MemeticMutation', 0),
    'BadassDecay': ('BadassDecay', -1),
    'BaseBreakingCharacter': ('BaseBreakingCharacter', -1),
    'TheScrappy': ('TheScrappy', -1),
    'CreatorsPet': ('CreatorsPet', -1),
}

scraper = cloudscraper.create_scraper()

def strip_html(chunk):
    text = re.sub(r'<[^>]+>', ' ', chunk)
    return re.sub(r'\s+', ' ', text).strip()


def extract_sections(html):
    """For each tracked YMMV link, capture its sub-<ul> bullet text.

    YMMV entries are <li><a href='.../Main/<Trope>'>Label</a>:<ul><li>...
    The whole sub-<ul> lives INSIDE the same <li> as the label — so walk
    up from the <a> to its <li> and take the nested <ul> text (handles
    arbitrary nesting, unlike regex).
    """
    from bs4 import BeautifulSoup
    soup = BeautifulSoup(html, 'lxml')
    out = {}
    for name, (page, polarity) in SECTIONS.items():
        entries = []
        for a in soup.find_all('a', href=f'/pmwiki/pmwiki.php/Main/{page}'):
            li = a.find_parent('li')
            if not li:
                continue
            sub = li.find('ul')
            if sub is not None:
                # one <li> per character entry inside the sub-list
                for entry_li in sub.find_all('li', recursive=False):
                    txt = re.sub(r'\s+', ' ', entry_li.get_text(' ', strip=True)).strip()
                    if txt and len(txt) > 25:
                        entries.append(txt[:1000])
            else:
                txt = re.sub(r'\s+', ' ', li.get_text(' ', strip=True)).strip()
                if txt and len(txt) > 25:
                    entries.append(txt[:1000])
        if entries:
            out[name] = {'polarity': polarity, 'entries': entries[:40]}
    return out

data = {}
for show, candidates in PAGES.items():
    html, status, used = '', 'not-fetched', None
    for page in candidates:
        cache = RAW / f'{page}.html'
        if cache.exists() and cache.stat().st_size > 50000:
            html = cache.read_text(encoding='utf-8', errors='replace')
            status, used = 'cached', page
            break
        url = f'https://tvtropes.org/pmwiki/pmwiki.php/YMMV/{page}'
        try:
            r = scraper.get(url, timeout=40)
            if r.status_code == 200 and 'main-article' in r.text:
                cache.write_text(r.text)
                html, status, used = r.text, 'HTTP 200', page
                break
            status = f'{page}: HTTP {r.status_code}'
        except Exception as e:
            status = f'{page}: error {str(e)[:60]}'
        time.sleep(1.5)
    secs = extract_sections(html) if html else {}
    data[show] = {'status': status, 'page': used, 'sections': secs}
    found = ', '.join(f'{k}({len(v["entries"])}e,{v["polarity"]})' for k, v in secs.items()) or 'NONE'
    print(f'{show:10s} {status:28s} sections: {found}')
    time.sleep(1.5)

OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(json.dumps(data, indent=1))
print(f'\nsaved {OUT}')
