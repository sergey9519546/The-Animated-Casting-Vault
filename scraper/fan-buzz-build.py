#!/usr/bin/env python3
"""
fan-buzz-build.py — read discovered fan-ranking articles, extract character
mentions + ranked placements, build the article-buzz layer for fan scores.

Handles both formats found on CBR/ScreenRant:
  - countdown lists: numbered <h2>/<h3> entries ("10 Mr. Freeze") — entry
    title matches give RANKED credit; countdown direction detected from
    the number sequence (10->1 = last three entries are the podium)
  - feature articles: whole-content text matches give plain mentions

Only characters from the article's show family are matched (a BTAS piece
credits BTAS/TNBA characters; DCAU pieces credit every DC-animated pool).

Output: scraper/data/fan-research/fan-buzz.json
  { "<slug>": { "articles": N, "mentions": M, "top3": K, "sources": [...] } }

Run:  python3 scraper/fan-buzz-build.py   (online — cached in raw/fan-articles)
"""
import json
import re
import sqlite3
import time
from pathlib import Path

import cloudscraper
from bs4 import BeautifulSoup

ROOT = Path('/home/z/my-project')
DB = ROOT / 'db' / 'custom.db'
ARTICLES = ROOT / 'scraper' / 'data' / 'fan-research' / 'articles-discovered.json'
OUT = ROOT / 'scraper' / 'data' / 'fan-research' / 'fan-buzz.json'
RAW = ROOT / 'scraper' / 'raw' / 'fan-articles'
RAW.mkdir(parents=True, exist_ok=True)

# article show marker -> vault show keys whose characters can be credited
MARKER_SHOWS = {
    'batman-the-animated-series': ['btas', 'tnba'],
    'btas': ['btas', 'tnba'],
    'new-batman-adventures': ['btas', 'tnba'],
    'tnba': ['btas', 'tnba'],
    'batman-beyond': ['beyond'],
    'superman-the-animated-series': ['stas'],
    'stas-': ['stas'],
    'justice-league-unlimited': ['jl', 'jlu'],
    'justice-league-animated': ['jl', 'jlu'],
    'dcau': ['btas', 'tnba', 'beyond', 'stas', 'jl', 'jlu'],
    'the-batman-2004': ['batman2004'],
    'the-batman-caped-crusader': ['batman2004'],
    'spider-man-the-animated-series': ['spiderman'],
    'spider-man-1994': ['spiderman'],
}

JUNK_PAREN = re.compile(r'spoiler|unmarked|voiced|aka|dcau|\d{4}', re.I)
ENTRY_NUM = re.compile(r'^\s*(\d{1,2})\s*[.):\-–]?\s+(.{2,120})$')

# in-joke crew-cameo characters must never earn crew-name buzz
DENYLIST = {
    'bruce-timm-photographer',  # DCAU co-creator cameo, not a real fan pick
}
# notable DCAU/comic creators & writers whose first names appear in articles
CREW_FIRST = {
    'bruce', 'timm', 'paul', 'dini', 'alan', 'burnett', 'eric', 'radomski',
    'shirley', 'walker', 'andrea', 'romano', 'michael', 'reaves', 'frank',
    'miller', 'dennis', 'oneil', 'neal', 'adams', 'steve', 'englehart',
    'grant', 'morrison', 'scott', 'snyder', 'tom', 'king', 'geoff', 'johns',
    'dwayne', 'mcduffie', 'jeph', 'loeb', 'jim', 'lee', 'jack', 'kirby',
    'stan', 'berkowitz', 'rich', 'fogel', 'marly', 'hal', 'kanter',
    'elliot', 'maggin', 'elliot s',
}
# generic common nouns that appear as minor character names — a bare
# "children"/"detective"/"shark" in article prose is never that character
GENERIC_SINGLE = {
    'children', 'detective', 'manager', 'officer', 'captain', 'mayor',
    'doctor', 'reporter', 'crook', 'crooks', 'thug', 'thugs', 'goon',
    'goons', 'shark', 'fox', 'vulture', 'wolf', 'butler', 'anchor',
    'teacher', 'lawyer', 'banker', 'sailor', 'pilot', 'farmer', 'nurse',
    'student', 'sergeant', 'guard', 'judge', 'chief', 'priest', 'monk',
    'clown', 'cop', 'cops', 'henchman', 'henchmen', 'minion', 'minions',
    'announcer', 'newscaster', 'correspondent', 'narrator', 'operator',
    'cashier', 'waiter', 'waitress', 'bartender', 'mechanic', 'engineer',
}

