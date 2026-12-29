#!/usr/bin/env python3
"""
tropes-dict-fix.py — final dictionary repair pass.

Repairs the last 42 empty entries (neither description nor laconic):

  1. MERGE: umlaut-deleted keys get their rich sibling's content
     ("schrdingerscanon" <- "schrodingerscanon"), edit distance <= 2.
     The World War II -> World War III near-collision is excluded.
  2. RETRY: real tropes whose TVTropes pages live under variant URLs
     (UsefulNotes/ namespace, The- prefix, number-word spellings,
     "JekyllAndHyde"-style And-insertion) get one more fetch round.
  3. JUNK: work/character/creator redirect stubs ("Superman The Animated
     Series", "David Niven", "DCComics", ...) are written to
     tropes-junk.json so sync.ts can drop them from character trope lists.

Run:  python3 scraper/tropes-dict-fix.py
Log:  scraper/logs/tropes-dict-fix.log
"""
import cloudscraper
import json
import os
import re
import time
from pathlib import Path

ROOT = Path('/home/z/my-project')
DICT = ROOT / 'scraper' / 'data' / 'tropes-dict.json'
JUNK = ROOT / 'scraper' / 'data' / 'tropes-junk.json'
LOG = ROOT / 'scraper' / 'logs' / 'tropes-dict-fix.log'
BASE = 'https://tvtropes.org/pmwiki/pmwiki.php/'

# hand-curated URL variants for renamed/moved real tropes
RETRY_VARIANTS = {
    '80shair': ['Main/The80sHair', 'Main/EightiesHair'],
    '60shair': ['Main/The60sHair', 'Main/SixtiesHair'],
    '90santihero': ['Main/NinetiesAntiHero', 'Main/The90sAntiHero'],
    '0approvalrating': ['Main/ZeroPercentApprovalRating'],
    '90ofyourbrain': ['UsefulNotes/NinetyPercentOfYourBrain', 'Main/NinetyPercentOfYourBrain'],
    '10minuteretirement': ['Main/TenMinuteRetirement'],
    '20minutesintothefuture': ['Main/TwentyMinutesIntoTheFuture'],
    '13isunlucky': ['Main/ThirteenIsUnlucky'],
    'jekyllhyde': ['Main/JekyllAndHyde'],
    'theamericanrevolution': ['UsefulNotes/TheAmericanRevolution'],
    'romani': ['UsefulNotes/Romani'],
    'muhammadali': ['UsefulNotes/MuhammadAli'],
    'barackobama': ['UsefulNotes/BarackObama'],
    'worldwarii': ['UsefulNotes/WorldWarII', 'Main/WorldWarII'],
}

# junk: work/character/creator redirect stubs (detected by pattern)
JUNK_PATTERNS = re.compile(
    r'(The Animated Series|DCComics|Marvel Comics|DCAU|Batman (Ras Al Ghul|The Riddler|'
    r'Jason Todd|Lady Shiva)|Superman (Lex Luthor|Brainiac Character)|Supergirl Kara|'
    r'Suicide Squad Operatives|The Outsiders|Justice League Of America|Wonder Woman Ares|'
    r'David Niven|Mc Ginnis)', re.I)


def log(msg):
    stamp = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    with open(LOG, 'a') as f:
        f.write(f"{stamp} {msg}\n")
    print(f"[dict-fix {time.strftime('%H:%M:%S')}] {msg}", flush=True)


def ed_le2(a, b):
    if abs(len(a) - len(b)) > 2:
        return False
    if a == b:
        return True
    la, lb = len(a), len(b)
    prev = list(range(lb + 1))
    for i in range(1, la + 1):
        cur = [i] + [0] * lb
        for j in range(1, lb + 1):
            cur[j] = min(prev[j] + 1, cur[j-1] + 1, prev[j-1] + (a[i-1] != b[j-1]))
        prev = cur
    return prev[lb] <= 2


