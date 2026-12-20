#!/usr/bin/env python3
"""
episodes-parse.py — parse cached TVTropes episode-recap pages into structured
per-episode records for the Stories (episodes) browser.

Input : scraper/raw/tvtropes-recap/pages/*.html  (episodes-recap.py cache)
Output: scraper/data/episodes/recap-parsed.json
  { "<pageName>": {
      "show": "btas|tnba|beyond|stas|jl|jlu|batman2004|spiderman",
      "page": "Recap/...",
      "season": int|null,          # null for BTAS/TNBA (production numbering)
      "eps": [10, 11],             # episode numbers covered (multi-part pages)
      "title": "Two-Face",
      "airDate": "September 7, 1992",
      "guests": ["Michael Ansara", ...],      # guest voice actors, when listed
      "synopsis": "....",                       # plot: what happens
      "tropes": ["Adaptational Sympathy", ...] # top-level trope bullets
    } }

Run:  python3 scraper/episodes-parse.py   (offline — page cache only)
"""
import json
import re
from pathlib import Path

from bs4 import BeautifulSoup, Tag

ROOT = Path('/home/z/my-project')
PAGES = ROOT / 'scraper' / 'raw' / 'tvtropes-recap' / 'pages'
OUT = ROOT / 'scraper' / 'data' / 'episodes' / 'recap-parsed.json'

# page-name family -> vault showKey
FAMILY_SHOW = {
    'BatmanTheAnimatedSeries': 'btas',
    # second-wave BTAS episodes (vault s2e6–s4e5): TVTropes files them under
    # "The Adventures of Batman & Robin" — same show, no season marker, own
    # 1-20 numbering; the build matches them to vault episodes by base title
    'TheAdventuresOfBatmanAndRobin': 'btas',
    'TheNewBatmanAdventures': 'tnba',
    'BatmanBeyond': 'beyond',
    'SupermanTheAnimatedSeries': 'stas',
    'JusticeLeagueUnlimited': 'jlu',
    'JusticeLeague': 'jl',
    'TheBatman': 'batman2004',
    'SpiderManTheAnimatedSeries': 'spiderman',
}
FAMILIES = sorted(FAMILY_SHOW, key=len, reverse=True)

PAGE_RE = re.compile(
    r'^(?P<fam>\w+?)(?:S(?P<s>\d+))?[Ee](?P<e1>\d+)'
    r'(?:(?P<join>E|And|To)(?P<e2>\d+))?(?P<rest>.*)$')
# [Ee] on the first marker: TVTropes page "BatmanTheAnimatedSeriese19ProphecyOfDoom"
# uses a lowercase e — the uppercase-only pattern skipped the page entirely.
AD_RE = re.compile(r'^Advertisement:', re.I)
AIR_RE = re.compile(r'^Air date:\s*(.+)$', re.I)
GUEST_RE = re.compile(r'^Guest starring:\s*(.+)$', re.I)
# credit lines some recaps open with ("Written by Paul Dini… Directed by…")
CREDIT_RE = re.compile(r'^(written|story by|teleplay|directed|animated)\b', re.I)
# alternate-layout pages fold the trope list INTO the synopsis paragraph —
# cut at the first structural marker and keep only the prose before it
# (no \b after the colons: ":"→" " is not a word boundary)
MARKER_RE = re.compile(r'\s*(Advertisement:|Tropes:|Tropes for this episode include|contains examples.*|Provides examples.*|Video Examples).*$',
                       re.I | re.S)
# TVTropes trope entries are "Trope Name : explanation" paragraphs (note the
# space-colon-space). When the Tropes h2 lives in a folder widget the p-walk
# keeps collecting them as if they were prose — drop by shape: a short
# title-ish run, then " : ", within the first 60 chars. English prose puts
# no space before a colon, so this doesn't clip narrative sentences.
TROPE_LINE_RE = re.compile(r'^.{2,60}?\s:\s')
# fan-speak opener ("The episode of BTAS that everyone remembers.") — strip
# from the START of the synopsis only; it describes reputation, not story.
# [^.!?] keeps the match inside the FIRST sentence — never eats the recap.
META_LEAD_RE = re.compile(
    r'^(the|one of the|a|an|this)\b[^.!?]{0,150}?\b(episode|installment|story)\b'
    r'[^.!?]*\b(everyone|most|widely|considered|famous|remember|acclaimed|known|'
    r'beloved|iconic|landmark|best|greatest|adapted|based)\b[^.!?]*[.!?]\s*', re.I)
TITLE_RE = re.compile(r'["\u201c](.+?)["\u201d]\s*$')
MAX_SYNOPSIS = 2600
MAX_TROPES = 120


def parse_pagename(stem):
    m = PAGE_RE.match(stem)
    if not m:
        return None
    fam = None
    for f in FAMILIES:
        if m.group('fam') == f or m.group('fam').startswith(f):
            fam = f
            break
    if not fam:
        return None
    season = int(m.group('s')) if m.group('s') else None
    e1 = int(m.group('e1'))
    eps = [e1]
    if m.group('e2'):
        e2 = int(m.group('e2'))
        if m.group('join') == 'To':
            eps = list(range(e1, e2 + 1))
        else:
            eps = [e1, e2]
    return {'show': FAMILY_SHOW[fam], 'season': season, 'eps': eps}