scraper = cloudscraper.create_scraper()

# episode titles (IMDb tables) — parenthetical disambiguators like
# "Valet (Heart of Ice)" reference EPISODES, not identity: never match them
EP_TITLES = set()
_eps_file = ROOT / 'scraper' / 'data' / 'imdb' / 'episodes.json'
if _eps_file.exists():
    for _eps in json.loads(_eps_file.read_text()).values():
        for _e in _eps:
            EP_TITLES.add(re.sub(r'[^a-z0-9]', '', _e['t'].lower()))


def is_episode_title(t):
    return re.sub(r'[^a-z0-9]', '', t.lower()) in EP_TITLES


def name_tokens(name, aliases):
    raw = [name] + list(aliases or [])
    tokens = set()
    for n in raw:
        if not n:
            continue
        for part in re.split(r'\s+/\s+', n):
            part = part.strip()
            if not part:
                continue
            parens = re.findall(r'\(([^)]{3,60})\)', part)
            base = re.sub(r'\([^)]*\)', ' ', part)
            base = re.sub(r'\s+', ' ', base).strip()
            # base names are always identity ("Baby Doll" the character, even
            # though an episode shares the name)
            if len(base) >= 3:
                tokens.add(base)
            for p in parens:
                # parenthetical disambiguators are often EPISODE refs
                # ("Valet (Heart of Ice)") — never match those
                if not JUNK_PAREN.search(p) and not is_episode_title(p):
                    for sub in re.split(r'[/,]', p):
                        sub = sub.strip()
                        if len(sub) >= 3 and not is_episode_title(sub):
                            tokens.add(sub)
    return tokens