def main():
    d = json.load(open(DICT))
    empty = {k: v for k, v in d.items() if not v.get('description') and not v.get('laconic')}
    rich = {k: v for k, v in d.items() if v.get('description') or v.get('laconic')}
    log(f"empty entries: {len(empty)}")

    # ---- 1. merge edit-distance siblings
    EXCLUDE_PAIRS = {('worldwarii', 'worldwariii')}  # WW2 != WW3!
    merged = 0
    for ek, ev in list(empty.items()):
        for rk, rv in rich.items():
            if (ek, rk) in EXCLUDE_PAIRS:
                continue
            if ed_le2(ek, rk):
                ev['laconic'] = rv.get('laconic')
                ev['description'] = rv.get('description')
                if ev.get('nodesc'):
                    ev['nodesc'] = False
                d[ek] = ev
                merged += 1
                log(f"  merged {ek} <- {rk} ({rv['title']})")
                break
    log(f"merged: {merged}")

    # ---- 2. retry renamed real tropes with variant URLs
    session = cloudscraper.create_scraper(
        browser={'browser': 'chrome', 'platform': 'linux', 'desktop': True})
    OG_TITLE = re.compile(r'<meta property="og:title" content="([^"]*)"')
    OG_DESC = re.compile(r'<meta property="og:description" content="([^"]*)"')
    fixed = 0
    from bs4 import BeautifulSoup
    for ek, variants in RETRY_VARIANTS.items():
        if ek not in d or (d[ek].get('description') or d[ek].get('laconic')):
            continue
        for var in variants:
            try:
                r = session.get(BASE + var, timeout=30)
            except Exception:
                continue
            if r.status_code != 200 or len(r.text) < 15000:
                continue
            t = OG_TITLE.search(r.text)
            de = OG_DESC.search(r.text)
            if not t:
                continue
            title = t.group(1).replace(' - TV Tropes', '').strip()
            laconic = de.group(1).strip() if de else None
            # full description like tropes-full
            soup = BeautifulSoup(r.text, 'lxml')
            article = soup.select_one('#main-article') or soup.select_one('.page-content')
            paras = []
            CAPTION_JUNK = re.compile(r'^(open/close all folders|click the edit button|compare|contrast|see also|examples? of)\b', re.I)
            if article:
                for el in article.find_all(['p', 'h2'], recursive=True):
                    if el.name == 'h2' and 'example' in el.get_text(' ', strip=True).lower():
                        break
                    if el.name != 'p':
                        continue
                    txt = re.sub(r'\s+', ' ', el.get_text(' ', strip=True)).strip()
                    if not txt or len(txt) < 3 or CAPTION_JUNK.match(txt):
                        continue
                    if el.find_parent('div', class_=re.compile(r'folder|quote|caption|quoteright')):
                        continue
                    paras.append(txt)
                    if len(paras) >= 8 or sum(len(p) for p in paras) > 1600:
                        break
            d[ek]['title'] = title
            if laconic:
                d[ek]['laconic'] = laconic
            if paras:
                d[ek]['description'] = '\n\n'.join(paras)[:2000]
                d[ek]['nodesc'] = False
            d[ek]['url'] = BASE + var
            fixed += 1
            log(f"  retried {ek} via {var} -> '{title}' "
                f"(desc: {bool(paras)}, laconic: {bool(laconic)})")
            break
            time.sleep(1.2)
        time.sleep(1.0 + (time.time() % 1) * 0.6)
    log(f"retried: {fixed}")

    # ---- 3. junk detection -> tropes-junk.json
    junk_keys = []
    for k, v in d.items():
        if not v.get('description') and not v.get('laconic') and JUNK_PATTERNS.search(v.get('title', '')):
            junk_keys.append(k)
    json.dump(junk_keys, open(JUNK, 'w'), indent=1)
    log(f"junk keys written: {len(junk_keys)} -> tropes-junk.json")

    # ---- save
    tmp = str(DICT) + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(d, f, indent=0)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, DICT)
    withdesc = sum(1 for v in d.values() if v.get('description'))
    withlaconic = sum(1 for v in d.values() if v.get('laconic'))
    log(f"dict saved: {len(d)} entries | desc: {withdesc} | laconic: {withlaconic}")
    log('[tropes-dict-fix] DONE')


if __name__ == '__main__':
    main()