def clean(s):
    return re.sub(r'\s+', ' ', (s or '')).strip()


def parse_page(path):
    stem = path.stem
    base = parse_pagename(stem)
    if not base:
        return None
    html = path.read_text(encoding='utf-8', errors='ignore')
    soup = BeautifulSoup(html, 'html.parser')
    art = soup.select_one('#main-article')
    # Newer TVTropes layout variant (7 pages in the cache, incl. "Almost
    # Got 'Im" and "I Am the Night"): #main-article holds only an epigraph
    # stub and the real recap (synopsis <p>s + Tropes h2/ul) hangs directly
    # off <main id="main-content">. Fall back when the article is thin.
    art_len = len(art.get_text(' ', strip=True)) if art else 0
    if art_len < 600:
        alt = soup.select_one('main#main-content') or soup.select_one('main')
        if alt and len(alt.get_text(' ', strip=True)) > art_len:
            art = alt
    if not art:
        return None

    # ---- title from h1 (quoted segment) ----
    h1 = soup.select_one('.entry-title, h1')
    title = None
    if h1:
        m = TITLE_RE.search(clean(h1.get_text(' ', strip=True)))
        if m:
            title = clean(m.group(1))

    # ---- tropes: the ul with the most direct <li> children ----
    best_ul, best_n = None, 0
    for ul in art.find_all('ul'):
        n = len(ul.find_all('li', recursive=False))
        if n > best_n:
            best_ul, best_n = ul, n
    tropes = []
    if best_ul and best_n >= 3:
        for li in best_ul.find_all('li', recursive=False):
            a = li.find('a', class_='twikilink', href=lambda h: h and '/Main/' in h)
            if a:
                t = clean(a.get_text(strip=True))
                if t and t not in tropes:
                    tropes.append(t)
            if len(tropes) >= MAX_TROPES:
                break

    # ---- synopsis: direct <p> children before the Tropes heading ----
    paras = []
    for child in art.find_all(recursive=False):
        if child.name == 'h2' and 'trope' in child.get_text(strip=True).lower():
            break
        if child.name == 'p':
            paras.append(clean(child.get_text(' ', strip=True)))

    air_date = None
    guests = []
    body = []
    seen_air = False
    for p in paras:
        if not p or AD_RE.match(p) or CREDIT_RE.match(p):
            continue
        m = AIR_RE.match(p)
        if m:
            air_date = clean(m.group(1))
            seen_air = True
            continue
        m = GUEST_RE.match(p)
        if m:
            guests = [clean(g) for g in re.split(r',', m.group(1)) if clean(g)]
            continue
        body.append(p)

    # BTAS-style pages open with epigraph quotes before the Air date line —
    # drop paragraphs that came before it when an air date exists.
    if seen_air and body:
        # paragraphs before Air date were captured in order; we kept them in
        # `body` — recover by re-walking: quote paras precede the air-date p.
        # Simpler: recompute using index of the air-date paragraph.
        idx = next((i for i, p in enumerate(paras) if AIR_RE.match(p)), None)
        if idx is not None:
            body = []
            for p in paras[idx + 1:]:
                if not p or AD_RE.match(p) or CREDIT_RE.match(p):
                    continue
                m = GUEST_RE.match(p)
                if m:
                    continue
                body.append(p)

    synopsis = '\n\n'.join(b for b in (
        MARKER_RE.sub('', p).strip() for p in body if not TROPE_LINE_RE.match(p)
    ) if b).strip()
    # strip a fan-speak opener from the very start of the synopsis
    synopsis = META_LEAD_RE.sub('', synopsis, count=1).strip()
    if len(synopsis) > MAX_SYNOPSIS:
        synopsis = synopsis[:MAX_SYNOPSIS].rsplit(' ', 1)[0] + '…'

    return {
        'show': base['show'],
        'page': f'Recap/{stem}',
        'season': base['season'],
        'eps': base['eps'],
        'title': title or clean(re.sub(r'([a-z])([A-Z])', r'\1 \2', stem)),
        'airDate': air_date,
        'guests': guests,
        'synopsis': synopsis,
        'tropes': tropes,
    }


def main():
    out = {}
    skipped = []
    for path in sorted(PAGES.glob('*.html')):
        if path.name == 'HeartOfIce-sample.html':
            continue
        rec = parse_page(path)
        if rec and rec['synopsis'] and rec['tropes']:
            out[path.stem] = rec
        else:
            skipped.append(path.name)
    OUT.write_text(json.dumps(out, indent=1, ensure_ascii=False))
    by_show = {}
    for r in out.values():
        by_show[r['show']] = by_show.get(r['show'], 0) + 1
    print(f'parsed {len(out)} episode pages; skipped {len(skipped)}')
    print('by show:', json.dumps(by_show))
    if skipped:
        print('skipped:', skipped[:10])
    # sanity: tropes & synopsis averages
    tavg = sum(len(r['tropes']) for r in out.values()) / max(1, len(out))
    savg = sum(len(r['synopsis']) for r in out.values()) / max(1, len(out))
    print(f'avg tropes/page: {tavg:.1f}, avg synopsis chars: {savg:.0f}')


if __name__ == '__main__':
    main()