def main():
    articles = json.loads(ARTICLES.read_text())
    con = sqlite3.connect(DB)
    cur = con.cursor()
    rows = cur.execute('SELECT slug, name, aliases, tier, shows, franchise, voiceActors FROM Character').fetchall()

    # first names of every vault voice actor — a bare "Kevin" in an article
    # means Kevin Conroy (VA), never the character Kevin
    va_first = set()
    for r in rows:
        for va in json.loads(r[6] or '[]'):
            first = va.split()[0].lower().strip("'\u2019")
            if len(first) >= 3:
                va_first.add(first)
    blocked_names = va_first | CREW_FIRST | GENERIC_SINGLE

    # variant demotion (global): bare base names shared by several vault
    # characters ("Brainiac" vs "Brainiac (Alarm Clock)") only match for
    # the primary claimant (best tier, most shows)
    TIER_ORDER = {'main': 0, 'recurring': 1, 'guest': 2}
    base_claims = {}
    for r in rows:
        slug, name, tier, shows_json = r[0], r[1], r[3], r[4]
        base = re.sub(r'\([^)]*\)', ' ', name.split(' / ')[0])
        base = re.sub(r'\s+', ' ', base).strip()
        if base and ' ' not in base and len(base) >= 3:
            base_claims.setdefault(base.lower(), []).append(
                (slug, TIER_ORDER.get(tier, 2), len(json.loads(shows_json or '[]'))))
    primary_of_base = {}
    for base, claims in base_claims.items():
        if len(claims) > 1:
            primary_of_base[base] = sorted(claims, key=lambda c: (c[1], -c[2]))[0][0]

    # character pools per show key
    by_show = {}
    char_info = {}
    for slug, name, aliases_json, tier, shows_json, franchise, _va in rows:
        if slug in DENYLIST:
            continue
        aliases = [a for a in (json.loads(aliases_json or '[]')) if a and a.lower() != name.lower()]
        shows = [s['show'] for s in json.loads(shows_json or '[]')]
        multi, single = set(), set()
        for t in name_tokens(name, aliases):
            if ' ' in t:
                multi.add(t)          # "Dick Grayson" — always safe
            else:
                # borrowed base name? variants never match it
                if primary_of_base.get(t.lower()) not in (None, slug):
                    continue
                single.add(t)         # "Robin" — needs pool-uniqueness check
        if multi or single:
            char_info[slug] = {'multi': multi, 'single': single, 'franchise': franchise}
            for k in shows:
                by_show.setdefault(k, []).append(slug)

    buzz = {}
    n_ok = 0
    for i, art in enumerate(articles):
        url = art['url']
        show_keys = MARKER_SHOWS.get(art['show'], [])
        pool = set()
        for k in show_keys:
            pool.update(by_show.get(k, []))
        if not pool:
            continue
        # pool-uniqueness for single-word tokens: "Batman" credits the one
        # Batman in a BTAS article, but drops when Bruce AND Terry are both
        # in the pool; blocked first names (VA/crew) never match at all
        single_claim = {}
        for slug in pool:
            for t in char_info[slug]['single']:
                tl = t.lower()
                if tl in blocked_names or len(tl) < 4:
                    continue
                single_claim.setdefault(tl, set()).add(slug)
        safe_single = {t for t, owners in single_claim.items() if len(owners) == 1}
        owner_of = {}
        for t, owners in single_claim.items():
            if len(owners) == 1:
                owner_of[t] = next(iter(owners))

        def text_matches(entry_text, info, self_slug):
            for t in info['multi']:
                if re.search(r'\b' + re.escape(t) + r'\b', entry_text, re.I):
                    return True
            for t in info['single']:
                if t.lower() not in safe_single:
                    continue
                if owner_of.get(t.lower()) != self_slug:
                    continue
                if len(t) >= 5:
                    if re.search(r'\b' + re.escape(t) + r'\b', entry_text, re.I):
                        return True
                elif re.search(r'\b' + re.escape(t) + r'\b', entry_text):
                    return True
            return False
        key = re.sub(r'[^a-zA-Z0-9]+', '_', url.split('://', 1)[1])[:180]
        cache = RAW / key
        html = None
        if cache.exists() and cache.stat().st_size > 50000:
            html = cache.read_text(encoding='utf-8', errors='replace')
        else:
            try:
                r = scraper.get(url, timeout=30)
                if r.status_code == 200:
                    cache.write_text(r.text)
                    html = r.text
                time.sleep(0.9)
            except Exception:
                html = None
        if not html:
            print(f'  [{i+1}/{len(articles)}] FETCH FAIL {url[:70]}')
            continue
        n_ok += 1

        soup = BeautifulSoup(html, 'lxml')
        # content scope: the article body (fallback: whole page minus scripts)
        content = (soup.select_one('div.content-wrapper')
                   or soup.select_one('article')
                   or soup.select_one('#article-body')
                   or soup.body or soup)
        # numbered list entries from headings anywhere on the page
        entries = []   # (number, title_text)
        for h in soup.find_all(['h2', 'h3']):
            txt = re.sub(r'\s+', ' ', h.get_text(' ', strip=True))
            m = ENTRY_NUM.match(txt)
            if m:
                entries.append((int(m.group(1)), m.group(2)))
        # countdown direction: first number > last -> descending (best at end)
        podium = set()
        if len(entries) >= 4:
            nums = [n for n, _ in entries]
            if nums[0] > nums[-1]:
                podium = {t for _, t in entries[-3:]}
            else:
                podium = {t for _, t in entries[:3]}

        content_text = re.sub(r'\s+', ' ', content.get_text(' ', strip=True))

        for slug in pool:
            info = char_info[slug]
            mentioned = text_matches(content_text, info, slug)
            entry_hit = any(text_matches(t, info, slug) for _, t in entries)
            if not (mentioned or entry_hit):
                continue
            top3 = any(text_matches(t, info, slug) for t in podium)
            b = buzz.setdefault(slug, {'articles': 0, 'mentions': 0, 'top3': 0, 'sources': []})
            b['articles'] += 1
            b['mentions'] += (1 if mentioned else 0) + (1 if entry_hit else 0)
            if top3:
                b['top3'] += 1
            host = url.split('/')[2]
            if host not in b['sources']:
                b['sources'].append(host)

        if (i + 1) % 15 == 0:
            print(f'  [{i+1}/{len(articles)}] read ok={n_ok} buzz chars={len(buzz)}')

    OUT.write_text(json.dumps(buzz, indent=0, sort_keys=True))
    print(f'\nread {n_ok}/{len(articles)} articles -> {len(buzz)} characters with buzz -> {OUT}')
    top = sorted(buzz.items(), key=lambda kv: (-kv[1]['articles'], -kv[1]['top3']))[:15]
    for slug, b in top:
        print(f"  {b['articles']:2d} arts {b['top3']:2d} podium  {slug}")


if __name__ == '__main__':
    main()
